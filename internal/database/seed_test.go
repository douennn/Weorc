package database

import (
	"context"
	"database/sql"
	"testing"
)

// The seed contract: `seed` rebuilds demo data on any dev DB — including
// one carrying hand-made rows the seed's fixed ids don't match. ResetSeed
// must wipe all app data, not just rows bearing the seed ids; only
// then does ApplySeed reliably succeed. Schema and the migration-seeded
// static defaults (statuses, sizes) are never touched.

func seedTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := NewDatabase(context.Background(), newTestLogger(), ":memory:")
	if err != nil {
		t.Fatalf("NewDatabase: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func seedExec(t *testing.T, db *sql.DB, query string) {
	t.Helper()
	if _, err := db.ExecContext(context.Background(), query); err != nil {
		t.Fatalf("exec %q: %v", query, err)
	}
}

func seedCount(t *testing.T, db *sql.DB, table string) int {
	t.Helper()
	var n int
	if err := db.QueryRowContext(context.Background(), "SELECT count(*) FROM "+table).Scan(&n); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	return n
}

func TestSeedRebuildsASetupBootstrappedDB(t *testing.T) {
	ctx := context.Background()

	t.Run("reset wipes hand-made rows so the seed applies", func(t *testing.T) {
		db := seedTestDB(t)

		// Rows the seed did not create: a hand-made task, goal, and tag.
		seedExec(t, db, `INSERT INTO tasks (id, title, status_id, position)
			VALUES ('01M43THYYAPST55YFS4739XVQ0', 'Task 1', '01JT2000000000000000000000', '0000000010')`)
		seedExec(t, db, `INSERT INTO goals (id, name) VALUES ('01M4G00000000000000000000', 'Hand-made')`)
		seedExec(t, db, `INSERT INTO task_goals (task_id, goal_id)
			VALUES ('01M43THYYAPST55YFS4739XVQ0', '01M4G00000000000000000000')`)

		if err := ResetSeed(ctx, db); err != nil {
			t.Fatalf("ResetSeed: %v", err)
		}
		for _, table := range []string{"tasks", "goals", "task_goals"} {
			if got := seedCount(t, db, table); got != 0 {
				t.Fatalf("after reset: %s has %d rows, want 0", table, got)
			}
		}

		if err := ApplySeed(ctx, db); err != nil {
			t.Fatalf("ApplySeed after reset: %v", err)
		}
		if got := seedCount(t, db, "tasks"); got != 44 {
			t.Fatalf("seeded tasks: got %d, want 44", got)
		}
	})

	t.Run("reset leaves the migration-seeded statuses and sizes intact", func(t *testing.T) {
		db := seedTestDB(t)

		if err := ApplySeed(ctx, db); err != nil {
			t.Fatalf("ApplySeed: %v", err)
		}
		if err := ResetSeed(ctx, db); err != nil {
			t.Fatalf("ResetSeed: %v", err)
		}
		if got := seedCount(t, db, "statuses"); got != 5 {
			t.Fatalf("statuses after reset: got %d, want 5 (migration defaults)", got)
		}
		if got := seedCount(t, db, "sizes"); got != 5 {
			t.Fatalf("sizes after reset: got %d, want 5 (migration defaults)", got)
		}
	})

	t.Run("reset wipes task notes and work logs that reference seeded tasks", func(t *testing.T) {
		// task_notes and task_log rows must not strand the reset on a
		// foreign key.
		db := seedTestDB(t)

		if err := ApplySeed(ctx, db); err != nil {
			t.Fatalf("ApplySeed: %v", err)
		}
		seedExec(t, db, `INSERT INTO task_notes (id, task_id, body, created_at, updated_at)
			VALUES ('01M5N00000000000000000000', '01JDVA00000000000000000000', 'note', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`)
		seedExec(t, db, `INSERT INTO task_log (id, task_id, start_at, end_at, created_at, updated_at)
			VALUES ('01M5L00000000000000000000', '01JDVA00000000000000000000', '2026-10-01T09:00:00Z', '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z')`)

		if err := ResetSeed(ctx, db); err != nil {
			t.Fatalf("ResetSeed with notes/logs present: %v", err)
		}
		for _, table := range []string{"task_notes", "task_log", "tasks"} {
			if got := seedCount(t, db, table); got != 0 {
				t.Fatalf("after reset: %s has %d rows, want 0", table, got)
			}
		}

		if err := ApplySeed(ctx, db); err != nil {
			t.Fatalf("ApplySeed after reset: %v", err)
		}
	})

	t.Run("statuses land as the typed+flagged table after the model rewrites", func(t *testing.T) {
		db := seedTestDB(t)
		ctx := context.Background()

		rows, err := db.QueryContext(ctx, `
SELECT name, rank, type, blocking FROM statuses
WHERE archived_at IS NULL
ORDER BY rank`)
		if err != nil {
			t.Fatalf("query statuses: %v", err)
		}
		defer rows.Close()
		var got [][4]any
		for rows.Next() {
			var name, typ string
			var rank, blocking int
			if err := rows.Scan(&name, &rank, &typ, &blocking); err != nil {
				t.Fatalf("scan: %v", err)
			}
			got = append(got, [4]any{name, rank, typ, blocking})
		}
		want := [][4]any{
			{"Backlog", 1, "backlog", 0},
			{"Todo", 2, "open", 0},
			{"Doing", 3, "open", 0},
			{"On hold", 4, "open", 1},
			{"Done", 5, "done", 0},
		}
		if len(got) != len(want) {
			t.Fatalf("statuses = %v, want %v", got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("status[%d] = %v, want %v", i, got[i], want[i])
			}
		}

		// The seed's hold demo: Book plumber's own status IS the blocking hold.
		if err := ApplySeed(ctx, db); err != nil {
			t.Fatalf("ApplySeed: %v", err)
		}
		var statusID string
		if err := db.QueryRowContext(ctx,
			"SELECT status_id FROM tasks WHERE id = '01JDVF00000000000000000000'").Scan(&statusID); err != nil {
			t.Fatalf("read seed hold: %v", err)
		}
		if statusID != "01JT4000000000000000000000" {
			t.Fatalf("seed hold status = %q, want the On hold row", statusID)
		}
	})

	t.Run("seed, reset, seed round-trips the demo data", func(t *testing.T) {
		db := seedTestDB(t)

		if err := ApplySeed(ctx, db); err != nil {
			t.Fatalf("first ApplySeed: %v", err)
		}
		if got := seedCount(t, db, "tasks"); got != 44 {
			t.Fatalf("first seed tasks: got %d, want 44", got)
		}
		if err := ResetSeed(ctx, db); err != nil {
			t.Fatalf("ResetSeed: %v", err)
		}
		if got := seedCount(t, db, "tasks"); got != 0 {
			t.Fatalf("tasks after reset: got %d, want 0", got)
		}
		if err := ApplySeed(ctx, db); err != nil {
			t.Fatalf("second ApplySeed: %v", err)
		}
		if got := seedCount(t, db, "tasks"); got != 44 {
			t.Fatalf("tasks after re-seed: got %d, want 44", got)
		}
	})
}
