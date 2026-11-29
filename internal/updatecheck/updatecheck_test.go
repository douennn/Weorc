package updatecheck

import (
	"encoding/pem"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

// The shipped updater's contract: the version it compares manifests
// against, the one manifest URL it checks, the pinned trust root, and
// the headless window mode the SPA's event flow depends on.
func TestConfig(t *testing.T) {
	cfg, err := Config("0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.CurrentVersion != "0.0.1" {
		t.Errorf("CurrentVersion = %q, want the running version", cfg.CurrentVersion)
	}
	if manifestURL != "https://github.com/douennn/Weorc/releases/latest/download/manifest.json" {
		t.Errorf("manifestURL = %q", manifestURL)
	}
	if RecheckEvent == "" {
		t.Error("RecheckEvent must be a non-empty event name")
	}
	if len(cfg.Providers) != 1 || cfg.Providers[0] == nil {
		t.Fatalf("providers = %v, want exactly one provider", cfg.Providers)
	}
	if got := cfg.Providers[0].Name(); got != "endpoint" {
		t.Errorf("provider name = %q, want %q — the signed-manifest reader", got, "endpoint")
	}
	if cfg.Window != updater.WindowNone {
		t.Error("Window must be WindowNone — the SPA hosts the update flow")
	}
	block, _ := pem.Decode(cfg.PublicKey)
	if block == nil || block.Type != "PUBLIC KEY" {
		t.Fatalf("PublicKey is not a PEM PUBLIC KEY (got %q)", block.Type)
	}
}

// The consent value convention, pinned where it lives: only the exact
// string SetAutoUpdate writes enables silent installs.
func TestEnabled(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want bool
	}{
		{"true", true},
		{"false", false},
		{"", false},
		{"TRUE", false},
		{"garbage", false},
	} {
		if got := Enabled(tc.raw); got != tc.want {
			t.Errorf("Enabled(%q) = %v, want %v", tc.raw, got, tc.want)
		}
	}
}
