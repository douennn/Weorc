package repository

import (
	"context"
	"testing"

	"github.com/douennn/weorc/internal/models"
)

// The decided status model (status-management map): type ∈ open|done|
// cancelled + the blocking flag. Cancelled is terminal-but-not-done
// everywhere except the completion record (completed_at, performance
// counts); own-held work leaves the ladder through its own blocking flag.

func TestCancelledIsTerminalButNotDone(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)

	cancelled, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Abandoned", Type: "cancelled"})
	if err != nil {
		t.Fatalf("create cancelled status: %v", err)
	}

	t.Run("a cancelled leaf reads terminal without ever being done", func(t *testing.T) {
		created, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Flips to cancelled", StatusID: idStatusDone})
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if created.Task.CompletedAt == nil {
			t.Fatal("born-done task lacks completed_at")
		}
		if _, err := repo.UpdateTask(ctx, created.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(cancelled.ID)}); err != nil {
			t.Fatalf("patch to cancelled: %v", err)
		}
		rec := recordByID(t, ctx, repo, created.Task.ID)
		if rec.StatusType != "cancelled" || rec.IsOwnDone {
			t.Fatalf("facts: type=%q own-done=%v, want cancelled/false", rec.StatusType, rec.IsOwnDone)
		}
		if !rec.IsDisplayDone {
			t.Fatal("cancelled must read display-done — terminal means terminal")
		}
		if rec.CompletedAt != nil {
			t.Fatalf("completed_at = %q, want cleared — cancelled never stamps", *rec.CompletedAt)
		}
		if rec.StatusDisplay != "Abandoned" {
			t.Fatalf("display = %q, want the own status name", rec.StatusDisplay)
		}
	})

	t.Run("the roll-up resolves through cancelled children", func(t *testing.T) {
		root, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Mixed root"})
		if err != nil {
			t.Fatalf("create root: %v", err)
		}
		doneChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Finishes", ParentID: root.Task.ID})
		if err != nil {
			t.Fatalf("create done child: %v", err)
		}
		cancelChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Abandons", ParentID: root.Task.ID})
		if err != nil {
			t.Fatalf("create cancelled child: %v", err)
		}
		if _, err := repo.CompleteTask(ctx, doneChild.Task.ID, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete child: %v", err)
		}
		if _, err := repo.UpdateTask(ctx, cancelChild.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(cancelled.ID)}); err != nil {
			t.Fatalf("cancel child: %v", err)
		}
		display, resolved := displayFact(t, ctx, repo, root.Task.ID)
		if !resolved || display != "Done" {
			t.Fatalf("parent = %q/%v, want all-resolved Done via compute-up", display, resolved)
		}

		// One open child makes the subtree active again — the parent falls
		// back to its own status (there is no doing name to resolve).
		if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Still open", ParentID: root.Task.ID}); err != nil {
			t.Fatalf("create open child: %v", err)
		}
		display, resolved = displayFact(t, ctx, repo, root.Task.ID)
		if resolved || display != "Todo" {
			t.Fatalf("parent = %q/%v, want own status Todo / not resolved", display, resolved)
		}
	})

	t.Run("cancelled leaves the derived Inbox", func(t *testing.T) {
		open, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Open bare"})
		if err != nil {
			t.Fatalf("create open bare: %v", err)
		}
		if !recordByID(t, ctx, repo, open.Task.ID).InInbox {
			t.Fatal("a bare open task must be untriaged")
		}
		abandoned, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Cancelled bare", StatusID: cancelled.ID})
		if err != nil {
			t.Fatalf("create cancelled bare: %v", err)
		}
		if recordByID(t, ctx, repo, abandoned.Task.ID).InInbox {
			t.Fatal("a cancelled task must not sit in the Inbox — there is nothing to triage")
		}
	})

	t.Run("the ladder drops cancelled and own-held work", func(t *testing.T) {
		cancelledTask, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Ladder-cancelled", StatusID: cancelled.ID})
		if err != nil {
			t.Fatalf("create cancelled: %v", err)
		}
		heldTask, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Ladder-held", StatusID: onHoldStatusID})
		if err != nil {
			t.Fatalf("create held: %v", err)
		}
		openTask, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Ladder-open"})
		if err != nil {
			t.Fatalf("create open: %v", err)
		}

		ready, err := repo.NextUp(ctx)
		if err != nil {
			t.Fatalf("next-up: %v", err)
		}
		inLadder := map[string]bool{}
		for _, rec := range ready {
			inLadder[rec.ID] = true
		}
		if inLadder[cancelledTask.Task.ID] {
			t.Fatal("cancelled work must not appear in the ladder")
		}
		if inLadder[heldTask.Task.ID] {
			t.Fatal("own-held work must not appear in the ladder — Held excludes it")
		}
		if !inLadder[openTask.Task.ID] {
			t.Fatal("open work belongs in the ladder")
		}
	})

	t.Run("a subtree of done+cancelled children completes without the sweep", func(t *testing.T) {
		root, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Sweep-free root"})
		if err != nil {
			t.Fatalf("create root: %v", err)
		}
		child, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Finishes", ParentID: root.Task.ID})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		if _, err := repo.CompleteTask(ctx, child.Task.ID, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete child: %v", err)
		}
		abandoned, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Abandons", ParentID: root.Task.ID})
		if err != nil {
			t.Fatalf("create abandoned: %v", err)
		}
		if _, err := repo.UpdateTask(ctx, abandoned.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(cancelled.ID)}); err != nil {
			t.Fatalf("cancel child: %v", err)
		}
		if _, err := repo.CompleteTask(ctx, root.Task.ID, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete parent must not demand a sweep when every child is terminal: %v", err)
		}
	})

	t.Run("the sweep touches only open work — terminal children keep their state", func(t *testing.T) {
		root, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Sweep-mixed root"})
		if err != nil {
			t.Fatalf("create root: %v", err)
		}
		openChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Still open", ParentID: root.Task.ID})
		if err != nil {
			t.Fatalf("create open child: %v", err)
		}
		doneChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Already done", ParentID: root.Task.ID})
		if err != nil {
			t.Fatalf("create done child: %v", err)
		}
		if _, err := repo.CompleteTask(ctx, doneChild.Task.ID, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete done child: %v", err)
		}
		doneStamp := recordByID(t, ctx, repo, doneChild.Task.ID).CompletedAt
		if doneStamp == nil {
			t.Fatal("completed child lacks completed_at")
		}
		cancelChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Cancelled child", ParentID: root.Task.ID})
		if err != nil {
			t.Fatalf("create cancelled child: %v", err)
		}
		if _, err := repo.UpdateTask(ctx, cancelChild.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(cancelled.ID)}); err != nil {
			t.Fatalf("cancel child: %v", err)
		}

		resp, err := repo.CompleteTask(ctx, root.Task.ID, models.CompleteRequest{Sweep: true})
		if err != nil {
			t.Fatalf("sweep: %v", err)
		}

		// swept names exactly the rows the sweep wrote — the open child only.
		if len(resp.Swept) != 1 || resp.Swept[0].ID != openChild.Task.ID {
			ids := make([]string, len(resp.Swept))
			for i, s := range resp.Swept {
				ids[i] = s.ID
			}
			t.Fatalf("swept = %v, want [%s] only", ids, openChild.Task.ID)
		}
		if got := recordByID(t, ctx, repo, openChild.Task.ID); got.StatusType != "done" {
			t.Fatalf("open child type = %q, want done — the sweep's one write", got.StatusType)
		}

		// Cancelled is terminal but not finished: the sweep never stamps it.
		if got := recordByID(t, ctx, repo, cancelChild.Task.ID); got.StatusType != "cancelled" || got.CompletedAt != nil {
			t.Fatalf("cancelled child = type %q completed_at %v, want cancelled/nil", got.StatusType, got.CompletedAt)
		}

		// Done keeps the instant it earned — the sweep never re-stamps it.
		got := recordByID(t, ctx, repo, doneChild.Task.ID)
		if got.StatusType != "done" || got.CompletedAt == nil || *got.CompletedAt != *doneStamp {
			t.Fatalf("done child = type %q completed_at %v, want done and the original stamp %v", got.StatusType, got.CompletedAt, *doneStamp)
		}
	})
}
