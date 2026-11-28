//go:build server

package main

import (
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"

	"github.com/douennn/weorc/internal/repository"
	"github.com/douennn/weorc/internal/utilities"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// serve runs the headless application — the permanent server tag for e2e and
// remote development: the framework asset server, no window. The Wails
// probe answers /health — registered ahead of the asset handler — and is
// the e2e readiness endpoint; the bind defaults to loopback (wails' default;
// `WAILS_SERVER_HOST` widens it — the `task dev:remote` wrapper does for
// LAN development). bound registers the app's services for the generated
// bindings.
func serve(handler http.Handler, logger *slog.Logger, bound []application.Service, _ *repository.Repository) error {
	port, err := serverPort()
	if err != nil {
		return err
	}
	host := serverHost()

	app := application.New(application.Options{
		Name:        "Weorc",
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

// serverHost resolves the effective bind host the way serverPort resolves
// the port: wails applies WAILS_SERVER_HOST over ServerOptions.Host (then
// "localhost"), so resolving both here keeps ServerOptions.Host equal to
// what wails will actually bind and the startup log cannot hide an
// all-interfaces exposure — `task dev:remote` sets 0.0.0.0 and the app has
// no auth, so the address must be visible where it is read.
func serverHost() string {
	return utilities.GetEnvOrDefault("WAILS_SERVER_HOST", "localhost")
}

// serverPort resolves the effective listen port: wails applies
// WAILS_SERVER_PORT over ServerOptions.Port (then 8080), so resolving both
// here keeps ServerOptions.Port equal to what wails will actually serve and
// the startup log cannot drift from the effective port. Bad values fail
// fast, as the PORT contract always did.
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
