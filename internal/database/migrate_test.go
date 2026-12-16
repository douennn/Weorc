package database

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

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

func TestApplyMigrationsRefusesSkew(t *testing.T) {
	t.Run("database ahead of this build", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "weorc.db")
		seedRecordedVersions(t, path, 5)

		if _, err := NewDatabase(context.Background(), newTestLogger(), path); !errors.Is(err, ErrVersionSkew) {
			t.Fatalf("err = %v, want ErrVersionSkew — a newer database must refuse, not run wrong", err)
		}
	})

	t.Run("shadowed rows over an older schema", func(t *testing.T) {
		// Recorded rows 0..4 over a build whose newest migration is 3: inflated version
		// numbers, not a newer schema — and goose sees nothing pending (the silent path).
		path := filepath.Join(t.TempDir(), "weorc.db")
		seedRecordedVersions(t, path, 4)

		if got := MigrationSummary(path); !strings.Contains(got, "pending=false") {
			t.Fatalf("migration summary = %q, want goose to see nothing pending first", got)
		}
		_, err := NewDatabase(context.Background(), newTestLogger(), path)
		if !errors.Is(err, ErrVersionSkew) {
			t.Fatalf("err = %v, want ErrVersionSkew", err)
		}
		if !strings.Contains(err.Error(), "recorded 4") {
			t.Fatalf("err = %q, want the recorded version in the diagnostic", err)
		}
	})
}

// seedRecordedVersions claims versions 0..upTo (inclusive) as applied.
func seedRecordedVersions(t *testing.T, path string, upTo int) {
	t.Helper()
	db := openTestDB(t, path)
	if _, err := db.Exec(`CREATE TABLE goose_db_version (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		version_id INTEGER NOT NULL,
		is_applied INTEGER NOT NULL,
		tstamp TIMESTAMP DEFAULT (datetime('now')))`); err != nil {
		t.Fatalf("version table: %v", err)
	}
	for v := 0; v <= upTo; v++ {
		if _, err := db.Exec(`INSERT INTO goose_db_version (version_id, is_applied) VALUES (?, 1)`, v); err != nil {
			t.Fatalf("seed version %d: %v", v, err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
}
