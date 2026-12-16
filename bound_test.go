package main

import (
	"fmt"
	"testing"

	"github.com/douennn/weorc/internal/services"
)

// Pins the registration shape: nothing else fails if another service is
// added here and never wired into the SPA (or a field dropped).
func TestBoundServicesRegistration(t *testing.T) {
	// A zero Set is enough: the test pins WHICH services register, not
	// their wiring (the services' behavior lives in their own suite).
	got := boundServices(&services.Set{})

	if len(got) != 5 {
		t.Fatalf("boundServices returned %d services, want exactly 5 (TaskService, CatalogService, GoalService, SystemService, FailureService)", len(got))
	}

	want := map[string]bool{
		"*services.TaskService":       true,
		"*services.CatalogService":    true,
		"*services.GoalService":       true,
		"*services.SystemService":     true,
		"*failsurface.FailureService": true,
	}
	for _, svc := range got {
		name := fmt.Sprintf("%T", svc.Instance())
		if !want[name] {
			t.Fatalf("unexpected service %s in the registration list", name)
		}
		delete(want, name)
	}
	if len(want) != 0 {
		t.Fatalf("missing services from the registration list: %v", want)
	}
}
