import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

// The banner is the record's reader end to end: seed the server's own data dir with an
// undismissed record, then pin the dismiss contract — seen survives a reload, the file
// survives for forensics, and the record is gone again for the specs that follow.

function recordPath(): string {
  const dbDir = process.env.WEORC_E2E_DB_DIR;
  if (!dbDir) throw new Error("WEORC_E2E_DB_DIR not exported by the playwright config");
  return path.join(dbDir, "last-failure.json");
}

test.afterEach(() => {
  const dbDir = process.env.WEORC_E2E_DB_DIR;
  if (dbDir) fs.rmSync(path.join(dbDir, "last-failure.json"), { force: true });
});

test("an undismissed record rides the header until dismissed", async ({ page }) => {
  // The env must be the server's own data dir, not a worker's fresh mkdtemp.
  expect(fs.existsSync(path.join(path.dirname(recordPath()), "weorc.db"))).toBe(true);
  fs.writeFileSync(
    recordPath(),
    JSON.stringify({
      time: "2026-12-15T00:00:00.000Z",
      level: "ERROR",
      msg: "startup failure",
      class: "migration",
      app_version: "e2e",
      error: "apply migrations: 00003 failed",
      db_path: path.join(path.dirname(recordPath()), "weorc.db"),
      migration: "recorded=2 highest=3 pending=true",
      unseen: true,
    }),
  );

  await openApp(page);
  await expect(page.getByTestId("failure-banner")).toBeVisible();
  await expect(page.getByText("The database couldn't be upgraded, so Weorc has stopped.")).toBeVisible();
  await expect(page.getByText("This launch started normally")).toBeVisible();
  await expect(page.getByRole("link", { name: "Report an issue" })).toHaveAttribute(
    "href",
    /github\.com\/douennn\/Weorc\/issues\/new/,
  );

  await page.getByTestId("failure-dismiss").click();
  await expect(page.getByTestId("failure-banner")).toHaveCount(0);

  await page.reload();
  await page.getByTestId("app-shell").waitFor();
  await expect(page.getByTestId("failure-banner")).toHaveCount(0);
  expect(fs.existsSync(recordPath())).toBe(true);
});
