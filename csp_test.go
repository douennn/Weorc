package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Pins the policy on every asset response: a dropped script-src or connect-src
// would undo the defence-in-depth; dev exemption rides the asset server's own signal.
func TestCSPMiddleware(t *testing.T) {
	t.Run("every response carries the policy", func(t *testing.T) {
		next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
		})
		rec := httptest.NewRecorder()
		cspMiddleware(next).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (the middleware must not break the chain)", rec.Code)
		}
		if got := rec.Header().Get("Content-Security-Policy"); got != contentSecurityPolicy {
			t.Fatalf("Content-Security-Policy = %q, want the full policy", got)
		}
	})

	t.Run("the load-bearing directives are all present", func(t *testing.T) {
		// Substring checks, not a full-string literal: whitespace edits
		// stay free, a dropped directive fails loudly.
		for _, directive := range []string{
			"default-src 'self'",
			"script-src 'self'",
			"style-src 'self' 'unsafe-inline'", // Mantine injects styles at runtime
			"connect-src 'self'",               // the bindings' same-origin POST
			"object-src 'none'",
			"frame-src 'none'",
			"base-uri 'none'",
			"form-action 'self'",
		} {
			if !strings.Contains(contentSecurityPolicy, directive) {
				t.Fatalf("policy missing %q: %s", directive, contentSecurityPolicy)
			}
		}
	})

	t.Run("the dev server is exempt", func(t *testing.T) {
		t.Setenv("FRONTEND_DEVSERVER_URL", "http://localhost:9245")
		called := false
		next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called = true
			w.WriteHeader(http.StatusOK)
		})
		rec := httptest.NewRecorder()
		cspMiddleware(next).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))

		if !called {
			t.Fatal("next handler not called — the exemption must pass the chain through untouched")
		}
		if got := rec.Header().Get("Content-Security-Policy"); got != "" {
			t.Fatalf("dev response carries policy %q, want none", got)
		}
	})
}
