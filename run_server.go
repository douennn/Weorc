//go:build server

package main

import (
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"

	"github.com/douennn/weorc/internal/failsurface"
	"github.com/douennn/weorc/internal/repository"
	"github.com/douennn/weorc/internal/utilities"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// serve runs the headless application (e2e, remote dev): the probe answers /health
// as the e2e readiness endpoint; bind defaults to loopback (dev:remote widens it).
func serve(handler http.Handler, logger *slog.Logger, bound []application.Service, _ *repository.Repository) error {
	port, err := serverPort()
	if err != nil {
		return err
	}
	host := serverHost()

	app := application.New(application.Options{
		Name:        appName,
		Description: "A local-first personal task manager",
		Logger:      logger,
		Services:    bound,
		Assets: application.AssetOptions{
			Handler: handler,
			// Same policy as the desktop build (csp.go) — this mode does not
			// set FRONTEND_DEVSERVER_URL, so e2e runs exercise it.
			Middleware:     cspMiddleware,
			DisableLogging: true,
		},
		Server: application.ServerOptions{Host: host, Port: port},
	})

	logger.Info("server listening", "host", host, "port", port)
	return app.Run()
}

// serverHost resolves the host here so ServerOptions.Host equals what wails will
// actually bind — the log cannot hide dev:remote's 0.0.0.0 exposure (no auth).
func serverHost() string {
	return utilities.GetEnvOrDefault("WAILS_SERVER_HOST", "localhost")
}

// serverPort resolves the port here so ServerOptions.Port equals what wails will
// actually serve — the log cannot drift, and bad values fail fast.
func serverPort() (int, error) {
	raw := os.Getenv("WAILS_SERVER_PORT")
	name := "WAILS_SERVER_PORT"
	if raw == "" {
		raw = utilities.GetEnvOrDefault("PORT", "8080")
		name = "PORT"
	}
	port, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid %s %q: %w", name, raw, err)
	}
	return port, nil
}

// ShowStartupFailure has no dialog on the headless build; the record and stderr carry it.
func ShowStartupFailure(_ *slog.Logger, _ failsurface.Record) {}
