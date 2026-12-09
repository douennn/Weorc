package repository

import (
	"context"
	"errors"
	"testing"

	"github.com/douennn/weorc/internal/models"
)

// statusByName returns the live status row with the given name.
func statusByName(t *testing.T, repo *Repository, name string) models.Status {
	t.Helper()
	statuses, err := repo.ListStatuses(context.Background())
	if err != nil {
		t.Fatalf("list statuses: %v", err)
	}
	for _, st := range statuses {
		if st.Name == name {
			return st
		}
	}
	t.Fatalf("live status %q not found", name)
	return models.Status{}
}

// countTasksOn returns how many tasks (live or archived) reference a status.
func countTasksOn(t *testing.T, repo *Repository, statusID string) int {
	t.Helper()
	var count int
	if err := repo.db.QueryRowContext(context.Background(),
		"SELECT COUNT(*) FROM tasks WHERE status_id = ?", statusID).Scan(&count); err != nil {
		t.Fatalf("count tasks on status: %v", err)
	}
	return count
}

// taskByTitle returns one task record by title.
func taskByTitle(t *testing.T, repo *Repository, title string) models.TaskRecord {
	t.Helper()
	records, err := repo.ListTasks(context.Background())
	if err != nil {
		t.Fatalf("list tasks: %v", err)
	}
	for _, rec := range records {
		if rec.Title == title {
			return rec
		}
	}
	t.Fatalf("task %q not found", title)
	return models.TaskRecord{}
}

func wantBadRequest(t *testing.T, err error, field string) {
	t.Helper()
	bad, ok := models.IsBadRequest(err)
	if !ok {
		t.Fatalf("err = %v, want BadRequest", err)
	}
	if field != "" && bad.Field != field {
		t.Fatalf("field = %q, want %q (err: %s)", bad.Field, field, bad.Message)
	}
}

func TestCreateStatusValidation(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)

	created, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "  Waiting  ", Type: "open", Blocking: false})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if created.Name != "Waiting" || created.Rank != 6 {
		t.Fatalf("created = %+v, want trimmed name and rank 6", created)
	}

	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "   ", Type: "open"}); err == nil {
		t.Fatal("blank name accepted")
	} else {
		wantBadRequest(t, err, fieldName)
	}

	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Odd", Type: "blocked"}); err == nil {
		t.Fatal("bogus type accepted")
	} else {
		wantBadRequest(t, err, fieldType)
	}

	// Backlog joins the axis: a plain backlog status and a holding one are
	// both legal — parked work may hold its subtree.
	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Icebox", Type: "backlog"}); err != nil {
		t.Fatalf("create backlog: %v", err)
	}
	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Blocked parking", Type: "backlog", Blocking: true}); err != nil {
		t.Fatalf("create blocking backlog: %v", err)
	}

	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Stuck", Type: "done", Blocking: true}); err == nil {
		t.Fatal("blocking done accepted")
	} else {
		wantBadRequest(t, err, fieldBlocking)
	}
	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Abandoned hold", Type: "cancelled", Blocking: true}); err == nil {
		t.Fatal("blocking cancelled accepted")
	} else {
		wantBadRequest(t, err, fieldBlocking)
	}

	// Duplicate names refuse case-insensitively among live statuses — the
	// seeded "Todo" answers for "todo", and a name taken while archived
	// does not block reuse.
	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "todo", Type: "open"}); err == nil {
		t.Fatal("case-insensitive duplicate accepted")
	} else {
		wantBadRequest(t, err, fieldName)
	}
}

func TestUpdateStatusRules(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)
	onHold := statusByName(t, repo, "On hold")
	done := statusByName(t, repo, "Done")

	if _, err := repo.UpdateStatus(ctx, onHold.ID, models.UpdateStatusRequest{}); err == nil {
		t.Fatal("empty patch accepted")
	} else {
		wantBadRequest(t, err, "")
	}

	renamed, err := repo.UpdateStatus(ctx, onHold.ID, models.UpdateStatusRequest{Name: strPtr("Parked")})
	if err != nil {
		t.Fatalf("rename: %v", err)
	}
	if renamed.Name != "Parked" {
		t.Fatalf("name = %q, want Parked", renamed.Name)
	}

	if _, err := repo.UpdateStatus(ctx, onHold.ID, models.UpdateStatusRequest{Name: strPtr("todo")}); err == nil {
		t.Fatal("case-insensitive duplicate rename accepted")
	} else {
		wantBadRequest(t, err, fieldName)
	}

	if _, err := repo.UpdateStatus(ctx, done.ID, models.UpdateStatusRequest{Blocking: boolPtr(true)}); err == nil {
		t.Fatal("blocking a done status accepted")
	} else {
		wantBadRequest(t, err, fieldBlocking)
	}

	if _, err := repo.UpdateStatus(ctx, done.ID, models.UpdateStatusRequest{Type: strPtr("nope")}); err == nil {
		t.Fatal("bogus type accepted")
	} else {
		wantBadRequest(t, err, fieldType)
	}

	// A type flip carries the completed_at maintenance: off done clears the
	// stamp (a cancelled row never keeps one), onto done grants one — the
	// performance time-series reads it.
	task, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Flip me", StatusID: done.ID})
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if task.Task.CompletedAt == nil {
		t.Fatalf("task born done lacks completed_at: %+v", task.Task)
	}
	if _, err := repo.UpdateStatus(ctx, done.ID, models.UpdateStatusRequest{Type: strPtr("cancelled")}); err != nil {
		t.Fatalf("retype: %v", err)
	}
	if got := taskByTitle(t, repo, "Flip me"); got.CompletedAt != nil {
		t.Fatalf("completed_at = %q after done→cancelled flip, want cleared", *got.CompletedAt)
	}

	extra, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Extra", Type: "open"})
	if err != nil {
		t.Fatalf("create extra: %v", err)
	}
	if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Promote me", StatusID: extra.ID}); err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := repo.UpdateStatus(ctx, extra.ID, models.UpdateStatusRequest{Type: strPtr("done")}); err != nil {
		t.Fatalf("retype to done: %v", err)
	}
	if got := taskByTitle(t, repo, "Promote me"); got.CompletedAt == nil {
		t.Fatal("onto-done flip did not stamp completed_at")
	}
}

func TestArchiveStatusGuardsAndRanks(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)

	// Done is the last of its type — it refuses (completion resolves one).
	done := statusByName(t, repo, "Done")
	if err := repo.ArchiveStatus(ctx, done.ID, ""); err == nil {
		t.Fatal("archive Done accepted")
	} else if _, ok := models.IsConflict(err); !ok {
		t.Fatalf("archive Done err = %v, want last-of-type conflict", err)
	}

	// Backlog is the capture target — the last one refuses.
	backlog := statusByName(t, repo, "Backlog")
	if err := repo.ArchiveStatus(ctx, backlog.ID, ""); err == nil {
		t.Fatal("archive last backlog accepted")
	} else if _, ok := models.IsConflict(err); !ok {
		t.Fatalf("archive last backlog err = %v, want last-of-type conflict", err)
	}

	// Open statuses archive freely down to zero — nothing resolves an open
	// status (the ladder displays work, it never resolves a row).
	for _, name := range []string{"On hold", "Doing", "Todo"} {
		st := statusByName(t, repo, name)
		if err := repo.ArchiveStatus(ctx, st.ID, ""); err != nil {
			t.Fatalf("archive %s: %v", name, err)
		}
	}

	// Cancelled has no guard — nothing resolves one.
	cancelled, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Abandoned", Type: "cancelled"})
	if err != nil {
		t.Fatalf("create cancelled: %v", err)
	}
	if err := repo.ArchiveStatus(ctx, cancelled.ID, ""); err != nil {
		t.Fatalf("archive cancelled: %v", err)
	}

	// Ranks stayed dense through every archive: Backlog and Done survive
	// (the capture target and the completion target), at 1 and 2.
	statuses, err := repo.ListStatuses(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(statuses) != 2 || statuses[0].Name != "Backlog" || statuses[0].Rank != 1 || statuses[1].Name != "Done" || statuses[1].Rank != 2 {
		t.Fatalf("live = %+v, want [Backlog rank 1, Done rank 2]", statuses)
	}
}

func TestArchiveReassignSemantics(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)

	// A second doing-status so the seeded Doing is not the last of its type.
	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Deep work", Type: "open"}); err != nil {
		t.Fatalf("create deep work: %v", err)
	}
	inbox, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Inbox", Type: "open"})
	if err != nil {
		t.Fatalf("create inbox: %v", err)
	}
	if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "On doing", StatusID: statusByName(t, repo, "Doing").ID}); err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "On inbox", StatusID: inbox.ID}); err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Born done", StatusID: idStatusDone}); err != nil {
		t.Fatalf("create born-done: %v", err)
	}
	if got := taskByTitle(t, repo, "Born done"); got.CompletedAt == nil {
		t.Fatal("task born done lacks completed_at")
	}

	// An unknown or self target refuses before anything moves.
	doing := statusByName(t, repo, "Doing")
	if err := repo.ArchiveStatus(ctx, inbox.ID, "no-such-status"); err == nil {
		t.Fatal("unknown target accepted")
	} else {
		wantBadRequest(t, err, fieldReassign)
	}
	if err := repo.ArchiveStatus(ctx, inbox.ID, inbox.ID); err == nil {
		t.Fatal("self target accepted")
	} else {
		wantBadRequest(t, err, fieldReassign)
	}

	// Empty target: the create-default resolution (non-blocking backlog,
	// lowest rank) — never the status being archived.
	if err := repo.ArchiveStatus(ctx, doing.ID, ""); err != nil {
		t.Fatalf("archive doing: %v", err)
	}
	if got := taskByTitle(t, repo, "On doing"); got.StatusID != idStatusBacklog {
		t.Fatalf("task status = %q, want the backlog default %q", got.StatusID, idStatusBacklog)
	}
	if n := countTasksOn(t, repo, doing.ID); n != 0 {
		t.Fatalf("%d tasks still reference the archived status", n)
	}

	// Explicit target: a done target stamps the moved task — the stamp
	// follows the target's type, same rule as a task-level status write.
	if err := repo.ArchiveStatus(ctx, inbox.ID, idStatusDone); err != nil {
		t.Fatalf("archive inbox: %v", err)
	}
	if got := taskByTitle(t, repo, "On inbox"); got.StatusID != idStatusDone || got.CompletedAt == nil {
		t.Fatalf("reassigned task = %+v, want done status with completed_at", got)
	}
	if n := countTasksOn(t, repo, inbox.ID); n != 0 {
		t.Fatalf("%d tasks still reference the archived status", n)
	}
}

func TestRestoreStatus(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)

	onHold := statusByName(t, repo, "On hold")
	if err := repo.ArchiveStatus(ctx, onHold.ID, ""); err != nil {
		t.Fatalf("archive: %v", err)
	}

	restored, err := repo.RestoreStatus(ctx, onHold.ID)
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if restored.Rank != 4 {
		t.Fatalf("restored rank = %d, want its former 4", restored.Rank)
	}
	statuses, _ := repo.ListStatuses(ctx)
	want := []string{"Backlog", "Todo", "Doing", "On hold", "Done"}
	for i, st := range statuses {
		if st.Name != want[i] || st.Rank != i+1 {
			t.Fatalf("after restore statuses[%d] = %q rank %d, want %q rank %d", i, st.Name, st.Rank, want[i], i+1)
		}
	}

	// Restoring a live row or an unknown id is a 404-class miss.
	if _, err := repo.RestoreStatus(ctx, onHold.ID); !errors.Is(err, models.ErrStatusNotFound) {
		t.Fatalf("restore live = %v, want ErrStatusNotFound", err)
	}
	if _, err := repo.RestoreStatus(ctx, "missing"); !errors.Is(err, models.ErrStatusNotFound) {
		t.Fatalf("restore missing = %v, want ErrStatusNotFound", err)
	}

	// A live name taken while archived refuses the restore — no two live
	// statuses share a name, whatever the order of events.
	if err := repo.ArchiveStatus(ctx, onHold.ID, ""); err != nil {
		t.Fatalf("re-archive: %v", err)
	}
	if _, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "on hold", Type: "open"}); err != nil {
		t.Fatalf("create replacement: %v", err)
	}
	if _, err := repo.RestoreStatus(ctx, onHold.ID); err == nil {
		t.Fatal("restore over a live duplicate accepted")
	} else {
		wantBadRequest(t, err, fieldName)
	}
}

func TestReorderStatuses(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)

	todo := statusByName(t, repo, "Todo")
	doing := statusByName(t, repo, "Doing")
	onHold := statusByName(t, repo, "On hold")
	done := statusByName(t, repo, "Done")
	backlog := statusByName(t, repo, "Backlog")

	reordered, err := repo.ReorderStatuses(ctx, []string{done.ID, todo.ID, doing.ID, onHold.ID, backlog.ID})
	if err != nil {
		t.Fatalf("reorder: %v", err)
	}
	want := []string{"Done", "Todo", "Doing", "On hold", "Backlog"}
	for i, st := range reordered {
		if st.Name != want[i] || st.Rank != i+1 {
			t.Fatalf("reordered[%d] = %q rank %d, want %q rank %d", i, st.Name, st.Rank, want[i], i+1)
		}
	}

	for name, order := range map[string][]string{
		"missing":   {done.ID, todo.ID, doing.ID, onHold.ID},
		"foreign":   {done.ID, todo.ID, doing.ID, onHold.ID, backlog.ID, "no-such-id"},
		"duplicate": {done.ID, todo.ID, doing.ID, onHold.ID, backlog.ID, todo.ID},
		"empty":     nil,
	} {
		if _, err := repo.ReorderStatuses(ctx, order); err == nil {
			t.Fatalf("%s order accepted", name)
		} else {
			wantBadRequest(t, err, fieldOrder)
		}
	}
}

func TestCreateDefaultPrefersNonBlocking(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)

	waiting, err := repo.CreateStatus(ctx, models.CreateStatusRequest{Name: "Waiting", Type: "backlog", Blocking: true})
	if err != nil {
		t.Fatalf("create waiting: %v", err)
	}

	// A blocking backlog-status ranked first does not become the default:
	// new work is never born held.
	statuses, err := repo.ListStatuses(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	order := []string{waiting.ID}
	for _, st := range statuses {
		if st.ID != waiting.ID {
			order = append(order, st.ID)
		}
	}
	if _, err := repo.ReorderStatuses(ctx, order); err != nil {
		t.Fatalf("reorder: %v", err)
	}
	task, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "No status named"})
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if task.Task.StatusID != idStatusBacklog {
		t.Fatalf("default status = %q, want the non-blocking backlog %q", task.Task.StatusID, idStatusBacklog)
	}

	// Archive the only NON-blocking backlog status: what remains blocks,
	// and the fallback lands on the holding backlog status rather than
	// failing — new work is born parked, and only as a last resort held.
	if err := repo.ArchiveStatus(ctx, idStatusBacklog, waiting.ID); err != nil {
		t.Fatalf("archive backlog: %v", err)
	}
	fallback, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Fallback landing"})
	if err != nil {
		t.Fatalf("create task after archive: %v", err)
	}
	if fallback.Task.StatusID != waiting.ID {
		t.Fatalf("fallback default = %q, want %q", fallback.Task.StatusID, waiting.ID)
	}
}

func TestStatusDescriptionAndColor(t *testing.T) {
	ctx := context.Background()
	repo := setupTestTasks(t)

	created, err := repo.CreateStatus(ctx, models.CreateStatusRequest{
		Name: "Review", Type: "open", Description: "Second pair of eyes", Color: "#12ab34",
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if created.Description != "Second pair of eyes" || created.Color != "#12ab34" {
		t.Fatalf("created = %+v, want description and color carried", created)
	}
	if got := statusByName(t, repo, "Review"); got.Description != "Second pair of eyes" || got.Color != "#12ab34" {
		t.Fatalf("read back = %+v, want the written description and color", got)
	}

	// A patch replaces each field; "" on color clears back to the derived
	// default (NULL in the column), and an unrelated patch keeps both.
	desc := "Tightened wording"
	color := ""
	patched, err := repo.UpdateStatus(ctx, created.ID, models.UpdateStatusRequest{Description: &desc, Color: &color})
	if err != nil {
		t.Fatalf("patch: %v", err)
	}
	if patched.Description != "Tightened wording" || patched.Color != "" {
		t.Fatalf("patched = %+v, want updated description and cleared color", patched)
	}

	name := "Peer review"
	kept, err := repo.UpdateStatus(ctx, created.ID, models.UpdateStatusRequest{Name: &name})
	if err != nil {
		t.Fatalf("rename: %v", err)
	}
	if kept.Description != "Tightened wording" || kept.Color != "" || kept.Name != "Peer review" {
		t.Fatalf("after rename = %+v, want the description kept and the name applied", kept)
	}
}
