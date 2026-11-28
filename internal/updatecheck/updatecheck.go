// Package updatecheck configures the shipped updater: the pinned trust
// root and the GitHub Releases provider the desktop app checks on launch.
package updatecheck

import (
	_ "embed"

	"github.com/wailsapp/wails/v3/pkg/updater"
	ghprovider "github.com/wailsapp/wails/v3/pkg/updater/providers/github"
)

// updater.pub is the public half of the Ed25519 update-signing key; the
// private half stays out of the repository — it signs each release
// (CONTRIBUTING.md, "Releases").
//
//go:embed updater.pub
var publicKey []byte

// Repository is where releases publish (owner/repo).
const Repository = "douennn/Weorc"

// RecheckEvent is the Settings row's ask for another check: the JS
// runtime exposes updater events but no updater call, so the request
// crosses as a custom event.
const RecheckEvent = "weorc:updater:recheck"

// Config is the desktop updater configuration: the running version (no v
// prefix — the release tag carries it), the GitHub provider, the pinned
// public key (signatures mandatory — a release that fails verification is
// rejected), and WindowNone — the SPA hosts the flow through events
// instead of the framework's own window.
func Config(currentVersion string) (updater.Config, error) {
	provider, err := ghprovider.New(ghprovider.Config{Repository: Repository})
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
