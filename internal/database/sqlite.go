package database

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

// sqliteDriverName is the driver name registered by modernc.org/sqlite.
const sqliteDriverName = "sqlite"

// dsnPragmas applies the locked behavior config via the explicit _pragma=name(value)
// form: WAL journal, busy timeout to absorb checkpoint contention, NORMAL
// synchronous, and enforced foreign keys.
const dsnPragmas = "?_pragma=busy_timeout(5000)" +
	"&_pragma=journal_mode(WAL)" +
	"&_pragma=synchronous(NORMAL)" +
	"&_pragma=foreign_keys(1)"

// DefaultPath returns the database file path from the environment (DB_PATH),
// or the per-user data file (XDG data home, else ~/.local/share) when unset.
// A home-relative default keeps a bare binary run from any working
// directory on one database.
func DefaultPath() string {
	if path := os.Getenv("DB_PATH"); path != "" {
		return path
	}
	if path := defaultDataFile(); path != "" {
		return path
	}
	// No resolvable home directory: the file lands in the working directory.
	return "weorc.db"
}

// defaultDataFile returns the per-user database file, honoring XDG_DATA_HOME
// (which must be absolute per the spec; a relative value is ignored). Empty
// when no home directory can be resolved.
func defaultDataFile() string {
	if xdg := os.Getenv("XDG_DATA_HOME"); xdg != "" && filepath.IsAbs(xdg) {
		return filepath.Join(xdg, "weorc", "weorc.db")
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".local", "share", "weorc", "weorc.db")
}

// NewDatabase opens the SQLite database at path with the locked pragmas, verifies
// the connection, and applies the versioned migrations — all before the HTTP
// listener opens. Callers get the raw *sql.DB: repository methods and test
// fixtures both cross this seam.
func NewDatabase(ctx context.Context, logger *slog.Logger, path string) (*sql.DB, error) {
	// The default path lives in a per-user data directory that does not exist
	// on a fresh machine; a no-op when the directory is already there.
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		logger.Error("failed to create database directory", "path", path, "error", err)
		return nil, fmt.Errorf("create database directory: %w", err)
	}

	db, err := sql.Open(sqliteDriverName, buildDSN(path))
	if err != nil {
		logger.Error("failed to open database", "path", path, "error", err)
		return nil, fmt.Errorf("failed to open database: %w", err)
	}

	// Single writer: the app process is the only writer, so one serialized
	// connection is the starting point (tune at implementation).
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	if err := db.PingContext(pingCtx); err != nil {
		closeErr := db.Close()
		if closeErr != nil {
			logger.Error("failed to close database after failed ping", "path", path, "error", closeErr)
		}
		logger.Error("failed to connect to database", "path", path, "error", err)
		return nil, fmt.Errorf("failed to connect to database: %w", err)
	}

	// Apply versioned migrations before the HTTP listener opens (locked spec).
	if err := ApplyMigrations(ctx, db); err != nil {
		closeErr := db.Close()
		if closeErr != nil {
			logger.Error("failed to close database after failed migration", "path", path, "error", closeErr)
		}
		logger.Error("failed to apply migrations", "path", path, "error", err)
		return nil, err
	}

	logger.Info("successfully connected to database",
		"path", path,
		"driver", "modernc.org/sqlite",
		"max_conns", 1,
	)

	return db, nil
}

// buildDSN creates a SQLite data source name with the locked pragmas applied.
func buildDSN(path string) string {
	return "file:" + path + dsnPragmas
}
