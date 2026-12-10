import { expect, test, type Page } from "@playwright/test";
import { capture, openApp, pointerDrag } from "./helpers";

// The board's write surface. The existing board specs pin the seeded
// columns and the hold labels; this one pins what the board OWNS: cards
// are absolute live leaves (a parent is never a card), status changes ride
// a real dnd-kit drag, drag-to-Done is the complete route, and the root
// button round-trips the world through the URL into the tree and back.
//
// The page mounts a SweepPromptModal defensively, but no board gesture can
// ever reach it: a card has zero live descendants by construction
// (flattenLeaves + the server's live-only open-children walk), so
// drag-to-Done completes without a prompt — test 2 pins that negative.
// The sweep contract itself lives in tree.spec's status-cell flow.
//
// Titles carry a per-run suffix and a per-attempt counter (the shared DB
// outlives a retry); the seeded status ids are canonical, so the column
// and status testids are stable.

const RUN = Date.now().toString(36);
let attemptNo = 0;
const TITLE = () => `E2E board ${RUN}-${++attemptNo}`;
const PARENT = () => `E2E board world parent ${RUN}-${++attemptNo}`;
const CHILD = () => `E2E board world child ${RUN}-${++attemptNo}`;

const TODO = "01JT1000000000000000000000";
const DOING = "01JT2000000000000000000000";
const DONE = "01JT3000000000000000000000";
const ON_HOLD = "01JT4000000000000000000000";

const card = (title: string) => `[data-testid="kanban-card"][data-title="${title}"]`;
const inColumn = (statusId: string, title: string) =>
  `[data-testid="kanban-column-${statusId}"] ${card(title)}`;

// Create a card through its column's "+" — the one affordance assertion
// this spec makes about creation is the status preset (the card lands in
// the column that minted it).
async function addViaPlus(page: Page, statusId: string, title: string) {
  await page.getByTestId(`kanban-add-button-${statusId}`).click();
  const input = page.getByTestId(`kanban-add-input-${statusId}`);
  await input.fill(title);
  await input.press("Enter");
  await expect(page.locator(inColumn(statusId, title))).toBeVisible();
}

test("card status changes ride a real drag — move, undo seam, reload persistence", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/kanban");

  const title = TITLE();
  await addViaPlus(page, TODO, title);

  // A real grip drag to another column moves the status (whole-card
  // source, rectIntersection against the column).
  const cardEl = page.locator(card(title));
  await pointerDrag(page, cardEl, page.getByTestId(`kanban-column-${DOING}`), "kanban-card-drag-overlay");
  await expect(page.locator(inColumn(DOING, title))).toBeVisible();
  await expect(page.locator(inColumn(TODO, title))).toHaveCount(0);

  // Undo seam: the history is live only until a reload re-bootstraps the
  // store, so Ctrl+Z reverts THIS move while the session holds it.
  await page.keyboard.press("Control+z");
  await expect(page.locator(inColumn(TODO, title))).toBeVisible();
  await expect(page.locator(inColumn(DOING, title))).toHaveCount(0);

  // Re-do the move, then prove it on the server: a hard reload re-reads
  // the dataset, and the card is still in its new column.
  await pointerDrag(page, cardEl, page.getByTestId(`kanban-column-${DOING}`), "kanban-card-drag-overlay");
  await expect(page.locator(inColumn(DOING, title))).toBeVisible();
  await page.reload();
  await expect(page.locator(inColumn(DOING, title))).toBeVisible();
});

test("drag-to-Done completes the card — the complete route, prompt-free by construction", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/kanban");

  const title = TITLE();
  await addViaPlus(page, TODO, title);

  // Dropping on the Done column routes to completion, not to a status
  // move — and no sweep prompt can intervene: a card is a live leaf, so
  // the server's open-children refusal has nothing to find. The prompt
  // mounting on this page is defensive code, proven absent here.
  await pointerDrag(page, page.locator(card(title)), page.getByTestId(`kanban-column-${DONE}`), "kanban-card-drag-overlay");
  await expect(page.locator(card(title))).toHaveAttribute("data-done", "true");
  await expect(page.locator(inColumn(DONE, title))).toBeVisible();
  await expect(page.getByTestId("sweep-prompt")).toHaveCount(0);

  // The completion landed server-side: a reload keeps it done, in Done.
  await page.reload();
  await expect(page.locator(inColumn(DONE, title))).toBeVisible();
  await expect(page.locator(card(title))).toHaveAttribute("data-done", "true");
});

test("the root button round-trips the world through the tree; a tree hold reaches the board card", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/kanban");

  // A parent + child through the real composer: only the child is a card
  // — the board flattens to live leaves, a parent is never a card.
  const parentTitle = PARENT();
  const childTitle = CHILD();
  await capture(page, `${parentTitle}\n\t${childTitle}`);

  const childCard = page.locator(card(childTitle));
  await expect(childCard).toBeVisible();
  await expect(page.locator(card(parentTitle))).toHaveCount(0);

  // The card's id rides the root button; before any hold, no Blocked chip.
  const childId = (await childCard.getByTestId(/^kanban-root-/).getAttribute("data-testid"))!.replace(
    "kanban-root-",
    "",
  );
  await expect(childCard.getByTestId(`blocked-chip-${childId}`)).toHaveCount(0);

  // The root button re-roots the board through the URL, and the switcher
  // carries the root across views — the tree keeps the same world.
  await childCard.getByTestId(/^kanban-root-/).click();
  await expect(page).toHaveURL(/root=/);
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(parentTitle);
  await page.getByTestId("nav-tree").click();
  await expect(page).toHaveURL(new RegExp("root="));
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(parentTitle);

  // Hold the parent from the tree side (the same status gesture the tree
  // rows carry); the child's Blocked label follows it across views.
  const parentRow = page.locator(`[data-testid="task-row"][data-title="${parentTitle}"]`);
  await parentRow.getByLabel(`Status of ${parentTitle}`).click();
  await page.getByTestId(`status-option-${ON_HOLD}`).click();
  await expect(page.locator(`[data-testid="task-row"][data-title="${childTitle}"]`).getByTestId(`blocked-chip-${childId}`)).toBeVisible();

  // Back to the board — the root still rides the switcher — and the card
  // wears the chip the tree-side hold earned.
  await page.getByTestId("nav-kanban").click();
  await expect(page.getByTestId("breadcrumb-root")).toHaveText(parentTitle);
  await expect(page.locator(card(childTitle)).getByTestId(`blocked-chip-${childId}`)).toBeVisible();
});
