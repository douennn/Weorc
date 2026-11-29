package repository

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/utilities"
)

// Seeded default ids (Guaranteed by the versioned migration; asserted in
// database tests reading statuses).
const (
	idStatusTodo  = "01JT1000000000000000000000"
	idStatusDoing = "01JT2000000000000000000000"
	idStatusDone  = "01JT3000000000000000000000"
	idSizeS       = "01JS1000000000000000000000"
	idSizeL       = "01JS4000000000000000000000"
)

// setupTestTasks returns a Repository over a fresh migrated in-memory
// database.
func setupTestTasks(t *testing.T) *Repository {
	t.Helper()
	ctx := context.Background()

	db, err := database.NewDatabase(ctx, newTestLogger(), ":memory:")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	return New(db, newTestLogger())
}

// testLogger routes slog output to the void during tests.
func newTestLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func testTaskInput(title, parentID, sizeID string) models.CreateTaskRequest {
	return models.CreateTaskRequest{Title: title, ParentID: parentID, SizeID: sizeID}
}

func TestCreateAndListTree(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, err := tasks.CreateTask(ctx, testTaskInput("Kitchen reno", "", idSizeL))
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	child, err := tasks.CreateTask(ctx, testTaskInput("Paint walls", root.Task.ID, idSizeS))
	if err != nil {
		t.Fatalf("create child: %v", err)
	}

	t.Run("child carries its breadcrumb", func(t *testing.T) {
		got, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		var byID = make(map[string]models.TaskRecord)
		for _, rec := range got {
			byID[rec.ID] = rec
		}
		if len(byID) != 2 {
			t.Fatalf("want 2 tasks, got %d", len(byID))
		}
		childRec := byID[child.Task.ID]
		if got := childRec.Breadcrumbs; len(got) != 1 || got[0] != "Kitchen reno" {
			t.Fatalf("child breadcrumbs = %v", got)
		}
		if len(byID[root.Task.ID].Breadcrumbs) != 0 {
			t.Fatalf("root breadcrumbs = %v, want empty", byID[root.Task.ID].Breadcrumbs)
		}
	})

	t.Run("parent shows Σ effort and stays ready=false until subtree completes", func(t *testing.T) {
		rootRec, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		var found *models.TaskRecord
		for i := range rootRec {
			if rootRec[i].ID == root.Task.ID {
				found = &rootRec[i]
			}
		}
		if found == nil {
			t.Fatalf("root missing from list")
		}
		if found.PointsTotal == nil || *found.PointsTotal != 2 {
			t.Fatalf("Σ points = %v, want 2 (leaves only: S=2; the parent's own L is meaningless on a parent)", *found.PointsTotal)
		}
		if found.Ready {
			t.Fatal("root must not be ready while the child is open")
		}
	})

	t.Run("completing the child drives compute-up on the parent", func(t *testing.T) {
		updated, err := tasks.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusDone)})
		if err != nil {
			t.Fatalf("patch child status: %v", err)
		}
		if updated.Task.StatusDisplay != "Done" {
			t.Fatalf("child status_display = %q, want Done", updated.Task.StatusDisplay)
		}
		// The returned ancestors already carry the recomputed parent.
		if len(updated.Ancestors) != 1 {
			t.Fatalf("ancestors = %d, want 1 (the parent)", len(updated.Ancestors))
		}
		parentRec := updated.Ancestors[0]
		if parentRec.StatusDisplay != "Done" {
			t.Fatalf("parent status_display = %q, want Done via compute-up", parentRec.StatusDisplay)
		}
		if !parentRec.Ready {
			t.Fatal("parent must show ready_to_complete right before the deliberate completion")
		}
		if parentRec.PointsTotal == nil || *parentRec.PointsTotal != 2 {
			t.Fatalf("Σ points = %v, want 2", *parentRec.PointsTotal)
		}
	})
}

func TestHoldIsOwnStatusWithLabels(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, err := tasks.CreateTask(ctx, testTaskInput("Kitchen reno", "", ""))
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	if _, err := tasks.CreateTask(ctx, testTaskInput("Paint walls", root.Task.ID, "")); err != nil {
		t.Fatalf("create child: %v", err)
	}

	t.Run("a hold is the task's own status — children keep their display and read Blocked", func(t *testing.T) {
		updated, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{StatusID: strPtr("01JT4000000000000000000000")})
		if err != nil {
			t.Fatalf("set hold: %v", err)
		}
		if updated.Task.StatusDisplay != "On hold" {
			t.Fatalf("parent display = %q, want On hold (its own status)", updated.Task.StatusDisplay)
		}
		// The child's true status stays visible (no inherited display — the
		// override mechanism is gone) and the derived label carries the hold.
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, rec := range list {
			if rec.ParentID != nil {
				if rec.StatusDisplay != "Todo" {
					t.Fatalf("child display = %q, want its own status (Todo) preserved", rec.StatusDisplay)
				}
				if !rec.Blocked {
					t.Fatal("child of a held parent must read Blocked")
				}
			}
		}
	})

	t.Run("clearing the hold clears the labels", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{StatusID: strPtr("01JT1000000000000000000000")}); err != nil {
			t.Fatalf("clear hold: %v", err)
		}
		list, _ := tasks.ListTasks(ctx)
		for _, rec := range list {
			if rec.ParentID != nil && rec.Blocked {
				t.Fatal("child still Blocked after the hold cleared")
			}
		}
	})
}

func TestArchiveSubtree(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, _ := tasks.CreateTask(ctx, testTaskInput("Kitchen reno", "", ""))
	_, _ = tasks.CreateTask(ctx, testTaskInput("Paint walls", root.Task.ID, ""))

	if _, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("archive: %v", err)
	}

	t.Run("archive removes the whole subtree from the live tree", func(t *testing.T) {
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		if len(list) != 0 {
			t.Fatalf("want an empty live tree after archive, got %d records", len(list))
		}
	})
}

func TestUpdateValidation(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, _ := tasks.CreateTask(ctx, testTaskInput("Kitchen reno", "", ""))

	t.Run("empty title is refused", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{Title: strPtr("   ")}); err == nil {
			t.Fatal("want a validation error for an empty title")
		}
	})

	t.Run("unknown parent is refused", func(t *testing.T) {
		if _, err := tasks.CreateTask(ctx, testTaskInput("Solo", "01JNOPE000000000000000000", "")); err == nil {
			t.Fatal("want a validation error for an unknown parent")
		}
	})

	t.Run("out-of-range priority is refused", func(t *testing.T) {
		p := 9
		if _, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Sorted", Priority: &p}); err == nil {
			t.Fatal("want a validation error for priority 9")
		}
	})

	t.Run("update of an unknown task is 404-grade", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, "01JNOPE000000000000000001", models.UpdateTaskRequest{Title: strPtr("X")}); !errors.Is(err, models.ErrNotFound) {
			t.Fatalf("want ErrNotFound, got %v", err)
		}
	})
}

// TestUpdatePriorityClear pins the clear_priority contract:
// set lands, absent keeps, clear lands, both is refused, out-of-range set is
// refused.
func TestUpdatePriorityClear(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	created, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Ranked"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	id := created.Task.ID

	t.Run("set lands", func(t *testing.T) {
		resp, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{Priority: intPtr(2)})
		if err != nil {
			t.Fatalf("set priority: %v", err)
		}
		if resp.Task.Priority == nil || *resp.Task.Priority != 2 {
			t.Fatalf("want priority 2, got %v", resp.Task.Priority)
		}
	})

	t.Run("absent priority is unchanged", func(t *testing.T) {
		resp, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{Title: strPtr("Ranked renamed")})
		if err != nil {
			t.Fatalf("rename: %v", err)
		}
		if resp.Task.Priority == nil || *resp.Task.Priority != 2 {
			t.Fatalf("priority must survive an unrelated update, got %v", resp.Task.Priority)
		}
	})

	t.Run("an empty patch is refused and priority survives", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{}); err == nil {
			t.Fatal("want a validation error for an empty patch")
		}
		resp, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{Title: strPtr("Ranked probe")})
		if err != nil {
			t.Fatalf("probe update: %v", err)
		}
		if resp.Task.Priority == nil || *resp.Task.Priority != 2 {
			t.Fatalf("priority must survive an empty-patch refusal, got %v", resp.Task.Priority)
		}
	})

	t.Run("clear lands", func(t *testing.T) {
		resp, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{ClearPriority: boolPtr(true)})
		if err != nil {
			t.Fatalf("clear priority: %v", err)
		}
		if resp.Task.Priority != nil {
			t.Fatalf("want priority cleared, got %v", *resp.Task.Priority)
		}
	})

	t.Run("set after clear lands", func(t *testing.T) {
		resp, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{Priority: intPtr(4)})
		if err != nil {
			t.Fatalf("set after clear: %v", err)
		}
		if resp.Task.Priority == nil || *resp.Task.Priority != 4 {
			t.Fatalf("want priority 4, got %v", resp.Task.Priority)
		}
	})

	t.Run("clear when already unset is a no-op", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{ClearPriority: boolPtr(true)}); err != nil {
			t.Fatalf("first clear: %v", err)
		}
		resp, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{ClearPriority: boolPtr(true)})
		if err != nil {
			t.Fatalf("second clear: %v", err)
		}
		if resp.Task.Priority != nil {
			t.Fatalf("want priority nil after double clear, got %v", resp.Task.Priority)
		}
	})

	t.Run("priority and clear together are refused", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{Priority: intPtr(1), ClearPriority: boolPtr(true)}); err == nil {
			t.Fatal("want a validation error for priority + clear_priority")
		}
	})

	t.Run("out-of-range set is refused on update too", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{Priority: intPtr(9)}); err == nil {
			t.Fatal("want a validation error for priority 9")
		}
	})
}

func intPtr(n int) *int       { return &n }
func strPtr(s string) *string { return &s }

func boolPtr(b bool) *bool { return &b }

// TestCreateAppendsAtBottom pins the position-key seam: create
// uses the same bottom-of-parent path as move, never the count-derived key —
// count keys collide with explicit move positions (the undo-replay path).
func TestCreateAppendsAtBottom(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	if _, err := tasks.CreateTask(ctx, testTaskInput("A", "", "")); err != nil {
		t.Fatalf("create A: %v", err)
	}
	b, err := tasks.CreateTask(ctx, testTaskInput("B", "", ""))
	if err != nil {
		t.Fatalf("create B: %v", err)
	}
	if _, err := tasks.CreateTask(ctx, testTaskInput("C", "", "")); err != nil {
		t.Fatalf("create C: %v", err)
	}

	// Explicit move (undo replay) writes a key past the count-derived range.
	if _, err := tasks.MoveTask(ctx, b.Task.ID, models.MoveRequest{Position: "0000000040"}); err != nil {
		t.Fatalf("move B: %v", err)
	}

	d, err := tasks.CreateTask(ctx, testTaskInput("D", "", ""))
	if err != nil {
		t.Fatalf("create D: %v", err)
	}

	list, err := tasks.ListTasks(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	seen := map[string]string{}
	var order []string
	for _, rec := range list {
		if rec.ParentID != nil {
			continue
		}
		if prev, dup := seen[rec.Position]; dup {
			t.Fatalf("position %q shared by %q and %q — sibling keys must be unique", rec.Position, prev, rec.Title)
		}
		seen[rec.Position] = rec.Title
		order = append(order, rec.Title)
	}
	// A=10, C=30, B=40 (explicit), D=bottom after B.
	want := []string{"A", "C", "B", "D"}
	if len(order) != len(want) {
		t.Fatalf("root order = %v, want %v", order, want)
	}
	for i := range want {
		if order[i] != want[i] {
			t.Fatalf("root order = %v, want %v", order, want)
		}
	}
	if d.Task.Position != "0000000050" {
		t.Fatalf("D position = %q, want 0000000050 (bottom after B@40)", d.Task.Position)
	}
}

func TestInInboxFact(t *testing.T) {
	// The derived Inbox (data model doc §4): untriaged = live root, not
	// display-done, nothing set. Capture stamps nothing — the predicate is
	// the whole mechanic.
	ctx := context.Background()
	tasks := setupTestTasks(t)

	inboxIDs := func(t *testing.T) map[string]bool {
		t.Helper()
		records, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		got := map[string]bool{}
		for _, rec := range records {
			if rec.InInbox {
				got[rec.ID] = true
			}
		}
		return got
	}

	bare, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Bare capture"})
	if err != nil {
		t.Fatalf("create bare: %v", err)
	}
	priorityTwo := 2
	prioritised, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Prioritised", Priority: &priorityTwo})
	if err != nil {
		t.Fatalf("create prioritised: %v", err)
	}

	got := inboxIDs(t)
	if !got[bare.Task.ID] {
		t.Fatal("a bare root should read untriaged")
	}
	if got[prioritised.Task.ID] {
		t.Fatal("setting priority is a triage act — not untriaged")
	}

	// Filing the capture under a parent is itself triage.
	if _, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: bare.Task.ID}); err != nil {
		t.Fatalf("create child: %v", err)
	}
	got = inboxIDs(t)
	if got[bare.Task.ID] {
		t.Fatal("a root with children should not read untriaged")
	}

	// The start half of "nothing set" reads the Work Log now: any interval
	// marks the capture triaged, and the rule re-derives both ways — delete
	// the last interval and the task reads untriaged again.
	logged, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Logged capture"})
	if err != nil {
		t.Fatalf("create logged: %v", err)
	}
	entry, err := tasks.CreateLogEntry(ctx, logged.Task.ID,
		time.Now().UTC().Format(utilities.TimeFormat),
		time.Now().UTC().Add(time.Hour).Format(utilities.TimeFormat))
	if err != nil {
		t.Fatalf("log: %v", err)
	}
	if got = inboxIDs(t); got[logged.Task.ID] {
		t.Fatal("logging time is a triage act — not untriaged")
	}
	if err := tasks.DeleteLogEntry(ctx, logged.Task.ID, entry.ID); err != nil {
		t.Fatalf("delete log: %v", err)
	}
	if got = inboxIDs(t); !got[logged.Task.ID] {
		t.Fatal("with no intervals left the capture reads untriaged again")
	}

	// A future block counts too: planned = logged, so scheduling work is a
	// triage act before any of it happens.
	planned, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Planned capture"})
	if err != nil {
		t.Fatalf("create planned: %v", err)
	}
	if _, err := tasks.CreateLogEntry(ctx, planned.Task.ID,
		time.Now().UTC().Add(2*time.Hour).Format(utilities.TimeFormat),
		time.Now().UTC().Add(3*time.Hour).Format(utilities.TimeFormat)); err != nil {
		t.Fatalf("plan: %v", err)
	}
	if got = inboxIDs(t); got[planned.Task.ID] {
		t.Fatal("a planned block is an interval — the capture is triaged")
	}
}

func TestMoveTaskReorderingAndReparenting(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, _ := tasks.CreateTask(ctx, testTaskInput("Root A", "", ""))
	other, _ := tasks.CreateTask(ctx, testTaskInput("Root B", "", ""))
	child, _ := tasks.CreateTask(ctx, testTaskInput("Child", root.Task.ID, ""))

	t.Run("move to top appends at the bottom of the target", func(t *testing.T) {
		resp, err := tasks.MoveTask(ctx, child.Task.ID, models.MoveRequest{ParentID: nil})
		if err != nil {
			t.Fatalf("move to top: %v", err)
		}
		got, _ := tasks.ListTasks(ctx)
		var order []string
		for _, rec := range got {
			if rec.ParentID == nil {
				order = append(order, rec.Title)
			}
		}
		want := []string{"Root A", "Root B", "Child"}
		if len(order) != 3 || order[0] != want[0] || order[1] != want[1] || order[2] != want[2] {
			t.Fatalf("root order = %v, want %v", order, want)
		}
		if resp.Task.ParentID != nil {
			t.Fatalf("child still has a parent after outdent: %v", *resp.Task.ParentID)
		}
	})

	t.Run("indent nests under the previous sibling", func(t *testing.T) {
		// Indent "Child" into "Root B" (previous sibling of Child as a root).
		resp, err := tasks.MoveTask(ctx, child.Task.ID, models.MoveRequest{ParentID: strPtr(other.Task.ID)})
		if err != nil {
			t.Fatalf("indent: %v", err)
		}
		if resp.Task.ParentID == nil || *resp.Task.ParentID != other.Task.ID {
			t.Fatalf("parent = %v, want Root B", resp.Task.ParentID)
		}
		if resp.Task.Position >= other.Task.Position {
			t.Fatalf("position %q must sort after its parent %q", resp.Task.Position, other.Task.Position)
		}
	})

	t.Run("reordering inside a parent places by explicit position", func(t *testing.T) {
		// Position mode (the live caller is undo replay): an explicit key
		// places the task between Child (10) and B one (20).
		firstChild, _ := tasks.CreateTask(ctx, testTaskInput("B one", other.Task.ID, ""))
		secondChild, _ := tasks.CreateTask(ctx, testTaskInput("B two", other.Task.ID, ""))
		if _, err := tasks.MoveTask(ctx, secondChild.Task.ID, models.MoveRequest{ParentID: strPtr(other.Task.ID), Position: "0000000015"}); err != nil {
			t.Fatalf("reorder by position: %v", err)
		}
		got, _ := tasks.ListTasks(ctx)
		var order []string
		for _, rec := range got {
			if rec.ParentID != nil && *rec.ParentID == other.Task.ID {
				order = append(order, rec.Title)
			}
		}
		// B two placed at 15 — between Child=10 and B one=20.
		want := []string{"Child", "B two", "B one"}
		if len(order) != 3 || order[0] != want[0] || order[1] != want[1] || order[2] != want[2] {
			t.Fatalf("sibling order = %v, want %v", order, want)
		}
		if firstChild.Task.Position != "0000000020" {
			t.Fatalf("B one position = %q, want 0000000020", firstChild.Task.Position)
		}
	})

	t.Run("moving under own subtree is refused", func(t *testing.T) {
		if _, err := tasks.MoveTask(ctx, root.Task.ID, models.MoveRequest{ParentID: strPtr(root.Task.ID)}); err == nil {
			t.Fatal("moving under itself must fail")
		}
	})

	t.Run("moving under own descendant is refused (chain CTE)", func(t *testing.T) {
		// The cycle guard's real case: root → grandchild placement creates a
		// cycle; the chain CTE must catch it.
		mid, _ := tasks.CreateTask(ctx, testTaskInput("Mid", root.Task.ID, ""))
		leaf, _ := tasks.CreateTask(ctx, testTaskInput("Leaf", mid.Task.ID, ""))
		if _, err := tasks.MoveTask(ctx, root.Task.ID, models.MoveRequest{ParentID: strPtr(leaf.Task.ID)}); err == nil {
			t.Fatal("moving under own descendant must fail")
		}
	})

	t.Run("unknown parent is refused", func(t *testing.T) {
		if _, err := tasks.MoveTask(ctx, child.Task.ID, models.MoveRequest{ParentID: strPtr("01JNOPE000000000000000001")}); err == nil {
			t.Fatal("unknown parent must fail")
		}
	})
}

func TestCompleteSweepSemantics(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, _ := tasks.CreateTask(ctx, testTaskInput("Kitchen reno", "", ""))
	child, _ := tasks.CreateTask(ctx, testTaskInput("Paint walls", root.Task.ID, ""))
	grandchild, _ := tasks.CreateTask(ctx, testTaskInput("Tape edges", child.Task.ID, ""))

	t.Run("leaf completes directly", func(t *testing.T) {
		resp, err := tasks.CompleteTask(ctx, grandchild.Task.ID, models.CompleteRequest{})
		if err != nil {
			t.Fatalf("complete leaf: %v", err)
		}
		if resp.Task.StatusName != "Done" {
			t.Fatalf("status_name = %q, want Done", resp.Task.StatusName)
		}
		// Ancestors recomputed: child is now Doing? grandchild done -> child has
		// only that done sub-subtree -> child displays Done.
		for _, rec := range resp.Ancestors {
			if rec.ID == child.Task.ID && rec.StatusDisplay != "Done" {
				t.Fatalf("child status_display = %q, want Done via compute-up", rec.StatusDisplay)
			}
		}
	})

	t.Run("completing a parent with open work hits the sweep-or-cancel conflict", func(t *testing.T) {
		// Reopen grandchild.
		if _, err := tasks.UpdateTask(ctx, grandchild.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusTodo)}); err != nil {
			t.Fatalf("reopen: %v", err)
		}
		_, err := tasks.CompleteTask(ctx, child.Task.ID, models.CompleteRequest{})
		if err == nil {
			t.Fatal("sweep-less completion with open work must refuse")
		}
		if conflict, ok := models.IsConflict(err); !ok || conflict.Code != "open_children" {
			t.Fatalf("want open_children conflict, got %v", err)
		}
	})

	t.Run("sweep completes the whole subtree including the parent", func(t *testing.T) {
		resp, err := tasks.CompleteTask(ctx, child.Task.ID, models.CompleteRequest{Sweep: true})
		if err != nil {
			t.Fatalf("sweep: %v", err)
		}
		if resp.Task.StatusName != "Done" {
			t.Fatalf("parent = %q, want Done", resp.Task.StatusName)
		}
		if len(resp.Swept) != 1 || resp.Swept[0].ID != grandchild.Task.ID {
			t.Fatalf("swept = %v, want grandchild only", resp.Swept)
		}
		// Compute-up: done subtree, root's display = Done and not ready (it is
		// complete via compute-up... the root badge shows ready only when its
		// own children are done: child is done -> ready).
		rootList, _ := tasks.ListTasks(ctx)
		for _, rec := range rootList {
			if rec.ID == root.Task.ID {
				if rec.StatusDisplay != "Done" {
					t.Fatalf("root display = %q, want Done", rec.StatusDisplay)
				}
				if !rec.Ready {
					t.Fatal("root must show ready_to_complete with a fully done subtree")
				}
			}
		}
	})
}

func TestWriteAtomicity(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	t.Run("a refused goal replacement leaves the row untouched", func(t *testing.T) {
		created, err := tasks.CreateTask(ctx, testTaskInput("Keeper", "", ""))
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		// One PATCH: a valid title change plus an unknown goal name. The goal
		// refusal must roll back the whole write — the title stays put.
		goals := []string{"Ghost"}
		if _, err := tasks.UpdateTask(ctx, created.Task.ID, models.UpdateTaskRequest{
			Title: strPtr("Renamed"), Goals: &goals,
		}); err == nil {
			t.Fatal("want a validation error for the unknown goal")
		}
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		found := false
		for _, rec := range list {
			if rec.ID == created.Task.ID {
				found = true
				if rec.Title != "Keeper" {
					t.Fatalf("title = %q after a refused replacement, want Keeper (write must roll back)", rec.Title)
				}
			}
		}
		if !found {
			t.Fatal("task row missing after a refused replacement — the assertion must not pass vacuously")
		}
	})

	t.Run("a refused goal tag on create leaves no task row", func(t *testing.T) {
		if _, err := tasks.CreateTask(ctx, models.CreateTaskRequest{
			Title: "Ghost tag", Goals: []string{"Ghost"},
		}); err == nil {
			t.Fatal("want a validation error for the unknown goal")
		}
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, rec := range list {
			if rec.Title == "Ghost tag" {
				t.Fatal("orphan task row survived a refused goal tag (create must roll back)")
			}
		}
	})
}

func TestPatchBodySemantics(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	t.Run("archive combined with other fields is refused and changes nothing", func(t *testing.T) {
		created, err := tasks.CreateTask(ctx, testTaskInput("Solo", "", ""))
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		_, err = tasks.UpdateTask(ctx, created.Task.ID, models.UpdateTaskRequest{
			Archive: boolPtr(true), Title: strPtr("Renamed"),
		})
		if err == nil {
			t.Fatal("want a validation error for the mixed archive body")
		}
		var bad *models.BadRequestError
		if !errors.As(err, &bad) || bad.Field != "archived" || bad.Code != models.CodeValidation {
			t.Fatalf("want BadRequest validation on field archived, got %v", err)
		}
		// Nothing applied: still live, title intact.
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		found := false
		for _, rec := range list {
			if rec.ID == created.Task.ID {
				found = true
				if rec.Title != "Solo" {
					t.Fatalf("title = %q after a refused mixed body, want Solo", rec.Title)
				}
			}
		}
		if !found {
			t.Fatal("task must stay live after a refused mixed archive body")
		}
	})

	t.Run("an empty patch is refused and writes nothing", func(t *testing.T) {
		// Deterministic clock seam: the
		// fake advances per call, so a stray write produces a DIFFERENT
		// timestamp and fails loudly — a frozen clock would make this pin
		// vacuous, and the old real-clock sleep made it timing-dependent.
		tasks.now = advancingClock()
		t.Cleanup(func() { tasks.now = utilities.NowISO }) // no leak to later subtests
		created, err := tasks.CreateTask(ctx, testTaskInput("Untouched", "", ""))
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if _, err := tasks.UpdateTask(ctx, created.Task.ID, models.UpdateTaskRequest{}); err == nil {
			t.Fatal("want a validation error for an empty patch")
		} else if _, ok := models.IsBadRequest(err); !ok {
			t.Fatalf("want BadRequest for an empty patch, got %v", err)
		}
		// No write happened: updated_at must not have been bumped — the
		// advancing fake proves it without wall-clock arithmetic.
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, rec := range list {
			if rec.ID == created.Task.ID && rec.UpdatedAt != created.Task.UpdatedAt {
				t.Fatalf("updated_at = %q after a refused empty patch, want %q unchanged",
					rec.UpdatedAt, created.Task.UpdatedAt)
			}
		}
	})
}

// advancingClock is the deterministic fake for the repository's unexported
// now seam: every call returns the next millisecond, so "wrote nothing" pins
// compare unequal timestamps instead of racing the wall clock.
func advancingClock() func() string {
	base := time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)
	n := 0
	return func() string {
		n++
		return base.Add(time.Duration(n) * time.Millisecond).Format(utilities.TimeFormat)
	}
}

// TestCompletedAtContract pins the completion-time rules the undo replay
// depends on (architecture §6): the stamp follows the CROSSING into or out
// of done — an unchanged status never moves it, and neither does a move
// between two done statuses — while an explicit completed_at restores the
// snapshot's instant exactly and is refused where the resulting status is
// not done.
func TestCompletedAtContract(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)
	// Deterministic clock: a stamp the rules should NOT write lands in 2030
	// and fails the comparison, instead of racing the wall clock.
	tasks.now = advancingClock()
	t.Cleanup(func() { tasks.now = utilities.NowISO })

	completedOf := func(t *testing.T, id string) string {
		t.Helper()
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, rec := range list {
			if rec.ID == id {
				if rec.CompletedAt == nil {
					return ""
				}
				return *rec.CompletedAt
			}
		}
		t.Fatalf("task %s missing from the live read", id)
		return ""
	}

	// doneTask is a fresh task crossed onto done: returns its id and the
	// instant the crossing stamped.
	doneTask := func(t *testing.T, title string) (string, string) {
		t.Helper()
		created, err := tasks.CreateTask(ctx, testTaskInput(title, "", ""))
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if _, err := tasks.UpdateTask(ctx, created.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusDone)}); err != nil {
			t.Fatalf("cross onto done: %v", err)
		}
		stamped := completedOf(t, created.Task.ID)
		if stamped == "" {
			t.Fatal("crossing into done must stamp completed_at")
		}
		return created.Task.ID, stamped
	}

	wantRefusal := func(t *testing.T, err error, field string) {
		t.Helper()
		var bad *models.BadRequestError
		if !errors.As(err, &bad) || bad.Code != models.CodeValidation || bad.Field != field {
			t.Fatalf("want BadRequest validation on %q, got %v", field, err)
		}
	}

	t.Run("an unchanged done status leaves completed_at alone", func(t *testing.T) {
		id, stamped := doneTask(t, "Replay target")
		// The undo replay's shape: a full-field PATCH carrying the status it
		// already has.
		title := "Replay target, edited"
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{StatusID: strPtr(idStatusDone), Title: &title}); err != nil {
			t.Fatalf("full-field patch: %v", err)
		}
		if got := completedOf(t, id); got != stamped {
			t.Fatalf("completed_at = %q after an unchanged done status, want %q — the stamp follows a crossing, not a write", got, stamped)
		}
	})

	t.Run("moving between two done statuses keeps the instant", func(t *testing.T) {
		id, stamped := doneTask(t, "Done twice")
		second, err := tasks.CreateStatus(ctx, models.CreateStatusRequest{Name: "Accepted", Type: statusTypeDone})
		if err != nil {
			t.Fatalf("second done status: %v", err)
		}
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{StatusID: strPtr(second.ID)}); err != nil {
			t.Fatalf("done to done: %v", err)
		}
		if got := completedOf(t, id); got != stamped {
			t.Fatalf("completed_at = %q after done to done, want %q — no crossing happened", got, stamped)
		}
	})

	t.Run("an explicit completed_at restores the snapshot instant", func(t *testing.T) {
		created, err := tasks.CreateTask(ctx, testTaskInput("Restored time", "", ""))
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		const snapshot = "2026-01-02T03:04:05.000Z"
		if _, err := tasks.UpdateTask(ctx, created.Task.ID, models.UpdateTaskRequest{
			StatusID: strPtr(idStatusDone), CompletedAt: strPtr(snapshot),
		}); err != nil {
			t.Fatalf("replay patch: %v", err)
		}
		if got := completedOf(t, created.Task.ID); got != snapshot {
			t.Fatalf("completed_at = %q, want the snapshot's %q", got, snapshot)
		}
		// And an ordinary edit afterwards must not disturb it — the exact
		// sequence the audit reported as broken.
		title := "Restored time, edited"
		if _, err := tasks.UpdateTask(ctx, created.Task.ID, models.UpdateTaskRequest{Title: &title}); err != nil {
			t.Fatalf("title patch: %v", err)
		}
		if got := completedOf(t, created.Task.ID); got != snapshot {
			t.Fatalf("completed_at = %q after a later edit, want %q", got, snapshot)
		}
	})

	t.Run("an explicit completed_at without a status write rewrites the time", func(t *testing.T) {
		id, _ := doneTask(t, "Time only")
		const restored = "2026-02-03T04:05:06.000Z"
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{CompletedAt: strPtr(restored)}); err != nil {
			t.Fatalf("time-only patch: %v", err)
		}
		if got := completedOf(t, id); got != restored {
			t.Fatalf("completed_at = %q, want %q", got, restored)
		}
	})

	t.Run("an explicit completed_at on a non-done status is refused", func(t *testing.T) {
		id, stamped := doneTask(t, "Contradiction")
		_, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{
			StatusID: strPtr(idStatusTodo), CompletedAt: strPtr("2026-01-02T03:04:05.000Z"),
		})
		wantRefusal(t, err, "completed_at")
		// The refusal writes nothing: the row keeps its status and its time.
		if got := completedOf(t, id); got != stamped {
			t.Fatalf("completed_at = %q after a refused body, want %q unchanged", got, stamped)
		}
	})

	t.Run("an unparsable completed_at is refused", func(t *testing.T) {
		id, _ := doneTask(t, "Garbage time")
		_, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{CompletedAt: strPtr("yesterday")})
		wantRefusal(t, err, "completed_at")
	})

	t.Run("an empty completed_at clears it", func(t *testing.T) {
		id, _ := doneTask(t, "Clear the time")
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{CompletedAt: strPtr("")}); err != nil {
			t.Fatalf("clear patch: %v", err)
		}
		if got := completedOf(t, id); got != "" {
			t.Fatalf("completed_at = %q after an explicit clear, want NULL", got)
		}
	})
}

func TestRestoreSubtree(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, _ := tasks.CreateTask(ctx, testTaskInput("Root", "", ""))
	_, _ = tasks.CreateTask(ctx, testTaskInput("Child", root.Task.ID, ""))

	if _, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("archive: %v", err)
	}
	list, _ := tasks.ListTasks(ctx)
	if len(list) != 0 {
		t.Fatalf("archive expected to hide subtree, got %d", len(list))
	}

	t.Run("restore brings the whole subtree back with ids intact", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(false)}); err != nil {
			t.Fatalf("restore of an archived root refused: %v — the restore path must accept archived tasks", err)
		}
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list after restore: %v", err)
		}
		if len(list) != 2 {
			t.Fatalf("want 2 live tasks after restore, got %d", len(list))
		}
		for _, rec := range list {
			if rec.ID == root.Task.ID && rec.Title != "Root" {
				t.Fatalf("restored record mismatch: %v", rec)
			}
		}
	})

	// A restored task whose parent is still archived would be a live row
	// the client tree-builder cannot place (not root — it has a parent_id;
	// not placed — the parent is absent from the live read). Restore is the
	// caller's explicit act on one subtree; reviving its ancestors is not
	// part of that act, so the refusal keeps the invariant at the seam.
	t.Run("restoring under an archived parent is refused", func(t *testing.T) {
		child, _ := tasks.CreateTask(ctx, testTaskInput("Second child", root.Task.ID, ""))
		if _, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
			t.Fatalf("archive root: %v", err)
		}

		_, err := tasks.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(false)})
		if err == nil {
			t.Fatal("direct restore of a child under an archived parent succeeded — the live record would be an unplaceable orphan")
		}
		var bad *models.BadRequestError
		if !errors.As(err, &bad) {
			t.Fatalf("restore refusal = %v, want a BadRequest", err)
		}

		// The archive stays intact: nothing came back live.
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		if len(list) != 0 {
			t.Fatalf("refused restore left %d live tasks, want 0", len(list))
		}

		// The root's own restore still works — it carries its subtree.
		if _, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(false)}); err != nil {
			t.Fatalf("root restore after refusal: %v", err)
		}
	})
}

// TestDateInvariant pins the date-keyed fields: YYYY-MM-DD or refusal at
// create AND update, and the clear
// convention — "" nulls the column, so the ladder never reads "" as overdue
// ("" sorts before every date lexicographically; an empty stored due_date
// used to flag the task overdue).
func TestDateInvariant(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	t.Run("create refuses a malformed due_date", func(t *testing.T) {
		_, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Bad due", DueDate: "garbage"})
		assertDateBadRequest(t, err, "due_date")
	})

	t.Run("update refuses a malformed due_date and changes nothing", func(t *testing.T) {
		created, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Keeper", DueDate: "2026-10-10"})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		_, err = tasks.UpdateTask(ctx, created.Task.ID, models.UpdateTaskRequest{DueDate: strPtr("05-10-2026")})
		assertDateBadRequest(t, err, "due_date")

		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, rec := range list {
			if rec.ID == created.Task.ID {
				if rec.DueDate == nil || *rec.DueDate != "2026-10-10" {
					t.Fatalf("due_date = %v after a refused patch, want 2026-10-10 unchanged", rec.DueDate)
				}
			}
		}
	})

	t.Run("valid dates land", func(t *testing.T) {
		created, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Dated", DueDate: "2026-10-12"})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if created.Task.DueDate == nil || *created.Task.DueDate != "2026-10-12" {
			t.Fatalf("due_date = %v, want 2026-10-12", created.Task.DueDate)
		}
	})

	t.Run("clearing via empty string nulls the column and drops overdue ordering", func(t *testing.T) {
		willClear, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Will clear", DueDate: "2026-10-04"})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		staysOverdue, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Stays overdue", DueDate: "2026-10-02"})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		ladderOrder := func() []string {
			t.Helper()
			ready, err := tasks.NextUp(ctx)
			if err != nil {
				t.Fatalf("next-up: %v", err)
			}
			ids := make([]string, 0, len(ready))
			for _, rec := range ready {
				ids = append(ids, rec.ID)
			}
			return ids
		}
		posOf := func(ids []string, id string) int {
			t.Helper()
			for i, v := range ids {
				if v == id {
					return i
				}
			}
			t.Fatalf("%s missing from the ladder", id)
			return -1
		}

		// Both overdue: the earlier due leads.
		order := ladderOrder()
		if posOf(order, staysOverdue.Task.ID) > posOf(order, willClear.Task.ID) {
			t.Fatal("due-02 must lead due-04 while both are overdue")
		}

		if _, err := tasks.UpdateTask(ctx, willClear.Task.ID, models.UpdateTaskRequest{DueDate: strPtr("")}); err != nil {
			t.Fatalf("clear due: %v", err)
		}
		list, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, rec := range list {
			if rec.ID == willClear.Task.ID && rec.DueDate != nil {
				t.Fatalf("cleared due_date = %q, want NULL (nil on the record)", *rec.DueDate)
			}
		}

		// The cleared task dropped out of the overdue group — the real
		// overdue task leads it. (Before the fix the stored "" read as
		// overdue and LEAD every date, because "" sorts first lexicographically.)
		order = ladderOrder()
		if posOf(order, willClear.Task.ID) < posOf(order, staysOverdue.Task.ID) {
			t.Fatal("a cleared due date must not order as overdue — the real overdue task leads it")
		}
	})
}

func assertDateBadRequest(t *testing.T, err error, field string) {
	t.Helper()
	if err == nil {
		t.Fatalf("want a validation error on %s", field)
	}
	bad, ok := models.IsBadRequest(err)
	if !ok || bad.Field != field {
		t.Fatalf("want BadRequest on field %s, got %v", field, err)
	}
}
