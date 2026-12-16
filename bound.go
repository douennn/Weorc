package main

import (
	"github.com/douennn/weorc/internal/failsurface"
	"github.com/douennn/weorc/internal/services"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// appName titles every window and dialog, both build tags.
const appName = "Weorc"

// boundServices lives in untagged code so the bindings generator sees the
// NewService calls under every build tag.
func boundServices(svc *services.Set) []application.Service {
	return []application.Service{
		application.NewService(svc.Tasks),
		application.NewService(svc.Catalog),
		application.NewService(svc.Goals),
		application.NewService(&svc.System),
		application.NewService(&failsurface.FailureService{}),
	}
}
