import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

// frontend foundation flow: real backend, real server (Playwright's
// webServer: `go run .`, fresh temp DB per run). No auth — a visit boots
// straight into the shell. Navigation is the left sidebar; the sidebar and
// capture-bar shape is pinned by the nav test below.

// Per-attempt minting for the capture test's title — retries re-run
// against the same server DB, and the shared DB remembers every title.
let attemptNo = 0;

test("view switcher keeps chrome and swaps the page across all four views", async ({ page }) => {
  // Same walk as the old header suite, but through the sidebar's links — the
  // testids are stable, so this is the same contract asserted in a new home.
  await openApp(page);

  // Home is the default; walk the switcher and check the page swaps under a
  // persistent shell, with the active link following the route.
  await expect(page.getByTestId("page-home")).toBeVisible();

  await page.getByTestId("nav-tree").click();
  await expect(page.getByTestId("page-tree")).toBeVisible();
  await page.getByTestId("app-shell").waitFor();
  await expect(page.getByTestId("nav-tree")).toHaveAttribute("aria-current", "page");

  await page.getByTestId("nav-kanban").click();
  await expect(page.getByTestId("page-kanban")).toBeVisible();
  await expect(page.getByTestId("nav-kanban")).toHaveAttribute("aria-current", "page");

  await page.getByTestId("nav-goals").click();
  await expect(page.getByTestId("page-goals")).toBeVisible();
  await expect(page.getByTestId("nav-goals")).toHaveAttribute("aria-current", "page");

  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();
  await expect(page.getByTestId("nav-home")).toHaveAttribute("aria-current", "page");
});

test("unknown path redirects to /home", async ({ page }) => {
  // Booted, so the catch-all can land on the shell's default view.
  await openApp(page);

  await page.goto("/#/no/such/page");

  await expect(page.getByTestId("page-home")).toBeVisible();
  await expect(page).toHaveURL("/#/home");
});

test("sidebar renders and the capture bar heads every screen", async ({ page }) => {
  await openApp(page);

  const navbar = page.getByTestId("app-navbar");
  await expect(navbar).toBeVisible();
  // The header is the capture composer itself — present, not behind a button.
  const header = page.getByTestId("app-header");
  await expect(header.getByTestId("quick-add-textarea")).toBeVisible();
});

test("capture: the inline bar creates a task visible in the dataset", async ({ page }) => {
  // End-to-end capture: inline composer →
  // a real write over the bindings → the store lands the write →
  // the tree shows the created task.
  await openApp(page);

  // Minted per attempt: a fixed title would collide with the row an
  // earlier attempt (or an earlier run) already left in the shared DB.
  const title = `E2E capture line ${Date.now().toString(36)}-${++attemptNo}`;
  const textarea = page.getByTestId("quick-add-textarea");
  await textarea.waitFor();
  await textarea.fill(`${title} tomorrow p2`);
  // Live parse chips appear — the capture grammar is running.
  await expect(page.getByTestId("token-date")).toBeVisible();
  await textarea.press("Enter");
  // The composer clears only when the save settles — asserting against an
  // un-cleared input races the write.
  await expect(textarea).toHaveValue("");

  // The exact-title row match IS the cleaning proof: data-title is the
  // minted text with no "tomorrow p2" residue (a dirty title would not
  // match). Scoped to the tree so the composer and Home's ladder can
  // neither satisfy nor violate the locator, and waited out through the
  // view swap.
  await page.getByTestId("nav-tree").click();
  await expect(page.getByTestId("page-tree")).toBeVisible();
  await expect(page.locator(`[data-testid="task-row"][data-title="${title}"]`)).toBeVisible();
});
