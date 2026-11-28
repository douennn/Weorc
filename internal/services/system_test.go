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
