package repository

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/utilities"
)

// TestDuplicateSingle pins the row copy: fields verbatim, status verbatim
// with the born-done stamp, goal tags along, no journal or log history,
// and the copy landing as the original's next sibling.
func TestDuplicateSingle(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	if _, err := tasks.CreateGoal(ctx, models.CreateGoalRequest{Name: "Focus"}); err != nil {
		t.Fatalf("create goal: %v", err)
	}
	root, err := tasks.CreateTask(ctx, models.CreateTaskRequest{
		Title: "Plan", Description: "the plan", Priority: intPtr(2),
		SizeID: idSizeS, DueDate: "2030-04-01", Goals: []string{"Focus"},
	})
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	x, err := tasks.CreateTask(ctx, models.CreateTaskRequest{
		Title: "X", ParentID: root.Task.ID, Description: "carry me",
		DueDate: "2030-04-02", Goals: []string{"Focus"},
	})
	if err != nil {
		t.Fatalf("create x: %v", err)
	}
	y, err := tasks.CreateTask(ctx, testTaskInput("Y", root.Task.ID, ""))
	if err != nil {
		t.Fatalf("create y: %v", err)
	}
	if _, err := tasks.CreateNote(ctx, x.Task.ID, "a journal entry"); err != nil {
		t.Fatalf("create note: %v", err)
	}
	start := time.Now().UTC().Add(time.Minute).Format(utilities.TimeFormat)
	end := time.Now().UTC().Add(time.Hour).Format(utilities.TimeFormat)
	if _, err := tasks.CreateLogEntry(ctx, x.Task.ID, start, end); err != nil {
		t.Fatalf("create log entry: %v", err)
	}

	resp, err := tasks.DuplicateTask(ctx, x.Task.ID, models.DuplicateTaskRequest{})
	if err != nil {
		t.Fatalf("duplicate: %v", err)
	}
	if len(resp.Created) != 1 {
		t.Fatalf("created = %d, want 1", len(resp.Created))
	}
	copyRec := resp.Task
	if copyRec.ID == x.Task.ID {
		t.Fatal("copy kept the original's id")
	}
	if resp.Created[0].ID != copyRec.ID {
		t.Fatalf("created[0] = %q, want the copy root %q", resp.Created[0].ID, copyRec.ID)
	}

	orig, err := findRecord(t, tasks, x.Task.ID)
	if err != nil {
		t.Fatalf("original vanished: %v", err)
	}
	if copyRec.Title != orig.Title || copyRec.Description == nil || *copyRec.Description != "carry me" {
		t.Fatalf("copy fields not verbatim: %+v", copyRec)
	}
	if copyRec.DueDate == nil || *copyRec.DueDate != "2030-04-02" {
		t.Fatalf("copy due = %v, want 2030-04-02", copyRec.DueDate)
	}
	if copyRec.ParentID == nil || *copyRec.ParentID != root.Task.ID {
		t.Fatalf("copy parent = %v, want the original's parent", copyRec.ParentID)
	}
	if copyRec.StatusID != orig.StatusID {
		t.Fatalf("copy status = %q, want verbatim %q", copyRec.StatusID, orig.StatusID)
	}
	if copyRec.CompletedAt != nil {
		t.Fatalf("copy completed_at = %v, want nil (not born done)", *copyRec.CompletedAt)
	}
	if len(copyRec.Goals) != 1 || copyRec.Goals[0].Name != "Focus" {
		t.Fatalf("copy goals = %+v, want the original's tags", copyRec.Goals)
	}
	if orig.Position >= copyRec.Position || copyRec.Position >= mustPos(t, tasks, y.Task.ID) {
		t.Fatalf("copy position %q not between original %q and next sibling", copyRec.Position, orig.Position)
	}

	notes, err := tasks.ListNotes(ctx, copyRec.ID)
	if err != nil || len(notes) != 0 {
		t.Fatalf("copy notes = %d (%v), want none", len(notes), err)
	}
	logs, err := tasks.ListLogEntries(ctx, copyRec.ID)
	if err != nil || len(logs) != 0 {
		t.Fatalf("copy log = %d (%v), want none", len(logs), err)
	}
}

// TestDuplicateBornDone pins "a duplicate is a duplicate": the status rides
// verbatim and completed_at follows the born-done insert rule.
func TestDuplicateBornDone(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	task, err := tasks.CreateTask(ctx, testTaskInput("Finished", "", ""))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, task.Task.ID, models.UpdateTaskRequest{StatusID: strPtr(idStatusDone)}); err != nil {
		t.Fatalf("mark done: %v", err)
	}
	resp, err := tasks.DuplicateTask(ctx, task.Task.ID, models.DuplicateTaskRequest{})
	if err != nil {
		t.Fatalf("duplicate: %v", err)
	}
	if resp.Task.StatusID != idStatusDone {
		t.Fatalf("copy status = %q, want the done status verbatim", resp.Task.StatusID)
	}
	if resp.Task.CompletedAt == nil {
		t.Fatal("copy of a done task must be born completed")
	}
}

// TestDuplicateCascade pins the subtree copy: every LIVE row cloned with
// its structure and keys mirrored, archived rows never cloned, originals
// untouched — and a single duplicate of a parent copies the row alone.
func TestDuplicateCascade(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	root, err := tasks.CreateTask(ctx, testTaskInput("Root", "", ""))
	if err != nil {
		t.Fatalf("create root: %v", err)
	}
	a, err := tasks.CreateTask(ctx, testTaskInput("A", root.Task.ID, ""))
	if err != nil {
		t.Fatalf("create a: %v", err)
	}
	a1, err := tasks.CreateTask(ctx, testTaskInput("A1", a.Task.ID, ""))
	if err != nil {
		t.Fatalf("create a1: %v", err)
	}
	if _, err := tasks.CreateTask(ctx, testTaskInput("B", root.Task.ID, "")); err != nil {
		t.Fatalf("create b: %v", err)
	}
	gone, err := tasks.CreateTask(ctx, testTaskInput("Gone", a.Task.ID, ""))
	if err != nil {
		t.Fatalf("create gone: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, gone.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("archive gone: %v", err)
	}

	resp, err := tasks.DuplicateTask(ctx, root.Task.ID, models.DuplicateTaskRequest{Cascade: true})
	if err != nil {
		t.Fatalf("cascade duplicate: %v", err)
	}
	if len(resp.Created) != 4 {
		t.Fatalf("created = %d, want 4 (Root A A1 B — never the archived row)", len(resp.Created))
	}
	if resp.Task.ID == root.Task.ID || resp.Task.ParentID != nil {
		t.Fatalf("copy root = %+v, want a new top-level id", resp.Task)
	}
	byTitle := map[string]models.TaskRecord{}
	for _, rec := range resp.Created {
		byTitle[rec.Title] = rec
	}
	if rec, ok := byTitle["Gone"]; ok {
		t.Fatalf("archived row was cloned: %+v", rec)
	}
	copyRoot, copyA, copyA1 := byTitle["Root"], byTitle["A"], byTitle["A1"]
	if copyA.ParentID == nil || *copyA.ParentID != copyRoot.ID {
		t.Fatalf("copy A parent = %v, want the copy root", copyA.ParentID)
	}
	if copyA1.ParentID == nil || *copyA1.ParentID != copyA.ID {
		t.Fatalf("copy A1 parent = %v, want copy A", copyA1.ParentID)
	}
	origA, err := findRecord(t, tasks, a.Task.ID)
	if err != nil {
		t.Fatalf("original A vanished: %v", err)
	}
	if copyA.Position != origA.Position {
		t.Fatalf("copy A position %q, want the mirrored key %q", copyA.Position, origA.Position)
	}
	origA1, err := findRecord(t, tasks, a1.Task.ID)
	if err != nil {
		t.Fatalf("original A1 vanished: %v", err)
	}
	if copyA1.Position != origA1.Position {
		t.Fatalf("copy A1 position %q, want the mirrored key %q", copyA1.Position, origA1.Position)
	}

	live := mustList(t, tasks)
	if len(live) != 8 {
		t.Fatalf("live = %d, want 4 originals + 4 copies", len(live))
	}

	// A single duplicate of a parent copies the row alone, and its
	// envelope carries the original parent chain as recomputed ancestors.
	single, err := tasks.DuplicateTask(ctx, a.Task.ID, models.DuplicateTaskRequest{})
	if err != nil {
		t.Fatalf("single duplicate of a parent: %v", err)
	}
	if len(single.Created) != 1 {
		t.Fatalf("single created = %d, want 1", len(single.Created))
	}
	kids := 0
	for _, rec := range mustList(t, tasks) {
		if rec.ParentID != nil && *rec.ParentID == single.Task.ID {
			kids++
		}
	}
	if kids != 0 {
		t.Fatalf("single duplicate pulled %d children along", kids)
	}
	ancestorIDs := map[string]bool{}
	for _, rec := range single.Ancestors {
		ancestorIDs[rec.ID] = true
	}
	if !ancestorIDs[root.Task.ID] {
		t.Fatalf("ancestors = %v, want the original parent chain", ancestorIDs)
	}
}

// TestDuplicateNotFound pins the live-only seam: unknown and archived ids
// both answer ErrNotFound.
func TestDuplicateNotFound(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	if _, err := tasks.DuplicateTask(ctx, "01JNOPE000000000000000000", models.DuplicateTaskRequest{}); !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("unknown id = %v, want ErrNotFound", err)
	}
	archived, err := tasks.CreateTask(ctx, testTaskInput("Archived", "", ""))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, archived.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("archive: %v", err)
	}
	if _, err := tasks.DuplicateTask(ctx, archived.Task.ID, models.DuplicateTaskRequest{}); !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("archived id = %v, want ErrNotFound", err)
	}
}

func findRecord(t *testing.T, tasks *Repository, id string) (models.TaskRecord, error) {
	t.Helper()
	for _, rec := range mustList(t, tasks) {
		if rec.ID == id {
			return rec, nil
		}
	}
	return models.TaskRecord{}, errors.New("record not in the live list")
}

func mustPos(t *testing.T, tasks *Repository, id string) string {
	t.Helper()
	rec, err := findRecord(t, tasks, id)
	if err != nil {
		t.Fatalf("position of %s: %v", id, err)
	}
	return rec.Position
}
