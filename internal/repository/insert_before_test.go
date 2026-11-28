package repository

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/douennn/weorc/internal/models"
)

// siblingOrder returns the titles of a parent's live children in stored
// position order (parentID "" = top level).
func siblingOrder(t *testing.T, r *Repository, parentID string) []string {
	t.Helper()
	query := "SELECT title FROM tasks WHERE archived_at IS NULL AND parent_id IS NULL ORDER BY position, id"
	var args []any
	if parentID != "" {
		query = "SELECT title FROM tasks WHERE archived_at IS NULL AND parent_id = ? ORDER BY position, id"
		args = append(args, parentID)
	}
	rows, err := r.db.Query(query, args...)
	if err != nil {
		t.Fatalf("query siblings: %v", err)
	}
	defer rows.Close()
	var titles []string
	for rows.Next() {
		var title string
		if err := rows.Scan(&title); err != nil {
			t.Fatalf("scan sibling: %v", err)
		}
		titles = append(titles, title)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate siblings: %v", err)
	}
	return titles
}

// requireBeforeRefusal pins the refusal envelope: a BadRequestError on the
// before_id field — the uniform validation contract, never a 500.
func requireBeforeRefusal(t *testing.T, err error, what string) {
	t.Helper()
	var berr *models.BadRequestError
	if !errors.As(err, &berr) {
		t.Fatalf("%s: got %v, want a BadRequestError", what, err)
	}
	if berr.Field != fieldBeforeID {
		t.Fatalf("%s: field = %q, want %q (%s)", what, berr.Field, fieldBeforeID, berr.Message)
	}
	if berr.Code != models.CodeValidation {
		t.Fatalf("%s: code = %q, want %q", what, berr.Code, models.CodeValidation)
	}
}

// The insertion point (before_id): the parent is implied by the sibling,
// the key is the midpoint in front of it, and every bad input refuses on
// the before_id field.
func TestCreateBeforeInsertsAtThePoint(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	parent, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Parent"})
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	child := func(title string) models.TaskRecord {
		t.Helper()
		created, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: title, ParentID: parent.Task.ID})
		if err != nil {
			t.Fatalf("create %s: %v", title, err)
		}
		return created.Task
	}
	a, b, c := child("A"), child("B"), child("C")

	t.Run("a middle insertion lands between its neighbours", func(t *testing.T) {
		created, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "NEW", BeforeID: b.ID})
		if err != nil {
			t.Fatalf("create before B: %v", err)
		}
		if created.Task.ParentID == nil || *created.Task.ParentID != parent.Task.ID {
			t.Fatalf("parent = %v, want the insertion point's parent %q", created.Task.ParentID, parent.Task.ID)
		}
		got := siblingOrder(t, tasks, parent.Task.ID)
		want := []string{"A", "NEW", "B", "C"}
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("order = %v, want %v", got, want)
		}
	})

	t.Run("the first slot goes before the first sibling", func(t *testing.T) {
		if _, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "FIRST", BeforeID: a.ID}); err != nil {
			t.Fatalf("create before A: %v", err)
		}
		got := siblingOrder(t, tasks, parent.Task.ID)
		want := []string{"FIRST", "A", "NEW", "B", "C"}
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("order = %v, want %v", got, want)
		}
	})

	t.Run("a top-level insertion point keeps the task top level", func(t *testing.T) {
		root, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Root target"})
		if err != nil {
			t.Fatalf("create root: %v", err)
		}
		created, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "TOP BEFORE", BeforeID: root.Task.ID})
		if err != nil {
			t.Fatalf("create before root: %v", err)
		}
		if created.Task.ParentID != nil && *created.Task.ParentID != "" {
			t.Fatalf("parent = %v, want top level", created.Task.ParentID)
		}
		got := siblingOrder(t, tasks, "")
		want := []string{"Parent", "TOP BEFORE", "Root target"} // Parent is top level too
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("top-level order = %v, want %v", got, want)
		}
	})

	t.Run("before_id and parent_id are mutually exclusive", func(t *testing.T) {
		_, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "both", ParentID: parent.Task.ID, BeforeID: b.ID})
		requireBeforeRefusal(t, err, "both fields")
	})

	t.Run("an unknown insertion point refuses", func(t *testing.T) {
		_, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "ghost", BeforeID: "01ZZ0000000000000000000000"})
		requireBeforeRefusal(t, err, "unknown before_id")
	})

	t.Run("an archived insertion point refuses", func(t *testing.T) {
		archive := true
		if _, err := tasks.UpdateTask(ctx, c.ID, models.UpdateTaskRequest{Archive: &archive}); err != nil {
			t.Fatalf("archive C: %v", err)
		}
		_, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "after archived", BeforeID: c.ID})
		requireBeforeRefusal(t, err, "archived before_id")
	})
}

// Halving one gap 61+ times would need a fraction deeper than the locked
// format allows. The write refuses — the format guard's whole job is that
// an exhausted gap never produces a key the format would reject.
func TestCreateBeforeExhaustsTheGapRatherThanAnInvalidKey(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	anchor, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Anchor"})
	if err != nil {
		t.Fatalf("create anchor: %v", err)
	}

	for i := 0; i < 70; i++ {
		_, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: fmt.Sprintf("fill %02d", i), BeforeID: anchor.Task.ID})
		if err == nil {
			continue
		}
		requireBeforeRefusal(t, err, fmt.Sprintf("insert %d", i))
		return
	}
	t.Fatal("expected the gap to exhaust within 70 inserts into one gap")
}
