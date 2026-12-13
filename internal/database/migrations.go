package database

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"

	"github.com/pressly/goose/v3"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// ApplyMigrations applies the versioned migrations (schema + static defaults) at
// startup: a fresh database cannot function without them; an existing one rolls forward.
func ApplyMigrations(ctx context.Context, db *sql.DB) error {
	sub, err := fs.Sub(migrationsFS, "migrations")
	if err != nil {
		return fmt.Errorf("open embedded migrations: %w", err)
	}

	provider, err := goose.NewProvider(goose.DialectSQLite3, db, sub)
	if err != nil {
		return fmt.Errorf("create migration provider: %w", err)
	}

	if err := reconcileVersionRows(ctx, db); err != nil {
		return fmt.Errorf("reconcile version rows: %w", err)
	}

	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("apply migrations: %w", err)
	}
	return nil
}

// versionClaims checks a recorded version against the schema effect its migration wrote.
// Goose tracks version numbers, not file content, so a row recorded by a file that was
// renumbered away claims an effect the database never received; versions without a claim
// are trusted as recorded.
var versionClaims = map[int64]string{
	2: `SELECT COUNT(*) FROM sizes WHERE id = '01JS0000000000000000000000'`,
	3: `SELECT COUNT(*) FROM pragma_table_info('statuses') WHERE name = 'description'`,
}

// reconcileVersionRows re-opens the chain at the first recorded version whose claimed
// effect is absent: that row and every row above it are dropped — goose refuses
// out-of-order gaps — so provider.Up applies the current files for real. Versions below
// 2 are never questioned: the earlier chain reached the schema the current 00001 writes,
// and re-running it would collide with the existing tables.
//
// Its removal is the declared breaking change at v0.0.6: every release before v0.0.6 is
// marked pre-release then, so the supported floor is a database that opened a repaired
// build — one that skipped them all breaks, by declaration. Until that release it ships
// with every build, together with TestApplyMigrationsRepairsPreConsolidationVersionRows.
func reconcileVersionRows(ctx context.Context, db *sql.DB) error {
	var tables int
	if err := db.QueryRowContext(ctx, `
SELECT COUNT(*) FROM sqlite_master
WHERE type = 'table' AND name IN ('goose_db_version', 'sizes', 'statuses')`).Scan(&tables); err != nil {
		return fmt.Errorf("inspect schema: %w", err)
	}
	if tables < 3 {
		return nil
	}

	rows, err := db.QueryContext(ctx,
		`SELECT DISTINCT version_id FROM goose_db_version WHERE version_id >= 2 ORDER BY version_id`)
	if err != nil {
		return fmt.Errorf("list recorded versions: %w", err)
	}
	var recorded []int64
	for rows.Next() {
		var version int64
		if err := rows.Scan(&version); err != nil {
			_ = rows.Close()
			return fmt.Errorf("scan recorded version: %w", err)
		}
		recorded = append(recorded, version)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("iterate recorded versions: %w", err)
	}
	// Closed before the claim queries: the pool holds a single connection.
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close recorded versions: %w", err)
	}

	for _, version := range recorded {
		claim, checked := versionClaims[version]
		if !checked {
			continue
		}
		var holds int
		if err := db.QueryRowContext(ctx, claim).Scan(&holds); err != nil {
			return fmt.Errorf("verify version %d: %w", version, err)
		}
		if holds == 0 {
			if _, err := db.ExecContext(ctx,
				`DELETE FROM goose_db_version WHERE version_id >= ?`, version); err != nil {
				return fmt.Errorf("drop invalidated version rows: %w", err)
			}
			return nil
		}
	}
	return nil
}
