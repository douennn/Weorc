package main

import (
	"fmt"
	"testing"

	"github.com/douennn/weorc/internal/services"
)

// TestBoundServicesRegistration pins the bindings seam's Go half: exactly
// the services the frontend imports, in one registration list.
// bound.go and frontend/bindings are regenerated together (the freshness
// guard), but nothing fails if a fourth service is added here and never
// wired into the SPA — or a field dropped — except this shape check.
func TestBoundServicesRegistration(t *testing.T) {
	// A zero Set is enough: the test pins WHICH services register, not
	// their wiring (the services' behavior lives in their own suite).
	got := boundServices(&services.Set{})

	if len(got) != 4 {
		t.Fatalf("boundServices returned %d services, want exactly 4 (TaskService, CatalogService, GoalService, SystemService)", len(got))
	}

	want := map[string]bool{
		"*services.TaskService":    true,
		"*services.CatalogService": true,
		"*services.GoalService":    true,
		"*services.SystemService":  true,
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
