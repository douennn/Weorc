//go:build server

package main

import "testing"

// Pins the bind-host contract: WAILS_SERVER_HOST wins with the same precedence
// wails applies — the log cannot drift and dev:remote's exposure stays readable.
func TestServerHost(t *testing.T) {
	t.Run("default is localhost", func(t *testing.T) {
		t.Setenv("WAILS_SERVER_HOST", "")
		if got := serverHost(); got != "localhost" {
			t.Fatalf("serverHost() = %q, want %q", got, "localhost")
		}
	})

	t.Run("WAILS_SERVER_HOST wins", func(t *testing.T) {
		t.Setenv("WAILS_SERVER_HOST", "0.0.0.0")
		if got := serverHost(); got != "0.0.0.0" {
			t.Fatalf("serverHost() = %q, want %q", got, "0.0.0.0")
		}
	})
}
