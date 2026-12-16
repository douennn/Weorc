package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/failsurface"
	"github.com/douennn/weorc/internal/repository"
	"github.com/douennn/weorc/internal/rollback"
	"github.com/douennn/weorc/internal/services"
	"github.com/douennn/weorc/internal/utilities"
	"github.com/douennn/weorc/internal/version"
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

	if stop, err := devArgument(ctx, args); stop {
		return err
	}

	logger := slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{Level: parseLogLevel(utilities.GetEnvOrDefault("LOG_LEVEL", "info"))}))

	dbPath := database.DefaultPath()
	relaunchOrLog := func() {
		if err := rollback.Relaunch(); err != nil {
			logger.Error("relaunch after update rollback", "error", err)
		}
	}
	// A rolled-back launch relaunches and reports errRolledBack; every other failure
	// keeps its own error for the exit path.
	failStartup := func(err error) error {
		if surfaceFailure(logger, dbPath, err, ShowStartupFailure) {
			relaunchOrLog()
			return errRolledBack
		}
		return err
	}
	// An update whose previous attempt died recovers here, ahead of the database.
	recovered, err := rollback.Begin(dbPath)
	if err != nil && !errors.Is(err, rollback.ErrUnreadableState) {
		// A failed recovery must not continue onto a half-restored pair.
		return failStartup(err)
	}
	if err != nil {
		logger.Warn("update state unreadable", "error", err)
	}
	if recovered {
		writeRecord(logger, dbPath, rolledBackRecord(dbPath))
		relaunchOrLog()
		return errRolledBack
	}

	// Database connection (SQLite, WAL, single writer); migrations apply
	// here, before the application starts serving.
	db, err := database.NewDatabase(ctx, logger, dbPath)
	if err != nil {
		logger.Error("error creating database pool on startup", "error", err)
		return failStartup(err)
	}
	defer db.Close()

	repo := repository.New(db, logger)
	svc := services.New(repo, logger)

	// Quitting (signal or window close) runs Run's teardown, then the deferred
	// database close below.
	if err := serve(application.BundledAssetFileServer(distFS), logger, boundServices(svc), repo); err != nil {
		// The pool must be closed before recovery renames the database aside.
		_ = db.Close()
		return failStartup(err)
	}
	// Housekeeping runs only for a launch that made it this far: a failed run never GCs.
	if err := database.PruneBackups(dbPath); err != nil {
		logger.Error("failed to prune old backups", "path", dbPath, "error", err)
	}
	return nil
}

// errRolledBack keeps the single-1 exit contract: the launch failed even though the
// rollback recovered it.
var errRolledBack = errors.New("startup failed: the update was rolled back and the previous version relaunched")

func writeRecord(logger *slog.Logger, dbPath string, rec failsurface.Record) {
	if err := failsurface.Write(dbPath, rec); err != nil {
		logger.Warn("failure record not written", "error", err)
	}
}

func rolledBackRecord(dbPath string) failsurface.Record {
	return failsurface.Record{
		Class:      failsurface.ClassRollbackPerformed,
		AppVersion: version.Version,
		DBPath:     dbPath,
		Rollback:   "restored the previous version and its database",
	}
}

// surfaceFailure tries the paired rollback first; failing that it records the class and
// hands the record to show. True means the caller relaunches and returns errRolledBack.
func surfaceFailure(logger *slog.Logger, dbPath string, cause error, show func(*slog.Logger, failsurface.Record)) bool {
	if rolledBack, err := rollback.Recover(dbPath); err != nil {
		logger.Error("update rollback failed", "error", err)
	} else if rolledBack {
		writeRecord(logger, dbPath, rolledBackRecord(dbPath))
		return true
	}
	rec := failsurface.NewRecord(dbPath, failureClass(cause, dbPath), version.Version, cause)
	writeRecord(logger, dbPath, rec)
	show(logger, rec)
	return false
}

// failureClass maps a startup error to the record's class.
func failureClass(cause error, dbPath string) string {
	if errors.Is(cause, database.ErrBackupFailed) {
		return failsurface.ClassBackupAbort
	}
	if errors.Is(cause, database.ErrVersionSkew) {
		return failsurface.ClassSkew
	}
	if spent, err := rollback.Spent(dbPath); err == nil && spent {
		return failsurface.ClassRollbackExhausted
	}
	return failsurface.ClassMigration
}

// devArgument runs the dev-only launch arguments; stop means run returns err now.
// Production compiles the hooks out: seed falls through, failure-demo refuses.
func devArgument(ctx context.Context, args []string) (bool, error) {
	if len(args) < 2 {
		return false, nil
	}
	switch args[1] {
	case "seed", "seed-reset":
		if seedHook == nil {
			return false, nil
		}
		return true, seedHook(ctx, args[1] == "seed-reset")
	case "failure-demo":
		if poisonForDemo == nil {
			return true, fmt.Errorf("failure-demo exists only in dev builds")
		}
		if os.Getenv("DB_PATH") == "" {
			return true, fmt.Errorf("failure-demo refuses the default database at %s — set DB_PATH to a disposable database", database.DefaultPath())
		}
		if err := poisonForDemo(database.DefaultPath()); err != nil {
			return true, fmt.Errorf("poison the demo database: %w", err)
		}
		return false, nil
	}
	return false, nil
}

// seedHook is the dev build's seed entry point; production builds leave it
// nil, so the seed argument does not exist for a shipped binary.
var seedHook func(ctx context.Context, reset bool) error

// poisonForDemo is the dev build's failure-demo step; production builds leave it
// nil, so a shipped binary has no way to poison itself.
var poisonForDemo func(dbPath string) error

func parseLogLevel(v string) slog.Level {
	var level slog.Level
	if err := level.UnmarshalText([]byte(strings.TrimSpace(v))); err != nil {
		return slog.LevelInfo
	}
	return level
}
