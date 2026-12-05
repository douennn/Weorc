//go:build !production

package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"

	"github.com/douennn/weorc/internal/database"
)

// init registers the seed argument for dev builds only.
func init() {
	seedHook = runSeed
}

// runSeed applies (or resets) the unversioned dev/demo seed data against the
// configured database — a DEV command (main.go's dispatch guards the
// argument). Neither direction touches the schema. `seed`
// rebuilds — ResetSeed first, then ApplySeed — so it works on any dev DB,
// including one carrying hand-made rows the fixed ids don't match.
func runSeed(ctx context.Context, reset bool) error {
	// Seeding only ever writes where it was pointed. The documented flows
	// (task dev:seed, dev:seed-reset) set DB_PATH to the dev database;
	// without it this would target the per-user default — the one database
	// holding real data — so refuse before NewDatabase creates or migrates
	// anything.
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
