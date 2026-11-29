package services

import (
	"context"
	"testing"

	"github.com/douennn/weorc/internal/version"
)

func TestSystemServiceVersion(t *testing.T) {
	got := (SystemService{}).Version(context.Background())
	if got != version.Version {
		t.Errorf("Version() = %q, want %q", got, version.Version)
	}
}

// TestSystemServiceAutoUpdate pins the consent round trip: a fresh service
// answers false (the row is absent until the user opts in), SetAutoUpdate
// writes the exact value the launch check branches on, and read-back agrees
// with what was written.
func TestSystemServiceAutoUpdate(t *testing.T) {
	svc, _ := newTestServices(t, discardLogger())
	ctx := context.Background()

	got, err := svc.System.AutoUpdateEnabled(ctx)
	if err != nil {
		t.Fatalf("AutoUpdateEnabled: %v", err)
	}
	if got {
		t.Error("fresh install must answer false — ask before downloading")
	}

	if err := svc.System.SetAutoUpdate(ctx, true); err != nil {
		t.Fatalf("SetAutoUpdate(true): %v", err)
	}
	if got, err := svc.System.AutoUpdateEnabled(ctx); err != nil || !got {
		t.Errorf("after opt-in: (%v, %v), want (true, nil)", got, err)
	}

	if err := svc.System.SetAutoUpdate(ctx, false); err != nil {
		t.Fatalf("SetAutoUpdate(false): %v", err)
	}
	if got, err := svc.System.AutoUpdateEnabled(ctx); err != nil || got {
		t.Errorf("after opt-out: (%v, %v), want (false, nil)", got, err)
	}
}
