package updatecheck

import (
	"encoding/pem"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

// The shipped updater's contract: the version it compares tags against,
// the one repository it checks, the pinned trust root, and the headless
// window mode the SPA's event flow depends on.
func TestConfig(t *testing.T) {
	cfg, err := Config("0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.CurrentVersion != "0.0.1" {
		t.Errorf("CurrentVersion = %q, want the running version", cfg.CurrentVersion)
	}
	if Repository != "douennn/Weorc" {
		t.Errorf("Repository = %q", Repository)
	}
	if RecheckEvent == "" {
		t.Error("RecheckEvent must be a non-empty event name")
	}
	if len(cfg.Providers) != 1 || cfg.Providers[0] == nil {
		t.Fatalf("providers = %v, want exactly the GitHub provider", cfg.Providers)
	}
	if cfg.Window != updater.WindowNone {
		t.Error("Window must be WindowNone — the SPA hosts the update flow")
	}
	block, _ := pem.Decode(cfg.PublicKey)
	if block == nil || block.Type != "PUBLIC KEY" {
		t.Fatalf("PublicKey is not a PEM PUBLIC KEY (got %q)", block.Type)
	}
}
