//go:build !production

package main

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

func init() {
	poisonForDemo = poisonFailureDemo
}

// poisonFailureDemo leaves a database whose next migration must fail: migration 3
// starts by dropping a table that exists here only as a view. The database must be
// fresh — a used one fails the setup rather than being wiped.
func poisonFailureDemo(dbPath string) error {
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
		return fmt.Errorf("create directory: %w", err)
	}
	db, err := sql.Open("sqlite", "file:"+dbPath)
	if err != nil {
		return fmt.Errorf("open: %w", err)
	}
	defer func() { _ = db.Close() }()

	for _, stmt := range []string{
		`CREATE TABLE goose_db_version (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			version_id INTEGER NOT NULL,
			is_applied INTEGER NOT NULL,
			tstamp TIMESTAMP DEFAULT (datetime('now')))`,
		`INSERT INTO goose_db_version (version_id, is_applied) VALUES (0,1),(1,1),(2,1)`,
		`CREATE VIEW statuses_v3 AS SELECT 1`,
	} {
		if _, err := db.ExecContext(context.Background(), stmt); err != nil {
			return fmt.Errorf("apply poison (use a fresh database): %w", err)
		}
	}
	return nil
}
