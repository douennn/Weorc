package repository

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/utilities"
)

// onHoldStatusID is a seeded BLOCKING status (tasks carry it as their own
// status; descendants read the derived Blocked/Blockers labels).
const onHoldStatusID = "01JT4000000000000000000000"

// The computed-facts seam: statuses carry `type` plus the blocking flag (names become
// cosmetic), and every record carries the derived facts with the rules computing server-side.

func TestStatusRenameKeepsRules(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	// Rename every seeded own-able status — names are cosmetic under types.
	for _, rename := range [][2]string{
		{idStatusTodo, "Backlog"},
		{idStatusDoing, "Started"},
		{idStatusDone, "Finished"},
	} {
		if _, err := tasks.db.Exec("UPDATE statuses SET name = ? WHERE id = ?", rename[1], rename[0]); err != nil {
			t.Fatalf("rename status: %v", err)
		}
	}

	t.Run("default create lands on the backlog role, not the name", func(t *testing.T) {
		created, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "No status given"})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if created.Task.StatusID != idStatusBacklog {
			t.Fatalf("default status = %q, want the backlog-role row (%q)", created.Task.StatusID, idStatusBacklog)
		}
	})

	t.Run("the ladder follows the type, not the renamed name", func(t *testing.T) {
		// Everything open: the seed Doing row appears — the cosmetic rename changes nothing,
		// because inclusion reads type, never the name.
		if _, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Started work", StatusID: idStatusDoing}); err != nil {
			t.Fatalf("create doing task: %v", err)
		}
		ready, err := tasks.NextUp(ctx)
		if err != nil {
			t.Fatalf("next-up: %v", err)
		}
		found := false
		for _, rec := range ready {
			if rec.StatusID == idStatusDoing {
				found = true
			}
		}
		if !found {
			t.Fatal("doing-TYPE task missing from the ladder after rename — inclusion must read type, not name")
		}
	})

	t.Run("an active parent shows its own status — no doing-name roll-up", func(t *testing.T) {
		root, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Active root"})
		if err != nil {
			t.Fatalf("create root: %v", err)
		}
		if _, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Open child", ParentID: root.Task.ID}); err != nil {
			t.Fatalf("create child: %v", err)
		}
		got, err := tasks.ListTasks(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, rec := range got {
			if rec.ID == root.Task.ID {
				// The rule: hold → own, all-resolved → done status,
				// else own — there is no doing name left to resolve.
				if rec.StatusDisplay != "Backlog" {
					t.Fatalf("parent display = %q, want its own status (Backlog)", rec.StatusDisplay)
				}
				if rec.StatusDisplay == "Started" {
					t.Fatal("the renamed doing row must never appear on an active parent")
				}
			}
		}
	})
}

// recordByID reads one record out of the live list — the shared lookup
// every fact-reading test builds its projection on.
func recordByID(t *testing.T, ctx context.Context, tasks *Repository, id string) models.TaskRecord {
	t.Helper()
	got, err := tasks.ListTasks(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	for _, rec := range got {
		if rec.ID == id {
			return rec
		}
	}
	t.Fatalf("record %s missing", id)
	return models.TaskRecord{}
}

// displayFact returns the display status and is_display_done fact for one
// task — shared by the display-done tests.
func displayFact(t *testing.T, ctx context.Context, tasks *Repository, id string) (string, bool) {
	t.Helper()
	rec := recordByID(t, ctx, tasks, id)
	return rec.StatusDisplay, rec.IsDisplayDone
}

func TestDisplayDoneFact(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, err := tasks.CreateTask(ctx, testTaskInput("Reno", "", ""))
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	child, err := tasks.CreateTask(ctx, testTaskInput("Paint", root.Task.ID, ""))
	if err != nil {
		t.Fatalf("create child: %v", err)
	}
	if _, err := tasks.CompleteTask(ctx, child.Task.ID, models.CompleteRequest{}); err != nil {
		t.Fatalf("complete child: %v", err)
	}

	t.Run("a completed leaf is display-done", func(t *testing.T) {
		display, done := displayFact(t, ctx, tasks, child.Task.ID)
		if !done || display != "Done" {
			t.Fatalf("leaf = %q/%v, want display-done", display, done)
		}
	})

}

func TestDisplayDoneComputeUp(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, err := tasks.CreateTask(ctx, testTaskInput("Reno", "", ""))
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	child, err := tasks.CreateTask(ctx, testTaskInput("Paint", root.Task.ID, ""))
	if err != nil {
		t.Fatalf("create child: %v", err)
	}

	t.Run("an all-done subtree marks the parent display-done via compute-up", func(t *testing.T) {
		if _, err := tasks.CompleteTask(ctx, child.Task.ID, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete child: %v", err)
		}
		display, done := displayFact(t, ctx, tasks, root.Task.ID)
		if !done || display != "Done" {
			t.Fatalf("parent = %q/%v, want compute-up Done", display, done)
		}
	})

	t.Run("an own-done parent with open work shows its own status and stays display-active — the fact follows display", func(t *testing.T) {
		// Reopen the child, then PATCH the parent's own status to Done.
		if _, err := tasks.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusTodo)}); err != nil {
			t.Fatalf("reopen child: %v", err)
		}
		if _, err := tasks.UpdateTask(ctx, root.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusDone)}); err != nil {
			t.Fatalf("patch parent to done: %v", err)
		}
		display, done := displayFact(t, ctx, tasks, root.Task.ID)
		// Rule: all-resolved shows the done status's name; an active subtree falls to the
		// parent's OWN status, and the fact stays false (the subtree decides display-done).
		if display != "Done" || done {
			t.Fatalf("parent = %q/%v, want own status name Done / not display-done (fact follows the subtree, not own status)", display, done)
		}
	})
}

func TestCompletedAtFact(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, err := tasks.CreateTask(ctx, testTaskInput("Reno", "", ""))
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	child, err := tasks.CreateTask(ctx, testTaskInput("Paint", root.Task.ID, ""))
	if err != nil {
		t.Fatalf("create child: %v", err)
	}

	completedAtOf := func(id string) string {
		t.Helper()
		completedAt := recordByID(t, ctx, tasks, id).CompletedAt
		if completedAt == nil {
			return ""
		}
		return *completedAt
	}

	t.Run("complete stamps the task", func(t *testing.T) {
		if _, err := tasks.CompleteTask(ctx, child.Task.ID, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete: %v", err)
		}
		if completedAtOf(child.Task.ID) == "" {
			t.Fatal("complete must stamp completed_at")
		}
	})

	t.Run("sweep stamps the swept records too", func(t *testing.T) {
		grand, err := tasks.CreateTask(ctx, testTaskInput("Tape", child.Task.ID, ""))
		if err != nil {
			t.Fatalf("create grandchild: %v", err)
		}
		// Reopen child so the sweep has open work to complete.
		if _, err := tasks.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusTodo)}); err != nil {
			t.Fatalf("reopen: %v", err)
		}
		resp, err := tasks.CompleteTask(ctx, child.Task.ID, models.CompleteRequest{Sweep: true})
		if err != nil {
			t.Fatalf("sweep: %v", err)
		}
		for _, rec := range resp.Swept {
			if rec.CompletedAt == nil || *rec.CompletedAt == "" {
				t.Fatalf("swept record %s lacks completed_at", rec.ID)
			}
		}
		if completedAtOf(grand.Task.ID) == "" {
			t.Fatal("swept grandchild must carry completed_at from the list shape")
		}
	})

	t.Run("PATCH to a non-done status clears the fact; PATCH to done stamps it", func(t *testing.T) {
		if _, err := tasks.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusTodo)}); err != nil {
			t.Fatalf("reopen: %v", err)
		}
		if completedAtOf(child.Task.ID) != "" {
			t.Fatal("reopening must clear completed_at")
		}
		if _, err := tasks.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusDone)}); err != nil {
			t.Fatalf("done via patch: %v", err)
		}
		if completedAtOf(child.Task.ID) == "" {
			t.Fatal("PATCH to the done status must stamp completed_at")
		}
	})
}

// Pins the two additive facts: the own-status role and own done — the ladder and any reader
// consume them off the record instead of re-querying the statuses map.
func TestStatusFactsOnTheRecord(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	created, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Fact carrier", StatusID: idStatusDoing})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	id := created.Task.ID

	factOf := func(t *testing.T) models.TaskRecord {
		t.Helper()
		return recordByID(t, ctx, tasks, id)
	}

	t.Run("the own-status type rides the record", func(t *testing.T) {
		if got := factOf(t).StatusType; got != "open" {
			t.Fatalf("status_type = %q, want open (types, never names)", got)
		}
	})

	t.Run("own done is a fact beside display done", func(t *testing.T) {
		if factOf(t).IsOwnDone {
			t.Fatal("a doing task must not carry is_own_done")
		}
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{StatusID: strPtr(idStatusDone)}); err != nil {
			t.Fatalf("patch to done: %v", err)
		}
		rec := factOf(t)
		if !rec.IsOwnDone {
			t.Fatal("a done task must carry is_own_done")
		}
		if rec.StatusType != "done" {
			t.Fatalf("status_type = %q, want done", rec.StatusType)
		}
	})

	t.Run("own-done under active work: own fact true, display fact false", func(t *testing.T) {
		// The divergence the fact pair exists for: the parent's own status is
		// done while compute-up keeps the display active.
		if _, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Active child", ParentID: id}); err != nil {
			t.Fatalf("create child: %v", err)
		}
		rec := factOf(t)
		if !rec.IsOwnDone {
			t.Fatal("own status is done — is_own_done must be true")
		}
		if rec.IsDisplayDone {
			t.Fatal("compute-up keeps an own-done parent with open work display-active")
		}
	})
}

// holdTree is the three-deep chain both hold-fact tests start from — root, middle parent,
// open leaf — so each test drives its own statuses from a known state.
func holdTree(t *testing.T, ctx context.Context, tasks *Repository) (root, mid, leaf models.MutationResponse) {
	t.Helper()
	var err error
	root, err = tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "House"})
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	mid, err = tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Renovation", ParentID: root.Task.ID})
	if err != nil {
		t.Fatalf("create mid: %v", err)
	}
	leaf, err = tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Paint walls", ParentID: mid.Task.ID})
	if err != nil {
		t.Fatalf("create leaf: %v", err)
	}
	return root, mid, leaf
}

// The On-hold labels: Blocked = a blocking-type ancestor, Blockers = a held descendant —
// derived on read at any depth, display-only; the labels never touch status or completion.
func TestBlockedBlockersFacts(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, mid, leaf := holdTree(t, ctx, tasks)
	sibling, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Buy milk", StatusID: idStatusTodo})
	if err != nil {
		t.Fatalf("create sibling: %v", err)
	}

	factOf := func(t *testing.T, id string) models.TaskRecord {
		t.Helper()
		return recordByID(t, ctx, tasks, id)
	}
	setStatus := func(t *testing.T, id, statusID string) {
		t.Helper()
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{StatusID: strPtr(statusID)}); err != nil {
			t.Fatalf("set status: %v", err)
		}
	}

	t.Run("a held leaf tags every ancestor Blockers — nothing else changes", func(t *testing.T) {
		setStatus(t, leaf.Task.ID, onHoldStatusID)

		// The own-hold fact rides the record (the ladder reads it); the type
		// is open — On hold is open + blocking, not a lifecycle value.
		if got := factOf(t, leaf.Task.ID); !got.Held || got.StatusType != "open" {
			t.Fatalf("held task facts: held=%v type=%q, want held=true type=open", got.Held, got.StatusType)
		}
		for _, id := range []string{mid.Task.ID, root.Task.ID} {
			if !factOf(t, id).Blockers {
				t.Fatalf("ancestor %s must carry Blockers under a held descendant", id)
			}
		}
		// The held task is not itself Blocked (no blocking ancestor), carries
		// no Blockers (no held descendant), and the unrelated root is clean.
		if factOf(t, leaf.Task.ID).Blocked || factOf(t, leaf.Task.ID).Blockers {
			t.Fatal("the held leaf must carry neither Blocked nor Blockers")
		}
		if factOf(t, sibling.Task.ID).Blocked || factOf(t, sibling.Task.ID).Blockers {
			t.Fatal("an unrelated task must carry neither label")
		}
	})

	t.Run("a held ancestor marks descendants Blocked at any depth", func(t *testing.T) {
		setStatus(t, leaf.Task.ID, idStatusTodo) // release the leaf
		setStatus(t, mid.Task.ID, onHoldStatusID)

		if !factOf(t, leaf.Task.ID).Blocked {
			t.Fatal("a grandchild must read Blocked under a held parent (any depth)")
		}
		if factOf(t, mid.Task.ID).Blocked {
			t.Fatal("the held task itself is held, not Blocked")
		}
		if !factOf(t, root.Task.ID).Blockers || factOf(t, root.Task.ID).Blocked {
			t.Fatal("root carries Blockers (held descendant) but is not Blocked")
		}
	})

	t.Run("blocked work stays out of the ladder; open work is unaffected", func(t *testing.T) {
		ready, err := tasks.NextUp(ctx)
		if err != nil {
			t.Fatalf("next-up: %v", err)
		}
		inLadder := map[string]bool{}
		for _, rec := range ready {
			inLadder[rec.ID] = true
		}
		if inLadder[leaf.Task.ID] {
			t.Fatal("blocked descendant must stay out of the ladder")
		}
		if !inLadder[sibling.Task.ID] {
			t.Fatal("open sibling must stay in the ladder")
		}
	})

	t.Run("clearing the hold releases every label", func(t *testing.T) {
		setStatus(t, mid.Task.ID, idStatusTodo)
		if factOf(t, leaf.Task.ID).Blocked {
			t.Fatal("Blocked must clear with the ancestor's hold")
		}
		if factOf(t, root.Task.ID).Blockers {
			t.Fatal("Blockers must clear when no held descendant remains")
		}
	})
}

// The ready gate reads the same blocking facts the labels do: a parent whose subtree is all
// terminal reads ready only while nothing holds it.
func TestReadyFactSkipsHolds(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, mid, leaf := holdTree(t, ctx, tasks)

	setStatus := func(t *testing.T, id, statusID string) {
		t.Helper()
		if _, err := tasks.UpdateTask(ctx, id, models.UpdateTaskRequest{StatusID: strPtr(statusID)}); err != nil {
			t.Fatalf("set status: %v", err)
		}
	}
	readyOf := func(t *testing.T, id string) bool {
		t.Helper()
		return recordByID(t, ctx, tasks, id).Ready
	}

	// The leaf is done — mid's subtree is terminal, so mid reads ready until something holds it.
	setStatus(t, leaf.Task.ID, idStatusDone)

	t.Run("control: a terminal subtree reads ready", func(t *testing.T) {
		if !readyOf(t, mid.Task.ID) {
			t.Fatal("mid must read ready with a fully done subtree")
		}
	})

	t.Run("a held parent never reads ready", func(t *testing.T) {
		setStatus(t, mid.Task.ID, onHoldStatusID)
		if readyOf(t, mid.Task.ID) {
			t.Fatal("a held parent must not read ready")
		}
		setStatus(t, mid.Task.ID, idStatusTodo)
	})

	t.Run("a parent under a hold never reads ready", func(t *testing.T) {
		if !readyOf(t, mid.Task.ID) {
			t.Fatal("control: mid must read ready before the ancestor is held")
		}
		setStatus(t, root.Task.ID, onHoldStatusID)
		if readyOf(t, mid.Task.ID) {
			t.Fatal("a parent under a blocking ancestor must not read ready")
		}
		setStatus(t, root.Task.ID, idStatusTodo)
	})

	t.Run("a parent holding a blocking descendant never reads ready", func(t *testing.T) {
		if !readyOf(t, mid.Task.ID) {
			t.Fatal("control: mid must read ready before the descendant blocks")
		}
		// The API refuses a blocking status outside open/backlog, so this state cannot be
		// written through it — the gate holds even so.
		if _, err := tasks.db.Exec("UPDATE statuses SET blocking = 1 WHERE id = ?", idStatusDone); err != nil {
			t.Fatalf("poke blocking status: %v", err)
		}
		if readyOf(t, mid.Task.ID) {
			t.Fatal("a parent holding a blocking descendant must not read ready")
		}
		// Put the status back — the poke would otherwise leak into every later case.
		if _, err := tasks.db.Exec("UPDATE statuses SET blocking = 0 WHERE id = ?", idStatusDone); err != nil {
			t.Fatalf("restore status: %v", err)
		}
	})
	t.Run("a finished row stops reading ready", func(t *testing.T) {
		if !readyOf(t, mid.Task.ID) {
			t.Fatal("control: mid must read ready before it completes")
		}
		setStatus(t, mid.Task.ID, idStatusDone)
		if readyOf(t, mid.Task.ID) {
			t.Fatal("a done parent is already completed — it must not read ready")
		}
	})

	t.Run("a cancelled row never reads ready either", func(t *testing.T) {
		cancelled, err := tasks.CreateStatus(ctx, models.CreateStatusRequest{Name: "Abandoned", Type: "cancelled"})
		if err != nil {
			t.Fatalf("create cancelled status: %v", err)
		}
		setStatus(t, mid.Task.ID, cancelled.ID)
		if readyOf(t, mid.Task.ID) {
			t.Fatal("a cancelled parent is terminal — it must not read ready")
		}
	})
}

// Progress-by-count and the descendant date span: computed on read over descendants (root
// excluded, leaves emit NULL), display-only — the ladder and filters read own dates and status.
func TestProgressAndSpanFacts(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	record := func(t *testing.T, id string) models.TaskRecord {
		t.Helper()
		return recordByID(t, ctx, tasks, id)
	}

	// Creations run through the clock seam so logged work can predate the rows created after
	// it (an entry never predates its own task); time.Local is pinned off-UTC so the viewer's-day roll shows.
	previousLocal := time.Local
	time.Local = time.FixedZone("span-test", -7*60*60)
	t.Cleanup(func() { time.Local = previousLocal })

	createAt := func(t *testing.T, req models.CreateTaskRequest, age time.Duration) string {
		t.Helper()
		orig := tasks.now
		tasks.now = func() string { return time.Now().UTC().Add(-age).Format(utilities.TimeFormat) }
		defer func() { tasks.now = orig }()
		created, err := tasks.CreateTask(ctx, req)
		if err != nil {
			t.Fatalf("create %s: %v", req.Title, err)
		}
		return created.Task.ID
	}
	logInterval := func(t *testing.T, taskID string, start, end time.Time) {
		t.Helper()
		if _, err := tasks.CreateLogEntry(ctx, taskID,
			start.Format(utilities.TimeFormat), end.Format(utilities.TimeFormat)); err != nil {
			t.Fatalf("log on %s: %v", taskID, err)
		}
	}
	// 02:30 UTC falls on the PREVIOUS day at UTC-7, so the expected span
	// day can only match if the read rolled the instant to local time.
	dayAt := func(daysAgo int) time.Time {
		base := time.Now().UTC().Add(-time.Duration(daysAgo) * 24 * time.Hour)
		return time.Date(base.Year(), base.Month(), base.Day(), 2, 30, 0, 0, time.UTC)
	}

	rootID := createAt(t, models.CreateTaskRequest{
		Title: "Reno", DueDate: "2026-10-20",
	}, 6*24*time.Hour)
	a := createAt(t, models.CreateTaskRequest{
		Title: "Paint", ParentID: rootID, DueDate: "2026-10-12",
	}, 5*24*time.Hour)
	createAt(t, models.CreateTaskRequest{
		Title: "Tile", ParentID: rootID, DueDate: "2026-10-18",
	}, 5*24*time.Hour)

	t.Run("a leaf carries no progress or span", func(t *testing.T) {
		rec := record(t, a)
		if rec.DoneCount != nil || rec.TotalCount != nil || rec.SpanStart != nil || rec.SpanEnd != nil {
			t.Fatalf("leaf facts = %v/%v/%v/%v, want all nil", rec.DoneCount, rec.TotalCount, rec.SpanStart, rec.SpanEnd)
		}
	})

	t.Run("progress counts done descendants, 0 of N before any completion", func(t *testing.T) {
		rec := record(t, rootID)
		if rec.TotalCount == nil || *rec.TotalCount != 2 {
			t.Fatalf("total_count = %v, want 2", rec.TotalCount)
		}
		if rec.DoneCount == nil || *rec.DoneCount != 0 {
			t.Fatalf("done_count = %v, want 0", rec.DoneCount)
		}
	})

	t.Run("the span's start half is the first logged interval over descendants, rolled local", func(t *testing.T) {
		rec := record(t, rootID)
		if rec.SpanStart != nil {
			t.Fatalf("span_start = %v, want nil with nothing logged", rec.SpanStart)
		}
		if rec.SpanEnd == nil || *rec.SpanEnd != "2026-10-18" {
			t.Fatalf("span_end = %v, want 2026-10-18 (latest child, not the root's 10-20)", rec.SpanEnd)
		}

		rootLog := dayAt(5)
		logInterval(t, rootID, rootLog, rootLog.Add(time.Hour))
		rec = record(t, rootID)
		if rec.SpanStart != nil {
			t.Fatalf("span_start = %v, want nil — the root's own log stays out of its own span", rec.SpanStart)
		}

		childLog := dayAt(4)
		logInterval(t, a, childLog, childLog.Add(time.Hour))
		want := childLog.Add(-7 * time.Hour).UTC().Format("2006-01-02")
		if want == rootLog.Add(-7*time.Hour).UTC().Format("2006-01-02") {
			t.Fatal("fixture: the two logs share a local day, so the exclusion cannot show")
		}
		rec = record(t, rootID)
		if rec.SpanStart == nil || *rec.SpanStart != want {
			t.Fatalf("span_start = %v, want %s (the child's first log, rolled to local)", rec.SpanStart, want)
		}
		if rec.SpanEnd == nil || *rec.SpanEnd != "2026-10-18" {
			t.Fatalf("span_end = %v, want 2026-10-18", rec.SpanEnd)
		}
		// Leaves never roll up: the logged leaf itself still has no span.
		if leaf := record(t, a); leaf.SpanStart != nil {
			t.Fatalf("leaf span_start = %v, want nil", leaf.SpanStart)
		}
	})

	t.Run("completing one child moves progress to 1 of 2", func(t *testing.T) {
		if _, err := tasks.CompleteTask(ctx, a, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete: %v", err)
		}
		rec := record(t, rootID)
		if rec.DoneCount == nil || *rec.DoneCount != 1 {
			t.Fatalf("done_count = %v, want 1", rec.DoneCount)
		}
		if rec.TotalCount == nil || *rec.TotalCount != 2 {
			t.Fatalf("total_count = %v, want 2", rec.TotalCount)
		}
	})

	t.Run("undated descendants leave the span side empty without nil-ing progress", func(t *testing.T) {
		if _, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Undated", ParentID: rootID}); err != nil {
			t.Fatalf("create c: %v", err)
		}
		rec := record(t, rootID)
		if rec.TotalCount == nil || *rec.TotalCount != 3 {
			t.Fatalf("total_count = %v, want 3 after the undated child", rec.TotalCount)
		}
		if rec.SpanEnd == nil || *rec.SpanEnd != "2026-10-18" {
			t.Fatalf("span_end = %v, want 2026-10-18 (MIN/MAX skips NULL dates)", rec.SpanEnd)
		}
	})
}

// Pins the completion contract: a completion lands on the status the user PICKED, stamps
// only when the task actually CROSSES into done, and the sweep never re-does a finished child.
func TestCompleteTaskIsIdempotentAndStatusDirected(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)
	// Deterministic clock: a stamp the rules should not write lands in 2030
	// and fails the comparison, instead of racing the wall clock.
	tasks.now = advancingClock()
	t.Cleanup(func() { tasks.now = utilities.NowISO })

	// A second done status — the column the user picks when there is more
	// than one way to be finished.
	accepted, err := tasks.CreateStatus(ctx, models.CreateStatusRequest{Name: "Accepted", Type: statusTypeDone})
	if err != nil {
		t.Fatalf("second done status: %v", err)
	}
	completedOf := func(t *testing.T, id string) string {
		t.Helper()
		got := recordByID(t, ctx, tasks, id).CompletedAt
		if got == nil {
			return ""
		}
		return *got
	}
	fresh := func(t *testing.T, title, parentID string) string {
		t.Helper()
		created, err := tasks.CreateTask(ctx, testTaskInput(title, parentID, ""))
		if err != nil {
			t.Fatalf("create %s: %v", title, err)
		}
		return created.Task.ID
	}

	t.Run("a completion lands on the picked status", func(t *testing.T) {
		id := fresh(t, "Picked", "")
		if _, err := tasks.CompleteTask(ctx, id, models.CompleteRequest{StatusID: accepted.ID}); err != nil {
			t.Fatalf("complete: %v", err)
		}
		rec := recordByID(t, ctx, tasks, id)
		if rec.StatusID != accepted.ID {
			t.Fatalf("status = %q, want the picked %q", rec.StatusID, accepted.ID)
		}
		if completedOf(t, id) == "" {
			t.Fatal("crossing into done must stamp completed_at")
		}
	})

	t.Run("an already-done task keeps its instant and still moves to the picked status", func(t *testing.T) {
		id := fresh(t, "Twice", "")
		if _, err := tasks.CompleteTask(ctx, id, models.CompleteRequest{}); err != nil {
			t.Fatalf("first complete: %v", err)
		}
		stamped := completedOf(t, id)
		if stamped == "" {
			t.Fatal("the first completion must stamp")
		}
		if _, err := tasks.CompleteTask(ctx, id, models.CompleteRequest{StatusID: accepted.ID}); err != nil {
			t.Fatalf("second complete: %v", err)
		}
		rec := recordByID(t, ctx, tasks, id)
		if rec.StatusID != accepted.ID {
			t.Fatalf("status = %q after the second completion, want the picked %q", rec.StatusID, accepted.ID)
		}
		if got := completedOf(t, id); got != stamped {
			t.Fatalf("completed_at = %q after a completion that crossed nothing, want %q", got, stamped)
		}
	})

	t.Run("completing onto a non-done status is refused", func(t *testing.T) {
		id := fresh(t, "Open target", "")
		before := recordByID(t, ctx, tasks, id)
		_, err := tasks.CompleteTask(ctx, id, models.CompleteRequest{StatusID: idStatusTodo})
		var bad *models.BadRequestError
		if !errors.As(err, &bad) || bad.Field != "status_id" {
			t.Fatalf("want BadRequest on status_id, got %v", err)
		}
		// The advancing clock makes any write visible: a refused completion
		// must leave updated_at exactly where it was.
		if after := recordByID(t, ctx, tasks, id); after.UpdatedAt != before.UpdatedAt {
			t.Fatalf("updated_at = %q after a refused completion, want %q untouched", after.UpdatedAt, before.UpdatedAt)
		}
	})

	t.Run("the sweep leaves a finished child's status and instant alone", func(t *testing.T) {
		parent := fresh(t, "Parent", "")
		openChild := fresh(t, "Open child", parent)
		doneChild := fresh(t, "Done child", parent)
		if _, err := tasks.CompleteTask(ctx, doneChild, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete the child: %v", err)
		}
		childStamp := completedOf(t, doneChild)
		if childStamp == "" {
			t.Fatal("the child's own completion must stamp")
		}
		if _, err := tasks.CompleteTask(ctx, parent, models.CompleteRequest{Sweep: true}); err != nil {
			t.Fatalf("sweep: %v", err)
		}
		// The finished child keeps both its status and its instant.
		rec := recordByID(t, ctx, tasks, doneChild)
		if rec.StatusID != idStatusDone || completedOf(t, doneChild) != childStamp {
			t.Fatalf("finished child: status %q completed_at %q, want its own %q untouched", rec.StatusID, completedOf(t, doneChild), childStamp)
		}
		// The open child crossed: stamped onto the target.
		if rec2 := recordByID(t, ctx, tasks, openChild); rec2.StatusID != idStatusDone || completedOf(t, openChild) == "" {
			t.Fatalf("open child: status %q completed_at %q, want a stamped crossing", rec2.StatusID, completedOf(t, openChild))
		}
	})
}
