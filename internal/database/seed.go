package database

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"strings"
)

//go:embed seed/*.sql
var seedFS embed.FS

// ApplySeed applies the fixed-id seed INSERTs (they collide with pre-existing data —
// callers reset first); goose's embedded-FS API lacks WithNoVersioning, so applied directly.
func ApplySeed(ctx context.Context, db *sql.DB) error {
	return seedCommand(ctx, db, "up")
}

// ResetSeed wipes rows the seed never created without touching schema or migration
// defaults, so a following ApplySeed always succeeds.
func ResetSeed(ctx context.Context, db *sql.DB) error {
	return seedCommand(ctx, db, "down")
}

func seedCommand(ctx context.Context, db *sql.DB, direction string) error {
	file, err := readSeedFile()
	if err != nil {
		return err
	}
	marker := "-- +goose Up"
	if direction != "up" {
		marker = "-- +goose Down"
	}
	sqlText := extractSection(file, marker)
	if strings.TrimSpace(sqlText) == "" {
		return fmt.Errorf("seed: empty %s section", direction)
	}
	if _, err := db.ExecContext(ctx, sqlText); err != nil {
		return fmt.Errorf("apply seed %s: %w", direction, err)
	}
	return nil
}

func readSeedFile() (string, error) {
	entries, err := seedFS.ReadDir("seed")
	if err != nil {
		return "", fmt.Errorf("open embedded seed: %w", err)
	}
	if len(entries) != 1 {
		return "", fmt.Errorf("seed: expected exactly one seed file, found %d", len(entries))
	}
	name := "seed/" + entries[0].Name()
	data, err := seedFS.ReadFile(name)
	if err != nil {
		return "", fmt.Errorf("read seed %s: %w", name, err)
	}
	return string(data), nil
}

// extractSection returns the statements under the -- +goose Up (or Down)
// marker, matching the goose hybrid file format.
func extractSection(file, marker string) string {
	lines := strings.Split(file, "\n")
	var out []string
	capturing := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		switch {
		case trimmed == "-- +goose Up" || trimmed == "-- +goose Down":
			capturing = trimmed == marker
			continue
		case strings.HasPrefix(trimmed, "--"):
			continue
		}
		if capturing && trimmed != "" {
			out = append(out, line)
		}
	}
	return strings.Join(out, "\n")
}
