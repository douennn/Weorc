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

const sqliteDriverName = "sqlite"

// The busy timeout absorbs checkpoint contention from the serialized writer.
const dsnPragmas = "?_pragma=busy_timeout(5000)" +
	"&_pragma=journal_mode(WAL)" +
	"&_pragma=synchronous(NORMAL)" +
	"&_pragma=foreign_keys(1)"

// DefaultPath returns DB_PATH or the per-user data file (XDG data home, else
// ~/.local/share); the home-relative default keeps a bare binary on one database.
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

// defaultDataFile returns the per-user database file: a relative XDG_DATA_HOME is
// ignored (it must be absolute); empty when no home directory resolves.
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

// NewDatabase opens SQLite with the pragmas and applies migrations before the HTTP
// listener opens; callers get the raw *sql.DB — repository methods and fixtures cross it.
func NewDatabase(ctx context.Context, logger *slog.Logger, path string) (*sql.DB, error) {
	_, statErr := os.Stat(path)
	dbExisted := statErr == nil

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
	// connection is the starting point.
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

	if dbExisted {
		started := time.Now()
		backupTaken, backupErr := backupBeforeMigrations(ctx, db, path)
		if backupErr != nil {
			closeErr := db.Close()
			if closeErr != nil {
				logger.Error("failed to close database after failed backup", "path", path, "error", closeErr)
			}
			logger.Error("failed to back up database before migrations", "path", path, "error", backupErr)
			return nil, fmt.Errorf("%w: %w", ErrBackupFailed, backupErr)
		}
		if backupTaken {
			logger.Info("pre-migration backup taken", "path", path, "duration", time.Since(started))
		}
	}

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

func buildDSN(path string) string {
	return "file:" + path + dsnPragmas
}
