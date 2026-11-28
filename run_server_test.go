//go:build server

package main

import "testing"

// TestServerHost pins the bind-host contract: WAILS_SERVER_HOST wins over
// the localhost default — the same precedence wails' resolveServerHost
// applies, so ServerOptions.Host and the startup log cannot drift from the
// effective bind. The dev:remote exposure (0.0.0.0, no auth) must be
// readable off the log line.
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
