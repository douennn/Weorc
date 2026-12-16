package database

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestNewDatabaseBacksUpBeforePendingMigrations(t *testing.T) {
	path := loadLineage(t, filepath.Join("testdata", "lineages", "v0.0.3.sql"))
	dir := filepath.Dir(path)

	db, err := NewDatabase(context.Background(), newTestLogger(), path)
	if err != nil {
		t.Fatalf("NewDatabase: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	backup := onlyBackup(t, dir)

	bdb := openTestDB(t, backup)
	defer func() { _ = bdb.Close() }()
	if columnExists(t, bdb, "statuses", "description") {
		t.Fatal("backup carries the post-migration schema — it was taken after the migration ran")
	}
	if !columnExists(t, db, "statuses", "description") {
		t.Fatal("live database did not migrate")
	}
}

func onlyBackup(t *testing.T, dir string) string {
	t.Helper()
	backups := backupNames(t, dir)
	if len(backups) != 1 {
		t.Fatalf("backups = %v, want exactly one", backups)
	}
	return backups[0]
}

// backupNames lists the backups kept under dir's backups directory.
func backupNames(t *testing.T, dir string) []string {
	t.Helper()
	names, err := filepath.Glob(filepath.Join(dir, backupDirName, backupFileGlob))
	if err != nil {
		t.Fatalf("glob backups: %v", err)
	}
	return names
}

func openTestDB(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open(sqliteDriverName, buildDSN(path))
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	return db
}

func columnExists(t *testing.T, db *sql.DB, table, column string) bool {
	t.Helper()
	var n int
	if err := db.QueryRow(
		`SELECT COUNT(*) FROM pragma_table_info(`+quoteSQL(table)+`) WHERE name = ?`, column,
	).Scan(&n); err != nil {
		t.Fatalf("column check %s.%s: %v", table, column, err)
	}
	return n == 1
}

func TestBackupFailureCancelsTheMigration(t *testing.T) {
	path := loadLineage(t, filepath.Join("testdata", "lineages", "v0.0.3.sql"))
	dir := filepath.Dir(path)
	// A plain file where the backups directory must go: creation fails.
	if err := os.WriteFile(filepath.Join(dir, backupDirName), nil, 0o644); err != nil {
		t.Fatalf("block backups dir: %v", err)
	}

	db, err := NewDatabase(context.Background(), newTestLogger(), path)
	if err == nil {
		_ = db.Close()
		t.Fatal("NewDatabase succeeded without a backup — the migration was not cancelled")
	}
	if !errors.Is(err, ErrBackupFailed) {
		t.Fatalf("err = %v, want ErrBackupFailed for failure classification", err)
	}

	check := openTestDB(t, path)
	defer func() { _ = check.Close() }()
	if columnExists(t, check, "statuses", "description") {
		t.Fatal("migration ran despite the failed backup")
	}
}

func TestFreshDatabaseTakesNoBackup(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "weorc.db")

	db, err := NewDatabase(context.Background(), newTestLogger(), path)
	if err != nil {
		t.Fatalf("NewDatabase: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	if _, err := os.Stat(filepath.Join(dir, backupDirName)); !os.IsNotExist(err) {
		t.Fatalf("backups dir exists on a fresh install (stat err = %v)", err)
	}
}

func TestNoBackupWithoutPendingMigrations(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "weorc.db")

	db, err := NewDatabase(context.Background(), newTestLogger(), path)
	if err != nil {
		t.Fatalf("fresh install: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	db, err = NewDatabase(context.Background(), newTestLogger(), path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	if backups := backupNames(t, dir); len(backups) != 0 {
		t.Fatalf("backups = %v, want none on a launch with nothing to migrate", backups)
	}
}

func TestVerifyBackupRemovesACorruptFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "weorc-bad.db")
	if err := os.WriteFile(path, []byte("not a database"), 0o644); err != nil {
		t.Fatalf("write corrupt file: %v", err)
	}

	if err := verifyBackup(context.Background(), path); err == nil {
		t.Fatal("corrupt backup verified — an interrupted backup must count as no backup")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("corrupt backup still present (stat err = %v)", err)
	}
}

func TestPruneKeepsNewestBackupsOnSuccess(t *testing.T) {
	path := loadLineage(t, filepath.Join("testdata", "lineages", "v0.0.3.sql"))
	dir := filepath.Dir(path)
	backups := filepath.Join(dir, backupDirName)
	if err := os.MkdirAll(backups, 0o700); err != nil {
		t.Fatalf("create backups dir: %v", err)
	}
	stale := placeStaleBackups(t, backups, 5)

	db, err := NewDatabase(context.Background(), newTestLogger(), path)
	if err != nil {
		t.Fatalf("NewDatabase: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	if kept := backupNames(t, dir); len(kept) != 6 {
		t.Fatalf("backups kept = %d (%v), want 6 — pruning waits for a successful launch", len(kept), kept)
	}
	if err := PruneBackups(path); err != nil {
		t.Fatalf("PruneBackups: %v", err)
	}
	if _, err := os.Stat(filepath.Join(backups, prunePendingName)); !os.IsNotExist(err) {
		t.Fatalf("prune marker survived the prune (stat err = %v)", err)
	}

	kept := backupNames(t, dir)
	if len(kept) != 3 {
		t.Fatalf("backups kept = %d (%v), want 3", len(kept), kept)
	}
	for _, gone := range stale[:3] {
		if _, err := os.Stat(filepath.Join(backups, gone)); !os.IsNotExist(err) {
			t.Errorf("%s survived the prune (stat err = %v)", gone, err)
		}
	}
	for _, alive := range stale[3:] {
		if _, err := os.Stat(filepath.Join(backups, alive)); err != nil {
			t.Errorf("%s was pruned although it is within the ring: %v", alive, err)
		}
	}
}

func TestFailedLaunchNeverPrunes(t *testing.T) {
	path := installAtV1WithBrokenSizes(t)
	dir := filepath.Dir(path)
	backups := filepath.Join(dir, backupDirName)
	if err := os.MkdirAll(backups, 0o700); err != nil {
		t.Fatalf("create backups dir: %v", err)
	}
	placeStaleBackups(t, backups, 5)

	if db, err := NewDatabase(context.Background(), newTestLogger(), path); err == nil {
		_ = db.Close()
		t.Fatal("expected the pending migration to fail")
	}

	kept := backupNames(t, dir)
	if len(kept) != 6 {
		t.Fatalf("backups kept = %d, want 6 — a failed launch must not prune", len(kept))
	}

	// The marker survives the failure: the next successful launch finishes the GC.
	if err := PruneBackups(path); err != nil {
		t.Fatalf("PruneBackups: %v", err)
	}
	if kept := backupNames(t, dir); len(kept) != 3 {
		t.Fatalf("backups kept = %d, want 3 — a later success finishes the deferred GC", len(kept))
	}
}

// installAtV1WithBrokenSizes builds a v1 install whose migration 2 must fail: the row
// 00002 inserts already exists.
func installAtV1WithBrokenSizes(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "v1.db")
	db := openTestDB(t, path)
	raw, err := migrationsFS.ReadFile("migrations/00001_init.sql")
	if err != nil {
		t.Fatalf("read 00001: %v", err)
	}
	if _, err := db.Exec(extractSection(string(raw), "-- +goose Up")); err != nil {
		t.Fatalf("apply 00001: %v", err)
	}
	if _, err := db.Exec(`CREATE TABLE goose_db_version (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		version_id INTEGER NOT NULL,
		is_applied INTEGER NOT NULL,
		tstamp TIMESTAMP DEFAULT (datetime('now')))`); err != nil {
		t.Fatalf("version table: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO goose_db_version (version_id, is_applied) VALUES (0, 1), (1, 1)`); err != nil {
		t.Fatalf("version rows: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO sizes (id, name, points) VALUES ('01JS0000000000000000000000', 'XS', 1)`); err != nil {
		t.Fatalf("plant conflicting row: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	return path
}

func TestRestoreBackupReplacesTheFailedDatabase(t *testing.T) {
	dir := t.TempDir()
	backup := filepath.Join(dir, backupDirName, "weorc-20200101T000000.000000001Z.db")
	if err := os.MkdirAll(filepath.Dir(backup), 0o700); err != nil {
		t.Fatalf("create backups dir: %v", err)
	}
	src := openTestDB(t, backup)
	if _, err := src.Exec(`CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('backup-state')`); err != nil {
		t.Fatalf("seed backup: %v", err)
	}
	if err := src.Close(); err != nil {
		t.Fatalf("close backup: %v", err)
	}

	dbPath := filepath.Join(dir, "weorc.db")
	failed := openTestDB(t, dbPath)
	if _, err := failed.Exec(`CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('failed-state')`); err != nil {
		t.Fatalf("seed failed db: %v", err)
	}
	if err := failed.Close(); err != nil {
		t.Fatalf("close failed db: %v", err)
	}
	for _, sidecar := range []string{dbPath + "-wal", dbPath + "-shm"} {
		if err := os.WriteFile(sidecar, []byte("stale"), 0o644); err != nil {
			t.Fatalf("plant stale sidecar: %v", err)
		}
	}

	for i := 0; i < 2; i++ {
		if err := restoreBackup(backup, dbPath); err != nil {
			t.Fatalf("restore %d: %v", i+1, err)
		}
	}

	aside, err := filepath.Glob(dbPath + ".failed-*")
	if err != nil {
		t.Fatalf("glob aside: %v", err)
	}
	if len(aside) != 1 {
		t.Fatalf("failed databases retained = %d, want exactly 1", len(aside))
	}
	// Checked before anything opens the restored file: a clean close would
	// sweep the stale sidecars and hide a skipped cleanup.
	for _, sidecar := range []string{dbPath + "-wal", dbPath + "-shm"} {
		if _, err := os.Stat(sidecar); !os.IsNotExist(err) {
			t.Errorf("%s survived the restore (stat err = %v)", filepath.Base(sidecar), err)
		}
	}

	got := markerValue(t, dbPath)
	if got != "backup-state" {
		t.Fatalf("marker = %q, want the backup's content", got)
	}
}

func markerValue(t *testing.T, path string) string {
	t.Helper()
	db := openTestDB(t, path)
	defer func() { _ = db.Close() }()
	var v string
	if err := db.QueryRow(`SELECT v FROM marker`).Scan(&v); err != nil {
		t.Fatalf("read marker: %v", err)
	}
	return v
}

func TestRestoreRehearsalRecoversToAFreshInstall(t *testing.T) {
	ctx := context.Background()
	path := loadLineage(t, filepath.Join("testdata", "lineages", "v0.0.3.sql"))
	dir := filepath.Dir(path)

	db, err := NewDatabase(ctx, newTestLogger(), path)
	if err != nil {
		t.Fatalf("upgrade the lineage: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	backup := onlyBackup(t, dir)

	if err := restoreBackup(backup, path); err != nil {
		t.Fatalf("restore: %v", err)
	}
	recovered, err := NewDatabase(ctx, newTestLogger(), path)
	if err != nil {
		t.Fatalf("re-migrate the restored database: %v", err)
	}
	t.Cleanup(func() { _ = recovered.Close() })

	fresh, err := NewDatabase(ctx, newTestLogger(), filepath.Join(t.TempDir(), "fresh.db"))
	if err != nil {
		t.Fatalf("fresh install: %v", err)
	}
	t.Cleanup(func() { _ = fresh.Close() })

	var check string
	if err := recovered.QueryRow(`PRAGMA quick_check`).Scan(&check); err != nil {
		t.Fatalf("quick_check: %v", err)
	}
	if check != "ok" {
		t.Fatalf("quick_check = %q, want ok", check)
	}

	got := logicalDump(t, recovered)
	want := logicalDump(t, fresh)
	for _, line := range diffLines(want, got) {
		t.Errorf("missing after recovery: %s", line)
	}
	for _, line := range diffLines(got, want) {
		t.Errorf("absent in a fresh install: %s", line)
	}
}

// placeStaleBackups fills dir with count sortable backup names from an old date.
func placeStaleBackups(t *testing.T, dir string, count int) []string {
	t.Helper()
	names := make([]string, 0, count)
	for i := 1; i <= count; i++ {
		name := fmt.Sprintf("weorc-202001%02dT000000.000000001Z.db", i)
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0o644); err != nil {
			t.Fatalf("place stale backup: %v", err)
		}
		names = append(names, name)
	}
	return names
}

func TestNoMigrationLaunchDoesNotPrune(t *testing.T) {
	path := loadLineage(t, filepath.Join("testdata", "lineages", "v0.0.4.sql"))
	backups := filepath.Join(filepath.Dir(path), backupDirName)
	if err := os.MkdirAll(backups, 0o700); err != nil {
		t.Fatalf("create backups dir: %v", err)
	}
	stale := placeStaleBackups(t, backups, 5)

	db, err := NewDatabase(context.Background(), newTestLogger(), path)
	if err != nil {
		t.Fatalf("NewDatabase: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	if err := PruneBackups(path); err != nil {
		t.Fatalf("PruneBackups: %v", err)
	}

	kept := backupNames(t, filepath.Dir(path))
	if len(kept) != len(stale) {
		t.Fatalf("backups kept = %d, want %d — pruning belongs to the launch that migrated", len(kept), len(stale))
	}
}

func TestRestoreLatestBackupRestoresTheNewest(t *testing.T) {
	dir := t.TempDir()
	backups := filepath.Join(dir, backupDirName)
	if err := os.MkdirAll(backups, 0o700); err != nil {
		t.Fatalf("create backups dir: %v", err)
	}
	seedBackup := func(name, value string) {
		t.Helper()
		db := openTestDB(t, filepath.Join(backups, name))
		if _, err := db.Exec(`CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES (?)`, value); err != nil {
			t.Fatalf("seed backup %s: %v", name, err)
		}
		if err := db.Close(); err != nil {
			t.Fatalf("close backup %s: %v", name, err)
		}
	}
	seedBackup("weorc-20200101T000000.000000001Z.db", "older")
	seedBackup("weorc-20200102T000000.000000001Z.db", "newer")

	dbPath := filepath.Join(dir, "weorc.db")
	live := openTestDB(t, dbPath)
	if _, err := live.Exec(`CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('live')`); err != nil {
		t.Fatalf("seed live db: %v", err)
	}
	if err := live.Close(); err != nil {
		t.Fatalf("close live db: %v", err)
	}

	if err := RestoreLatestBackup(dbPath); err != nil {
		t.Fatalf("RestoreLatestBackup: %v", err)
	}
	if got := markerValue(t, dbPath); got != "newer" {
		t.Fatalf("marker = %q, want the newest backup's content", got)
	}
}

func TestRestoreLatestBackupWithoutBackupsFails(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "weorc.db")
	live := openTestDB(t, dbPath)
	if err := live.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	if err := RestoreLatestBackup(dbPath); err == nil {
		t.Fatal("restore with no backups must fail — a paired rollback never restores half")
	}
	if _, err := os.Stat(dbPath + ".failed-*"); !os.IsNotExist(err) {
		t.Fatalf("failed db was set aside despite no restore (stat err = %v)", err)
	}
}

func TestMigrationSummaryReportsTheTriple(t *testing.T) {
	path := filepath.Join(t.TempDir(), "weorc.db")
	if got := MigrationSummary(path); got != "unknown" {
		t.Fatalf("missing database: %q, want unknown", got)
	}

	db := openTestDB(t, path)
	if _, err := db.Exec(`CREATE TABLE goose_db_version (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		version_id INTEGER NOT NULL,
		is_applied INTEGER NOT NULL,
		tstamp TIMESTAMP DEFAULT (datetime('now')))`); err != nil {
		t.Fatalf("version table: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO goose_db_version (version_id, is_applied) VALUES (0,1),(1,1),(2,1)`); err != nil {
		t.Fatalf("seed partial chain: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	if got := MigrationSummary(path); got != "recorded=2 highest=3 pending=true" {
		t.Fatalf("partial chain: %q, want recorded=2 highest=3 pending=true", got)
	}

	db = openTestDB(t, path)
	if _, err := db.Exec(`INSERT INTO goose_db_version (version_id, is_applied) VALUES (3,1)`); err != nil {
		t.Fatalf("seed head: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	if got := MigrationSummary(path); got != "recorded=3 highest=3 pending=false" {
		t.Fatalf("complete chain: %q, want recorded=3 highest=3 pending=false", got)
	}
}
