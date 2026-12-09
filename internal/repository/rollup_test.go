package repository

import (
	"context"
	"testing"

	"github.com/douennn/weorc/internal/models"
)

// The promotion roll-up — the one shipped built-in of the automation
// doctrine (the contract in rollup.go). Each subtest pins one clause:
// promote, re-park, the never-list, the cascade, and the event hooks.
func TestPromotionRollUp(t *testing.T) {
	ctx := context.Background()

	t.Run("a child leaving backlog takes the parked parent with it", func(t *testing.T) {
		repo := setupTestTasks(t)
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked parent"})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		child, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: parent.Task.ID})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		if _, err := repo.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusDoing)}); err != nil {
			t.Fatalf("promote child: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusDoing {
			t.Fatalf("parent status = %q, want the promoting child's %q", got.StatusID, idStatusDoing)
		}
	})

	t.Run("once open, child moves do not drag the parent", func(t *testing.T) {
		repo := setupTestTasks(t)
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked parent"})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		child, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: parent.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("parent status = %q, want the born-open child's %q", got.StatusID, idStatusTodo)
		}
		if _, err := repo.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusDoing)}); err != nil {
			t.Fatalf("move child: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("parent status = %q, want %q — no dragging once open", got.StatusID, idStatusTodo)
		}
	})

	t.Run("the pass cascades to the root and re-parks back up", func(t *testing.T) {
		repo := setupTestTasks(t)
		grand, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Grand"})
		if err != nil {
			t.Fatalf("create grand: %v", err)
		}
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parent", ParentID: grand.Task.ID})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		child, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: parent.Task.ID})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}

		if _, err := repo.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusTodo)}); err != nil {
			t.Fatalf("promote child: %v", err)
		}
		for _, id := range []string{parent.Task.ID, grand.Task.ID} {
			if got := recordByID(t, ctx, repo, id); got.StatusID != idStatusTodo {
				t.Fatalf("after promote: status = %q, want the promotion to cascade to %q", got.StatusID, idStatusTodo)
			}
		}

		if _, err := repo.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusBacklog)}); err != nil {
			t.Fatalf("park child: %v", err)
		}
		for _, id := range []string{parent.Task.ID, grand.Task.ID} {
			if got := recordByID(t, ctx, repo, id); got.StatusID != idStatusBacklog {
				t.Fatalf("after re-park: status = %q, want the re-park to cascade to the capture default", got.StatusID)
			}
		}
	})

	t.Run("an open parent parks only when EVERY child is backlogged", func(t *testing.T) {
		repo := setupTestTasks(t)
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked parent"})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		working, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Working", ParentID: parent.Task.ID, StatusID: idStatusDoing})
		if err != nil {
			t.Fatalf("create working: %v", err)
		}
		parked, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Second", ParentID: parent.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create parked: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusDoing {
			t.Fatalf("parent status = %q, want the working child's %q", got.StatusID, idStatusDoing)
		}

		// One child parks — the other still works, so the parent stays open.
		if _, err := repo.UpdateTask(ctx, working.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusBacklog)}); err != nil {
			t.Fatalf("park working: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusDoing {
			t.Fatalf("parent status = %q, want it open while a child still works", got.StatusID)
		}

		// The last one parks — now the parent follows.
		if _, err := repo.UpdateTask(ctx, parked.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusBacklog)}); err != nil {
			t.Fatalf("re-park: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusBacklog {
			t.Fatalf("parent status = %q, want the capture default once every child parks", got.StatusID)
		}
	})

	t.Run("re-park lands on the capture default, never a holding backlog", func(t *testing.T) {
		repo := setupTestTasks(t)
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked parent"})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		child, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: parent.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}

		holding, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Holding park", Type: "backlog", Blocking: true})
		if err != nil {
			t.Fatalf("create holding park: %v", err)
		}
		live, err := repo.ListStatuses(ctx)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		order := []string{holding.ID}
		for _, st := range live {
			if st.ID != holding.ID {
				order = append(order, st.ID)
			}
		}
		if _, err := repo.ReorderStatuses(ctx, order); err != nil {
			t.Fatalf("reorder: %v", err)
		}

		if _, err := repo.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusBacklog)}); err != nil {
			t.Fatalf("park child: %v", err)
		}
		got := recordByID(t, ctx, repo, parent.Task.ID)
		if got.StatusID != idStatusBacklog {
			t.Fatalf("re-park target = %q, want the non-blocking capture default — a re-parked parent is never born held", got.StatusID)
		}
	})

	t.Run("a terminal child never completes its parent", func(t *testing.T) {
		repo := setupTestTasks(t)
		open, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Open parent"})
		if err != nil {
			t.Fatalf("create open parent: %v", err)
		}
		openChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Open child", ParentID: open.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create open child: %v", err)
		}
		parked, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked parent"})
		if err != nil {
			t.Fatalf("create parked parent: %v", err)
		}
		parkedChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked child", ParentID: parked.Task.ID})
		if err != nil {
			t.Fatalf("create parked child: %v", err)
		}

		// The completion path: the child finishes, the parent does not
		// follow — there is no auto-parent-done.
		if _, err := repo.CompleteTask(ctx, openChild.Task.ID, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete open child: %v", err)
		}
		if got := recordByID(t, ctx, repo, open.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("open parent = %q, want %q — completion never writes a parent", got.StatusID, idStatusTodo)
		}
		if _, err := repo.CompleteTask(ctx, parkedChild.Task.ID, models.CompleteRequest{}); err != nil {
			t.Fatalf("complete parked child: %v", err)
		}
		if got := recordByID(t, ctx, repo, parked.Task.ID); got.StatusID != idStatusBacklog {
			t.Fatalf("parked parent = %q, want it parked — a finished child is not an open child", got.StatusID)
		}
	})

	t.Run("terminal parents are never written", func(t *testing.T) {
		repo := setupTestTasks(t)
		cancelled, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Abandoned", Type: "cancelled"})
		if err != nil {
			t.Fatalf("create cancelled: %v", err)
		}
		doneParent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Done parent", StatusID: idStatusDone})
		if err != nil {
			t.Fatalf("create done parent: %v", err)
		}
		doneChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: doneParent.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		cancelledParent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Cancelled parent", StatusID: cancelled.ID})
		if err != nil {
			t.Fatalf("create cancelled parent: %v", err)
		}
		cancelledChild, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: cancelledParent.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}

		for _, id := range []string{doneChild.Task.ID, cancelledChild.Task.ID} {
			if _, err := repo.UpdateTask(ctx, id, models.UpdateTaskRequest{StatusID: strPtr(idStatusDoing)}); err != nil {
				t.Fatalf("move child: %v", err)
			}
		}
		if got := recordByID(t, ctx, repo, doneParent.Task.ID); got.StatusID != idStatusDone {
			t.Fatalf("done parent = %q, want untouched — the user's terminal call stands", got.StatusID)
		}
		if got := recordByID(t, ctx, repo, cancelledParent.Task.ID); got.StatusID != cancelled.ID {
			t.Fatalf("cancelled parent = %q, want untouched", got.StatusID)
		}
	})

	t.Run("a held parent leads and is never written", func(t *testing.T) {
		repo := setupTestTasks(t)
		held, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Held parent", StatusID: onHoldStatusID})
		if err != nil {
			t.Fatalf("create held parent: %v", err)
		}
		child, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: held.Task.ID})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		if _, err := repo.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusTodo)}); err != nil {
			t.Fatalf("promote child: %v", err)
		}
		if got := recordByID(t, ctx, repo, held.Task.ID); got.StatusID != onHoldStatusID {
			t.Fatalf("held parent = %q, want the hold to lead", got.StatusID)
		}
	})

	t.Run("a held child never promotes its parent", func(t *testing.T) {
		repo := setupTestTasks(t)
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked parent"})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		child, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: parent.Task.ID})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		// The child commits into a hold — waiting, not being worked: the
		// parent stays parked (a hold labels, it does not propagate).
		if _, err := repo.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(onHoldStatusID)}); err != nil {
			t.Fatalf("hold child: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusBacklog {
			t.Fatalf("parent status = %q, want parked — a held child is not being worked", got.StatusID)
		}
	})

	t.Run("archive re-parks a parent whose remainder is all parked; a childless parent stays; restore re-derives", func(t *testing.T) {
		repo := setupTestTasks(t)
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked parent"})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		working, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Working", ParentID: parent.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create working: %v", err)
		}
		parked, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked", ParentID: parent.Task.ID, StatusID: idStatusBacklog})
		if err != nil {
			t.Fatalf("create parked: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("parent = %q, want promoted", got.StatusID)
		}

		// Archiving the working child leaves only parked work — the parent
		// follows in the archive's own write.
		if _, err := repo.UpdateTask(ctx, working.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
			t.Fatalf("archive working: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusBacklog {
			t.Fatalf("parent = %q, want re-parked once every remaining child parks", got.StatusID)
		}

		// A childless level never fires: park the parent manually (stale
		// over no children), archive its only child, and it stands.
		if _, err := repo.UpdateTask(ctx, parent.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusTodo)}); err != nil {
			t.Fatalf("manual promote: %v", err)
		}
		if _, err := repo.UpdateTask(ctx, parked.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
			t.Fatalf("archive parked: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("childless parent = %q, want untouched", got.StatusID)
		}

		// Restore brings the parked child back under the stale-open parent —
		// the structural add re-derives and parks it.
		if _, err := repo.UpdateTask(ctx, parked.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(false)}); err != nil {
			t.Fatalf("restore parked: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusBacklog {
			t.Fatalf("parent = %q, want the capture default after the parked child returns", got.StatusID)
		}
	})

	t.Run("a move re-derives both sides; the emptied parent is childless", func(t *testing.T) {
		repo := setupTestTasks(t)
		from, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "From"})
		if err != nil {
			t.Fatalf("create from: %v", err)
		}
		to, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "To"})
		if err != nil {
			t.Fatalf("create to: %v", err)
		}
		child, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: from.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create child: %v", err)
		}
		if got := recordByID(t, ctx, repo, from.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("from = %q, want promoted", got.StatusID)
		}

		toParent := to.Task.ID
		if _, err := repo.MoveTask(ctx, child.Task.ID, models.MoveRequest{ParentID: &toParent}); err != nil {
			t.Fatalf("move: %v", err)
		}
		if got := recordByID(t, ctx, repo, to.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("destination = %q, want the arriving open child to promote it", got.StatusID)
		}
		if got := recordByID(t, ctx, repo, from.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("emptied parent = %q, want untouched — childless levels never fire", got.StatusID)
		}
	})

	t.Run("duplicate restores the invariant a manual park broke", func(t *testing.T) {
		repo := setupTestTasks(t)
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Parked parent"})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		source, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Source", ParentID: parent.Task.ID, StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create source: %v", err)
		}
		// A manual park over an active child is legal but stale — the next
		// event under it re-derives. Duplicating the open source is one.
		if _, err := repo.UpdateTask(ctx, parent.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusBacklog)}); err != nil {
			t.Fatalf("manual park: %v", err)
		}
		if _, err := repo.DuplicateTask(ctx, source.Task.ID, models.DuplicateTaskRequest{}); err != nil {
			t.Fatalf("duplicate: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("parent = %q, want the open copy to re-promote it", got.StatusID)
		}
	})

	t.Run("catalog: a type flip re-derives the tasks carrying the status", func(t *testing.T) {
		repo := setupTestTasks(t)
		flipping, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "In flight", Type: "open"})
		if err != nil {
			t.Fatalf("create status: %v", err)
		}
		// One parent sits ON the flipping status; one sits open beside it.
		onIt, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "On the status", StatusID: flipping.ID})
		if err != nil {
			t.Fatalf("create on-it: %v", err)
		}
		side, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Beside", StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create beside: %v", err)
		}
		if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child A", ParentID: onIt.Task.ID, StatusID: flipping.ID}); err != nil {
			t.Fatalf("create child A: %v", err)
		}
		if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child B", ParentID: side.Task.ID, StatusID: flipping.ID}); err != nil {
			t.Fatalf("create child B: %v", err)
		}

		// Retyping the status to backlog retypes its carriers: the parent
		// sitting on it parks in place (no write — its status IS backlog
		// now), and the open parent beside it re-parks to the default.
		if _, err := repo.UpdateStatus(ctx, flipping.ID, models.UpdateStatusRequest{Type: strPtr(statusTypeBacklog)}); err != nil {
			t.Fatalf("retype: %v", err)
		}
		if got := recordByID(t, ctx, repo, onIt.Task.ID); got.StatusID != flipping.ID || got.StatusType != statusTypeBacklog {
			t.Fatalf("parent on the flipped status = %q/%q, want it parked in place", got.StatusID, got.StatusType)
		}
		if got := recordByID(t, ctx, repo, side.Task.ID); got.StatusID != idStatusBacklog {
			t.Fatalf("open parent = %q, want re-parked after the flip", got.StatusID)
		}
	})

	t.Run("catalog: an un-hold releases a level the rule had skipped", func(t *testing.T) {
		repo := setupTestTasks(t)
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Held parent", StatusID: onHoldStatusID})
		if err != nil {
			t.Fatalf("create held parent: %v", err)
		}
		if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: parent.Task.ID, StatusID: idStatusBacklog}); err != nil {
			t.Fatalf("create child: %v", err)
		}

		// Clearing the hold releases the skip: an open parent whose every
		// child is backlogged parks itself.
		onHold := statusByName(t, repo, "On hold")
		if _, err := repo.UpdateStatus(ctx, onHold.ID, models.UpdateStatusRequest{Blocking: boolPtr(false)}); err != nil {
			t.Fatalf("un-hold: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusBacklog {
			t.Fatalf("parent = %q, want the un-held level to re-derive", got.StatusID)
		}
	})

	t.Run("catalog: an archive reassign re-derives the moved tasks' parents", func(t *testing.T) {
		repo := setupTestTasks(t)
		working, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "In flight", Type: "open"})
		if err != nil {
			t.Fatalf("create status: %v", err)
		}
		parent, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Open parent", StatusID: idStatusTodo})
		if err != nil {
			t.Fatalf("create parent: %v", err)
		}
		if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Child", ParentID: parent.Task.ID, StatusID: working.ID}); err != nil {
			t.Fatalf("create child: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusTodo {
			t.Fatalf("parent = %q, want no drag while open", got.StatusID)
		}

		// Archiving the working status reassigns its tasks to the capture
		// default — the parent's only child parks, so the parent follows.
		if err := repo.ArchiveStatus(ctx, working.ID, idStatusBacklog); err != nil {
			t.Fatalf("archive: %v", err)
		}
		if got := recordByID(t, ctx, repo, parent.Task.ID); got.StatusID != idStatusBacklog {
			t.Fatalf("parent = %q, want re-parked after the reassign", got.StatusID)
		}
	})
}
