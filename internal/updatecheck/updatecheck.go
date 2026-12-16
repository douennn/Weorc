// Package updatecheck configures the shipped updater: the pinned trust
// root and the signed release manifest the desktop app checks on launch.
package updatecheck

import (
	_ "embed"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/endpoint"
)

// updater.pub is the public half of the Ed25519 update-signing key; the
// private half stays out of the repository — it signs each release.
//
//go:embed updater.pub
var publicKey []byte

// RepoSlug is the GitHub repository every release and issue URL points at.
const RepoSlug = "douennn/Weorc"

// manifestURL is where releases publish: drafts and prereleases are excluded from
// releases/latest, so installed apps see a version only after a human publishes it; before the first release this 404s, read as "up to date".
const manifestURL = "https://github.com/" + RepoSlug + "/releases/latest/download/manifest.json"

// RecheckEvent is the Settings row's ask for another check: the JS runtime exposes updater
// events but no updater call, so the request crosses as a custom event.
const RecheckEvent = "weorc:updater:recheck"

// AutoSettingKey is the settings row behind the consent checkbox: "true"
// installs updates silently; anything else — absent included — asks first.
const AutoSettingKey = "updates.auto"

// Enabled is what a row's value means for silent installs: only the exact string
// SetAutoUpdate writes enables them — a fresh or corrupt row can never switch to silent installs.
func Enabled(raw string) bool { return raw == "true" }

// InstallEvent and RestartEvent are the SPA's consent seam: the framework wires its
// user:install/user:restart listeners only inside a CheckAndInstall session the ask-first path never opens — these are always registered, both modes answer alike.
const InstallEvent = "weorc:updater:install"
const RestartEvent = "weorc:updater:restart"

// Config is the desktop updater configuration: no v prefix (the release tag carries it),
// signatures mandatory (a failing release is rejected), and WindowNone — the SPA hosts the flow through events.
func Config(currentVersion string) (updater.Config, error) {
	provider, err := endpoint.New(endpoint.Config{URL: manifestURL})
	if err != nil {
		return updater.Config{}, err
	}
	return updater.Config{
		CurrentVersion: currentVersion,
		Providers:      []updater.Provider{provider},
		PublicKey:      publicKey,
		Window:         updater.WindowNone,
	}, nil
}
