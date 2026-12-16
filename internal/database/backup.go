package database

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"github.com/douennn/weorc/internal/utilities"
)

// ErrBackupFailed marks the fail-closed abort: no verified backup means no migration.
var ErrBackupFailed = errors.New("backup failed before migrations")

const (
	backupDirName    = "backups"
	backupFileGlob   = "weorc-*.db"
	maxBackups       = 3
	prunePendingName = ".prune-pending"
)

// backupBeforeMigrations copies the database when migrations are pending. Callers must
// treat failure as fatal: no verified backup means no migration (fail-closed). It reports
// whether a backup was taken, which is the only launch shape that may prune later.
func backupBeforeMigrations(ctx context.Context, db *sql.DB, dbPath string) (bool, error) {
	provider, err := migrationProvider(db)
	if err != nil {
		return false, err
	}
	pending, err := provider.HasPending(ctx)
	if err != nil {
		return false, fmt.Errorf("check pending migrations: %w", err)
	}
	if !pending {
		return false, nil
	}

	dir := backupDirFor(dbPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return false, fmt.Errorf("create backup directory: %w", err)
	}
	target := filepath.Join(dir, "weorc-"+utilities.UTCStamp()+".db")
	if _, err := db.ExecContext(ctx, "VACUUM INTO ?", target); err != nil {
		return false, fmt.Errorf("backup database: %w", err)
	}
	if err := verifyBackup(ctx, target); err != nil {
		return false, err
	}
	// Retention is deferred to a successful launch: the marker is consumed there,
	// so a run that fails after this point never GCs.
	if err := os.WriteFile(filepath.Join(dir, prunePendingName), nil, 0o600); err != nil {
		return false, fmt.Errorf("mark backup pruning pending: %w", err)
	}
	return true, nil
}

func backupDirFor(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), backupDirName)
}

// RestoreLatestBackup restores the newest backup beside dbPath over it — the database
// half of an update rollback, always paired with the binary half.
func RestoreLatestBackup(dbPath string) error {
	entries, err := filepath.Glob(filepath.Join(backupDirFor(dbPath), backupFileGlob))
	if err != nil {
		return fmt.Errorf("list backups: %w", err)
	}
	if len(entries) == 0 {
		return fmt.Errorf("no backup to restore beside %s", dbPath)
	}
	sort.Strings(entries)
	return restoreBackup(entries[len(entries)-1], dbPath)
}

// restoreBackup replaces dbPath with backupPath: the failed database is renamed aside
// (one retained) and its WAL sidecars dropped — a stale WAL over a restored file corrupts it.
func restoreBackup(backupPath, dbPath string) error {
	if _, err := utilities.SetAside(dbPath, ".failed-"); err != nil {
		return err
	}
	for _, sidecar := range []string{dbPath + "-wal", dbPath + "-shm"} {
		if err := os.Remove(sidecar); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("remove stale sidecar: %w", err)
		}
	}

	if err := utilities.CopyFileSync(backupPath, dbPath); err != nil {
		return fmt.Errorf("copy backup into place: %w", err)
	}
	return nil
}

// PruneBackups runs the retention ring once the launch is known good; the marker a
// backup-taking launch leaves behind gates it, so a failed run never GCs.
func PruneBackups(dbPath string) error {
	dir := backupDirFor(dbPath)
	if _, err := os.Stat(filepath.Join(dir, prunePendingName)); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("read prune marker: %w", err)
	}
	if err := pruneBackups(dir); err != nil {
		return err
	}
	if err := os.Remove(filepath.Join(dir, prunePendingName)); err != nil {
		return fmt.Errorf("clear prune marker: %w", err)
	}
	return nil
}

// pruneBackups keeps the newest ring of backups; stamp names sort chronologically.
func pruneBackups(dir string) error {
	entries, err := filepath.Glob(filepath.Join(dir, backupFileGlob))
	if err != nil {
		return fmt.Errorf("list backups: %w", err)
	}
	if len(entries) <= maxBackups {
		return nil
	}
	sort.Strings(entries)
	for _, stale := range entries[:len(entries)-maxBackups] {
		if err := os.Remove(stale); err != nil {
			return fmt.Errorf("remove stale backup: %w", err)
		}
	}
	return nil
}

// verifyBackup checks a fresh backup and deletes it on any doubt: a failed check must
// count as no backup, and a half-written file must never be mistaken for one.
func verifyBackup(ctx context.Context, path string) error {
	fail := func(err error) error {
		_ = os.Remove(path)
		return err
	}

	conn, err := sql.Open(sqliteDriverName, buildDSN(path))
	if err != nil {
		return fail(fmt.Errorf("open backup for verification: %w", err))
	}
	defer func() { _ = conn.Close() }()

	var result string
	if err := conn.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&result); err != nil {
		return fail(fmt.Errorf("verify backup: %w", err))
	}
	if result != "ok" {
		return fail(fmt.Errorf("backup failed integrity check: %s", result))
	}
	return nil
}
