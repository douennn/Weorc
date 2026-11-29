//go:build production

package main

import "testing"

// TestProductionHasNoSeedHook pins the shipped binary's side of the
// seed guard: seed_dev.go is not compiled here, so main.go's seedHook stays
// nil and `seed` is not an argument this build has — the dispatch falls
// through to the window instead of ever touching a database. If a production
// registration ever appears, this fails.
func TestProductionHasNoSeedHook(t *testing.T) {
	if seedHook != nil {
		t.Fatal("a production build must register no seed hook — the seed argument must be inert")
	}
}
