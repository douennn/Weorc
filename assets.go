package main

import "embed"

// The embed sits in package main at the repo root — go:embed cannot reach parent
// directories; hash-mode routing means every nav requests a real asset, so no SPA fallback.
//
//go:embed all:frontend/dist
var distFS embed.FS
