package repository

import (
	"context"
	"testing"

	"github.com/douennn/weorc/internal/models"
)

// The mutation-response seam: every write
// returns the uniform envelope {task, ancestors, swept} — the task plus the
// recomputed records of every neighborhood the write touched, with `swept`
// always present (never nil). The archive marker is a case of the envelope:
// id/title/archived/updated_at, display values absent.

// idsOf maps records to their id set (order-agnostic assertions).
func idsOf(records []models.TaskRecord) map[string]bool {
	out := make(map[string]bool, len(records))
	for _, rec := range records {
		out[rec.ID] = true
	}
	return out
}

func TestMutationResponseAffectedSets(t *testing.T) {
	ctx := context.Background()

	// threeLevel builds root → child → grandchild on a fresh database.
	threeLevel := func(t *testing.T) (*Repository, string, string, string) {
		t.Helper()
		tasks := setupTestTasks(t)
		root, err := tasks.CreateTask(ctx, testTaskInput("Root", "", ""))
		if err != nil {
			t.Fatalf("create root: %v", err)
		}
		child, err := tasks.CreateTask(ctx, testTaskInput("Child", root.Task.ID, ""))
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		grand, err := tasks.CreateTask(ctx, testTaskInput("Grandchild", child.Task.ID, ""))
		if err != nil {
			t.Fatalf("create grandchild: %v", err)
		}
		return tasks, root.Task.ID, child.Task.ID, grand.Task.ID
	}

	t.Run("create returns the task plus its new ancestor chain", func(t *testing.T) {
		tasks := setupTestTasks(t)

		root, err := tasks.CreateTask(ctx, testTaskInput("Root", "", ""))
		if err != nil {
			t.Fatalf("create root: %v", err)
		}
		if root.Task.ID == "" || len(root.Ancestors) != 0 {
			t.Fatalf("root envelope = task %q ancestors %v, want task + none", root.Task.ID, root.Ancestors)
		}
		if root.Swept == nil {
			t.Fatal("swept must be present (empty), never nil, on every envelope")
		}

		child, err := tasks.CreateTask(ctx, testTaskInput("Child", root.Task.ID, ""))
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		if got := idsOf(child.Ancestors); len(got) != 1 || !got[root.Task.ID] {
			t.Fatalf("child ancestors = %v, want {root}", got)
		}
		if child.Swept == nil {
			t.Fatal("swept must be present on create envelopes")
		}
	})

	t.Run("update returns the task plus its full ancestor chain", func(t *testing.T) {
		tasks, _, _, grandID := threeLevel(t)

		resp, err := tasks.UpdateTask(ctx, grandID, models.UpdateTaskRequest{Title: strPtr("Renamed")})
		if err != nil {
			t.Fatalf("update: %v", err)
		}
		if resp.Task.ID != grandID || resp.Task.Title != "Renamed" {
			t.Fatalf("task = %q %q, want grandchild renamed", resp.Task.ID, resp.Task.Title)
		}
		if len(resp.Ancestors) != 2 {
			t.Fatalf("ancestors = %d, want 2 (child + root)", len(resp.Ancestors))
		}
		if resp.Swept == nil {
			t.Fatal("swept must be present on update envelopes")
		}
	})

	t.Run("move returns the task plus both the old and the new ancestor chains", func(t *testing.T) {
		tasks := setupTestTasks(t)
		rootA, err := tasks.CreateTask(ctx, testTaskInput("Root A", "", ""))
		if err != nil {
			t.Fatalf("create root A: %v", err)
		}
		rootB, err := tasks.CreateTask(ctx, testTaskInput("Root B", "", ""))
		if err != nil {
			t.Fatalf("create root B: %v", err)
		}
		child, err := tasks.CreateTask(ctx, testTaskInput("Child", rootA.Task.ID, ""))
		if err != nil {
			t.Fatalf("create child: %v", err)
		}

		resp, err := tasks.MoveTask(ctx, child.Task.ID, models.MoveRequest{ParentID: strPtr(rootB.Task.ID)})
		if err != nil {
			t.Fatalf("move: %v", err)
		}
		if resp.Task.ID != child.Task.ID {
			t.Fatalf("task = %q, want child", resp.Task.ID)
		}
		got := idsOf(resp.Ancestors)
		if len(got) != 2 || !got[rootA.Task.ID] || !got[rootB.Task.ID] {
			t.Fatalf("ancestors = %v, want both {rootA, rootB} neighborhoods", got)
		}
		if resp.Swept == nil {
			t.Fatal("swept must be present on move envelopes")
		}
	})

	t.Run("sweep-complete returns task + chain + swept as first-class records", func(t *testing.T) {
		tasks, rootID, childID, grandID := threeLevel(t)

		resp, err := tasks.CompleteTask(ctx, childID, models.CompleteRequest{Sweep: true})
		if err != nil {
			t.Fatalf("sweep-complete: %v", err)
		}
		if resp.Task.ID != childID || resp.Task.StatusDisplay != "Done" {
			t.Fatalf("task = %q %q, want child Done", resp.Task.ID, resp.Task.StatusDisplay)
		}
		if got := idsOf(resp.Ancestors); len(got) != 1 || !got[rootID] {
			t.Fatalf("ancestors = %v, want {root}", got)
		}
		if len(resp.Swept) != 1 || resp.Swept[0].ID != grandID {
			t.Fatalf("swept = %v, want [grandchild]", resp.Swept)
		}
		// Swept records are first-class computed records, not markers.
		if resp.Swept[0].StatusDisplay != "Done" || resp.Swept[0].StatusName == "" {
			t.Fatalf("swept record = %+v, want a full computed record (Done)", resp.Swept[0])
		}
	})

	t.Run("archive returns a marker task with updated_at plus live ancestors", func(t *testing.T) {
		tasks, rootID, childID, _ := threeLevel(t)

		resp, err := tasks.UpdateTask(ctx, childID, models.UpdateTaskRequest{Archive: boolPtr(true)})
		if err != nil {
			t.Fatalf("archive: %v", err)
		}
		// Marker case: id/title/archived/updated_at, display values absent.
		if resp.Task.ID != childID || resp.Task.Title != "Child" || !resp.Task.Archived {
			t.Fatalf("marker = %+v, want child archived", resp.Task)
		}
		if resp.Task.UpdatedAt == "" {
			t.Fatal("marker must carry the raw row's updated_at (staleness depends on it)")
		}
		if resp.Task.StatusDisplay != "" || resp.Task.StatusName != "" {
			t.Fatalf("marker carries display values %q/%q, want none (not in the live CTE)",
				resp.Task.StatusName, resp.Task.StatusDisplay)
		}
		if got := idsOf(resp.Ancestors); len(got) != 1 || !got[rootID] {
			t.Fatalf("ancestors = %v, want live {root}", got)
		}
		if resp.Swept == nil {
			t.Fatal("swept must be present on archive envelopes")
		}
	})

	t.Run("restore returns the full live task plus its chain", func(t *testing.T) {
		tasks, rootID, childID, _ := threeLevel(t)

		if _, err := tasks.UpdateTask(ctx, childID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
			t.Fatalf("archive: %v", err)
		}
		resp, err := tasks.UpdateTask(ctx, childID, models.UpdateTaskRequest{Archive: boolPtr(false)})
		if err != nil {
			t.Fatalf("restore: %v", err)
		}
		if resp.Task.ID != childID || resp.Task.Archived || resp.Task.StatusDisplay == "" {
			t.Fatalf("task = %+v, want full live record", resp.Task)
		}
		if got := idsOf(resp.Ancestors); len(got) != 1 || !got[rootID] {
			t.Fatalf("ancestors = %v, want {root}", got)
		}
		if resp.Swept == nil {
			t.Fatal("swept must be present on restore envelopes")
		}
	})
}
