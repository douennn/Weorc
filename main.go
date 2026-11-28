package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/repository"
	"github.com/douennn/weorc/internal/services"
	"github.com/douennn/weorc/internal/utilities"
	"github.com/wailsapp/wails/v3/pkg/application"
)

func main() {
	if err := run(os.Stdout, os.Args); err != nil {
		fmt.Fprintf(os.Stderr, "%s\n", err)
		os.Exit(1)
	}
}

func run(w io.Writer, args []string) error {
	// Signals cancel this ctx so in-flight migrations and seed abort
	// cleanly; once Run starts, wails owns SIGINT/SIGTERM shutdown (both
	// Notify registrations coexist).
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	// Subcommands run instead of serving: the dev/demo seed pair (dev loop
	// only — never part of product installs).
	if len(args) > 1 {
		switch args[1] {
		case "seed", "seed-reset":
			return runSeed(ctx, args[1] == "seed-reset")
		}
	}

	logger := slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{Level: parseLogLevel(utilities.GetEnvOrDefault("LOG_LEVEL", "info"))}))

	// Database connection (SQLite, WAL, single writer); migrations apply
	// here, before the application starts serving.
	db, err := database.NewDatabase(ctx, logger, database.DefaultPath())
	if err != nil {
		logger.Error("error creating database pool on startup", "error", err)
		return err
	}
	defer db.Close()

	repo := repository.New(db, logger)
	svc := services.New(repo, logger)

	// The SPA rides the framework's asset handler: the production file
	// server over the embed, or the Vite dev proxy under `wails3 dev` (the
	// HMR path). /wails/* and the server-mode probe are the framework's own
	// routes — no HTTP surface of ours remains. Quitting (signal or window
	// close) runs Run's teardown, then the deferred database close below.
	return serve(application.BundledAssetFileServer(distFS), logger, boundServices(svc), repo)
}

// runSeed applies (or resets) the unversioned dev/demo seed data against the
// configured database. Dev-only support: neither direction touches the
// schema. `seed` rebuilds — ResetSeed first, then ApplySeed — so it works on
// any dev DB, including one carrying hand-made rows the fixed ids don't
// match.
func runSeed(ctx context.Context, reset bool) error {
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

// parseLogLevel maps LOG_LEVEL (behavior config via environment) onto slog.
func parseLogLevel(v string) slog.Level {
	var level slog.Level
	if err := level.UnmarshalText([]byte(strings.TrimSpace(v))); err != nil {
		return slog.LevelInfo
	}
	return level
}
