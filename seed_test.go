//go:build !production

package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestSeedRefusesTheDefaultDatabase pins the dev-side guard: with
// DB_PATH unset, runSeed refuses — and refuses BEFORE
// NewDatabase, so nothing is created under the per-user default, the one
// database that holds real data.
func TestSeedRefusesTheDefaultDatabase(t *testing.T) {
	// XDG_DATA_HOME is absolute → DefaultPath resolves under the temp home,
	// so even a broken guard cannot reach the real database from this test.
	home := t.TempDir()
	t.Setenv("XDG_DATA_HOME", home)
	t.Setenv("DB_PATH", "")

	err := runSeed(context.Background(), false)
	if err == nil {
		t.Fatal("runSeed must refuse when DB_PATH is unset")
	}
	if !strings.Contains(err.Error(), "DB_PATH") {
		t.Fatalf("the refusal must name DB_PATH, got: %v", err)
	}
	if _, err := os.Stat(filepath.Join(home, "weorc", "weorc.db")); !os.IsNotExist(err) {
		t.Fatalf("a refusal must create nothing (stat: %v)", err)
	}
}
