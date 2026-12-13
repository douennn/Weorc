package database

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
)

// A database installed before the migration consolidation carries version rows under the
// old numbering — same numbers, different files — so goose reads 00002/00003 as done and
// rolls nothing forward. This is the released v0.0.4 upgrade path from v0.0.2.
func TestApplyMigrationsRepairsPreConsolidationVersionRows(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "legacy.db")

	db, err := sql.Open(sqliteDriverName, buildDSN(path))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	raw, err := migrationsFS.ReadFile("migrations/00001_init.sql")
	if err != nil {
		t.Fatalf("read 00001_init: %v", err)
	}
	if _, err := db.Exec(extractSection(string(raw), "-- +goose Up")); err != nil {
		t.Fatalf("apply 00001_init: %v", err)
	}
	// The old init carried a start_date the current schema dropped.
	if _, err := db.Exec(`ALTER TABLE tasks ADD COLUMN start_date TEXT`); err != nil {
		t.Fatalf("add legacy start_date: %v", err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatalf("seed legacy db %q: %v", query, err)
		}
	}
	exec(`INSERT INTO tasks (id, title, status_id, position) VALUES ('01M4LEGACY0000000000000000', 'Legacy task', '01JT1000000000000000000000', '0000000010')`)
	exec(`CREATE TABLE goose_db_version (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		version_id INTEGER NOT NULL,
		is_applied INTEGER NOT NULL,
		tstamp TIMESTAMP DEFAULT (datetime('now')))`)
	exec(`INSERT INTO goose_db_version (version_id, is_applied) VALUES (0, 1), (1, 1), (2, 1), (3, 1), (4, 1)`)
	if err := db.Close(); err != nil {
		t.Fatalf("close legacy db: %v", err)
	}

	upgraded, err := NewDatabase(ctx, newTestLogger(), path)
	if err != nil {
		t.Fatalf("NewDatabase on the legacy db: %v", err)
	}
	t.Cleanup(func() { _ = upgraded.Close() })

	// The symptom the release reports: the status query the app runs at startup.
	var description string
	if err := upgraded.QueryRow(
		`SELECT COALESCE(description, '') FROM statuses WHERE id = '01JT1000000000000000000000'`,
	).Scan(&description); err != nil {
		t.Fatalf("query statuses: %v", err)
	}
	if description != "Committed work, not yet started." {
		t.Fatalf("Todo description = %q, want the seeded copy", description)
	}

	t.Run("the migrations the version rows shadowed ran", func(t *testing.T) {
		var xs int
		if err := upgraded.QueryRow(`SELECT COUNT(*) FROM sizes WHERE id = '01JS0000000000000000000000'`).Scan(&xs); err != nil {
			t.Fatalf("count xs: %v", err)
		}
		if xs != 1 {
			t.Fatalf("xs size rows = %d, want 1", xs)
		}
		var backlog int
		if err := upgraded.QueryRow(`SELECT COUNT(*) FROM statuses WHERE type = 'backlog'`).Scan(&backlog); err != nil {
			t.Fatalf("count backlog: %v", err)
		}
		if backlog != 1 {
			t.Fatalf("backlog statuses = %d, want 1", backlog)
		}
		// The chain differs per lineage: 00004 exists only where recurrence shipped,
		// and there a legacy database must receive its columns too.
		if _, err := migrationsFS.ReadFile("migrations/00004_recurrence.sql"); err == nil {
			var cols int
			if err := upgraded.QueryRow(
				`SELECT COUNT(*) FROM pragma_table_info('tasks') WHERE name IN ('recurrence_freq', 'recurrence_interval', 'recurrence_anchor')`,
			).Scan(&cols); err != nil {
				t.Fatalf("table info: %v", err)
			}
			if cols != 3 {
				t.Fatalf("recurrence columns = %d, want 3", cols)
			}
		}
	})

	t.Run("the legacy data survived", func(t *testing.T) {
		var title string
		if err := upgraded.QueryRow(`SELECT title FROM tasks WHERE id = '01M4LEGACY0000000000000000'`).Scan(&title); err != nil {
			t.Fatalf("read legacy task: %v", err)
		}
		if title != "Legacy task" {
			t.Fatalf("legacy task title = %q", title)
		}
		var count int
		if err := upgraded.QueryRow(`SELECT COUNT(*) FROM statuses WHERE archived_at IS NULL`).Scan(&count); err != nil {
			t.Fatalf("count live statuses: %v", err)
		}
		if count != 5 {
			t.Fatalf("live statuses = %d, want 5", count)
		}
	})
}

// Pins the path an installed database takes on upgrade: 00003 rebuilds statuses
// while tasks reference them — a fresh-only suite cannot prove the populated upgrade.
func TestApplyMigrationsUpgradesAPopulatedDatabase(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "installed.db")

	// The installed shape: the first two migrations applied directly, plus data
	// that references them — no orphan may be created by the rebuild.
	db, err := sql.Open(sqliteDriverName, buildDSN(path))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	for _, name := range []string{"00001_init.sql", "00002_add_size_xs.sql"} {
		raw, err := migrationsFS.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		up := extractSection(string(raw), "-- +goose Up")
		if strings.TrimSpace(up) == "" {
			t.Fatalf("empty Up section in %s", name)
		}
		if _, err := db.Exec(up); err != nil {
			t.Fatalf("apply %s: %v", name, err)
		}
	}

	liveID := "01M4TASK" + strings.Repeat("0", 18)
	retiredID := "01M4RETIRED" + strings.Repeat("0", 15)
	archivedTaskID := "01M4ARCHV" + strings.Repeat("0", 17)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatalf("seed installed data %q: %v", query, err)
		}
	}
	exec(`INSERT INTO tasks (id, title, status_id, position) VALUES (?, 'Live task', '01JT1000000000000000000000', '0000000010')`, liveID)
	exec(`INSERT INTO statuses (id, name, rank, type, blocking, archived_at) VALUES (?, 'Retired', 5, 'open', 0, '2026-01-01T00:00:00.000Z')`, retiredID)
	exec(`INSERT INTO tasks (id, title, status_id, position) VALUES (?, 'Task on the archived status', ?, '0000000020')`, archivedTaskID, retiredID)
	// The version rows an applied install carries, in goose's own schema —
	// so the provider sees 1 and 2 as done and rolls 3 forward.
	exec(`CREATE TABLE goose_db_version (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		version_id INTEGER NOT NULL,
		is_applied INTEGER NOT NULL,
		tstamp TIMESTAMP DEFAULT (datetime('now')))`)
	exec(`INSERT INTO goose_db_version (version_id, is_applied) VALUES (0, 1), (1, 1), (2, 1)`)
	if err := db.Close(); err != nil {
		t.Fatalf("close installed db: %v", err)
	}

	// The upgrade runs exactly the way startup runs it.
	upgraded, err := NewDatabase(ctx, newTestLogger(), path)
	if err != nil {
		t.Fatalf("NewDatabase on the installed db: %v", err)
	}
	t.Cleanup(func() { _ = upgraded.Close() })

	t.Run("five live statuses with Backlog first, archived rank frozen", func(t *testing.T) {
		rows, err := upgraded.Query(`SELECT name, rank, type FROM statuses WHERE archived_at IS NULL ORDER BY rank`)
		if err != nil {
			t.Fatalf("query: %v", err)
		}
		defer rows.Close()
		type row struct {
			name string
			rank int
			typ  string
		}
		var got []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.name, &r.rank, &r.typ); err != nil {
				t.Fatalf("scan: %v", err)
			}
			got = append(got, r)
		}
		want := []row{{"Backlog", 1, "backlog"}, {"Todo", 2, "open"}, {"Doing", 3, "open"}, {"On hold", 4, "open"}, {"Done", 5, "done"}}
		if len(got) != len(want) {
			t.Fatalf("live = %+v, want %+v", got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("live[%d] = %+v, want %+v", i, got[i], want[i])
			}
		}
		var retiredType string
		var rank int
		if err := upgraded.QueryRow(`SELECT rank, type FROM statuses WHERE id = ?`, retiredID).Scan(&rank, &retiredType); err != nil {
			t.Fatalf("archived status: %v", err)
		}
		if rank != 5 || retiredType != "open" {
			t.Fatalf("archived status rank/type = %d/%s, want 5/open (frozen)", rank, retiredType)
		}
	})

	t.Run("the referenced data survived and no orphan was created", func(t *testing.T) {
		var tasks, onRetired int
		if err := upgraded.QueryRow(`SELECT COUNT(*) FROM tasks`).Scan(&tasks); err != nil {
			t.Fatalf("count tasks: %v", err)
		}
		if err := upgraded.QueryRow(`SELECT COUNT(*) FROM tasks WHERE status_id = ?`, retiredID).Scan(&onRetired); err != nil {
			t.Fatalf("count on retired: %v", err)
		}
		if tasks != 2 || onRetired != 1 {
			t.Fatalf("tasks = %d (on retired: %d), want 2 (1)", tasks, onRetired)
		}
	})

	t.Run("the new columns exist and enforcement is back on", func(t *testing.T) {
		var cols int
		if err := upgraded.QueryRow(
			`SELECT COUNT(*) FROM pragma_table_info('statuses') WHERE name IN ('description', 'color')`,
		).Scan(&cols); err != nil {
			t.Fatalf("table info: %v", err)
		}
		if cols != 2 {
			t.Fatalf("description/color columns = %d, want 2", cols)
		}
		// The migration restores foreign_keys on its connection; an insert
		// pointing at a missing status must refuse again.
		orphan := "01M4ORPHAN" + strings.Repeat("0", 16)
		if _, err := upgraded.Exec(
			`INSERT INTO tasks (id, title, status_id, position) VALUES (?, 'Orphan', 'no-such-status', '0000000030')`,
			orphan,
		); err == nil {
			t.Fatal("foreign keys must be enforced again after the rebuild")
		}
	})

	t.Run("the seeded statuses carry their descriptions and colors", func(t *testing.T) {
		want := map[string]struct {
			desc  string
			color string
		}{
			"Backlog": {"Captured but not committed — parked out of Next-up until promoted.", "#7950f2"},
			"Todo":    {"Committed work, not yet started.", "#228be6"},
			"Doing":   {"Work in progress.", "#228be6"},
			"On hold": {"Waiting — descendants show Blocked and stay out of Next-up.", "#fd7e14"},
			"Done":    {"Finished — completions land here.", "#40c057"},
		}
		rows, err := upgraded.Query(`SELECT name, description, color FROM statuses WHERE archived_at IS NULL`)
		if err != nil {
			t.Fatalf("query: %v", err)
		}
		defer rows.Close()
		for rows.Next() {
			var name string
			var desc, color sql.NullString
			if err := rows.Scan(&name, &desc, &color); err != nil {
				t.Fatalf("scan: %v", err)
			}
			wantRow, seeded := want[name]
			if !seeded {
				t.Fatalf("unexpected live status %q", name)
			}
			if !desc.Valid || desc.String != wantRow.desc {
				t.Fatalf("%s description = %v, want %q", name, desc, wantRow.desc)
			}
			if !color.Valid || color.String != wantRow.color {
				t.Fatalf("%s color = %v, want %q", name, color, wantRow.color)
			}
			delete(want, name)
		}
		if len(want) != 0 {
			t.Fatalf("statuses without seeded presentation: %v", want)
		}
		// The fill is scoped to the seeded ids — an archived status this
		// install created itself stays untouched.
		var retiredDesc, retiredColor sql.NullString
		if err := upgraded.QueryRow(`SELECT description, color FROM statuses WHERE id = ?`, retiredID).Scan(&retiredDesc, &retiredColor); err != nil {
			t.Fatalf("retired presentation: %v", err)
		}
		if retiredDesc.Valid || retiredColor.Valid {
			t.Fatalf("archived status presentation = %v/%v, want NULL/NULL", retiredDesc, retiredColor)
		}
	})
}
