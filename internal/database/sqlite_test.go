package database

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
)

func newTestLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func TestNewDatabaseOpensInMemoryDatabase(t *testing.T) {
	t.Run("ping succeeds on an in-memory database", func(t *testing.T) {
		ctx := context.Background()
		db, err := NewDatabase(ctx, newTestLogger(), ":memory:")
		if err != nil {
			t.Fatalf("NewDatabase: %v", err)
		}
		t.Cleanup(func() { _ = db.Close() })

		if err := db.PingContext(ctx); err != nil {
			t.Fatalf("PingContext: %v", err)
		}
	})
}

func TestForeignKeysEnforced(t *testing.T) {
	t.Run("foreign_keys pragma is applied from the DSN", func(t *testing.T) {
		ctx := context.Background()
		db, err := NewDatabase(ctx, newTestLogger(), ":memory:")
		if err != nil {
			t.Fatalf("NewDatabase: %v", err)
		}
		t.Cleanup(func() { _ = db.Close() })

		var enabled int
		if err := db.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&enabled); err != nil {
			t.Fatalf("PRAGMA foreign_keys: %v", err)
		}
		if enabled != 1 {
			t.Fatalf("want foreign_keys=1, got %d", enabled)
		}
	})
}

func TestBusyTimeoutApplied(t *testing.T) {
	t.Run("busy_timeout pragma is applied from the DSN", func(t *testing.T) {
		ctx := context.Background()
		db, err := NewDatabase(ctx, newTestLogger(), ":memory:")
		if err != nil {
			t.Fatalf("NewDatabase: %v", err)
		}
		t.Cleanup(func() { _ = db.Close() })

		var timeoutMs int
		if err := db.QueryRowContext(ctx, "PRAGMA busy_timeout").Scan(&timeoutMs); err != nil {
			t.Fatalf("PRAGMA busy_timeout: %v", err)
		}
		if timeoutMs != 5000 {
			t.Fatalf("want busy_timeout=5000, got %d", timeoutMs)
		}
	})
}

func TestDefaultPath(t *testing.T) {
	t.Run("DB_PATH wins over the per-user default", func(t *testing.T) {
		t.Setenv("DB_PATH", "/tmp/custom/weorc.db")
		t.Setenv("XDG_DATA_HOME", "")

		if got := DefaultPath(); got != "/tmp/custom/weorc.db" {
			t.Fatalf("DefaultPath() = %q, want /tmp/custom/weorc.db", got)
		}
	})

	t.Run("unset DB_PATH resolves under XDG_DATA_HOME", func(t *testing.T) {
		t.Setenv("DB_PATH", "")
		xdg := t.TempDir()
		t.Setenv("XDG_DATA_HOME", xdg)

		want := filepath.Join(xdg, "weorc", "weorc.db")
		if got := DefaultPath(); got != want {
			t.Fatalf("DefaultPath() = %q, want %q", got, want)
		}
	})

	t.Run("relative XDG_DATA_HOME is ignored in favor of the home data dir", func(t *testing.T) {
		t.Setenv("DB_PATH", "")
		t.Setenv("XDG_DATA_HOME", "relative/path")
		home := t.TempDir()
		t.Setenv("HOME", home)

		want := filepath.Join(home, ".local", "share", "weorc", "weorc.db")
		if got := DefaultPath(); got != want {
			t.Fatalf("DefaultPath() = %q, want %q", got, want)
		}
	})

	t.Run("no home directory falls back to the working directory", func(t *testing.T) {
		t.Setenv("DB_PATH", "")
		t.Setenv("XDG_DATA_HOME", "")
		t.Setenv("HOME", "")

		if got := DefaultPath(); got != "weorc.db" {
			t.Fatalf("DefaultPath() = %q, want weorc.db", got)
		}
	})
}

func TestNewDatabaseCreatesMissingParentDirectory(t *testing.T) {
	t.Run("a nested path that does not exist yet is created", func(t *testing.T) {
		ctx := context.Background()
		path := filepath.Join(t.TempDir(), "nested", "weorc.db")

		db, err := NewDatabase(ctx, newTestLogger(), path)
		if err != nil {
			t.Fatalf("NewDatabase: %v", err)
		}
		t.Cleanup(func() { _ = db.Close() })

		if _, err := os.Stat(filepath.Dir(path)); err != nil {
			t.Fatalf("parent directory was not created: %v", err)
		}
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("database file was not created: %v", err)
		}
	})
}

func TestWALJournalModeApplied(t *testing.T) {
	t.Run("journal_mode pragma is applied on a file database", func(t *testing.T) {
		ctx := context.Background()
		path := filepath.Join(t.TempDir(), "test.db")
		db, err := NewDatabase(ctx, newTestLogger(), path)
		if err != nil {
			t.Fatalf("NewDatabase: %v", err)
		}
		t.Cleanup(func() { _ = db.Close() })

		var mode string
		if err := db.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode); err != nil {
			t.Fatalf("PRAGMA journal_mode: %v", err)
		}
		if mode != "wal" {
			t.Fatalf("want journal_mode=wal, got %q", mode)
		}
	})
}

// TestCloseRemovesWALSidecars pins the quit chain's data-layer invariant:
// SQLite deletes the -wal/-shm files when the last connection closes
// cleanly, and our DSN never sets PERSIST_WAL against it. A shutdown that
// leaves them behind therefore means the close did not run cleanly — the
// window-close smoke checks the same fact against a real process.
func TestCloseRemovesWALSidecars(t *testing.T) {
	t.Run("a clean close leaves only the database file", func(t *testing.T) {
		ctx := context.Background()
		dir := t.TempDir()
		path := filepath.Join(dir, "test.db")
		db, err := NewDatabase(ctx, newTestLogger(), path)
		if err != nil {
			t.Fatalf("NewDatabase: %v", err)
		}

		// The migrations are the first write — the sidecars must exist
		// while the connection is open, or the close assertion below
		// proves nothing.
		for _, suffix := range []string{"-wal", "-shm"} {
			if _, err := os.Stat(path + suffix); err != nil {
				t.Fatalf("%s missing before close: %v", suffix, err)
			}
		}

		if err := db.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
		for _, suffix := range []string{"-wal", "-shm"} {
			if _, err := os.Stat(path + suffix); !os.IsNotExist(err) {
				t.Fatalf("%s survived a clean close (err=%v)", suffix, err)
			}
		}
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("database file missing after close: %v", err)
		}
	})
}
