package main

import (
	"io/fs"
	"testing"
)

// TestEmbeddedSPAPresent pins the embed contract: the shipped template's
// pattern (all:frontend/dist) carries the built SPA. A fresh checkout — where
// frontend/dist is gitignored — fails here (or at compile time) unless
// build:web ran first, which is exactly the gate the Taskfile deps enforce.
func TestEmbeddedSPAPresent(t *testing.T) {
	if _, err := fs.Stat(distFS, "frontend/dist/index.html"); err != nil {
		t.Fatalf("frontend/dist/index.html missing from the embed (run task build:web): %v", err)
	}
}
