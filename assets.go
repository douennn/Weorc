package main

import "embed"

// The embed lives in package main at the repo root: go:embed cannot reach
// parent directories, and frontend/dist is what ships. The framework's
// asset handler serves it (AssetOptions.Handler — the production file
// server, the Vite dev proxy under `wails3 dev`). Routing is hash-mode,
// wails' recommended shape: every navigation requests "/" or a real asset,
// so the stock server needs no SPA fallback.
//
//go:embed all:frontend/dist
var distFS embed.FS
