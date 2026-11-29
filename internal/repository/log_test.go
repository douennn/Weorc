package repository

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/utilities"
)

// Work Log contract: start+end UTC instants (pure time — no per-entry
// note; the journal owns prose), end>start, ≤24h, future intervals legal
// (planning IS logging), start >= task creation, no overlap,
// newest-start-first, edit keeps created_at, delete outright, archived
// tasks ACCEPT writes (backdating).
func TestWorkLog(t *testing.T) {
	ctx := context.Background()
	tasks := setupTestTasks(t)

	// One captured instant anchors every interval: subtests run
	// milliseconds apart, and recomputing "now" per call let wall-clock
	// drift turn intended adjacency (end == next start) into a hair
	// overlap the server honestly refused. Instants must land after the
	// task's backdated creation; past bands keep the overlap subtest's
	// windows disjoint from the future ones.
	base := time.Now().UTC()
	ago := func(d time.Duration) string { return base.Add(-d).Format(utilities.TimeFormat) }
	inAnHour := time.Now().UTC().Add(time.Hour).Format(utilities.TimeFormat)
	plus := func(d time.Duration) string { return base.Add(d).Format(utilities.TimeFormat) }

	// Backdate the task through the clock seam (in-package test) so
	// yesterday's work legitimately predates "now" but not the task —
	// the predates-the-task rule still guards the real world.
	origNow := tasks.now
	tasks.now = func() string { return time.Now().UTC().Add(-26 * time.Hour).Format(utilities.TimeFormat) }
	task, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Reno"})
	tasks.now = origNow
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	taskID := task.Task.ID

	t.Run("a task's log starts empty", func(t *testing.T) {
		entries, err := tasks.ListLogEntries(ctx, taskID)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		if len(entries) != 0 {
			t.Fatalf("got %d entries, want 0", len(entries))
		}
	})

	t.Run("an interval round-trips with derived duration and newest-first order", func(t *testing.T) {
		if _, err := tasks.CreateLogEntry(ctx, taskID, ago(3*time.Hour), ago(2*time.Hour)); err != nil {
			t.Fatalf("create first: %v", err)
		}
		second, err := tasks.CreateLogEntry(ctx, taskID, ago(time.Hour), ago(30*time.Minute))
		if err != nil {
			t.Fatalf("create second: %v", err)
		}
		entries, err := tasks.ListLogEntries(ctx, taskID)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		if len(entries) != 2 || entries[0].ID != second.ID {
			t.Fatalf("want newest-start-first [second, first], got %d entries", len(entries))
		}
	})

	t.Run("validation refusals carry the field", func(t *testing.T) {
		cases := []struct {
			name, start, end, field string
		}{
			{"end before start", ago(time.Hour), ago(2 * time.Hour), "end_at"},
			{"zero-length", ago(time.Hour), ago(time.Hour), "end_at"},
			{"over 24h", ago(25 * time.Hour), ago(30 * time.Minute), "end_at"},
			{"malformed instant", "yesterday", ago(time.Hour), "start_at"},
			{"predates the task", "2020-01-01T10:00:00.000Z", "2020-01-01T11:00:00.000Z", "start_at"},
		}
		for _, c := range cases {
			_, err := tasks.CreateLogEntry(ctx, taskID, c.start, c.end)
			if err == nil {
				t.Fatalf("%s: want a validation error", c.name)
			}
			var bad *models.BadRequestError
			if !errors.As(err, &bad) || bad.Field != c.field {
				t.Fatalf("%s: error = %v, want field %q", c.name, err, c.field)
			}
		}
	})

	t.Run("future intervals are legal — a schedule block IS a log entry", func(t *testing.T) {
		if _, err := tasks.CreateLogEntry(ctx, taskID, inAnHour, time.Now().UTC().Add(2*time.Hour).Format(utilities.TimeFormat)); err != nil {
			t.Fatalf("future interval should land: %v", err)
		}
	})

	t.Run("ranged reads span live tasks, windowed and ordered", func(t *testing.T) {
		mk := func(title string) string {
			tsk, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: title})
			if err != nil {
				t.Fatalf("create %s: %v", title, err)
			}
			return tsk.Task.ID
		}
		liveA, liveB, gone := mk("Range A"), mk("Range B"), mk("Range gone")
		// Future bands, disjoint per task, all past the inAnHour entry's window.
		for taskID, span := range map[string][2]time.Duration{
			liveA: {40 * time.Hour, 41 * time.Hour},
			liveB: {42 * time.Hour, 43 * time.Hour},
			gone:  {44 * time.Hour, 45 * time.Hour},
		} {
			if _, err := tasks.CreateLogEntry(ctx, taskID, plus(span[0]), plus(span[1])); err != nil {
				t.Fatalf("create band: %v", err)
			}
		}
		if _, err := tasks.UpdateTask(ctx, gone, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
			t.Fatalf("archive: %v", err)
		}

		window := func(from, to string) []models.WorkLogEntry {
			t.Helper()
			entries, err := tasks.ListLogEntriesInRange(ctx, from, to)
			if err != nil {
				t.Fatalf("range: %v", err)
			}
			return entries
		}

		// The whole window: both live bands, start-ascending; the archived
		// task's entry never appears.
		all := window(plus(39*time.Hour), plus(46*time.Hour))
		if len(all) != 2 || all[0].TaskID != liveA || all[1].TaskID != liveB {
			t.Fatalf("window = %d entries (%v), want liveA then liveB", len(all), all)
		}

		// A mid-window pair keeps both (overlap, not containment).
		if mid := window(plus(40*time.Hour+30*time.Minute), plus(42*time.Hour+30*time.Minute)); len(mid) != 2 {
			t.Fatalf("mid window = %d entries, want 2", len(mid))
		}

		// Half-open: an entry ending exactly at `from` is out; one starting
		// exactly at `to` is out.
		if edge := window(plus(41*time.Hour), plus(42*time.Hour)); len(edge) != 0 {
			t.Fatalf("edge window = %d entries, want 0 (half-open)", len(edge))
		}

		// Empty bounds read everything live — the store's load-all.
		bare, err := tasks.ListLogEntriesInRange(ctx, "", "")
		if err != nil {
			t.Fatalf("unbounded: %v", err)
		}
		var sawLiveA, sawGone bool
		for _, e := range bare {
			switch e.TaskID {
			case liveA:
				sawLiveA = true
			case gone:
				sawGone = true
			}
		}
		if !sawLiveA {
			t.Fatal("unbounded read missed the live task's entry")
		}
		if sawGone {
			t.Fatal("archived task's entry must not surface")
		}

		// A malformed bound names its parameter.
		_, err = tasks.ListLogEntriesInRange(ctx, "yesterday", plus(46*time.Hour))
		var bad *models.BadRequestError
		if !errors.As(err, &bad) || bad.Field != "from" {
			t.Fatalf("malformed from = %v, want field \"from\"", err)
		}
	})

	t.Run("overlapping entries are refused — one task, one worker", func(t *testing.T) {
		// Time bands, all before "now" (a larger ago-duration is EARLIER):
		//   anchor:    [9h ago … 8h ago]
		//   interior:  [8.5h … 8.25h]  (inside the anchor)
		//   over-start:[9.5h … 8.5h]   (crosses the anchor's start)
		//   over-end:  [8.75h … 7.75h] (crosses the anchor's end)
		//   adjacent:  [7.75h … 7.25h] (abuts over-end — legal)
		if _, err := tasks.CreateLogEntry(ctx, taskID, ago(9*time.Hour), ago(8*time.Hour)); err != nil {
			t.Fatalf("create anchor: %v", err)
		}
		clashes := []struct {
			name       string
			start, end time.Duration
		}{
			{"interior", 8*time.Hour + 30*time.Minute, 8*time.Hour + 15*time.Minute},
			{"over-start", 9*time.Hour + 30*time.Minute, 8*time.Hour + 30*time.Minute},
			{"over-end", 8*time.Hour + 45*time.Minute, 7*time.Hour + 45*time.Minute},
		}
		for _, c := range clashes {
			_, err := tasks.CreateLogEntry(ctx, taskID, ago(c.start), ago(c.end))
			if err == nil {
				t.Fatalf("%s: want an overlap refusal", c.name)
			}
			var conflict *models.ConflictError
			if !errors.As(err, &conflict) || conflict.Code != "overlap" {
				t.Fatalf("%s: error = %v, want overlap conflict", c.name, err)
			}
		}
		// Adjacent intervals are legal — end == next start, checked against
		// the STORED anchor (the old check abutted a refused write, which
		// stored nothing — adjacency never met a real neighbor).
		if _, err := tasks.CreateLogEntry(ctx, taskID, ago(8*time.Hour), ago(7*time.Hour+15*time.Minute)); err != nil {
			t.Fatalf("adjacent entry should be legal: %v", err)
		}
	})

	t.Run("edit rewrites times and preserves created_at", func(t *testing.T) {
		// The rewritten window [4h..3h] intentionally abuts the round-trip
		// entry [3h..2h]: the update path must treat exact adjacency as
		// legal too (shared base instant — no drift between calls).
		entry, err := tasks.CreateLogEntry(ctx, taskID, ago(5*time.Hour), ago(4*time.Hour))
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		edited, err := tasks.UpdateLogEntry(ctx, taskID, entry.ID, ago(4*time.Hour), ago(3*time.Hour))
		if err != nil {
			t.Fatalf("update: %v", err)
		}
		if edited.CreatedAt != entry.CreatedAt {
			t.Fatalf("created_at moved: %q → %q", entry.CreatedAt, edited.CreatedAt)
		}
		if edited.StartAt == entry.StartAt {
			t.Fatal("start_at should have moved")
		}
	})

	t.Run("delete removes outright", func(t *testing.T) {
		entry, err := tasks.CreateLogEntry(ctx, taskID, ago(7*time.Hour), ago(6*time.Hour))
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if err := tasks.DeleteLogEntry(ctx, taskID, entry.ID); err != nil {
			t.Fatalf("delete: %v", err)
		}
		if err := tasks.DeleteLogEntry(ctx, taskID, entry.ID); err == nil {
			t.Fatal("want not-found deleting twice")
		}
	})

	t.Run("archived tasks accept writes and reads (backdating)", func(t *testing.T) {
		origNow := tasks.now
		tasks.now = func() string { return time.Now().UTC().Add(-26 * time.Hour).Format(utilities.TimeFormat) }
		arch, err := tasks.CreateTask(ctx, models.CreateTaskRequest{Title: "Archived reno"})
		tasks.now = origNow
		if err != nil {
			t.Fatalf("create: %v", err)
		}
		if _, err := tasks.UpdateTask(ctx, arch.Task.ID, models.UpdateTaskRequest{Archive: boolPtr(true)}); err != nil {
			t.Fatalf("archive: %v", err)
		}
		entry, err := tasks.CreateLogEntry(ctx, arch.Task.ID, ago(2*time.Hour), ago(time.Hour))
		if err != nil {
			t.Fatalf("create on archived: %v", err)
		}
		entries, err := tasks.ListLogEntries(ctx, arch.Task.ID)
		if err != nil {
			t.Fatalf("list archived: %v", err)
		}
		if len(entries) != 1 || entries[0].ID != entry.ID {
			t.Fatalf("archived read = %d entries, want the one just written", len(entries))
		}
	})
}

// TestConcurrentOverlappingLogCreatesLandOnce pins the check-and-write
// transaction. Eight writers race the same interval on one task: the pool's
// single connection serializes whole transactions, so every loser's overlap
// check runs after the winner's commit and sees its row. The invariant is
// exact — one lands, the rest answer with the overlap refusal — which is what
// check-then-write could not promise (both checks pass before either insert).
// Green under the transaction by construction; without it, the interleaving
// that lands two rows is a scheduling race rather than a guarantee.
func TestConcurrentOverlappingLogCreatesLandOnce(t *testing.T) {
	repo := setupTestTasks(t)
	ctx := context.Background()
	created, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "Race"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	const writers = 8
	// A future window: legal by contract (planning IS logging) and safely
	// after the task's creation instant.
	base := time.Now().UTC().Add(time.Hour)
	startAt := base.Format(utilities.TimeFormat)
	endAt := base.Add(time.Hour).Format(utilities.TimeFormat)
	var wg sync.WaitGroup
	results := make(chan error, writers)
	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := repo.CreateLogEntry(ctx, created.Task.ID, startAt, endAt)
			results <- err
		}()
	}
	wg.Wait()
	close(results)

	landed := 0
	for err := range results {
		if err == nil {
			landed++
			continue
		}
		// Every loser must answer with the rule's own refusal — an
		// infrastructure failure would mean the transaction never gave the
		// overlap check a chance to speak.
		var conflict *models.ConflictError
		if !errors.As(err, &conflict) || conflict.Code != "overlap" {
			t.Fatalf("loser failed with %v, want the overlap refusal", err)
		}
	}
	if landed != 1 {
		t.Fatalf("%d of %d racing creates landed, want exactly 1", landed, writers)
	}
	entries, err := repo.ListLogEntries(ctx, created.Task.ID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("the task holds %d entries after the race, want 1", len(entries))
	}
}
