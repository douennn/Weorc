package main

import (
	"net/http"
	"os"
)

// Defence-in-depth, not supply-chain control: script-src 'self' lets a compromised dependency through.
// 'unsafe-inline' style is required by Mantine's runtime injection; connect-src 'self' is what the bindings ride.
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; " +
	"frame-src 'none'; base-uri 'none'; form-action 'self'"

// Dev is exempt: the Vite page carries an inline react-refresh preamble and HMR
// websocket the policy forbids; `-tags server` runs serve with it and exercise it.
func cspMiddleware(next http.Handler) http.Handler {
	if os.Getenv("FRONTEND_DEVSERVER_URL") != "" {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
		next.ServeHTTP(w, r)
	})
}
