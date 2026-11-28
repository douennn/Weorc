package repository

import (
	"context"
	"testing"
)

// TestSettingsRoundTrip pins the KV pair the window-geometry persistence
// rides: an absent key is found=false rather than an error, set writes, and a
// second set overwrites in place.
func TestSettingsRoundTrip(t *testing.T) {
	repo := setupTestTasks(t)
	ctx := context.Background()

	if _, found, err := repo.GetSetting(ctx, "window.geometry"); err != nil || found {
		t.Fatalf("GetSetting on a fresh db = (found %v, err %v), want (false, nil)", found, err)
	}

	if err := repo.SetSetting(ctx, "window.geometry", `{"width":800}`); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}
	raw, found, err := repo.GetSetting(ctx, "window.geometry")
	if err != nil || !found || raw != `{"width":800}` {
		t.Fatalf("GetSetting = (%q, %v, %v), want ({\"width\":800}, true, nil)", raw, found, err)
	}

	if err := repo.SetSetting(ctx, "window.geometry", `{"width":1200}`); err != nil {
		t.Fatalf("SetSetting overwrite: %v", err)
	}
	raw, _, err = repo.GetSetting(ctx, "window.geometry")
	if err != nil || raw != `{"width":1200}` {
		t.Fatalf("after overwrite GetSetting = (%q, %v), want ({\"width\":1200}, nil)", raw, err)
	}
}
