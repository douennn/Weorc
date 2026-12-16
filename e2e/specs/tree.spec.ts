import { expect, test } from "@playwright/test";
import { capture, openApp } from "./helpers";

// The tree view, end to end. Real server DB. Row-menu/cell testids are ULID-keyed, so the
// specs extract the id from the row's data-title first; titles carry a per-run suffix (retry re-runs against the same server DB and duplicate titles break strict-mode locators); completion rides the Status cell, the title opens the edit modal.

const RUN = Date.now().toString(36);
// Unique per ATTEMPT, not just per run: retries re-run this spec against the same server DB,
// and a title surviving an earlier attempt makes the second attempt see two rows and fail its own uniqueness assertions (a module-level counter resets per attempt — the worker re-imports the module for each one).
let attemptNo = 0;
const PARENT = () => `E2E rooted parent ${RUN}-${++attemptNo}`;
const CHILD = () => `E2E rooted child ${RUN}-${++attemptNo}`;
const GRAND = () => `E2E rooted grandchild ${RUN}-${++attemptNo}`;
const INSERT = () => `E2E insert ${RUN}-${++attemptNo}`;

const row = (title: string) => `[data-testid="task-row"][data-title="${title}"]`;

test("capture → status-cell sweep-complete → undo → palette-move → title-edit modal → cell edit", async ({ page }) => {
  await openApp(page);

  // Bound once per attempt — the retry re-runs this body against the
  // same server DB, so a name minted per use would never match itself.
  const parentTitle = PARENT();
  const childTitle = CHILD();

  // --- Capture: a parent and its child through the real composer (the
  // will-create summary gates multi-line pastes — the capture contract).
  await page.goto("/#/tree");
  await page.getByTestId("quick-add-textarea").fill(`${parentTitle}\n\t${childTitle}`);
  await page.getByTestId("confirm-bulk-add").click();

  const parentRow = page.locator(row(parentTitle));
  const childRow = page.locator(row(childTitle));
  await expect(parentRow).toBeVisible();
  await expect(childRow).toBeVisible();

  // The ULIDs ride the row-menu testids — the handle for everything below.
  const childId = (await childRow.getByTestId(/^row-menu-/).getAttribute("data-testid"))!.replace("row-menu-", "");

  // --- Sweep: completing the parent through the STATUS cell (the only completion gesture)
  // hits the server's open_children conflict; the prompt offers the sweep; confirming finishes the subtree.
  await parentRow.getByLabel(`Status of ${parentTitle}`).click();
  await page.getByRole("menuitem", { name: "Done", exact: true }).click();
  await page.getByTestId("sweep-prompt").waitFor();
  await page.getByTestId("sweep-confirm").click();
  await expect(parentRow).toHaveAttribute("data-done", "true");
  await expect(childRow).toHaveAttribute("data-done", "true");

  // --- Undo reverts the sweep: both rows reopen (the replay replays the
  // completion's snapshot back through the eager write-back).
  await page.keyboard.press("Control+z");
  await expect(parentRow).not.toHaveAttribute("data-done");
  await expect(childRow).not.toHaveAttribute("data-done");

  // --- Palette-move: "Move to…" → Top level lifts the child out of the
  // parent's subtree — observable as depth 1 → 0 (data-depth).
  await expect(childRow).toHaveAttribute("data-depth", "1");
  await childRow.getByTestId(/^row-menu-/).click();
  await page.getByTestId(`menu-move-${childId}`).click();
  await page.getByTestId("move-palette").waitFor();
  await page.getByTestId("move-target-top").click();
  await expect(childRow).toHaveAttribute("data-depth", "0");

  // --- Cell edit: the priority editor writes one field through the update
  // route; the badge lands in the row.
  await childRow.getByTestId(/^priority-cell-/).click();
  await page.getByTestId("priority-option-2").click();
  await expect(childRow.getByText("p2")).toBeVisible();

  // --- Title → edit modal: clicking the title
  // opens the deep edit; Save lands the new title through saveEdit.
  await childRow.getByTestId("task-title").click();
  await page.getByTestId("edit-task-form").waitFor();
  await page.getByTestId("edit-title").fill(`E2E retitled ${RUN}`);
  await page.getByTestId("edit-save-close").click();
  await expect(page.locator(row(`E2E retitled ${RUN}`))).toBeVisible();
  await expect(page.locator(row(childTitle))).toHaveCount(0);
});

test("a resized column survives a hard reload (persisted widths)", async ({ page }) => {
  await openApp(page);

  await page.goto("/#/tree");
  const statusCol = page.locator("col").nth(2); // [0] leading frame, [1] title, [2] status
  const colStyle = () => statusCol.getAttribute("style");

  // The grip at the Status header's right edge; drag it +80px with real
  // mouse input — here it proves the built image's wiring.
  const grip = page.getByTestId("resize-status");
  const box = (await grip.boundingBox())!;
  const before = await colStyle();
  await page.mouse.move(box.x + 3, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 83, box.y + 10, { steps: 5 });
  await page.mouse.up();

  const after = await colStyle();
  expect(after).not.toBe(before);

  // A hard reload re-reads the persisted prefs — the width survives.
  await page.reload();
  await expect.poll(colStyle).toBe(after);
});

test("the trailing controls rail stays pinned to the scrollport's right edge while the table overflows", async ({ page }) => {
  // The sticky rail: the ⋮ menu + root button must never scroll off with the table. jsdom
  // can't prove stickiness (no layout) — this is the real-browser check.
  await openApp(page);
  await page.goto("/#/tree");

  const rail = page.locator("thead th").last();
  const cell = page.locator("tbody tr[data-testid]").first().locator("td").last();
  const scroller = page.getByTestId("tree-scroll");

  // The sticky CSS landed in the built image.
  await expect.poll(async () => rail.evaluate((el) => getComputedStyle(el).position)).toBe("sticky");
  await expect.poll(async () => rail.evaluate((el) => getComputedStyle(el).right)).toBe("0px");
  expect(await cell.evaluate((el) => getComputedStyle(el).position)).toBe("sticky");

  // The default column set overflows a 1280px viewport — the wrapper (not the page) scrolls,
  // so the rail's right edge stays flush with the wrapper's right edge …
  const pinned = async () => {
    const c = (await scroller.boundingBox())!;
    const r = (await rail.boundingBox())!;
    expect(Math.abs(r.x + r.width - (c.x + c.width))).toBeLessThanOrEqual(2);
  };
  await pinned();

  // … and stays there after scrolling the columns into view.
  await scroller.evaluate((el) => {
    el.scrollLeft = 200;
  });
  await pinned();
  // The table itself really did scroll (columns moved under the rail).
  expect(await scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);

  // Hover contract: a body-row hover tints the sticky corner (the mirror),
  // but hovering the HEADER never darkens it (the mirror is tbody-scoped).
  const cornerBg = () => rail.evaluate((el) => getComputedStyle(el).backgroundColor);
  const bgBeforeHeaderHover = await cornerBg();
  await page.locator("thead th").nth(2).hover(); // a field header, not the corner
  await page.waitForTimeout(100);
  expect(await cornerBg()).toBe(bgBeforeHeaderHover);

  const cellBg = () => cell.evaluate((el) => getComputedStyle(el).backgroundColor);
  const cellBeforeRowHover = await cellBg();
  await page.locator("tbody tr[data-testid]").first().hover();
  await expect.poll(cellBg).not.toBe(cellBeforeRowHover);
  // EXACT parity: the rail's tint IS the hovered row's tint (both read
  // Mantine's --tr-hover-bg — gray-1 light / dark-5 dark — not a guess).
  const rowBg = await page
    .locator("tbody tr[data-testid]")
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await cellBg()).toBe(rowBg);
});

test("the rail floats at the view's right edge when the table is narrower than the viewport", async ({ page }) => {
  // Sticky alone pins the rail to the TABLE's own right edge — right while the columns
  // overflow; on a wide viewport the table spans the scrollport, so the rail lands at the VIEW's edge either way.
  await openApp(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/#/tree");

  const scroller = page.getByTestId("tree-scroll");
  const rail = page.locator("thead th").last();
  const table = page.locator("table");

  // Polled: the columns land over a frame or two once the dataset does. Nothing overflows at
  // this width — a rail stranded where the table stopped looks identical here, so the flush check is what distinguishes spanning the scrollport from merely being sticky.
  await expect.poll(async () => scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  const flush = async () => {
    const c = (await scroller.boundingBox())!;
    const r = (await rail.boundingBox())!;
    const t = (await table.boundingBox())!;
    const edge = c.x + c.width;
    expect(Math.abs(r.x + r.width - edge)).toBeLessThanOrEqual(2);
    expect(Math.abs(t.x + t.width - edge)).toBeLessThanOrEqual(2);
  };
  await flush();
});

test("the tree table always fills the viewport height — rows scroll inside; the window never does", async ({ page }) => {
  // Full-height table: the table area is 100% of the available height even with few rows, so
  // the row scrollbar lives at the table's own right/bottom edge — not the window's.
  await openApp(page);
  await page.goto("/#/tree");
  const scroller = page.getByTestId("tree-scroll");
  const vp = page.viewportSize()!;
  // Polled: layout settles over a frame or two once the dataset lands, and
  // a one-shot sample right after goto is a coin flip the gate can't afford.
  const bottomFlush = async () => {
    await expect
      .poll(async () => {
        const box = (await scroller.boundingBox())!;
        return Math.abs(box.y + box.height - vp.height);
      })
      .toBeLessThanOrEqual(2);
  };
  const windowNeverScrolls = async () => {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollHeight <= document.documentElement.clientHeight + 1))
      .toBe(true);
  };

  // Full height even with few rows.
  await bottomFlush();
  await windowNeverScrolls();

  // Overflow the table vertically — enough rows to pass the viewport.

  // Each capture waits for the composer to clear (the save settled): filling over an in-flight
  // save swallows the next line — the same lesson the filter test documents.
  for (let i = 0; i < 25; i++) {
    await capture(page, `E2E fullheight ${RUN}-${i}`);
  }
  await expect(page.locator(row(`E2E fullheight ${RUN}-24`))).toBeVisible();

  // The CONTAINER scrolls its rows …
  expect(await scroller.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  // … at full height, bottom flush with the viewport …
  await bottomFlush();
  // … and the WINDOW never scrolls for them.
  await windowNeverScrolls();
});

test("a rooted view survives a hard reload — the root is the URL", async ({ page }) => {
  await openApp(page);

  // Bound once per attempt — the retry re-runs this body against the
  // same server DB, so a name minted per use would never match itself.
  const parentTitle = PARENT();
  const childTitle = CHILD();
  const grandTitle = GRAND();

  // Titles carry a per-run suffix, but the ULID is the only truly unique handle — the flow
  // below reads ids off rows and never keys a locator on a title another spec could share.
  await page.goto("/#/tree");
  // Three levels, because the assertion that matters is that an ANCESTOR crumb steps up one
  // level. With two levels the only crumb above the root is the root itself (bold, inert), so there would be nothing to click and the trail would be indistinguishable from a single exit button.
  await page.getByTestId("quick-add-textarea").fill(`${parentTitle}\n\t${childTitle}\n\t\t${grandTitle}`);
  await page.getByTestId("confirm-bulk-add").click();

  const parentRow = page.locator(row(parentTitle));
  const childRow = page.locator(row(childTitle));
  const grandRow = page.locator(row(grandTitle));
  await expect(grandRow).toBeVisible();

  const childId = (await childRow.getByTestId(/^row-menu-/).getAttribute("data-testid"))!.replace("row-menu-", "");

  // --- Rooting is parent-only: a LEAF's row carries no root button. The
  // grandchild is the only row here with no children of its own.
  await expect(grandRow.getByTestId(/^row-root-/)).toHaveCount(0);

  // --- The root button beside the ⋮ roots the view AND the URL. One click,
  // no menu in between — which is the whole reason it moved out of the list.
  const parentId = (await parentRow.getByTestId(/^row-menu-/).getAttribute("data-testid"))!.replace("row-menu-", "");
  await parentRow.getByTestId(/^row-root-/).click();
  await expect(page).toHaveURL(new RegExp(`root=${parentId}`));
  // The rooted world is the subtree. The trail's ROOT crumb names the same task as the row, so
  // row assertions are scoped to task-row — a bare title match would be satisfied by the breadcrumb and could not tell the two apart.
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(parentTitle);
  await expect(page.locator(row(parentTitle))).toHaveCount(1);
  await expect(page.locator(row(childTitle))).toHaveCount(1);
  // The grandchild hangs off the CHILD, so it is deeper than the child — that ancestry is the
  // property worth pinning. A collapsed subtree never emits its rows at all (flattenVisible), so this cannot be a visibility check.
  await expect(page.locator(row(grandTitle))).toHaveAttribute("data-depth", "2");

  // --- To get an ANCESTOR crumb you must root at a node that HAS one, and the root button only
  // exists on tasks with children, so the entry point is the CHILD — making the parent an ancestor crumb, the case a flat bar could never serve (stepping up one level would mean leaving the subtree entirely).
  await childRow.getByTestId(/^row-root-/).click();
  await expect(page).toHaveURL(new RegExp(`root=${childId}`));
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(childTitle);
  // Rooted at the child: the grandchild is in the world, the parent is not
  // — an ancestor is never inside its own descendant's subtree.
  await expect(page.locator(row(grandTitle))).toBeVisible();
  await expect(page.locator(row(parentTitle))).toHaveCount(0);

  // --- Stepping up to the PARENT re-roots there: the whole subtree is now
  // the world, and the child that was the root becomes a crumb.
  await page.getByTestId(`breadcrumb-${parentId}`).click();
  await expect(page).toHaveURL(new RegExp(`root=${parentId}`));
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(parentTitle);
  await expect(page.locator(row(parentTitle))).toHaveCount(1);
  await expect(page.locator(row(childTitle))).toHaveCount(1);
  await expect(page.locator(row(parentTitle))).toHaveAttribute("data-depth", "0");
  await expect(page.locator(row(childTitle))).toHaveAttribute("data-depth", "1");
  // The back button walks the step-up history: parent root → child root.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`root=${childId}`));
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(childTitle);

  // --- The root IS the address bar: a hard reload re-reads it, which is the whole reason it
  // lives in the URL. Re-rooting to the parent first, so the reload has a root worth keeping.
  await page.getByTestId(`breadcrumb-${parentId}`).click();
  await expect(page).toHaveURL(new RegExp(`root=${parentId}`));
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`root=${parentId}`));
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(parentTitle);
  await expect(page.locator(row(childTitle))).toHaveCount(1);
  // Rooted at the parent again, the grandchild is back under the child at
  // depth 2 — the ancestry, not the visibility, is what a reload restores.
  await expect(page.locator(row(grandTitle))).toHaveAttribute("data-depth", "2");

  // --- Home on the trail clears the param and the world returns.
  await page.getByTestId("breadcrumb-home").click();
  await expect(page).toHaveURL(/\/tree$/);
  // Unrooted is the same trail with Home alone — no separate hint box.
  await expect(page.getByTestId("breadcrumb-root")).toHaveCount(0);
  await expect(page.getByTestId("breadcrumb-home")).toBeVisible();

  // --- Back button walks the roots the user visited.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`root=${parentId}`));
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(parentTitle);

  // --- A stale root falls back to the full tree and SAYS SO.
  await page.goto("/#/tree?root=does-not-exist");
  await expect(page.getByTestId("root-stale")).toBeVisible();
  await expect(page.getByTestId("root-stale")).toContainText("no longer available");
  // The full world renders despite the stale id.
  await expect(page.locator(row(parentTitle))).toBeVisible();

  // Dismissing is also the way back: the stale param leaves the URL.
  await page.getByTestId("root-stale-dismiss").click();
  await expect(page).toHaveURL(/\/tree$/);
  await expect(page.getByTestId("root-stale")).toHaveCount(0);
});

test("search and filters stack live — query + status funnel compose", async ({ page }) => {
  await openApp(page);

  // Two distinguishable captures.

  // Wait for the INPUT to clear, not just the row: the store lands the row mid-save, but the
  // composer clears the input only when the save fully settles — typing into that window gets erased by the clear.
  await page.goto("/#/tree");
  const textarea = page.getByTestId("quick-add-textarea");
  await textarea.fill(`E2E filter alpha ${RUN}`);
  await textarea.press("Enter");
  await expect(page.locator(row(`E2E filter alpha ${RUN}`))).toBeVisible();
  await expect(textarea).toHaveValue("");
  await textarea.fill(`E2E filter beta ${RUN}`);
  await textarea.press("Enter");
  await expect(page.locator(row(`E2E filter beta ${RUN}`))).toBeVisible();

  // A live query narrows to the match.
  await page.getByTestId("tree-search").fill("alpha");
  await expect(page.locator(row(`E2E filter alpha ${RUN}`))).toBeVisible();
  await expect(page.locator(row(`E2E filter beta ${RUN}`))).toHaveCount(0);

  // The status funnel stacks ON TOP of the live query: Done + "alpha" →
  // nothing matches, and the header survives the empty state.
  await page.getByLabel("Filter Status").click();
  await page.getByRole("option", { name: "Done" }).click();
  await expect(page.getByTestId("tree-no-matches")).toBeVisible();
  await expect(page.getByTestId("sort-title")).toBeVisible();

  // Back to Backlog (where captures land): the query was live the whole
  // time — alpha returns.
  await page.getByRole("option", { name: "Backlog" }).click();
  await expect(page.locator(row(`E2E filter alpha ${RUN}`))).toBeVisible();
  await expect(page.locator(row(`E2E filter beta ${RUN}`))).toHaveCount(0);

  // Clearing the query loosens back to the filter's world.
  await page.getByTestId("tree-search-clear").click();
  await expect(page.locator(row(`E2E filter beta ${RUN}`))).toBeVisible();
});

test("the insertion band lands the row at the point, survives reload, and undoes as one entry", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  const rows = page.locator('tbody tr[data-testid="task-row"]');
  const target = rows.nth(1);
  const targetTitle = (await target.getAttribute("data-title"))!;
  // Rows are contiguous table rows: the target's top edge IS the seam
  // between it and the row above.
  const targetBox = (await target.boundingBox())!;
  const scBox = (await page.getByTestId("tree-scroll").boundingBox())!;
  const band = page.getByTestId("insert-band");
  const titleInput = page.getByTestId("add-child-title-input");

  const insertAtSeam = async (title: string) => {
    await page.mouse.move(scBox.x + 200, targetBox.y);
    await expect(band).toBeVisible();
    await band.click();
    // The title input takes focus on open.
    await expect(titleInput).toBeFocused();
    await titleInput.fill(title);
    await titleInput.press("Enter");
    await expect(page.locator(row(title))).toBeVisible();
  };

  // Hovering the seam arms the band at the point between two rows.
  const first = INSERT();
  await insertAtSeam(first);

  // The row lands ABOVE the row the seam pointed at,
  // wearing the landing flash…
  await expect(page.locator(row(first))).toHaveClass(/insertFlash/);
  let titles = await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-title")));
  expect(titles.indexOf(first)).toBeLessThan(titles.indexOf(targetTitle));

  // …and one Ctrl+Z archives it: one write, one history entry.
  await page.keyboard.press("Control+z");
  await expect(page.locator(row(first))).toHaveCount(0);

  // The undo stack is session-scoped (a reload clears it), so persistence
  // gets its own insert — same band, same point.
  const second = INSERT();
  await insertAtSeam(second);

  // A hard reload keeps the midpoint position — the key survived the wire.
  await page.reload();
  await expect(page.locator(row(second))).toBeVisible();
  titles = await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-title")));
  expect(titles.indexOf(second)).toBeLessThan(titles.indexOf(targetTitle));
});

test("a create the search would hide is pinned — the tint spans the row, opaque on the rail", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  const title = INSERT();
  await capture(page, `Pin host ${title}`);

  // A query the new title cannot match: without the pin this create would land invisible.
  await page.getByTestId("tree-search").fill("zz-nothing");
  const scBox = (await page.getByTestId("tree-scroll").boundingBox())!;
  const band = page.getByTestId("insert-band");
  await page.mouse.move(scBox.x + 200, scBox.y + 120);
  await expect(band).toBeVisible();
  await band.click();
  await page.getByTestId("add-child-title-input").fill(title);
  await page.getByTestId("add-child-title-input").press("Enter");

  const pinnedRow = page.locator(row(title));
  await expect(pinnedRow).toBeVisible();
  await expect(pinnedRow).toHaveAttribute("data-pinned", "true");

  // The rail wears the cue too (its opaque fill would paint over the row's flash), and the cue
  // is an overlay: the resting fill never leaves, so there is nothing to snap back to.
  await expect(pinnedRow).toHaveClass(/insertFlash/);
  await expect(pinnedRow.locator("td:last-child")).toHaveClass(/insertFlash/);
  expect(await pinnedRow.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain("linear-gradient");
  await expect(pinnedRow).not.toHaveClass(/insertFlash/);
  expect(await pinnedRow.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe("none");

  const fills = async () =>
    Promise.all([
      pinnedRow.evaluate((el) => getComputedStyle(el).backgroundColor),
      pinnedRow.locator("td:last-child").evaluate((el) => getComputedStyle(el).backgroundColor),
    ]);
  const [rowFill, railFill] = await fills();
  expect(rowFill).toBe("rgba(37, 99, 235, 0.12)");

  // The rail mirror must be opaque and equal to the tint composited over the row's surface.
  const rgbOf = (css: string): [number, number, number, number] => {
    const n = css.match(/[\d.]+/g)!.map(Number);
    return css.startsWith("color(")
      ? [n[0]! * 255, n[1]! * 255, n[2]! * 255, n[3] ?? 1]
      : [n[0]!, n[1]!, n[2]!, n[3] ?? 1];
  };
  const [r, g, b, a] = rgbOf(rowFill);
  const [rr, rg, rb, ra] = rgbOf(railFill);
  expect(a).toBeLessThan(1);
  expect(ra).toBe(1);
  const compositeOver = (c: number) => Math.round(c * a + 255 * (1 - a));
  // Rounded: the browser reports the color-mix result at full float precision.
  expect([rr, rg, rb].map(Math.round)).toEqual([compositeOver(r), compositeOver(g), compositeOver(b)]);

  // Hover must not split the halves: the tint rides inline and the rail mirrors it — neither
  // half swaps to the hover grey alone.
  await pinnedRow.hover();
  const [rowFillHover, railFillHover] = await fills();
  expect(rowFillHover).toBe(rowFill);
  expect(rgbOf(railFillHover).slice(0, 3).map(Math.round)).toEqual([rr, rg, rb].map(Math.round));
});

test("the title modal keeps focus when the row menu returns focus late", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  // The row menu's popover restores focus to its trigger ~10ms after it closes — after the
  // modal's own autofocus pass (the real race the jsdom tests can only simulate). The title input must win.
  const menu = page.locator('tbody tr[data-testid="task-row"] [data-testid^="row-menu-"]').first();
  const menuId = (await menu.getAttribute("data-testid"))!;
  await menu.click();
  await page.getByTestId(menuId.replace("row-menu-", "menu-add-child-")).click();

  await expect(page.getByTestId("add-child-title-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("add-child-form")).toHaveCount(0);
});

test("Enter saves in the edit modal and leaves it open — Save is the form's submit button", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  // jsdom cannot prove implicit submission (user-event dispatches no submit on Enter), so the
  // keyboard path is asserted here, in a real browser, against the button that carries it.
  const base = `E2E enter base ${RUN}-${++attemptNo}`;
  const title = `E2E enter saved ${RUN}-${++attemptNo}`;
  await capture(page, base);

  const menu = page.locator(`tbody tr[data-testid="task-row"][data-title="${base}"] [data-testid^="row-menu-"]`);
  await menu.click();
  const menuId = (await menu.getAttribute("data-testid"))!;
  await page.getByTestId(menuId.replace("row-menu-", "menu-edit-")).click();
  await page.getByTestId("edit-task-form").waitFor();

  await page.getByTestId("edit-title").fill(title);
  await page.getByTestId("edit-title").press("Enter");

  // The write lands — the edited row re-titles…
  await expect(page.locator(row(title))).toHaveAttribute("data-title", title);
  // …and Enter is Save, not close: the modal stays open on the saved value.
  await expect(page.getByTestId("edit-task-form")).toBeVisible();
  await expect(page.getByTestId("edit-title")).toHaveValue(title);
});
