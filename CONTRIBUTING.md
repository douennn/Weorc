# Contributing

Building and testing Weorc from source. End users need none of this —
they install from the [README](README.md).

## Prerequisites

- Go 1.27
- Node 26 + npm
- [task](https://taskfile.dev) (`go install github.com/go-task/task/v3/cmd/task@latest`)
- [wails3](https://wails.io) v3.1.0 — pinned (`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0`), same pin convention as golangci-lint
- Native toolchain for the desktop legs of the pipeline (CGO + GTK4/WebKitGTK
  dev headers — `wails3 doctor` checks them); the `-tags server` legs are
  CGO-free
- [worktrunk](https://worktrunk.dev) for worktree workflow

## Development

```sh
task dev          # wails3 dev: Vite (HMR) + the Weorc window, on the dev DB
task dev:remote   # headless server tag on :8080, all interfaces (remote dev; Vite HMR proxied in)
task test         # go test (real SQLite in-memory) + vitest
task lint         # golangci-lint + eslint (`task vet` runs go vet, also part of gates)
task gates        # vet + tests + lint + build + e2e
```

Dev database: `.data/weorc-dev.db` (migrations apply at server startup).
`task dev:seed` rebuilds the demo data (it wipes existing app data first; the
dev DB is disposable), `task dev:seed-reset` wipes the app data only (schema
and seeded defaults untouched).

## Run (single PC)

```sh
task build           # wails production pipeline -> bin/weorc
./bin/weorc          # opens the Weorc window (embedded SPA)
```

The binary embeds the SPA, creates its data directory, and applies migrations
before the window opens — the app boots straight into the shell (the migrations
seed the default statuses and sizes); product installs never carry seed data.
The target machine needs no Node or repo checkout.

Headless (e2e and remote development): `task dev:remote` — `wails3 dev
-tags server` against the dev DB: the watcher rebuilds and restarts the
headless binary on Go edits, Vite serves the app with HMR proxied in, and
the listener widens to all interfaces (LAN-reachable — the app has no
auth); plain `go run -tags server .` stays loopback-bound, and the Wails
`/health` probe answers on `http://localhost:8080`.

Cross-compile with `task build GOOS=<goos>` through the same pipeline
(artifacts land in `bin/`).

Version: `build/config.yml` `info.version` is the single hand-edited source.
`task common:version:bump VERSION=x.y.z` sets it and regenerates every
derived copy (Windows/nfpm metadata, `internal/version/version.go`, the
npm pair); a Go test fails if the copies disagree.

Config (env, all optional): `PORT` (`8080` — the `-tags server` listener only;
`WAILS_SERVER_PORT` overrides it; the desktop window has no port), `LOG_LEVEL` (`info`), and `DB_PATH` — default `$XDG_DATA_HOME/weorc/weorc.db`, else
`~/.local/share/weorc/weorc.db` (parent directory created on first start), so
the binary run from any working directory stays on one database.

Backups: copy the `.db` file with the process stopped (drop stale
`-wal`/`-shm` siblings on restore), or `VACUUM INTO` the live file — the
app keeps verified pre-migration backups itself, so the
manual recipe is for ad-hoc copies.

## Tests

- Go: the contract layer — real SQLite per test (no mocks), explicit
  subtests/closure helpers. Includes the pure-Go window-behavior tests
  (single-instance key, geometry data paths, the `-wal`-on-clean-close
  invariant, and the two-process handoff — the last needs
  `dbus-run-session` and skips without it).
- Web: Vitest + Testing Library over the bindings stub.
- E2E: Playwright against the server-tag app (`task e2e` — one-time setup:
  `cd e2e && npm ci` plus `npx playwright install` for the browsers;
  Playwright's webServer runs `go run -tags server .` on :8091 against a
  fresh temp database per run, so a run never collides with a dev instance).
  The bar: every route ships at least one e2e flow spec.
- `task gates` runs everything (vet, tests, coverage, bench, lint, build,
  e2e). Bindings regenerate before any typecheck, so a Go↔TS shape change
  fails the gate as an ordinary red; coverage fails below per-package
  floors.

## Releases

One version, one chain — `build/config.yml` is the only hand-edited copy
(see _Version_ above), and the update-signing key is the trust root:
the private half lives at `~/.config/wails/weorc-updater.key`, never in
the repository; the public half is embedded (`internal/updatecheck`).

1. `task common:version:bump VERSION=x.y.z` — sets the source and
   regenerates every derived copy.
2. `task release` — builds the Linux AppImage and the Windows updater
   zip, and writes `bin/manifest.json`, signed with the key above
   (`KEY=` overrides the path). The NSIS first-install installer builds
   separately with `task windows:create:nsis:installer` on a machine that
   has `makensis`.
3. Tag and publish: `git tag vx.y.z`, then `gh release create vx.y.z`
   with the artifacts **and** `manifest.json` uploaded beside them.

The desktop app checks Releases on launch (and from Settings → Check for
updates); it compares `internal/version` against the tag with the `v`
stripped, downloads the platform asset, verifies it against the embedded
public key, and swaps the binary in place — restart applies it. A start
that fails after an update rolls back to the previous version with its
database.
