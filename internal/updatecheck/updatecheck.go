// Package updatecheck configures the shipped updater: the pinned trust
// root and the signed release manifest the desktop app checks on launch.
package updatecheck

import (
	_ "embed"

	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/endpoint"
)

// updater.pub is the public half of the Ed25519 update-signing key; the
// private half stays out of the repository — it signs each release
// (CONTRIBUTING.md, "Releases").
//
//go:embed updater.pub
var publicKey []byte

// manifestURL is where releases publish: the signed update manifest on
// the latest published GitHub Release. Drafts and prereleases are
// excluded from releases/latest, so installed apps see a version only
// after a human publishes it; before the first release exists this 404s,
// which the endpoint provider reads as "up to date". Artifact URLs in the
// manifest are relative and resolve against this URL.
const manifestURL = "https://github.com/douennn/Weorc/releases/latest/download/manifest.json"

// RecheckEvent is the Settings row's ask for another check: the JS
// runtime exposes updater events but no updater call, so the request
// crosses as a custom event.
const RecheckEvent = "weorc:updater:recheck"

// AutoSettingKey is the settings row behind the consent checkbox: "true"
// installs updates silently; anything else — absent included — asks first.
const AutoSettingKey = "updates.auto"

// Enabled is what a row's value means for silent installs: only the exact
// string SetAutoUpdate writes enables them — anything else keeps the
// ask-first path, so a fresh or corrupt row can never switch the launch
// check to silent installs.
func Enabled(raw string) bool { return raw == "true" }

// InstallEvent and RestartEvent are the SPA's consent seam. The framework
// wires its user:install / user:restart listeners only inside a
// CheckAndInstall session, which the ask-first path never opens — these
// listeners are always registered, so both modes answer the same buttons.
const InstallEvent = "weorc:updater:install"
const RestartEvent = "weorc:updater:restart"

// Config is the desktop updater configuration: the running version (no v
// prefix — the release tag carries it), the endpoint provider reading the
// signed manifest, the pinned public key (signatures mandatory — a release
// that fails verification is rejected), and WindowNone — the SPA hosts the
// flow through events instead of the framework's own window.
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
