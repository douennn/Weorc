package repository

import (
	"context"
	"database/sql"
	"errors"
)

// GetSetting reads one settings row. found is false when the key is absent —
// a missing setting is a normal state (a fresh install carries no rows), not
// an error.
func (r *Repository) GetSetting(ctx context.Context, key string) (value string, found bool, err error) {
	err = r.db.QueryRowContext(ctx, "SELECT value FROM settings WHERE key = ?", key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return value, true, nil
}

// SetSetting upserts one settings row.
func (r *Repository) SetSetting(ctx context.Context, key, value string) error {
	_, err := r.db.ExecContext(ctx,
		`INSERT INTO settings (key, value) VALUES (?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}
