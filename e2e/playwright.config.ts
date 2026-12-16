import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { defineConfig, devices } from "@playwright/test";

// E2E boots its own server: Playwright's webServer runs `go run -tags server .` on :8091 against
// a fresh temp database per run (removed by an exit handler), so a run never touches the dev DB or collides with a dev instance on :8080 (the server tag is the headless build); serial — the specs share one server DB; readiness is GET /health.
// Overridable so two runs (or a dev server) can coexist; the default is unchanged.
const PORT = Number(process.env.E2E_PORT ?? 8091);

// The config re-executes in each worker: only the runner (env still unset) may take a
// fresh dir and register the cleanup — a worker re-load must reuse the inherited dir or
// it would point specs at an empty orphan while the server holds the real database.
const dbDir = process.env.WEORC_E2E_DB_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "weorc-e2e-"));
if (!process.env.WEORC_E2E_DB_DIR) {
  process.env.WEORC_E2E_DB_DIR = dbDir;
  process.on("exit", () => fs.rmSync(dbDir, { recursive: true, force: true }));
}

export default defineConfig({
  testDir: "./specs",
  timeout: 30_000,
  workers: 1,
  // One retry keeps the gate honest — a broken feature fails both attempts —
  // without red-herring failures.
  retries: 1,
  webServer: {
    // Readiness is GET /health; the plain server mounts nothing else at it.
    // The module lives at the repo root — run from there.
    command: "go run -tags server .",
    cwd: "..",
    url: `http://localhost:${PORT}/health`,
    env: { PORT: String(PORT), DB_PATH: path.join(dbDir, "weorc.db") },
    reuseExistingServer: false,
    // A cold `go run .` compile exceeds Playwright's 60s default.
    timeout: 120_000,
  },
  use: {
    baseURL: `http://localhost:${PORT}`,
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
  },
});
