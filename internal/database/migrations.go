package database

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"os"

	"github.com/pressly/goose/v3"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// ErrVersionSkew marks a database recorded past this build's newest migration — an old
// binary on a newer schema refuses to run rather than run wrong.
var ErrVersionSkew = errors.New("database version does not match this build")

// ApplyMigrations applies the versioned migrations (schema + static defaults) at
// startup: a fresh database cannot function without them; an existing one rolls forward.
func ApplyMigrations(ctx context.Context, db *sql.DB) error {
	provider, err := migrationProvider(db)
	if err != nil {
		return err
	}

	// A recorded version past every embedded migration is a schema this build does not
	// know; goose would apply nothing and raise nothing. Unreadable state fails in Up.
	if current, highest, err := provider.GetVersions(ctx); err == nil && current > highest {
		return fmt.Errorf("%w: recorded %d, newest migration %d", ErrVersionSkew, current, highest)
	}

	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("apply migrations: %w", err)
	}
	return nil
}

func migrationProvider(db *sql.DB) (*goose.Provider, error) {
	sub, err := fs.Sub(migrationsFS, "migrations")
	if err != nil {
		return nil, fmt.Errorf("open embedded migrations: %w", err)
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, db, sub)
	if err != nil {
		return nil, fmt.Errorf("create migration provider: %w", err)
	}
	return provider, nil
}

const migrationUnknown = "unknown"

// MigrationSummary is the recorded/highest/pending line at failure time, best-effort:
// "unknown" when the database cannot answer.
func MigrationSummary(dbPath string) string {
	if _, err := os.Stat(dbPath); err != nil {
		return migrationUnknown
	}
	db, err := sql.Open(sqliteDriverName, buildDSN(dbPath))
	if err != nil {
		return migrationUnknown
	}
	defer func() { _ = db.Close() }()

	provider, err := migrationProvider(db)
	if err != nil {
		return migrationUnknown
	}
	recorded, highest, err := provider.GetVersions(context.Background())
	if err != nil {
		return migrationUnknown
	}
	pending, err := provider.HasPending(context.Background())
	if err != nil {
		return migrationUnknown
	}
	return fmt.Sprintf("recorded=%d highest=%d pending=%t", recorded, highest, pending)
}
