//go:build !production

package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"

	"github.com/douennn/weorc/internal/database"
)

func init() {
	seedHook = runSeed
}

// runSeed rebuilds (ResetSeed then ApplySeed) so it works on any dev DB, including
// hand-made rows the fixed ids don't match; neither direction touches the schema.
func runSeed(ctx context.Context, reset bool) error {
	// Without DB_PATH this would target the per-user default — the one database
	// holding real data — so refuse before NewDatabase creates or migrates anything.
	if os.Getenv("DB_PATH") == "" {
		return fmt.Errorf("seeding refuses the default database at %s — set DB_PATH to the database you mean", database.DefaultPath())
	}

	logger := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))

	db, err := database.NewDatabase(ctx, logger, database.DefaultPath())
	if err != nil {
		return err
	}
	defer db.Close()

	if err := database.ResetSeed(ctx, db); err != nil {
		return err
	}
	if reset {
		fmt.Fprintln(os.Stderr, "seed reset applied")
		return nil
	}
	if err := database.ApplySeed(ctx, db); err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "seed applied")
	return nil
}
