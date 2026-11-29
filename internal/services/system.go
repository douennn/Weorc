package services

import (
	"context"
	"strconv"

	"github.com/douennn/weorc/internal/repository"
	"github.com/douennn/weorc/internal/updatecheck"
	"github.com/douennn/weorc/internal/version"
)

// SystemService answers app-level facts the SPA has no other seam for —
// behind the bindings like everything else it reads.
type SystemService struct {
	repo *repository.Repository
}

// Version reports the running build's semver: build/config.yml's
// info.version, kept in step by task common:version:sync (a drift test
// fails the gate when the copies disagree).
func (SystemService) Version(context.Context) string {
	return version.Version
}

// AutoUpdateEnabled reports the consent checkbox. The row is absent until
// the user opts in, so a fresh install answers false — ask before
// downloading.
func (s SystemService) AutoUpdateEnabled(ctx context.Context) (bool, error) {
	raw, _, err := s.repo.GetSetting(ctx, updatecheck.AutoSettingKey)
	if err != nil {
		return false, err
	}
	return updatecheck.Enabled(raw), nil
}

// SetAutoUpdate persists the consent checkbox: the value the launch check
// branches on, written only by this method so its semantics stay one
// string wide.
func (s SystemService) SetAutoUpdate(ctx context.Context, enabled bool) error {
	return s.repo.SetSetting(ctx, updatecheck.AutoSettingKey, strconv.FormatBool(enabled))
}
