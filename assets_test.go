package main

import (
	"io/fs"
	"testing"
)

// Pins the embed contract: frontend/dist is gitignored, so a fresh checkout
// fails here unless build:web ran — the gate the Taskfile deps enforce.
func TestEmbeddedSPAPresent(t *testing.T) {
	if _, err := fs.Stat(distFS, "frontend/dist/index.html"); err != nil {
		t.Fatalf("frontend/dist/index.html missing from the embed (run task build:web): %v", err)
	}
}
