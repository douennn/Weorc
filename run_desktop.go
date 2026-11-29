//go:build !server

package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"path/filepath"
	"time"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/repository"
	"github.com/douennn/weorc/internal/updatecheck"
	"github.com/douennn/weorc/internal/version"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// serve runs the desktop application: the window frames the embedded SPA
// through the framework's asset handler — the production file server, or
// the Vite dev proxy under `wails3 dev`, which is what puts HMR in the
// window. bound registers the app's services for the generated bindings.
func serve(handler http.Handler, logger *slog.Logger, bound []application.Service, repo *repository.Repository) error {
	var app *application.App
	var window *application.WebviewWindow
	app = application.New(application.Options{
		Name:        "Weorc",
		Description: "A local-first personal task manager",
		Logger:      logger,
		Services:    bound,
		// Runs on every quit path while Run is still executing, so the
		// database is open and the window's getters still read live — except
		// on window close, where the WindowClosing hook below already saved
		// and saveGeometry's zero-size guard skips this repeat. On signal quit
		// the hook's emit is async and can lose to teardown, which makes this
		// the save that lands there.
		OnShutdown: func() {
			if window != nil {
				saveGeometry(logger, repo, window)
			}
		},
		SingleInstance: &application.SingleInstanceOptions{
			// Keyed to the database path: one window per database, so
			// distinct databases (dev, e2e temp) run side by side while a
			// second launch of the same database hands off to the open
			// window.
			UniqueID: singleInstanceID(),
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				if window, ok := app.Window.Get("main"); ok {
					window.UnMinimise()
					window.Focus()
				}
			},
		},
		Assets: application.AssetOptions{
			Handler: handler,
			// The desktop policy — see csp.go. Exempt in `wails3 dev`, where
			// the page comes from Vite and carries what it forbids.
			Middleware: cspMiddleware,
			// Nothing logs requests — there are none outside /wails/* — so
			// the asset server's per-request logging stays off.
			DisableLogging: true,
		},
	})

	// The shipped updater: headless (WindowNone) — the SPA renders the
	// flow from events — checking the signed release manifest on GitHub
	// Releases for a newer version. A misconfigured updater must never
	// keep the window from opening.
	if configureUpdater(logger, app, repo) {
		go func() {
			// The page attaches its updater listeners as it loads; check
			// after it has had the time to do so.
			time.Sleep(5 * time.Second)
			runUpdateCheck(logger, app, repo)
		}()
	}

	options := application.WebviewWindowOptions{
		Name:   "main",
		Title:  "Weorc",
		Width:  1000,
		Height: 618,
		// Minimum size: below this the layout breaks — a floating frame
		// can be dragged to nothing (tiling compositors place windows
		// themselves and ignore this).
		MinWidth:  720,
		MinHeight: 480,
		URL:       "/",
	}
	// Restore the saved frame when there is one; a missing or unreadable
	// settings row keeps the defaults — geometry never blocks startup.
	if g := loadGeometry(logger, repo); g != nil {
		options.X, options.Y = g.X, g.Y
		if g.Width > 0 {
			options.Width = g.Width
		}
		if g.Height > 0 {
			options.Height = g.Height
		}
		if g.Maximised {
			options.StartState = application.WindowStateMaximised
		}
	}
	window = app.Window.NewWithOptions(options)
	// A hook, not a listener: listeners run after the window has torn
	// down, when the geometry getters already read zero.
	window.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
		saveGeometry(logger, repo, window)
	})

	return app.Run()
}

// configureUpdater attaches the shipped updater to the app: the pinned
// config (internal/updatecheck), the Settings row's re-check listener,
// the SPA's consent-flow seam (install/restart), and the headless flow
// behind all of them. false means no checks will run — the app still
// opens; a broken updater never blocks startup.
func configureUpdater(logger *slog.Logger, app *application.App, repo *repository.Repository) bool {
	cfg, err := updatecheck.Config(version.Version)
	if err != nil {
		logger.Warn("updater not configured", "error", err)
		return false
	}
	if err := app.Updater.Init(cfg); err != nil {
		logger.Warn("updater not configured", "error", err)
		return false
	}
	app.Event.On(updatecheck.RecheckEvent, func(*application.CustomEvent) {
		go runUpdateCheck(logger, app, repo)
	})
	// The framework's user:install / user:restart listeners exist only
	// inside a CheckAndInstall session, which the ask-first path never
	// opens — these custom events are the always-on seam both modes drive.
	app.Event.On(updatecheck.InstallEvent, func(*application.CustomEvent) {
		go func() {
			if err := app.Updater.DownloadAndInstall(context.Background()); err != nil {
				logger.Debug("update install", "error", err)
			}
		}()
	})
	app.Event.On(updatecheck.RestartEvent, func(*application.CustomEvent) {
		go func() {
			if err := app.Updater.Restart(context.Background()); err != nil {
				logger.Debug("update restart", "error", err)
			}
		}()
	})
	return true
}

// runUpdateCheck runs one update round in the mode the consent setting
// picks: CheckAndInstall (silent, background) when opted in, Check-only —
// which surfaces update-available for the SPA to prompt on — when not.
// A failed check (no releases yet, offline) is expected noise, not an app
// error — the SPA toasts only failures the user asked for.
func runUpdateCheck(logger *slog.Logger, app *application.App, repo *repository.Repository) {
	var err error
	if autoInstallEnabled(context.Background(), repo) {
		err = app.Updater.CheckAndInstall(context.Background())
	} else {
		_, err = app.Updater.Check(context.Background())
	}
	if err != nil {
		logger.Debug("update check", "error", err)
	}
}

// autoInstallEnabled reads the consent checkbox; a failed read keeps the
// ask-first path — an unreadable row must never switch to silent installs.
func autoInstallEnabled(ctx context.Context, repo *repository.Repository) bool {
	raw, _, err := repo.GetSetting(ctx, updatecheck.AutoSettingKey)
	return err == nil && updatecheck.Enabled(raw)
}

// singleInstanceID derives the wails single-instance key from the absolute
// database path, hashed into one element: D-Bus (Linux) demands dot-separated
// elements that never start with a digit — the db- prefix guarantees that
// over hex — and hashing keeps two different paths from ever colliding on
// one key.
func singleInstanceID() string {
	path, err := filepath.Abs(database.DefaultPath())
	if err != nil {
		path = database.DefaultPath()
	}
	sum := sha256.Sum256([]byte(path))
	return fmt.Sprintf("io.github.douennn.weorc.db-%x", sum[:8])
}

// geometryKey is the settings row holding the persisted window frame.
const geometryKey = "window.geometry"

// windowGeometry is the persisted frame — one settings row, JSON: restored
// when the window is created and saved as it closes.
type windowGeometry struct {
	X         int  `json:"x"`
	Y         int  `json:"y"`
	Width     int  `json:"width"`
	Height    int  `json:"height"`
	Maximised bool `json:"maximised"`
}

// loadGeometry reads the persisted frame. A missing or unreadable row is no
// frame at all — a fresh install has no settings rows, and a corrupt one must
// not keep the window from opening.
func loadGeometry(logger *slog.Logger, repo *repository.Repository) *windowGeometry {
	raw, found, err := repo.GetSetting(context.Background(), geometryKey)
	if err != nil {
		logger.Warn("window geometry unreadable", "error", err)
		return nil
	}
	if !found {
		return nil
	}
	var g windowGeometry
	if err := json.Unmarshal([]byte(raw), &g); err != nil {
		logger.Warn("window geometry corrupt", "error", err)
		return nil
	}
	return &g
}

// saveGeometry persists the frame on quit — one write per attempt, both quit
// paths call it. Background context: the write races signal-cancelled
// contexts during shutdown and must still land.
func saveGeometry(logger *slog.Logger, repo *repository.Repository, window *application.WebviewWindow) {
	// Zero size means the window is already destroyed: the getters fall
	// through to zero once teardown has run. Both quit paths can reach here
	// at different stages of teardown, and a dead-window read must never
	// overwrite the frame a live attempt saved — so read size first and skip.
	width, height := window.Width(), window.Height()
	if width <= 0 || height <= 0 {
		return
	}
	x, y := window.Position()
	raw, err := json.Marshal(windowGeometry{
		X:         x,
		Y:         y,
		Width:     width,
		Height:    height,
		Maximised: window.IsMaximised(),
	})
	if err != nil {
		logger.Warn("window geometry not serialised", "error", err)
		return
	}
	if err := repo.SetSetting(context.Background(), geometryKey, string(raw)); err != nil {
		logger.Warn("window geometry not saved", "error", err)
	}
}
