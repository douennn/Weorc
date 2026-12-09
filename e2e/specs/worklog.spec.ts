import { expect, test, type Page } from "@playwright/test";
import { capture, captureAndPromote, openApp } from "./helpers";

// The Work Log's own flows over the real wire. The section lives in the
// deep-edit modal: drag-to-create on the day grid, click-to-select with
// the × delete, count row as the seam. WorkLogSection.test.tsx pins the
// logic over stubs and home.spec pins one schedule → modal count — this
// file adds the reverse direction (modal → wire → schedule) and delete
// persistence, which only the server can prove.

const RUN = Date.now().toString(36);
let attemptNo = 0;
const TASK = () => `E2E wl ${RUN}-${++attemptNo}`;

// The schedule's block for a task. IntervalEventContent puts the title
// in a <span> only for compact (<45 min) blocks and a <div> beyond that,
// so match the event's accessible name (the whole label) instead of an
// element type.
const gridEvent = (page: Page, title: string) =>
  page.getByTestId("schedule-grid").getByRole("button", { name: title });

async function openLog(page: Page, title: string) {
  const nextUpRow = page.locator(`[data-testid="next-up-row"][data-title="${title}"]`);
  await nextUpRow.getByTestId("next-up-title").click();
  await page.getByTestId("edit-task-form").waitFor();
  await expect(page.getByTestId("work-log")).toBeVisible();
  return nextUpRow;
}

test("create in the modal, persist across reload, reach the schedule; delete stays deleted", async ({ page }) => {
  await openApp(page);
  const title = TASK();
  await capture(page, title);
  await captureAndPromote(page, title);
  const nextUpRow = page.locator(`[data-testid="next-up-row"][data-title="${title}"]`);
  await expect(nextUpRow).toBeVisible();

  // --- Drag-create on the modal's day grid: press on a slot, travel past
  // the 8px selectMinDistance, release — an interval the server accepts
  // (nothing to overlap; overlap is the grid's only refusal).
  await openLog(page, title);
  const grid = page.getByTestId("work-log-grid");
  const box = (await grid.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height * 0.6; // below the centred now-anchor → an empty later slot
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 60, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId("work-log-count")).toContainText("1 entry");
  // A landed create surfaces nothing — a failure would toast (toasts are
  // role="alert").
  await expect(page.getByRole("alert")).toHaveCount(0);

  // --- Hard reload, reopen: the entry survived in SQLite.
  await page.getByTestId("edit-cancel").click();
  await page.reload();
  await openLog(page, title);
  await expect(page.getByTestId("work-log-count")).toContainText("1 entry");
  await page.getByTestId("edit-cancel").click();

  // --- Cross-view: the home schedule draws the same record — one
  // interval, two surfaces, both over the real server (the reverse of
  // home.spec's grid → modal seam).
  await expect(gridEvent(page, title)).toBeVisible();

  // --- Delete from the modal: click the block to select it, the × is
  // the shipped path; the count row leaves with the last entry. FC v7
  // anchors carry no .fc-event class — match the event's own label (the
  // duration + times; toolbar buttons never carry one).
  await openLog(page, title);
  await page
    .getByTestId("work-log-grid")
    .getByRole("button", { name: /\d\d:\d\d – \d\d:\d\d/ })
    .click();
  await page.getByTestId("work-log-delete").click();
  await expect(page.getByTestId("work-log-count")).toHaveCount(0);

  // --- Reload, reopen, and the schedule: still gone everywhere.
  await page.getByTestId("edit-cancel").click();
  await page.reload();
  await openLog(page, title);
  await expect(page.getByTestId("work-log-count")).toHaveCount(0);
  await page.getByTestId("edit-cancel").click();
  await expect(gridEvent(page, title)).toHaveCount(0);
});
