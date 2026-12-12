package main

import "embed"

// go:embed cannot reach parent directories, so the embed sits in package main;
// hash-mode routing means every nav requests a real asset, so no SPA fallback.
//
//go:embed all:frontend/dist
var distFS embed.FS
