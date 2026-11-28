package main

import (
	"net/http"
	"os"
)

// contentSecurityPolicy is the desktop build's response header. It is
// defence-in-depth against a future injection bug, not a supply-chain
// control: `script-src 'self'` permits the app's own bundle, so a compromised
// dependency inside it sails through — what this stops is script arriving
// from anywhere else (an injected <script src>, an HTML-injection bug).
// Research and sources: .scratch/frontend-review/research/csp-posture.md.
//
// Two directives are load-bearing rather than defensive:
//   - style-src needs 'unsafe-inline' because Mantine injects <style>
//     elements at runtime and every component writes inline style attributes —
//     a nonce-based style policy would mean rewriting the app's styling.
//   - connect-src 'self' is what the bindings ride (same-origin POST
//     /wails/runtime); there are no streams or WebSockets in this build.
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; " +
	"frame-src 'none'; base-uri 'none'; form-action 'self'"

// cspMiddleware sets the policy on every asset response.
//
// Dev is exempt, using the same signal the asset server itself uses to decide
// it is in dev: `wails3 dev` exports FRONTEND_DEVSERVER_URL so the asset
// server can proxy the page from Vite (wails internal/commands/dev.go). That
// page carries an inline react-refresh preamble and talks to the HMR
// websocket — exactly what this policy forbids — so applying it there would
// break the loop and prove nothing: the policy has to be testable where it is
// meant to hold. `-tags server` (e2e, remote dev) does NOT set it, so those
// runs are served with the policy and exercise it end to end.
func cspMiddleware(next http.Handler) http.Handler {
	if os.Getenv("FRONTEND_DEVSERVER_URL") != "" {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
		next.ServeHTTP(w, r)
	})
}
