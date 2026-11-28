import { expect, test, type Page } from "@playwright/test";
import { capture, openApp, row } from "./helpers";

// Home: the ladder's badges and modal seam, and the Time-Blocking
// Schedule's external drag — the seam only E2E can prove (real
// FullCalendar, real pointer gestures, real wire persistence). The
// ladder's relative ordering is capture.spec's; badge variants and the
// hint are HomeView.test's; this file asserts what crosses the wire.

const RUN = Date.now().toString(36);
let attemptNo = 0;
const OVERDUE = () => `E2E home overdue ${RUN}-${++attemptNo}`;
// The minted part must contain no parser token words — "p1" in the title
// would itself be parsed, strip out of data-title, and break the locator.
const P1 = () => `E2E home prio ${RUN}-${++attemptNo}`;
const DRAG = () => `E2E home drag ${RUN}-${++attemptNo}`;
const WL = () => `E2E home wl ${RUN}-${++attemptNo}`;

// FullCalendar v7 hashes its classes, so the two anchors here are
// attribute/text based: slots carry data-time in DOM-chronological order
// (the post-midnight rows continue the day's sequence, so the Nth slot is
// a clock time), and an event is the title span inside the grid.
const gridEvent = (page: Page, title: string) =>
  page.getByTestId("schedule-grid").locator("span", { hasText: title }).first();

// FullCalendar's external drag has its own mechanics (mousedown on the
// source container, a 5px gate whose crossing move STARTS the drag —
// unlike dnd-kit it does not consume it — and a receive that lands one
// macrotask after mouseup): press → nudge past the gate → stepped travel
// to a slot → release. The drop lands strictly AFTER now (the server
// refuses a start_at predating the task's creation).
async function dragToSlot(page: Page, source: ReturnType<Page["locator"]>, attempt: number) {
  // Earlier attempts'/runs' blocks go first — eventOverlap:false natively
  // and silently refuses a drop on top of one — via the shipped click →
  // × delete path. The store paints chips the moment the page renders
  // (intervals come with the bootstrap), but FullCalendar paints its
  // event SPANS a beat after its cells — a count taken between the two
  // sees an empty grid, skips the cleanup, and the drop then collides
  // with the invisible leftover (eventOverlap:false refuses it
  // natively). So wait for the grid's span count to reach the chip count
  // before counting for real. State attached, not visible: the first
  // [data-time] is an axis gutter tick that can legitimately be hidden.
  await page.locator("[data-time]").first().waitFor({ state: "attached" });
  const leftovers = page.getByTestId("schedule-grid").locator("span", { hasText: "E2E home" });
  // Count chips on the SAME title population as the spans — counting every
  // scheduled row makes the gate unpassable whenever another area's block
  // exists (its chip has no "E2E home" span).
  const chipCount = await page
    .locator('[data-testid="next-up-row"][data-title^="E2E home"]:has([data-testid="next-up-scheduled"])')
    .count();
  if (chipCount > 0) {
    await expect.poll(() => leftovers.count()).toBe(chipCount);
  }
  for (let i = 0; i < 10; i++) {
    const before = await leftovers.count();
    if (before === 0) break;
    await leftovers.first().click();
    await page.getByTestId("schedule-delete").click();
    await expect(leftovers).toHaveCount(before - 1);
  }

  // Re-anchor deterministically: cleanup's auto-scroll can leave the grid
  // anywhere, so scroll the TARGET CELL into view (it walks the cell's own
  // ancestors — no guessing which element is FC's scroller) and aim one
  // slot (plus the per-attempt walk, capped at the day's last slot) below
  // now — always after the task's creation, always in the viewport. Each
  // half-hour carries TWO data-time elements (an 8px gutter tick and the
  // wide droppable cell), so the cells are filtered by width.
  //
  // The target cell is measured AFTER activation, right before the travel
  // (inside the loop): an earlier measurement goes stale when FullCalendar
  // re-anchors its grid between the read and the drop (the pointer then
  // lands on the day lane instead of a slot and the receive never fires) —
  // a timing race the slower accumulated runs lose reliably. The helper's
  // contract is "the block exists" — it returns only once the span renders.
  const title = (await source.getAttribute("data-title"))!;
  // A capture's background reconcile re-orders the ladder to server order;
  // measuring before it settles leaves stale coordinates under the press
  // (the drag never starts — the gesture degrades to text selection).
  await page.waitForLoadState("networkidle");
  for (let tryNo = 1; tryNo <= 5; tryNo++) {
    // Center the row first: hover() accepts partially visible rows and a
    // deep row's center can sit below the fold (press → off-screen →
    // elementFromPoint null → no drag).
    await source.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const from = (await source.boundingBox())!;
    const cx = from.x + from.width / 2;
    const cy = from.y + from.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 16, cy, { steps: 4 }); // horizontal nudge: a downward one can cross the viewport bottom on a deep row
    const nowIdx = Math.floor((Date.now() % 86_400_000) / 1_800_000);
    const aim = nowIdx + 1 + ((attempt - 1) % 4);
    const to = await page.getByTestId("schedule-grid").evaluate((g, target: number) => {
      const cells = [...g.querySelectorAll("[data-time]")].filter((e) => e.clientWidth > 100);
      const cell = cells[Math.min(target, cells.length - 1)];
      cell.scrollIntoView({ block: "center" });
      const r = cell.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, aim);
    await page.mouse.move(to.x, to.y, { steps: 14 });
    await page.mouse.up();
    try {
      await expect(gridEvent(page, title)).toBeVisible({ timeout: 2000 });
      return;
    } catch (err) {
      if (tryNo === 5) throw err;
    }
  }
}

test("ladder badges and the modal seam: overdue is red, p1 rides the badge, the title opens deep edit", async ({ page }) => {
  await openApp(page);

  const overdue = OVERDUE();
  const p1 = P1();
  // An explicit past date is the overdue fact; p1 is the token.
  await capture(page, `${overdue} 2020-01-05`);
  await capture(page, `${p1} p1`);

  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();

  const overdueRow = page.locator(`[data-testid="next-up-row"][data-title="${overdue}"]`);
  await expect(overdueRow.getByTestId("next-up-overdue")).toBeVisible();
  const p1Row = page.locator(`[data-testid="next-up-row"][data-title="${p1}"]`);
  await expect(p1Row.getByTestId("next-up-priority")).toHaveText("p1");

  // The title IS the button to the deep-edit modal — the same seam every
  // view opens, from Home's rows.
  await p1Row.getByTestId("next-up-title").click();
  await page.getByTestId("edit-task-form").waitFor();
  await page.getByTestId("edit-cancel").click();
  await expect(page.getByTestId("edit-task-form")).toHaveCount(0);
});

test("the schedule spine: drag-create wears the chip, Ctrl+Z removes both, a second drop survives reload", async ({ page }) => {
  await openApp(page);

  const title = DRAG();
  await capture(page, title);
  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();

  const nextUpRow = page.locator(`[data-testid="next-up-row"][data-title="${title}"]`);
  await expect(nextUpRow).toBeVisible();

  // --- Creation seam: the drop writes a real interval — the block lands
  // in the grid and the row wears the scheduled chip (the view's one
  // in-view propagation fact).
  let attempt = attemptNo;
  await dragToSlot(page, nextUpRow, attempt);
  await expect(gridEvent(page, title)).toBeVisible();
  await expect(nextUpRow.getByTestId("next-up-scheduled")).toBeVisible();

  // --- The area's undo seam: Ctrl+Z removes the interval — chip and
  // block both go, the hotkey's write-back deleting on the wire.
  await page.keyboard.press("Control+z");
  await expect(nextUpRow.getByTestId("next-up-scheduled")).toHaveCount(0);
  await expect(gridEvent(page, title)).toHaveCount(0);

  // --- The persistence seam: a second drop, then a hard reload — the
  // interval comes back from the server, not from client state.
  attempt += 1;
  await dragToSlot(page, nextUpRow, attempt);
  await expect(gridEvent(page, title)).toBeVisible();
  await expect(nextUpRow.getByTestId("next-up-scheduled")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("page-home")).toBeVisible();
  const reloadedRow = page.locator(`[data-testid="next-up-row"][data-title="${title}"]`);
  await expect(gridEvent(page, title)).toBeVisible();
  await expect(reloadedRow.getByTestId("next-up-scheduled")).toBeVisible();
});

test("grid → modal consistency: the scheduled block shows in the task's Work Log", async ({ page }) => {
  await openApp(page);

  const title = WL();
  await capture(page, title);
  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();

  const nextUpRow = page.locator(`[data-testid="next-up-row"][data-title="${title}"]`);
  await dragToSlot(page, nextUpRow, attemptNo);
  await expect(gridEvent(page, title)).toBeVisible();

  // The same interval, task-scoped, through the deep-edit modal's Work
  // Log — one record, two surfaces, both over the real server. The log's
  // event label is the DURATION (the title belongs to the schedule), so
  // the count line is the consistency seam: exactly one entry for this
  // freshly scheduled task.
  await nextUpRow.getByTestId("next-up-title").click();
  await page.getByTestId("edit-task-form").waitFor();
  await expect(page.getByTestId("work-log-count")).toContainText("1 entry");
  await page.getByTestId("edit-cancel").click();
});
