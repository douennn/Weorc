package services

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/repository"
)

// newTestServices boots the service set over a fresh migrated in-memory
// database. The db is returned so a test can close it and force an
// infrastructure failure.
func newTestServices(t *testing.T, logger *slog.Logger) (*Set, *sql.DB) {
	t.Helper()
	db, err := database.NewDatabase(context.Background(), logger, ":memory:")
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return New(repository.New(db, logger), logger), db
}

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func ptr[T any](v T) *T { return &v }

// TestAsRefusalClassification pins the error → refusal mapping the whole
// API contract rests on: domain outcomes become refusals, anything else is
// infrastructure (ok=false).
func TestAsRefusalClassification(t *testing.T) {
	// check classifies err against want: the expected refusal, or nil for
	// the infrastructure path (ok=false).
	check := func(t *testing.T, err error, notFoundMsg string, want *Refusal) {
		t.Helper()
		refusal, ok := AsRefusal(err, notFoundMsg)
		if want == nil {
			if ok {
				t.Fatalf("AsRefusal ok = true (refusal: %+v), want infrastructure", refusal)
			}
			return
		}
		if !ok {
			t.Fatalf("AsRefusal ok = false, want refusal %+v", want)
		}
		if refusal.Code != want.Code || refusal.Message != want.Message || refusal.Field != want.Field {
			t.Fatalf("refusal = %+v, want %+v", refusal, want)
		}
	}

	t.Run("task not found carries the caller's message", func(t *testing.T) {
		check(t, models.ErrNotFound, "no such task", &Refusal{Code: models.CodeNotFound, Message: "no such task"})
	})

	t.Run("goal not found carries the caller's message", func(t *testing.T) {
		check(t, models.ErrGoalNotFound, "no such goal", &Refusal{Code: models.CodeNotFound, Message: "no such goal"})
	})

	t.Run("status not found carries the caller's message", func(t *testing.T) {
		check(t, models.ErrStatusNotFound, "no such status", &Refusal{Code: models.CodeNotFound, Message: "no such status"})
	})

	t.Run("conflict keeps its code and message", func(t *testing.T) {
		check(t, models.NewConflict("open_children", "subtree still has open work"), "",
			&Refusal{Code: "open_children", Message: "subtree still has open work"})
	})

	t.Run("validation keeps code, message, and field", func(t *testing.T) {
		check(t, &models.BadRequestError{Code: models.CodeValidation, Message: "title is required", Field: "title"}, "",
			&Refusal{Code: models.CodeValidation, Message: "title is required", Field: "title"})
	})

	t.Run("infrastructure is not a refusal", func(t *testing.T) {
		check(t, errors.New("sql: database is closed"), "", nil)
	})
}

// TestTaskMutationRefusals pins the mutation contract: expected outcomes
// arrive as refusals in the result with a nil error (the bindings clients
// branch on them), never as Go errors.
func TestTaskMutationRefusals(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())
	ctx := context.Background()

	t.Run("missing task is a not-found refusal", func(t *testing.T) {
		res, err := svc.Tasks.PatchTask(ctx, "01JTMISSING0000000000000000", models.UpdateTaskRequest{Title: ptr("x")})
		if err != nil {
			t.Fatalf("PatchTask error = %v, want nil (refusal carries the outcome)", err)
		}
		if res.Refusal == nil || res.Refusal.Code != models.CodeNotFound || res.Refusal.Message != "no such task" {
			t.Fatalf("refusal = %+v, want not_found / no such task", res.Refusal)
		}
	})

	t.Run("validation is a refusal with its field", func(t *testing.T) {
		res, err := svc.Tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "   "})
		if err != nil {
			t.Fatalf("CreateTask error = %v, want nil (refusal carries the outcome)", err)
		}
		if res.Refusal == nil || res.Refusal.Code != models.CodeValidation || res.Refusal.Field != "title" {
			t.Fatalf("refusal = %+v, want validation / field=title", res.Refusal)
		}
	})
}

// TestCatalogConflictRefusal pins a repository conflict arriving as a
// refusal: archiving the only done status is the last-of-type conflict.
func TestCatalogConflictRefusal(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())
	ctx := context.Background()

	list, err := svc.Catalog.ListStatuses(ctx)
	if err != nil {
		t.Fatalf("ListStatuses: %v", err)
	}
	var doneID string
	for _, st := range list.Statuses {
		if st.Name == "Done" {
			doneID = st.ID
		}
	}
	if doneID == "" {
		t.Fatal("seeded Done status not found")
	}

	res, err := svc.Catalog.ArchiveStatus(ctx, doneID, "")
	if err != nil {
		t.Fatalf("ArchiveStatus error = %v, want nil (refusal carries the outcome)", err)
	}
	if res.Refusal == nil || res.Refusal.Code != "last_of_type" {
		t.Fatalf("refusal = %+v, want last_of_type", res.Refusal)
	}
}

// TestGoalDuplicateNameRefusal pins a validation refusal on the goal
// service (unique live name).
func TestGoalDuplicateNameRefusal(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())
	ctx := context.Background()

	first, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "ship", Color: "#fff"})
	if err != nil || first.Refusal != nil {
		t.Fatalf("first CreateGoal = %+v, %v; want a goal", first, err)
	}

	second, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "ship", Color: "#000"})
	if err != nil {
		t.Fatalf("second CreateTask error = %v, want nil (refusal carries the outcome)", err)
	}
	if second.Refusal == nil || second.Refusal.Code != models.CodeValidation || second.Refusal.Field != "name" {
		t.Fatalf("refusal = %+v, want validation / field=name", second.Refusal)
	}
}

// TestQueryErrorsStayErrors pins the query contract: queries return
// (T, error) — a missing entity rides the error channel, never a refusal
// value. Only mutations carry refusals in their result.
func TestQueryErrorsStayErrors(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())

	notes, err := svc.Tasks.ListNotes(context.Background(), "01JTMISSING0000000000000000")
	if !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("ListNotes error = %v, want ErrNotFound", err)
	}
	if notes != nil {
		t.Fatalf("notes = %v, want nil", notes)
	}
}

// TestListTasksEmptyIsSlice pins the nil→[] shaping: an empty tree answers
// [] (not null) so the bindings payload stays an array.
func TestListTasksEmptyIsSlice(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())

	records, err := svc.Tasks.ListTasks(context.Background())
	if err != nil {
		t.Fatalf("ListTasks: %v", err)
	}
	if records == nil || len(records) != 0 {
		t.Fatalf("records = %#v, want non-nil empty slice", records)
	}
}

// TestInfraFailureIsErrorAndLogged pins the split's other half: a closed
// database is infrastructure — returned as an error (bindings reject),
// never wrapped in a refusal — and it is logged, while
// expected refusals are silent.
func TestInfraFailureIsErrorAndLogged(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	svc, db := newTestServices(t, logger)
	ctx := context.Background()

	// A refusal is an answer, not a failure: nothing logged.
	// (The buffer is reset past setup: the database connect logs an INFO line.)
	logBuf.Reset()
	if res, err := svc.Tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "   "}); err != nil || res.Refusal == nil {
		t.Fatalf("CreateTask = %+v, %v; want a validation refusal", res, err)
	}
	if logBuf.Len() != 0 {
		t.Fatalf("refusal logged: %s", logBuf.String())
	}

	if err := db.Close(); err != nil {
		t.Fatalf("close database: %v", err)
	}
	res, err := svc.Tasks.PatchTask(ctx, "01JTMISSING0000000000000000", models.UpdateTaskRequest{Title: ptr("x")})
	if err == nil {
		t.Fatal("PatchTask on a closed database: want an infrastructure error")
	}
	if res.Refusal != nil {
		t.Fatalf("refusal = %+v, want nil (infrastructure rides the error channel)", res.Refusal)
	}
	if !strings.Contains(logBuf.String(), "patch task failed") {
		t.Fatalf("infrastructure failure not logged: %s", logBuf.String())
	}
}

// TestListGoalsShapesAndOrders pins the list contract: an empty world
// answers a non-nil slice (the bindings payload stays an array), and
// live goals come back ordered by name — the order every goal surface
// renders.
func TestListGoalsShapesAndOrders(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())
	ctx := context.Background()

	empty, err := svc.Goals.ListGoals(ctx)
	if err != nil {
		t.Fatalf("ListGoals: %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("empty ListGoals = %#v, want non-nil empty slice", empty)
	}

	if res, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "zebra", Color: "#111111"}); err != nil || res.Refusal != nil {
		t.Fatalf("CreateGoal(zebra) = %+v, %v; want a goal", res, err)
	}
	if res, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "alpha", Color: "#222222"}); err != nil || res.Refusal != nil {
		t.Fatalf("CreateGoal(alpha) = %+v, %v; want a goal", res, err)
	}

	goals, err := svc.Goals.ListGoals(ctx)
	if err != nil {
		t.Fatalf("ListGoals: %v", err)
	}
	if len(goals) != 2 || goals[0].Name != "alpha" || goals[1].Name != "zebra" {
		t.Fatalf("ListGoals = %+v, want name order [alpha zebra]", goals)
	}
	if goals[0].Color != "#222222" {
		t.Fatalf("alpha color = %q, want #222222", goals[0].Color)
	}
}

// TestGoalUpdatePinsRefusals pins the update contract: a rename+recolor
// lands and reads back through the list, while an empty patch and a
// missing goal arrive as refusals in the result (nil error) — the
// bindings clients branch on them, never catch them.
func TestGoalUpdatePinsRefusals(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())
	ctx := context.Background()

	created, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "ship", Color: "#fff"})
	if err != nil || created.Refusal != nil {
		t.Fatalf("CreateGoal = %+v, %v; want a goal", created, err)
	}
	id := created.Goal.ID

	updated, err := svc.Goals.UpdateGoal(ctx, id, models.UpdateGoalRequest{Name: ptr("voyage"), Color: ptr("#0000ff")})
	if err != nil || updated.Refusal != nil {
		t.Fatalf("UpdateGoal = %+v, %v; want the updated goal", updated, err)
	}
	if updated.Goal.Name != "voyage" || updated.Goal.Color != "#0000ff" {
		t.Fatalf("updated goal = %+v, want voyage/#0000ff", updated.Goal)
	}
	goals, err := svc.Goals.ListGoals(ctx)
	if err != nil || len(goals) != 1 || goals[0].Name != "voyage" {
		t.Fatalf("ListGoals after rename = %+v, %v; want [voyage]", goals, err)
	}

	empty, err := svc.Goals.UpdateGoal(ctx, id, models.UpdateGoalRequest{})
	if err != nil {
		t.Fatalf("empty UpdateGoal error = %v, want nil (refusal carries the outcome)", err)
	}
	if empty.Refusal == nil || empty.Refusal.Code != models.CodeValidation || empty.Refusal.Message != "empty patch" {
		t.Fatalf("empty patch refusal = %+v, want validation / empty patch", empty.Refusal)
	}

	missing, err := svc.Goals.UpdateGoal(ctx, "01JTMISSING0000000000000000", models.UpdateGoalRequest{Name: ptr("x")})
	if err != nil {
		t.Fatalf("missing UpdateGoal error = %v, want nil (refusal carries the outcome)", err)
	}
	if missing.Refusal == nil || missing.Refusal.Code != models.CodeNotFound || missing.Refusal.Message != "no such goal" {
		t.Fatalf("missing refusal = %+v, want not_found / no such goal", missing.Refusal)
	}
}

// TestDeleteGoalArchivesAndRefuses pins delete = archive: the goal
// leaves the live list, and a missing (or already-deleted) id answers a
// not-found refusal instead of an error.
func TestDeleteGoalArchivesAndRefuses(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())
	ctx := context.Background()

	created, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "temp", Color: "#fff"})
	if err != nil || created.Refusal != nil {
		t.Fatalf("CreateGoal = %+v, %v; want a goal", created, err)
	}

	del, err := svc.Goals.DeleteGoal(ctx, created.Goal.ID)
	if err != nil || del.Refusal != nil || !del.Deleted {
		t.Fatalf("DeleteGoal = %+v, %v; want {deleted: true}", del, err)
	}
	goals, err := svc.Goals.ListGoals(ctx)
	if err != nil || len(goals) != 0 {
		t.Fatalf("ListGoals after delete = %+v, %v; want empty", goals, err)
	}

	again, err := svc.Goals.DeleteGoal(ctx, created.Goal.ID)
	if err != nil {
		t.Fatalf("second DeleteGoal error = %v, want nil (refusal carries the outcome)", err)
	}
	if again.Refusal == nil || again.Refusal.Code != models.CodeNotFound || again.Refusal.Message != "no such goal" {
		t.Fatalf("second delete refusal = %+v, want not_found / no such goal", again.Refusal)
	}
}

// TestUnarchiveGoalRestoresAndGuards pins the delete-undo surface: a
// deleted goal returns to the live list, a missing id refuses not_found,
// and a name reused while archived refuses with the same validation
// create answers (the capture #tag resolution must stay unambiguous).
func TestUnarchiveGoalRestoresAndGuards(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())
	ctx := context.Background()

	// Happy: delete → gone → unarchive → back.
	beta, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "beta", Color: "#fff"})
	if err != nil || beta.Refusal != nil {
		t.Fatalf("CreateGoal(beta) = %+v, %v; want a goal", beta, err)
	}
	if del, err := svc.Goals.DeleteGoal(ctx, beta.Goal.ID); err != nil || !del.Deleted {
		t.Fatalf("DeleteGoal(beta) = %+v, %v", del, err)
	}
	restored, err := svc.Goals.UnarchiveGoal(ctx, beta.Goal.ID)
	if err != nil || restored.Refusal != nil || restored.Goal.Name != "beta" {
		t.Fatalf("UnarchiveGoal(beta) = %+v, %v; want the goal back", restored, err)
	}
	if goals, err := svc.Goals.ListGoals(ctx); err != nil || len(goals) != 1 || goals[0].Name != "beta" {
		t.Fatalf("ListGoals after restore = %+v, %v; want [beta]", goals, err)
	}

	// Missing id → not_found.
	missing, err := svc.Goals.UnarchiveGoal(ctx, "01JTMISSING0000000000000000")
	if err != nil {
		t.Fatalf("missing UnarchiveGoal error = %v, want nil (refusal carries the outcome)", err)
	}
	if missing.Refusal == nil || missing.Refusal.Code != models.CodeNotFound || missing.Refusal.Message != "no such goal" {
		t.Fatalf("missing refusal = %+v, want not_found / no such goal", missing.Refusal)
	}

	// Name reused while archived → the same validation create answers.
	gamma, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "gamma", Color: "#fff"})
	if err != nil || gamma.Refusal != nil {
		t.Fatalf("CreateGoal(gamma) = %+v, %v; want a goal", gamma, err)
	}
	if del, err := svc.Goals.DeleteGoal(ctx, gamma.Goal.ID); err != nil || !del.Deleted {
		t.Fatalf("DeleteGoal(gamma) = %+v, %v", del, err)
	}
	reused, err := svc.Goals.CreateGoal(ctx, models.CreateGoalRequest{Name: "gamma", Color: "#000"})
	if err != nil || reused.Refusal != nil {
		t.Fatalf("CreateGoal(gamma) after delete = %+v, %v; want the name free again", reused, err)
	}
	clash, err := svc.Goals.UnarchiveGoal(ctx, gamma.Goal.ID)
	if err != nil {
		t.Fatalf("clashing UnarchiveGoal error = %v, want nil (refusal carries the outcome)", err)
	}
	if clash.Refusal == nil || clash.Refusal.Code != models.CodeValidation || clash.Refusal.Field != "name" ||
		clash.Refusal.Message != "a goal with this name already exists" {
		t.Fatalf("clash refusal = %+v, want validation / name / already-exists copy", clash.Refusal)
	}
}

// TestListSizesServesSeededDefaults pins the size list the deep-edit
// picker and the tree's size badges read: the migrations' five defaults
// (00001's four plus 00002's XS),
// non-nil, points ascending — the order the picker offers.
func TestListSizesServesSeededDefaults(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())

	sizes, err := svc.Catalog.ListSizes(context.Background())
	if err != nil {
		t.Fatalf("ListSizes: %v", err)
	}
	want := []struct {
		name   string
		points int
	}{{"XS", 1}, {"S", 2}, {"M", 3}, {"L", 5}, {"XL", 8}}
	if len(sizes) != len(want) {
		t.Fatalf("ListSizes = %+v, want the five seeded defaults", sizes)
	}
	for i, w := range want {
		if sizes[i].Name != w.name || sizes[i].Points != w.points {
			t.Fatalf("sizes[%d] = %+v, want %s/%d", i, sizes[i], w.name, w.points)
		}
	}
}

// TestResultJSONShape pins the wire formats the bindings consume:
// refusals ride a `refusal` key when present and
// vanish entirely when absent (omitempty keeps the flat acknowledgments
// byte-identical). Every envelope type gets the same two checks — a
// dropped omitempty, or an error-shaped field riding the envelope, fails
// the zero-value half; a renamed or reshaped refusal key fails the first.
func TestResultJSONShape(t *testing.T) {
	// envelope asserts the refusal contract for one result type:
	// withRefusal must carry the exact refusal shape, zero (what a failed
	// call returns beside its infrastructure error) must carry no
	// refusal key at all.
	envelope := func(t *testing.T, name, withRefusal, zero string) {
		t.Helper()
		if !strings.Contains(withRefusal, `"refusal":{"code":"validation","message":"title is required","field":"title"}`) {
			t.Fatalf("%s refusal shape = %s", name, withRefusal)
		}
		if strings.Contains(zero, "refusal") {
			t.Fatalf("%s zero value carries a refusal key: %s", name, zero)
		}
	}

	refusal := &Refusal{Code: models.CodeValidation, Message: "title is required", Field: "title"}
	marshal := func(v any) string {
		t.Helper()
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		return string(b)
	}

	envelope(t, "TaskMutationResult",
		marshal(TaskMutationResult{Refusal: refusal}),
		marshal(TaskMutationResult{}))
	envelope(t, "NoteResult",
		marshal(NoteResult{Refusal: refusal}),
		marshal(NoteResult{}))
	envelope(t, "LogEntryResult",
		marshal(LogEntryResult{Refusal: refusal}),
		marshal(LogEntryResult{}))
	envelope(t, "StatusResult",
		marshal(StatusResult{Refusal: refusal}),
		marshal(StatusResult{}))
	envelope(t, "ArchiveResult",
		marshal(ArchiveResult{Refusal: refusal}),
		marshal(ArchiveResult{}))
	envelope(t, "ReorderResult",
		marshal(ReorderResult{Refusal: refusal}),
		marshal(ReorderResult{}))
	envelope(t, "GoalResult",
		marshal(GoalResult{Refusal: refusal}),
		marshal(GoalResult{}))
	envelope(t, "DeleteResult",
		marshal(DeleteResult{Refusal: refusal}),
		marshal(DeleteResult{}))

	// The flat acknowledgments stay byte-identical: a success carries no
	// refusal key, and the delete ack is exactly {deleted: true}.
	successJSON := marshal(TaskMutationResult{Task: models.MutationResponse{Swept: []models.TaskRecord{}}})
	if strings.Contains(successJSON, "refusal") {
		t.Fatalf("success carries a refusal key: %s", successJSON)
	}
	if ack := marshal(DeleteResult{Deleted: true}); ack != `{"deleted":true}` {
		t.Fatalf("delete ack = %s, want {\"deleted\":true}", ack)
	}
}

// TestEveryServiceMethodIsTested closes the hole the per-package floor
// can't see: a percentage passes while individual methods go dead (five
// did — ListSizes, ListGoals, UpdateGoal, DeleteGoal, UnarchiveGoal,
// untested at ANY layer). Every exported method on the three services
// must be called from some Go test in the repo; an added method with no
// test anywhere fails here before the floor even notices. Thin wrappers
// whose repository twin carries the logic count — that split is ruled on
// the map ticket; each writeX classification branch is pinned separately.
func TestEveryServiceMethodIsTested(t *testing.T) {
	var testSrc strings.Builder
	seen := 0
	err := filepath.WalkDir(repoRoot(t), func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			// Where non-Go trees live; no test file can be under them.
			switch d.Name() {
			case "frontend", "e2e", "bin", "docs", "build", ".git", ".task", ".data", ".scratch", ".agents", "node_modules":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, "_test.go") {
			return nil
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("read %s: %w", path, err)
		}
		testSrc.Write(src)
		seen++
		return nil
	})
	if err != nil {
		t.Fatalf("walk test files: %v", err)
	}
	if seen == 0 {
		t.Fatal("no test files found in the repo")
	}
	sources := testSrc.String()

	for _, svc := range []any{&TaskService{}, &CatalogService{}, &GoalService{}, &SystemService{}} {
		typ := reflect.TypeOf(svc)
		for i := 0; i < typ.NumMethod(); i++ {
			method := typ.Method(i).Name
			// Dot-prefix + paren: an exact call site, so List never
			// matches ListTasks.
			if !strings.Contains(sources, "."+method+"(") {
				t.Errorf("%s.%s is never called from any Go test", typ.Elem().Name(), method)
			}
		}
	}
}

// repoRoot walks up from the package dir to the module root (the
// directory carrying go.mod).
func repoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("go.mod not found above the package dir")
		}
		dir = parent
	}
}
