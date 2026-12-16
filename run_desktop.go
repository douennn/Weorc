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
	"github.com/douennn/weorc/internal/failsurface"
	"github.com/douennn/weorc/internal/repository"
	"github.com/douennn/weorc/internal/rollback"
	"github.com/douennn/weorc/internal/updatecheck"
	"github.com/douennn/weorc/internal/version"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

func serve(handler http.Handler, logger *slog.Logger, bound []application.Service, repo *repository.Repository) error {
	var app *application.App
	var window *application.WebviewWindow
	app = application.New(application.Options{
		Name:        appName,
		Description: "A local-first personal task manager",
		Logger:      logger,
		Services:    bound,
		// Runs on every quit path with the database still open; on signal quit the
		// WindowClosing emit can lose to teardown (zero-size guard skips the repeat).
		OnShutdown: func() {
			if window != nil {
				saveGeometry(logger, repo, window)
			}
		},
		SingleInstance: &application.SingleInstanceOptions{
			// Keyed to the database path: distinct databases (dev, e2e temp) run
			// side by side; a second launch of one DB hands off to its open window.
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

	// Headless (the SPA renders the flow from events); a misconfigured
	// updater must never keep the window from opening.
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
		Title:  appName,
		Width:  1000,
		Height: 618,
		// Below this the layout breaks, and a floating frame can be dragged to
		// nothing (tiling compositors place windows themselves and ignore this).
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
	window.RegisterHook(events.Common.WindowShow, func(*application.WindowEvent) {
		if err := rollback.MarkHealthy(database.DefaultPath()); err != nil {
			logger.Warn("update commit", "error", err)
		}
	})

	return app.Run()
}

// configureUpdater wires the pinned config, the re-check listener, the consent
// seam and the headless flow; false means no checks — nothing blocks startup.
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
	// The framework's install/restart listeners exist only inside a CheckAndInstall
	// session the ask-first path never opens — these events are the seam both drive.
	app.Event.On(updatecheck.InstallEvent, func(*application.CustomEvent) {
		go func() {
			if err := app.Updater.DownloadAndInstall(context.Background()); err != nil {
				logger.Debug("update install", "error", err)
			}
		}()
	})
	app.Event.On(updatecheck.RestartEvent, func(*application.CustomEvent) {
		go func() {
			// Fail-closed: an update without its retained half can never be rolled back.
			if err := rollback.BeforeRestart(database.DefaultPath()); err != nil {
				logger.Error("update rollback not staged - restart cancelled", "error", err)
				return
			}
			if err := app.Updater.Restart(context.Background()); err != nil {
				logger.Debug("update restart", "error", err)
			}
		}()
	})
	return true
}

// runUpdateCheck picks CheckAndInstall vs Check-only from the consent setting;
// a failed check (no releases yet, offline) is expected noise, not an app error.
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

// singleInstanceID hashes the absolute database path into one element: D-Bus needs
// dot-separated elements not starting with a digit (db- over hex); no path collisions.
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

// loadGeometry reads the persisted frame; a missing or corrupt row is no frame
// at all — geometry must never keep the window from opening.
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

// saveGeometry persists the frame on quit (one write per attempt, both paths);
// background context: the write races signal-cancelled contexts and must land.
func saveGeometry(logger *slog.Logger, repo *repository.Repository, window *application.WebviewWindow) {
	// Zero size means teardown already ran; a dead-window read must never
	// overwrite the frame a live attempt saved.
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

// ShowStartupFailure is the failure surface's visible layer: a minimal app whose only
// service queues the dialog from inside Run — the only state where a queued dialog
// renders — then runs zero-window until the user dismisses it.
func ShowStartupFailure(logger *slog.Logger, rec failsurface.Record) {
	dialog := &failureDialog{logger: logger, rec: rec}
	app := application.New(application.Options{
		Name:     appName,
		Logger:   logger,
		Services: []application.Service{application.NewService(dialog)},
	})
	dialog.app = app
	if err := app.Run(); err != nil {
		logger.Error("failure dialog", "error", err)
	}
}

type failureDialog struct {
	logger *slog.Logger
	app    *application.App
	rec    failsurface.Record
}

// ServiceStartup queues the dialog and returns nil so the zero-window loop starts and
// dispatches it; the cancel button quits so click, Escape and window close all end it.
func (d *failureDialog) ServiceStartup(_ context.Context, _ application.ServiceOptions) error { //nolint:unparam // nil is the design: the zero-window loop only starts when startup succeeds
	dialog := d.app.Dialog.Error().
		SetTitle("Weorc couldn't start").
		SetMessage(d.rec.Message)
	ok := dialog.AddButton("OK")
	ok.OnClick(func() { d.app.Quit() })
	dialog.SetCancelButton(ok)
	if d.rec.IssueURL != "" {
		report := dialog.AddButton("Report this issue")
		report.OnClick(func() {
			if err := d.app.Browser.OpenURL(d.rec.IssueURL); err != nil {
				d.logger.Error("open issue url", "error", err)
			}
		})
	}
	dialog.Show()
	return nil
}
