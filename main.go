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
	// Signals cancel this ctx so in-flight migrations and seed abort cleanly;
	// both Notify registrations coexist with wails' own SIGINT/SIGTERM handling.
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	// Production builds compile out seed_dev.go: the shipped binary has no `seed`
	// argument, and runSeed refuses without an explicit DB_PATH — no release wipes.
	if len(args) > 1 && seedHook != nil {
		switch args[1] {
		case "seed", "seed-reset":
			return seedHook(ctx, args[1] == "seed-reset")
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

	// Quitting (signal or window close) runs Run's teardown, then the deferred
	// database close below.
	return serve(application.BundledAssetFileServer(distFS), logger, boundServices(svc), repo)
}

// seedHook is the dev build's seed entry point; production builds leave it
// nil, so the seed argument does not exist for a shipped binary.
var seedHook func(ctx context.Context, reset bool) error

func parseLogLevel(v string) slog.Level {
	var level slog.Level
	if err := level.UnmarshalText([]byte(strings.TrimSpace(v))); err != nil {
		return slog.LevelInfo
	}
	return level
}
