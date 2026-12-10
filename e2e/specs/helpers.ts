import { expect, type Locator, type Page } from "@playwright/test";

// The specs share one server DB per run (the harness's fresh temp DB):
// there is no auth to sign in through — a visit boots straight into the
// shell, and every spec mints its own titles so rows never collide across
// files or retries.
export async function openApp(page: Page) {
  await page.goto("/");
  await page.getByTestId("app-shell").waitFor();
}

// CSS locator for a task row keyed by its exact title. Titles must be
// minted per attempt (the specs' module-level RUN counters) — the shared
// DB remembers every title ever written, and Playwright's retry re-runs
// the whole file against it.
export const row = (title: string) => `[data-testid="task-row"][data-title="${title}"]`;

// The ULID rides the row-menu testid — the stable handle for row menus,
// root buttons, and anything else keyed by id. Titles are for humans;
// ids are for assertions.
export async function idOf(rowLocator: Locator): Promise<string> {
  const tid = await rowLocator.getByTestId(/^row-menu-/).getAttribute("data-testid");
  if (!tid) throw new Error("row carries no menu button");
  return tid.replace("row-menu-", "");
}

// Drive the sticky composer: a single line submits with Enter; multi-line
// goes through the will-create summary's explicit confirm (the capture
// contract). Returns once the input has cleared — the composer clears only
// when the save settles, so waiting on the row alone can double-submit.
export async function capture(page: Page, text: string) {
  const composer = page.getByTestId("quick-add-textarea");
  await composer.waitFor();
  await composer.fill(text);
  if (text.includes("\n")) {
    await page.getByTestId("confirm-bulk-add").click();
  } else {
    await composer.press("Enter");
  }
  await expect(composer).toHaveValue("");
}

// The seeded open status a promotion lands on (the capture default is
// Backlog — parked work stays out of Next-up).
export const TODO_STATUS = "01JT1000000000000000000000";

// Sets one row's status to Todo through the tree's status cell — the
// picker every capture path uses; waits for the cell to read back.
export async function promote(page: Page, title: string) {
  const target = page.locator(row(title));
  await target.getByLabel(`Status of ${title}`).click();
  await page.getByTestId(`status-option-${TODO_STATUS}`).click();
  await expect(target.getByLabel(`Status of ${title}`)).toHaveText("Todo");
}

// Captures land parked on Backlog: a test whose intent needs open work
// (a Next-up row, an own-status assertion) promotes each captured row
// through the tree's status cell, then lands on Home where those surfaces
// live. Call after capture(); the next Home interaction auto-waits.
export async function captureAndPromote(page: Page, ...titles: string[]) {
  await page.goto("/#/tree");
  for (const title of titles) await promote(page, title);
  await page.getByTestId("nav-home").click();
}

// dnd-kit's PointerSensor gates at a strict >8px and CONSUMES the
// threshold-crossing move without repositioning the drag — a one-hop drag
// drops back at the grab point. Hence the sequence: press → nudge past the
// gate → wait for the overlay (proof the drag really started) → resolve
// the target → stepped travel → release. The target resolves AFTER
// activation because some droppables only mount while a drag is live (the
// tree's top-level drop strip). Shared by the dnd-kit specs (board cards,
// tree grips); the FullCalendar specs have their own mechanics.
// overlayTestId is required and per-surface — each drag wears its own
// drag-overlay testid; there is no shared overlay testid to wait on.
export async function pointerDrag(
  page: Page,
  source: Locator,
  target: Locator | (() => Locator),
  overlayTestId: string,
) {
  // Raw mouse coordinates cannot reach a row below the fold — Playwright's
  // mouse never auto-scrolls, and scrollIntoViewIfNeeded accepts a
  // partially visible element (a deep card's center can stay below the
  // fold, where the press lands on nothing). Center explicitly instead.
  await source.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const from = (await source.boundingBox())!;
  const cx = from.x + from.width / 2;
  const cy = from.y + from.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  // Diagonal nudge (proven for the dnd-kit grips): distance is all either
  // gate checks, but the grip drags have an established record on this
  // exact vector — the FC external drags use a horizontal one instead.
  await page.mouse.move(cx + 12, cy + 12, { steps: 4 });
  await page.getByTestId(overlayTestId).waitFor();
  // The top-level drop strip mounts with the drag, and it is a sibling of
  // the scrollport in the same flex column — so mounting it shrinks the
  // container and the browser re-clamps/anchors the scroll. Measuring the
  // target before that settles returns a box for where the row used to be,
  // and the release then collides onto the neighbouring row. Two frames let
  // the geometry settle, so the measured box matches the layout at release.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
  const t = typeof target === "function" ? target() : target;
  const box = (await t.boundingBox())!;
  // Clamp the drop point into the viewport: a tall column on an
  // accumulated DB has its center below the fold, and a raw mouse move to
  // off-screen coordinates lands on nothing (the drop silently no-ops).
  // The column/row rects still contain the clamped point.
  const vp = page.viewportSize()!;
  const tx = Math.min(Math.max(box.x + box.width / 2, 8), vp.width - 8);
  const ty = Math.min(Math.max(box.y + box.height / 2, 8), vp.height - 8);
  await page.mouse.move(tx, ty, { steps: 12 });
  await page.mouse.up();
}

// Call a bound Go method directly from the page — the read seam for a
// state check with no HTTP request to make.
// The framework serves the runtime ESM at /wails/runtime.js; evaluating
// it assigns window.wails, so import it once on first use. ByName is the
// stable entry: the generated code addresses methods by FNV-hashed numeric
// id, which is bundle-internal.
export async function bindingsCall<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ method, args }) => {
      type Runtime = { Call: { ByName(name: string, ...args: unknown[]): Promise<unknown> } };
      const w =
        (window as unknown as { wails?: Runtime }).wails ??
        ((await import("/wails/runtime.js")) as unknown as Runtime);
      return (await w.Call.ByName(method, ...args)) as T;
    },
    { method, args },
  );
}
