package services

import (
	"context"

	"github.com/douennn/weorc/internal/version"
)

// SystemService answers app-level facts the SPA has no other seam for —
// behind the bindings like everything else it reads.
type SystemService struct{}

// Version reports the running build's semver: build/config.yml's
// info.version, kept in step by task common:version:sync (a drift test
// fails the gate when the copies disagree).
func (SystemService) Version(context.Context) string {
	return version.Version
}
