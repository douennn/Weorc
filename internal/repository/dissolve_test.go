package repository

import (
	"context"
	"errors"
	"testing"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/utilities"
)

// rawTaskRow reads a row straight from the table — archived rows are out
// of every display read, and these tests assert on them. An empty parent
// means top level.
func rawTaskRow(t *testing.T, r *Repository, id string) (parentID string, archived bool) {
	t.Helper()
	var p, a any
	if err := r.db.QueryRow(`SELECT parent_id, archived_at FROM tasks WHERE id = ?`, id).Scan(&p, &a); err != nil {
		t.Fatalf("raw read %s: %v", id, err)
	}
	if s, ok := p.(string); ok {
		parentID = s
	}
	return parentID, a != nil
}

// TestGroupedArchiveRestore pins the operation-group rule: a cascade only
// brings back the rows it archived itself — a child archived earlier stays
// archived through the parent's undo (the pre-existing resurrection edge).
func TestGroupedArchiveRestore(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)
	tasks.now = advancingClock()
	t.Cleanup(func() { tasks.now = utilities.NowISO })

	parent, err := tasks.CreateTask(ctx, testTaskInput("Parent", "", ""))
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	pre, err := tasks.CreateTask(ctx, testTaskInput("Already gone", parent.Task.ID, ""))
	if err != nil {
		t.Fatalf("create pre-archived: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, pre.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("archive child: %v", err)
	}
	stays, err := tasks.CreateTask(ctx, testTaskInput("Stays", parent.Task.ID, ""))
	if err != nil {
		t.Fatalf("create stays: %v", err)
	}

	// Cascade over the pre-archived child, then undo it.
	if _, err := tasks.UpdateTask(ctx, parent.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("cascade archive: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, parent.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(false)}); err != nil {
		t.Fatalf("restore: %v", err)
	}

	live, err := tasks.ListTasks(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	got := map[string]bool{}
	for _, rec := range live {
		got[rec.ID] = true
	}
	if !got[parent.Task.ID] || !got[stays.Task.ID] {
		t.Fatalf("undo did not bring the cascade's own group back: %v", got)
	}
	if got[pre.Task.ID] {
		t.Fatal("undo resurrected a child archived before the cascade")
	}
	if _, archived := rawTaskRow(t, tasks, pre.Task.ID); !archived {
		t.Fatal("pre-archived child lost its archived_at")
	}

	// With the parent live again, the pre-archived child restores directly.
	if _, err := tasks.UpdateTask(ctx, pre.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(false)}); err != nil {
		t.Fatalf("direct restore of pre-archived child: %v", err)
	}
	live, err = tasks.ListTasks(ctx)
	if err != nil {
		t.Fatalf("list after direct restore: %v", err)
	}
	if len(live) != 3 {
		t.Fatalf("live after direct restore = %d, want 3", len(live))
	}
}

// TestRestoreOfLiveTaskIsNoop pins that restoring a LIVE row never
// resurrects its pre-archived children (NULL never matches the group).
func TestRestoreOfLiveTaskIsNoop(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	parent, err := tasks.CreateTask(ctx, testTaskInput("Parent", "", ""))
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	child, err := tasks.CreateTask(ctx, testTaskInput("Child", parent.Task.ID, ""))
	if err != nil {
		t.Fatalf("create child: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, child.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("archive child: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, parent.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(false)}); err != nil {
		t.Fatalf("restore live parent: %v", err)
	}
	if _, archived := rawTaskRow(t, tasks, child.Task.ID); !archived {
		t.Fatal("restoring a live parent resurrected its archived child")
	}
}

// TestDissolve pins the single-archive write: live children lift into the
// node's vacated place with their order preserved, archived descendants
// stay put under the node, and the grouped restore brings back the node
// alone.
func TestDissolve(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)
	tasks.now = advancingClock()
	t.Cleanup(func() { tasks.now = utilities.NowISO })

	g, err := tasks.CreateTask(ctx, testTaskInput("G", "", ""))
	if err != nil {
		t.Fatalf("create g: %v", err)
	}
	s, err := tasks.CreateTask(ctx, testTaskInput("S", g.Task.ID, ""))
	if err != nil {
		t.Fatalf("create s: %v", err)
	}
	n, err := tasks.CreateTask(ctx, testTaskInput("N", g.Task.ID, ""))
	if err != nil {
		t.Fatalf("create n: %v", err)
	}
	a, err := tasks.CreateTask(ctx, testTaskInput("A", n.Task.ID, ""))
	if err != nil {
		t.Fatalf("create a: %v", err)
	}
	b, err := tasks.CreateTask(ctx, testTaskInput("B", n.Task.ID, ""))
	if err != nil {
		t.Fatalf("create b: %v", err)
	}
	c, err := tasks.CreateTask(ctx, testTaskInput("C", n.Task.ID, ""))
	if err != nil {
		t.Fatalf("create c: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, c.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("archive c: %v", err)
	}

	var nPos string
	for _, rec := range mustList(t, tasks) {
		if rec.ID == n.Task.ID {
			nPos = rec.Position
		}
	}
	if nPos == "" {
		t.Fatal("n missing from the live tree before the dissolve")
	}

	if _, err := tasks.UpdateTask(ctx, n.Task.ID, models.UpdateTaskRequest{
		Archive: boolPtr(true), Dissolve: boolPtr(true),
	}); err != nil {
		t.Fatalf("dissolve: %v", err)
	}

	byID := map[string]models.TaskRecord{}
	for _, rec := range mustList(t, tasks) {
		byID[rec.ID] = rec
	}
	if _, ok := byID[n.Task.ID]; ok {
		t.Fatal("dissolved node still live")
	}
	sRec, aRec, bRec := byID[s.Task.ID], byID[a.Task.ID], byID[b.Task.ID]
	if aRec.ParentID == nil || *aRec.ParentID != g.Task.ID || bRec.ParentID == nil || *bRec.ParentID != g.Task.ID {
		t.Fatalf("live children not lifted to the grandparent: a=%v b=%v", aRec.ParentID, bRec.ParentID)
	}
	if sRec.Position >= aRec.Position || aRec.Position >= bRec.Position || bRec.Position >= nPos {
		t.Fatalf("lifted order broken: s=%q a=%q b=%q (n was %q)", sRec.Position, aRec.Position, bRec.Position, nPos)
	}
	cParent, cArchived := rawTaskRow(t, tasks, c.Task.ID)
	if cParent != n.Task.ID {
		t.Fatalf("archived descendant parent = %q, want to stay under n", cParent)
	}
	if !cArchived {
		t.Fatal("archived descendant lost its archived_at in the dissolve")
	}

	// Undo: the grouped restore brings the node back alone — the archived
	// tail stays archived, the lifted children stay where they are (the
	// client's replay moves them back, not the server).
	if _, err := tasks.UpdateTask(ctx, n.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(false)}); err != nil {
		t.Fatalf("restore dissolved node: %v", err)
	}
	byID = map[string]models.TaskRecord{}
	for _, rec := range mustList(t, tasks) {
		byID[rec.ID] = rec
	}
	if _, ok := byID[n.Task.ID]; !ok {
		t.Fatal("dissolved node did not come back")
	}
	if _, archived := rawTaskRow(t, tasks, c.Task.ID); !archived {
		t.Fatal("restore resurrected the pre-archived tail under the node")
	}
	if rec, ok := byID[a.Task.ID]; !ok || rec.ParentID == nil || *rec.ParentID != g.Task.ID {
		t.Fatal("server-side undo must not move the lifted children back — that is the replay's job")
	}
}

// TestDissolveLeafAndTopLevel covers the two degenerate shapes: a leaf
// dissolves to a plain archive, a top-level node lifts its children to the
// top level.
func TestDissolveLeafAndTopLevel(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	leaf, err := tasks.CreateTask(ctx, testTaskInput("Leaf", "", ""))
	if err != nil {
		t.Fatalf("create leaf: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, leaf.Task.ID, models.UpdateTaskRequest{
		Archive: boolPtr(true), Dissolve: boolPtr(true),
	}); err != nil {
		t.Fatalf("dissolve leaf: %v", err)
	}
	if len(mustList(t, tasks)) != 0 {
		t.Fatal("dissolved leaf should leave an empty live tree")
	}

	p, err := tasks.CreateTask(ctx, testTaskInput("P", "", ""))
	if err != nil {
		t.Fatalf("create p: %v", err)
	}
	k, err := tasks.CreateTask(ctx, testTaskInput("K", p.Task.ID, ""))
	if err != nil {
		t.Fatalf("create k: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, p.Task.ID, models.UpdateTaskRequest{
		Archive: boolPtr(true), Dissolve: boolPtr(true),
	}); err != nil {
		t.Fatalf("dissolve top-level: %v", err)
	}
	byID := map[string]models.TaskRecord{}
	for _, rec := range mustList(t, tasks) {
		byID[rec.ID] = rec
	}
	rec, ok := byID[k.Task.ID]
	if !ok {
		t.Fatal("lifted child disappeared")
	}
	if rec.ParentID != nil {
		t.Fatalf("lifted child parent = %q, want top level", *rec.ParentID)
	}
}

// TestDissolveRefusals pins the validation seam: an archived node is not
// in the live tree to dissolve, dissolve rides only with archived: true,
// and it never rides along with other fields.
func TestDissolveRefusals(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	gone, err := tasks.CreateTask(ctx, testTaskInput("Gone", "", ""))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := tasks.UpdateTask(ctx, gone.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
		t.Fatalf("archive: %v", err)
	}
	_, err = tasks.UpdateTask(ctx, gone.Task.ID, models.UpdateTaskRequest{
		Archive: boolPtr(true), Dissolve: boolPtr(true),
	})
	if !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("dissolve of an archived node = %v, want ErrNotFound", err)
	}

	live, err := tasks.CreateTask(ctx, testTaskInput("Live", "", ""))
	if err != nil {
		t.Fatalf("create live: %v", err)
	}
	_, err = tasks.UpdateTask(ctx, live.Task.ID, models.UpdateTaskRequest{Dissolve: boolPtr(true)})
	var bad *models.BadRequestError
	if !errors.As(err, &bad) || bad.Field != fieldDissolve {
		t.Fatalf("dissolve alone = %v, want BadRequest on %q", err, fieldDissolve)
	}
	_, err = tasks.UpdateTask(ctx, live.Task.ID, models.UpdateTaskRequest{
		Archive: boolPtr(true), Dissolve: boolPtr(true), Title: strPtr("Nope"),
	})
	if !errors.As(err, &bad) || bad.Field != "archived" {
		t.Fatalf("dissolve with another field = %v, want the archive-alone refusal", err)
	}
}

func mustList(t *testing.T, tasks *Repository) []models.TaskRecord {
	t.Helper()
	list, err := tasks.ListTasks(context.Background())
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	return list
}
