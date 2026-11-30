import { expect, test, type Page } from "@playwright/test";
import { bindingsCall, capture, openApp } from "./helpers";

// The schedule's own gestures, beyond home.spec's creation spine: event
// move (the respan write), click-select → × delete, the native overlap
// refusal, and the toolbar's navigation/views. The drag-resize GESTURE is
// deferred (named in the plan) — it rides the same respan handler move
// pins. v7 hashes
// every class, so the anchors are attributes and text: [data-time] cells
// (the wide ones — each half-hour also carries an 8px gutter tick) and
// the event title span.

const RUN = Date.now().toString(36);
let attemptNo = 0;
const LIST_LOG_RANGE = "github.com/douennn/weorc/internal/services.TaskService.ListLogEntriesInRange";
const A = () => `E2E sched a ${RUN}-${++attemptNo}`;
const B = () => `E2E sched b ${RUN}-${++attemptNo}`;

const gridEvent = (page: Page, title: string) =>
  page.getByTestId("schedule-grid").locator("span", { hasText: title }).first();

// Earlier attempts'/runs' blocks go first — eventOverlap:false natively
// and silently refuses a drop on top of one.
async function clearGrid(page: Page) {
  // The store's intervals land with the bootstrap, but FullCalendar
  // paints its event SPANS a beat after its cells — a count taken between
  // the two sees an empty grid, skips the cleanup, and the drop then
  // collides with the invisible leftover (eventOverlap:false refuses it
  // natively). The wire is ground truth for how many blocks should paint:
  // a fresh DB per run, every interval an E2E leftover, every drop
  // clamped into the day the grid draws — wait for the span count to
  // reach it before counting for real.
  await page.locator("[data-time]").first().waitFor({ state: "attached" });
  const leftovers = page.getByTestId("schedule-grid").locator("span", { hasText: "E2E " });
  const expected = (await bindingsCall<unknown[]>(page, LIST_LOG_RANGE, "", "")).length;
  if (expected > 0) {
    await expect.poll(() => leftovers.count()).toBe(expected);
  }
  for (let i = 0; i < 10; i++) {
    const before = await leftovers.count();
    if (before === 0) break;
    await leftovers.first().click();
    await page.getByTestId("schedule-delete").click();
    await expect(leftovers).toHaveCount(before - 1);
  }
}

// The box of the droppable cell `slotsAhead` of now, scrolled into view —
// always after any fixture task's creation, always in the viewport.
async function cellBox(page: Page, slotsAhead: number) {
  return page.getByTestId("schedule-grid").evaluate((g, ahead: number) => {
    const cells = [...g.querySelectorAll("[data-time]")].filter((e) => e.clientWidth > 100);
    const now = Math.floor((Date.now() % 86_400_000) / 1_800_000);
    const cell = cells[Math.min(now + ahead, cells.length - 1)];
    cell.scrollIntoView({ block: "center" });
    const r = cell.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, slotH: cell.getBoundingClientRect().height };
  }, slotsAhead);
}

// One gesture: press the Next-up row, nudge past FullCalendar's 5px gate
// (its crossing move STARTS the drag), travel, release.
async function dropRow(page: Page, title: string, slotsAhead: number) {
  const source = page.locator(`[data-testid="next-up-row"][data-title="${title}"]`);
  // A capture's background reconcile re-orders the ladder to server order;
  // measuring before it settles leaves stale coordinates under the press
  // (the drag never starts — the gesture degrades to text selection).
  // networkidle drains the reconcile batch.
  await page.waitForLoadState("networkidle");
  // Center the row in the ladder explicitly: hover() accepts a partially
  // visible row (it only scrolls fully-out-of-view elements), so a deep
  // row on an accumulated DB could keep its center below the fold and the
  // press would land off-screen (elementFromPoint null → no drag).
  await source.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const from = (await source.boundingBox())!;
  const cx = from.x + from.width / 2;
  const cy = from.y + from.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 16, cy, { steps: 4 }); // horizontal nudge: a downward one can cross the viewport bottom on a deep row
  // The target cell is measured AFTER activation, right before the travel:
  // an earlier measurement goes stale when FullCalendar re-anchors its
  // grid between the read and the drop (the pointer then lands on the day
  // lane instead of a slot and the receive never fires) — a timing race
  // the slower accumulated runs lose reliably.
  const to = await cellBox(page, slotsAhead);
  await page.mouse.move(to.x, to.y, { steps: 14 });
  await page.mouse.up();
}

// The external drag's receive occasionally doesn't take (the gesture
// lands, the calendar stays idle — intermittent across runs, no
// reproducible cause found). A bounded re-drag absorbs it: the helper's
// contract is "the block exists" — it returns only once the span
// renders, so callers read spans and counts on a settled store.
async function dragRowTo(page: Page, title: string, slotsAhead: number) {
  for (let tryNo = 1; tryNo <= 5; tryNo++) {
    await dropRow(page, title, slotsAhead);
    try {
      await expect(gridEvent(page, title)).toBeVisible({ timeout: 2000 });
      return;
    } catch (err) {
      if (tryNo === 5) throw err;
    }
  }
}

// Internal drag: move an event to the cell `slotsAhead` of now. The grid
// scroll happens FIRST — measuring the event before it would leave stale
// coordinates under the pointer.
async function dragEventTo(page: Page, title: string, slotsAhead: number) {
  const to = await cellBox(page, slotsAhead);
  const ev = gridEvent(page, title);
  await ev.scrollIntoViewIfNeeded();
  const from = (await ev.boundingBox())!;
  const cx = from.x + from.width / 2;
  const cy = from.y + from.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 16, cy, { steps: 4 }); // horizontal nudge: a downward one can cross the viewport bottom on a deep row
  await page.mouse.move(to.x, to.y, { steps: 14 });
  await page.mouse.up();
}

// (The drag-resize gesture is deferred — see the plan: its edge-activation
// resisted reliable headless driving, and the respan write path it shares
// with move is pinned by the move test.)

test("create → select → delete: the block, its Σ footer, and the ×", async ({ page }) => {
  await openApp(page);
  const title = A();
  await capture(page, title);
  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();

  await clearGrid(page);
  await dragRowTo(page, title, 1);
  await expect(gridEvent(page, title)).toBeVisible();
  await expect(page.getByTestId("schedule-total")).toContainText("scheduled");

  // Click selects; the × is the shipped delete path.
  await gridEvent(page, title).click();
  await page.getByTestId("schedule-delete").click();
  await expect(gridEvent(page, title)).toHaveCount(0);
});

test("move rewrites the span — the event's times follow the block, duration untouched", async ({ page }) => {
  await openApp(page);
  const title = A();
  await capture(page, title);
  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();

  await clearGrid(page);
  await dragRowTo(page, title, 1);
  await expect(gridEvent(page, title)).toBeVisible();

  // The event's own label carries the range (IntervalEventContent's
  // compact line) — a selected event trades the times for the ×, and a
  // drag never selects, so the unselected anchor always shows them.
  const movedRange = async (): Promise<[string, string]> => {
    const text = await page.getByTestId("schedule-grid").getByRole("button", { name: title }).textContent();
    const m = text!.match(/(\d{2}:\d{2}) – (\d{2}:\d{2})/)!;
    return [m[1]!, m[2]!];
  };
  const before = await movedRange();

  // Move: a moved block renames its range, and the duration survives the
  // move (a move is a span SHIFT: the respan write path, which
  // drag-resize shares — the resize GESTURE itself is deferred, see the
  // plan).
  await dragEventTo(page, title, 4);
  await expect.poll(async () => (await movedRange())[0]).not.toBe(before[0]);
  const moved = await movedRange();
  const mins = (t: string) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  };
  const span = mins(moved[1]) - mins(moved[0]) + (mins(moved[1]) < mins(moved[0]) ? 24 * 60 : 0);
  expect(span).toBe(30);
});

test("overlap refusal: a drop on an occupied slot lands nothing", async ({ page }) => {
  await openApp(page);
  const first = A();
  const second = B();
  // Two top-level tasks: the test never needed nesting, and a nested
  // parent's row drag proved the one setup whose receive never takes.
  await capture(page, first);
  await capture(page, second);
  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();

  await clearGrid(page);
  // Drag the FIRST onto now+1, then the SECOND onto the same cell: the
  // grid refuses natively — no block for the second, and the first block
  // untouched.
  await dragRowTo(page, first, 1);
  await expect(gridEvent(page, first)).toBeVisible();
  // The refusal drop: single-shot — the grid must NOT create for second.
  await dropRow(page, second, 1);
  await expect(gridEvent(page, second)).toHaveCount(0);
  await expect(gridEvent(page, first)).toBeVisible();
});

test("navigation and views: prev/today and the day | week toggle", async ({ page }) => {
  await openApp(page);
  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();

  const heading = page.getByRole("heading", { level: 2 });
  const shown = await heading.textContent();

  // Prev moves the window; today brings it back.
  await page.getByRole("button", { name: "Previous Day" }).click();
  await expect.poll(() => heading.textContent()).not.toBe(shown);
  await page.getByRole("button", { name: "Today" }).click();
  await expect.poll(() => heading.textContent()).toBe(shown);

  // The view toggle: week then back to day (the initial view).
  await page.getByRole("tab", { name: "Week view" }).click();
  await expect(page.getByRole("tab", { name: "Week view" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Day view" }).click();
  await expect(page.getByRole("tab", { name: "Day view" })).toHaveAttribute("aria-selected", "true");
});
