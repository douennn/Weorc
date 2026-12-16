import { expect, test, type Page } from "@playwright/test";
import { capture, openApp, idOf, pointerDrag } from "./helpers";

// The tree's remainder: what tree.spec doesn't reach — the real grip drag (sibling indent, the
// mid-drag top-level strip, the cycle guard), the deep-edit modal's full field set over the real wire, toolbar undo/redo over real writes, and archive staying archived; controls and prefs are the Vitest layer's — gestures, wire and reload persistence only here.

const RUN = Date.now().toString(36);
let attemptNo = 0;
const DRAG = () => `E2E trem drag ${RUN}-${++attemptNo}`;
const MODAL = () => `E2E trem modal ${RUN}-${++attemptNo}`;
const GOAL = () => `E2E trem goal ${RUN}-${++attemptNo}`;
const UNDO = () => `E2E trem undo ${RUN}-${++attemptNo}`;
const ARCH = () => `E2E trem arch ${RUN}-${++attemptNo}`;
const ARCH_CHILD = () => `E2E trem arch child ${RUN}-${++attemptNo}`;
const NOTE = () => `E2E trem note ${RUN}-${++attemptNo}`;

const row = (title: string) => `[data-testid="task-row"][data-title="${title}"]`;

// A write lands through applyMutation; a background reconcile then refetches. The tree's DOM is
// a pure function of server positions (buildTree re-sorts by position + ULID), so a reconcile can never reorder these rows; what a gesture must not cross is a render in flight — this barrier hands off once the row set has held still across two frames. Network-free by design (the refusal gesture writes nothing, so it needs no barrier).
const whenSettled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const signature = () =>
          Array.from(document.querySelectorAll('[data-testid="task-row"]'))
            .map((el) => el.getAttribute("data-title"))
            .join("\u0000");
        let previous = signature();
        let stable = 0;
        const tick = () => {
          const current = signature();
          stable = current === previous ? stable + 1 : 0;
          previous = current;
          if (stable >= 2) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );

// Land a date without navigating Mantine's unnamed month chevrons: click day 15 (20 for the
// second field) — always in-month. The calendar count waits are load-bearing: a closed popover stays `:visible` through its close-fade, so a day locator issued too early races two calendars and can bind to the wrong instance's day cell (writing the OTHER field's value); the caller asserts the DISPLAYED value round-trips, no locale format assumed.
async function pickDate(page: Page, testid: string, day: number) {
  const cals = page.locator(".mantine-Popover-dropdown:visible");
  await expect(cals).toHaveCount(0);
  await page.getByTestId(testid).click();
  await expect(cals).toHaveCount(1);
  await cals.getByRole("button", { name: new RegExp(`^${day} \\w+ \\d{4}$`) }).click();
  await expect(cals).toHaveCount(0);
  await expect(page.getByTestId(testid)).not.toHaveText("Pick a date");
}

test("the real grip drag: indent onto a sibling, the mid-drag top-level strip, the cycle guard", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  // parent → (alpha, beta): the fixture for all three gestures.
  const parent = DRAG();
  const alpha = DRAG();
  const beta = DRAG();
  await capture(page, `${parent}\n\t${alpha}\n\t${beta}`);
  await whenSettled(page);

  const parentRow = page.locator(row(parent));
  const alphaRow = page.locator(row(alpha));
  const betaRow = page.locator(row(beta));
  await expect(betaRow).toBeVisible();

  // (a) A leaf dragged onto its sibling becomes that sibling's child — the pointer must END
  // inside the target row (pointerWithin), and the grip is the only drag source.
  await pointerDrag(page, alphaRow.getByTestId("drag-handle"), betaRow, "tree-row-drag-overlay");
  await expect(alphaRow).toHaveAttribute("data-depth", "2");
  await expect(betaRow).toHaveAttribute("data-depth", "1");
  await whenSettled(page);

  // (b) The top-level drop strip exists ONLY while a drag is live, and
  // takes the dragged task back to the top level (the drag-side outdent).
  await expect(page.getByTestId("top-level-drop")).toHaveCount(0);
  await pointerDrag(page, alphaRow.getByTestId("drag-handle"), () => page.getByTestId("top-level-drop"), "tree-row-drag-overlay");
  await expect(alphaRow).toHaveAttribute("data-depth", "0");
  await whenSettled(page);

  // (c) The cycle guard: dropping the parent onto its own descendant resolves to nothing —
  // the pure core refuses, so the hierarchy is exactly as before; a refusal writes nothing, so there is no reconcile to wait out.
  await pointerDrag(page, parentRow.getByTestId("drag-handle"), betaRow, "tree-row-drag-overlay");
  await expect(parentRow).toHaveAttribute("data-depth", "0");
  await expect(betaRow).toHaveAttribute("data-depth", "1");
  await expect(alphaRow).toHaveAttribute("data-depth", "0");
});

test("the drop state spans the full row — tint, leading accent bar, rail mirror", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  const alpha = DRAG();
  const beta = DRAG();
  await capture(page, `${alpha}\n${beta}`);
  await whenSettled(page);

  const alphaRow = page.locator(row(alpha));
  const betaRow = page.locator(row(beta));
  await expect(betaRow).toBeVisible();

  // Hold a real grip drag over beta's ACTIONS RAIL (the sticky ⋮ cell). The drop state is the
  // row's own paint: an inline tint on the tr plus a 4px accent bar inset on the leading cell — both snap with the row, so no overlay rectangle exists to offset or to close at the rail.
  const handle = alphaRow.getByTestId("drag-handle");
  await handle.scrollIntoViewIfNeeded();
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  // Nudge from the PRESS POINT (center), not the box origin — an origin-relative hop lands
  // within the 8px gate and never arms the sensor (the drag overlay never mounts).
  await page.mouse.move(grip.x + grip.width / 2 + 12, grip.y + grip.height / 2 + 12, { steps: 4 });
  await page.getByTestId("tree-row-drag-overlay").waitFor();
  // Let the top-level strip's mount settle the scroll geometry before
  // measuring the target (the pointerDrag helper's lesson).
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const rail = betaRow.locator("td:last-child");
  const railBox = (await rail.boundingBox())!;
  await page.mouse.move(railBox.x + railBox.width / 2, railBox.y + railBox.height / 2, { steps: 4 });

  // The row wears the drop state: tint on the tr, bar on the leading cell, tint mirrored onto
  // the rail (positioned, paints over the tr's fill) — and nothing else: no outline, no rectangle overlay, no cell bands.
  await expect(betaRow).toHaveAttribute("data-drop-over", "true");
  const cells = betaRow.locator("td");
  const cellCount = await cells.count();
  expect(cellCount).toBeGreaterThan(2);
  const [rowOutline, cellShadows, pseudoContent, rowFill, railFill, barShadow] = await Promise.all([
    betaRow.evaluate((el) => getComputedStyle(el).outlineStyle),
    cells.evaluateAll((els) => els.map((el) => getComputedStyle(el).boxShadow)),
    betaRow.evaluate((el) => getComputedStyle(el, "::after").content),
    betaRow.evaluate((el) => getComputedStyle(el).backgroundColor),
    cells.nth(cellCount - 1).evaluate((el) => getComputedStyle(el).backgroundColor),
    cells.nth(0).evaluate((el) => getComputedStyle(el).boxShadow),
  ]);
  expect(rowOutline).toBe("none");
  expect(pseudoContent).toBe("none"); // no rectangle overlay
  // The accent bar is the leading cell's inset shadow — 4px of primary-6.
  expect(barShadow).toBe("rgb(18, 184, 134) 4px 0px 0px 0px inset");
  // Every cell except the leading (bar) and the rail (mirror) carries nothing.
  for (const shadow of cellShadows.slice(1, -1)) {
    expect(shadow).toBe("none");
  }
  expect(cellShadows[cellCount - 1]).toBe("none"); // the rail carries no band
  // The tint spans the row: tr fill and rail mirror are the same deeper
  // drop tint (primary-1), not the pale one the ready/done states use.
  expect(rowFill).toBe("rgb(195, 250, 232)");
  expect(railFill).toBe(rowFill);

  // A drop landing on the rail is a drop on the row — the cell gains no
  // drop semantics of its own (the actions column stays inert).
  await page.mouse.up();
  await expect(alphaRow).toHaveAttribute("data-depth", "1");
  await expect(betaRow).toHaveAttribute("data-depth", "0");
  await expect(betaRow).not.toHaveAttribute("data-drop-over", "true");
});

test("the tree scrollport declares a scrollbar lane for the drop state's right edge", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  // WebKitGTK (the desktop shell) draws OVERLAY scrollbars: zero layout width, the thumb
  // floating exactly where the drop tint's right edge lands (why the desktop alone showed the highlight on the scrollbar), and the scrollport's styled scrollbar forces a space-taking lane there (measured: clientWidth drops); Chromium reserves NO space even for styled scrollbars (measured), so the lane's space can't be asserted here — what this pins is that the rule reaches the production scrollport and declares the lane.
  const lane = await page
    .getByTestId("tree-scroll")
    .evaluate((el) => getComputedStyle(el, "::-webkit-scrollbar").width);
  expect(lane).toBe("10px");
});

test("the deep-edit modal: every field over the wire, then an immediate Work Note", async ({ page }) => {
  await openApp(page);

  // Fixture: a goal to tag with (self-contained — no reliance on another
  // spec's guarded fixture).
  const goalName = GOAL();
  await page.getByTestId("nav-goals").click();
  await page.getByTestId("new-goal-button").click();
  await page.getByTestId("goal-name-input").fill(goalName);
  await page.getByTestId("goal-save").click();
  await expect(page.locator(`[data-goal="${goalName}"]`)).toBeVisible();

  await page.getByTestId("nav-tree").click();
  const title = MODAL();
  await capture(page, title);
  const taskRow = page.locator(row(title));
  await expect(taskRow).toBeVisible();

  // Reload before opening the modal: the capture's background reconcile replaces every task
  // with a fresh object, and a reconcile landing while the modal is open rebinds the form to it — wiping unsaved edits; a fresh document has no reconcile in flight, so the modal's world is settled.
  await page.reload();
  await expect(taskRow).toBeVisible();

  // Fill the whole field set and Save: one PATCH carrying every field.
  await taskRow.getByTestId("task-title").click();
  await page.getByTestId("edit-task-form").waitFor();
  await page.getByTestId("edit-description").fill("E2E trem description");
  await pickDate(page, "edit-due", 20);
  await page.getByTestId("edit-goals").click();
  await page.getByRole("option", { name: goalName }).click();
  // The selected goal renders as a Mantine pill (the testid itself sits
  // on the readonly input beside the pills, which stays empty).
  const goalsPill = () => page.locator(".mantine-Pill-root").filter({ hasText: goalName });
  await expect(goalsPill()).toBeVisible();
  await page.getByTestId("edit-size").click();
  await page.getByRole("option", { name: "L", exact: true }).click();
  await expect(page.getByTestId("edit-size")).toHaveValue("L");
  const dueShown = await page.getByTestId("edit-due").textContent();
  await page.getByTestId("edit-save-close").click();
  await expect(page.getByTestId("edit-task-form")).toHaveCount(0);

  // Hard reload: every field round-tripped through the server.
  await page.reload();
  await taskRow.getByTestId("task-title").click();
  await page.getByTestId("edit-task-form").waitFor();
  await expect(page.getByTestId("edit-description")).toHaveValue("E2E trem description");
  await expect(page.getByTestId("edit-due")).toHaveText(dueShown!);
  await expect(goalsPill()).toBeVisible();
  await expect(page.getByTestId("edit-size")).toHaveValue("L");

  // The journal's defining seam: the note posts immediately — Save is never part of this flow
  // — and survives a reload; the entry is found by this attempt's minted text (the prefix family shares "work-note-", and a retry leaves earlier notes behind).
  const note = NOTE();
  const noteEntry = () => page.locator('div[data-testid^="work-note-"]').filter({ hasText: note });
  await page.getByTestId("work-note-draft").fill(note);
  await page.getByTestId("work-note-add").click();
  await expect(noteEntry()).toHaveCount(1);

  await page.reload();
  await taskRow.getByTestId("task-title").click();
  await page.getByTestId("edit-task-form").waitFor();
  await expect(noteEntry()).toHaveCount(1);
  await expect(page.getByTestId("edit-description")).toHaveValue("E2E trem description");
  await page.getByTestId("edit-close").click();
  await expect(page.getByTestId("edit-task-form")).toHaveCount(0);
});

test("the toolbar undo/redo contract over real writes, disabled at exhaustion", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  // A fresh document bootstraps with no history: both flags start dead.
  await expect(page.getByTestId("page-undo")).toBeDisabled();
  await expect(page.getByTestId("page-redo")).toBeDisabled();

  // The capture is the real write; the button pair is this area's contract
  // (clicks, not the hotkey — Home owns the hotkey seam).
  const title = UNDO();
  await capture(page, title);
  const taskRow = page.locator(row(title));
  await expect(taskRow).toBeVisible();
  await expect(page.getByTestId("page-undo")).toBeEnabled();

  // Undo reverts the creation; the stack is exhausted again, and redo is
  // the only live direction.
  await page.getByTestId("page-undo").click();
  await expect(taskRow).toHaveCount(0);
  await expect(page.getByTestId("page-undo")).toBeDisabled();
  await expect(page.getByTestId("page-redo")).toBeEnabled();

  // Redo replays it forward — the row returns from the wire.
  await page.getByTestId("page-redo").click();
  await expect(taskRow).toBeVisible();
});

test("archive removes the subtree and stays removed across a reload", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  const parent = ARCH();
  const child = ARCH_CHILD();
  await capture(page, `${parent}\n\t${child}`);
  const parentRow = page.locator(row(parent));
  const childRow = page.locator(row(child));
  await expect(childRow).toBeVisible();

  // Archive subtree is the cascade — single Archive dissolves instead (that contract is the
  // Vitest layer's). No confirm gate, and no archive browser exists to double-check it: the reload is the only witness that the write landed.
  const parentId = await idOf(parentRow);
  await parentRow.getByTestId(`row-menu-${parentId}`).click();
  await page.getByTestId(`menu-archive-subtree-${parentId}`).click();
  await expect(parentRow).toHaveCount(0);
  await expect(childRow).toHaveCount(0);

  await page.reload();
  await expect(page.locator(row(parent))).toHaveCount(0);
  await expect(page.locator(row(child))).toHaveCount(0);
});

test("the edit modal's Archive dissolves the parent — the child lifts, the modal leaves", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  const parent = ARCH();
  const child = ARCH_CHILD();
  await capture(page, `${parent}\n\t${child}`);
  const parentRow = page.locator(row(parent));
  const childRow = page.locator(row(child));
  await expect(childRow).toBeVisible();

  // Single Archive dissolves — children lift; the cascade is the row menu's separate item.
  const parentId = await idOf(parentRow);
  await parentRow.getByTestId(`row-menu-${parentId}`).click();
  await page.getByTestId(`menu-edit-${parentId}`).click();
  await page.getByTestId("edit-task-form").waitFor();
  await page.getByTestId("edit-archive").click();

  await expect(page.getByTestId("edit-task-form")).toHaveCount(0);
  await expect(parentRow).toHaveCount(0);
  await expect(childRow).toBeVisible();

  // Q3's undo half: the archive rides the same write() seam as the row's, so one entry
  // brings the parent back — and the child re-nests under it. (No reload after: the undo
  // stack is session-scoped, so the restore has to be witnessed before one.)
  await page.keyboard.press("Control+z");
  await expect(parentRow).toBeVisible();
  await expect(childRow).toHaveAttribute("data-depth", "1");
});

test("the drag overlay IS the row — measured width, full content, trailing the cursor", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  // Deliberately long: real titles push the row wide, and the overlay must
  // wear the row's own footprint rather than a tuned cap.
  const title = `${DRAG()} with a deliberately long title to widen the overlay`;
  await capture(page, title);
  await whenSettled(page);

  const taskRow = page.locator(row(title));
  await expect(taskRow).toBeVisible();

  const handle = taskRow.getByTestId("drag-handle");
  await handle.scrollIntoViewIfNeeded();
  const rowBox = (await taskRow.boundingBox())!;
  // Backdrop parity: the live row is transparent over the page, so the floating copy must fill
  // its own box with that same surface or the table shows through it; captured before the press — mid-drag the locator would match the overlay's mirrored row too.
  const backdrop = await taskRow.evaluate((el) => {
    for (let n: Element | null = el; n; n = n.parentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      if (bg !== "rgba(0, 0, 0, 0)") return bg;
    }
    return "";
  });
  // Start a real grip drag and measure the overlay mid-drag: the wrapper
  // anchors on the grip, so the shell corrects to the row's measured rect.
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 40, grip.y + 40, { steps: 4 });

  const overlay = page.getByTestId("tree-row-drag-overlay");
  await overlay.waitFor();
  const box = (await overlay.boundingBox())!;
  // Row parity: the overlay wears the source row's exact width — a curated
  // picture with a width cap of its own fails here.
  expect(Math.abs(box.width - rowBox.width)).toBeLessThan(1);
  const overlayText = (await overlay.textContent()) ?? "";
  // Full content: the title and the row's status cell — the same cells the
  // live row shows.
  expect(overlayText).toContain(title);
  expect(overlayText).toContain("Backlog");
  const overlayBg = await overlay.locator("table").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(overlayBg).toBe(backdrop);
  // And it trails the cursor instead of sitting on the seam the pointer is aiming at: the
  // overlay (the element carrying the testid) sits above the wrapper dnd-kit positions — its transform is what puts it there.
  const wrapperY = await overlay.evaluate((el) => el.parentElement!.getBoundingClientRect().y);
  expect(box.y).toBeLessThan(wrapperY);

  await page.mouse.up();
  await expect(overlay).toHaveCount(0);
});

test("Escape cancels a live drag — the drag overlay and the top-level strip both clear", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  const title = DRAG();
  await capture(page, title);
  await whenSettled(page);

  const taskRow = page.locator(row(title));
  await expect(taskRow).toBeVisible();

  const handle = taskRow.getByTestId("drag-handle");
  await handle.scrollIntoViewIfNeeded();
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 12, grip.y + grip.height / 2 + 12, { steps: 4 });
  await page.getByTestId("tree-row-drag-overlay").waitFor();
  // The drag-side outdent mounts with the drag — the second piece of state
  // the cancel has to release.
  await expect(page.getByTestId("top-level-drop")).toBeVisible();

  // dnd-kit cancels on Escape (resize/visibility/pointercancel too); without
  // a handler the overlay and the strip strand until the next drag clears them.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tree-row-drag-overlay")).toHaveCount(0);
  await expect(page.getByTestId("top-level-drop")).toHaveCount(0);
  await page.mouse.up();
});
