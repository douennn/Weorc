package repository

import (
	"context"
	"strings"
	"testing"

	"github.com/douennn/weorc/internal/models"
)

// Work Notes contract: trimmed
// non-empty body, ~10k cap, newest-first, editable (updated_at advances),
// deletable outright, archived tasks read but don't accept.
func TestWorkNotes(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	task, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Reno"})
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	taskID := task.Task.ID

	t.Run("a task's journal starts empty", func(t *testing.T) {
		notes, err := tasks.ListNotes(ctx, taskID)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		if len(notes) != 0 {
			t.Fatalf("got %d notes, want 0", len(notes))
		}
	})

	t.Run("entries come back newest-first", func(t *testing.T) {
		first, err := tasks.CreateNote(ctx, taskID, "first entry")
		if err != nil {
			t.Fatalf("create first: %v", err)
		}
		second, err := tasks.CreateNote(ctx, taskID, "second entry")
		if err != nil {
			t.Fatalf("create second: %v", err)
		}
		if second.CreatedAt < first.CreatedAt {
			t.Fatalf("second note %q should not predate first %q", second.CreatedAt, first.CreatedAt)
		}
		notes, err := tasks.ListNotes(ctx, taskID)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		if len(notes) != 2 || notes[0].Body != "second entry" {
			t.Fatalf("want newest-first [second, first], got %+v", notes)
		}
	})

	t.Run("blank and oversized bodies are refused", func(t *testing.T) {
		if _, err := tasks.CreateNote(ctx, taskID, "   \n "); err == nil {
			t.Fatal("want a validation error for a blank body")
		}
		if _, err := tasks.CreateNote(ctx, taskID, strings.Repeat("x", 10001)); err == nil {
			t.Fatal("want a validation error over the body cap")
		}
	})

	t.Run("editing advances updated_at and keeps created_at", func(t *testing.T) {
		note, err := tasks.CreateNote(ctx, taskID, "original")
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		edited, err := tasks.UpdateNote(ctx, taskID, note.ID, "  rewritten  ")
		if err != nil {
			t.Fatalf("update: %v", err)
		}
		if edited.Body != "rewritten" {
			t.Fatalf("body = %q, want the trimmed rewrite", edited.Body)
		}
		if edited.CreatedAt != note.CreatedAt {
			t.Fatalf("created_at moved: %q → %q", note.CreatedAt, edited.CreatedAt)
		}
		if edited.UpdatedAt < note.UpdatedAt {
			t.Fatalf("updated_at should not regress")
		}
	})

	t.Run("delete removes outright", func(t *testing.T) {
		note, err := tasks.CreateNote(ctx, taskID, "to delete")
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if err := tasks.DeleteNote(ctx, taskID, note.ID); err != nil {
			t.Fatalf("delete: %v", err)
		}
		notes, err := tasks.ListNotes(ctx, taskID)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, n := range notes {
			if n.ID == note.ID {
				t.Fatal("deleted note still listed")
			}
		}
		if err := tasks.DeleteNote(ctx, taskID, note.ID); err == nil {
			t.Fatal("want not-found deleting twice")
		}
	})

	t.Run("notes are task-bound", func(t *testing.T) {
		note, err := tasks.CreateNote(ctx, taskID, "bound")
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if err := tasks.DeleteNote(ctx, "no-such-task", note.ID); err == nil {
			t.Fatal("want not-found for a foreign task id")
		}
		if err := tasks.DeleteNote(ctx, taskID, note.ID); err != nil {
			t.Fatalf("delete on the right task: %v", err)
		}
	})
}
