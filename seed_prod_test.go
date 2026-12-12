//go:build production

package main

import "testing"

// Pins the shipped binary's side of the seed guard: seed_dev.go is not compiled
// here, so seedHook stays nil — a production registration ever appearing fails.
func TestProductionHasNoSeedHook(t *testing.T) {
	if seedHook != nil {
		t.Fatal("a production build must register no seed hook — the seed argument must be inert")
	}
}
