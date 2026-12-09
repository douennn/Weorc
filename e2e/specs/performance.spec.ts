import { expect, test } from "@playwright/test";
import { capture, captureAndPromote, openApp, row } from "./helpers";

// The Performance view over the real wire. PerformanceView.test.tsx and
// performance-integration.test.tsx pin the rendering, the preset, the
// zoom, and the goal filter over stubbed stores — this file adds what
// only the server can prove: stats computed from real records, surviving
// a reload. The window and goal are URL state now, so the reload below
// restores the window the preset wrote.

const RUN = Date.now().toString(36);
let attemptNo = 0;
const TASK = () => `E2E perf ${RUN}-${++attemptNo}`;

const DONE_STATUS = "01JT3000000000000000000000"; // the seeded Done row

test("the toolbar's Focus control roots the view through the URL", async ({ page }) => {
  await openApp(page);

  // A parent + child through the real composer — rooting at the parent
  // must scope the read to the whole subtree, not just the picked row.
  const parent = TASK();
  const child = TASK();
  await capture(page, `${parent}\n\t${child}`);

  await page.getByTestId("nav-performance").click();
  await expect(page.getByTestId("page-performance")).toBeVisible();
  const unrooted = Number(await page.getByTestId("stat-open-now").textContent());
  expect(unrooted).toBeGreaterThan(1);

  // Charts carry no rows for the per-row root button — the way in is the
  // toolbar's Focus control: goals stacked above the task search.
  await page.getByTestId("focus-open").click();
  const palette = page.getByTestId("focus-popover");
  await expect(palette).toBeVisible();
  await page.getByTestId("root-search").fill(parent);
  // exact name: the child's label carries the parent's path, so only the
  // parent button reads the bare title.
  await palette.getByRole("button", { name: parent, exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`root=`));
  await expect(palette).toHaveCount(0);
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(parent);
  // The rooted read is the parent's subtree: parent + child, both open.
  await expect(page.getByTestId("stat-open-now")).toHaveText("2");
});

test("the Focus control's task list keeps its row height — it scrolls instead of compressing", async ({ page }) => {
  await openApp(page);

  // Enough tasks that the list has to scroll: the height cap belongs to
  // the list, never to its rows — a flex list that shrinks to fit squashes
  // every option into a jammed stack.
  const bulk = Array.from({ length: 9 }, (_, i) => `E2E focus row ${RUN}-${i}`).join("\n");
  await capture(page, bulk);

  await page.getByTestId("nav-performance").click();
  await expect(page.getByTestId("page-performance")).toBeVisible();
  await page.getByTestId("focus-open").click();
  await expect(page.getByTestId("focus-popover")).toBeVisible();

  const rows = page.locator('[data-testid^="root-target-"]');
  const heights = await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThanOrEqual(9);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(28);

  // The list scrolls within its own cap rather than squeezing the rows.
  const list = page.getByTestId("focus-root-list");
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
});

test("real records drive the stats: capture lands, completion counts, both survive a reload", async ({ page }) => {
  await openApp(page);

  // --- An open task the stats must see (the store's slices are fed by
  // the real bindings, not fixtures). Home's ladder rows are
  // next-up-row; the tree's are task-row.
  const title = TASK();
  await capture(page, title);
  await captureAndPromote(page, title);
  await expect(page.locator(`[data-testid="next-up-row"][data-title="${title}"]`)).toBeVisible();

  await page.getByTestId("nav-performance").click();
  await expect(page.getByTestId("page-performance")).toBeVisible();
  await expect(page.getByTestId("stat-open-now")).not.toHaveText("0");

  // --- A control changing the display: the 90-day preset crosses the
  // six-week line, so the view switches to weekly buckets (the note is
  // the visible tell). The window is URL state, so a reload restores it
  // instead of the plain 30-day default.
  await page.getByLabel("Date range").click();
  await page.getByRole("button", { name: "Last 90 days" }).click();
  await expect(page.getByText("Weekly buckets — the window is longer than six weeks.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByTestId("page-performance")).toBeVisible();
  await expect(page.getByText("Weekly buckets — the window is longer than six weeks.")).toBeVisible();

  // --- The zoom affordance over a real chart: a title promotes its
  // panel, Back to grid restores the hero. Chart titles carry their
  // expand label as aria-label, not a testid.
  await page.getByLabel("expand-volume").click();
  await expect(page.getByText("Volume — created vs completed")).toBeVisible();
  await page.getByRole("button", { name: "Back to grid" }).click();
  await expect(page.getByLabel("expand-burndown")).toBeVisible();

  // --- Complete the task through the tree's status cell, then the
  // Completed stat must see it — same store, same server.
  await page.getByTestId("nav-tree").click();
  const taskRow = page.locator(row(title));
  await taskRow.getByLabel(`Status of ${title}`).click();
  await page.getByTestId(`status-option-${DONE_STATUS}`).click();
  await expect(taskRow.getByLabel(`Status of ${title}`)).toHaveText("Done");

  await page.getByTestId("nav-performance").click();
  await expect(page.getByTestId("stat-completed")).not.toHaveText("0");

  // --- A hard reload re-reads the server: the completion persists. The
  // window went back to its default on the way in (only ?root= rides the
  // sidebar switcher), so the weekly note is gone.
  await page.reload();
  await expect(page.getByTestId("page-performance")).toBeVisible();
  await expect(page.getByTestId("stat-completed")).not.toHaveText("0");
  await expect(page.getByText("Weekly buckets — the window is longer than six weeks.")).toHaveCount(0);
});
