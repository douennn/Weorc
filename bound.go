package main

import (
	"github.com/douennn/weorc/internal/services"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// boundServices assembles the Wails service registrations the frontend
// calls through generated bindings. It lives in untagged code so the
// bindings generator sees the NewService calls under every build tag —
// the window and server serve functions mount this same list.
func boundServices(svc *services.Set) []application.Service {
	return []application.Service{
		application.NewService(svc.Tasks),
		application.NewService(svc.Catalog),
		application.NewService(svc.Goals),
		application.NewService(&svc.System),
	}
}
