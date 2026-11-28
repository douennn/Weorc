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
