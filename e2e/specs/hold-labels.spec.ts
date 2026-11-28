import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

// The On-hold build, end to end: the migration-seeded status defaults (four
// columns — the prototype-era fifth status is retracted on this fresh volume)
// and the derived hold labels on real rows. Status ids are canonical seed
// values, so the column/picker testids are stable.

const RUN = Date.now().toString(36);
let attemptNo = 0;
const PARENT = () => `E2E hold parent ${RUN}-${++attemptNo}`;
const CHILD = () => `E2E hold child ${RUN}-${++attemptNo}`;

const ON_HOLD_STATUS = "01JT4000000000000000000000";
const SEEDED_STATUS_IDS = [
  "01JT1000000000000000000000", // Todo
  "01JT2000000000000000000000", // Doing
  ON_HOLD_STATUS, // On hold
  "01JT3000000000000000000000", // Done
];
const RETRACTED_STATUS_ID = "01JT5000000000000000000000"; // Resources required

const row = (title: string) => `[data-testid="task-row"][data-title="${title}"]`;

test("the board shows the four seeded statuses as columns; the retracted fifth is absent", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/kanban");

  for (const id of SEEDED_STATUS_IDS) {
    await expect(page.getByTestId(`kanban-column-header-${id}`)).toBeVisible();
  }
  // The prototype-era status is retracted — it must not appear on this fresh DB.
  await expect(page.getByTestId(`kanban-column-${RETRACTED_STATUS_ID}`)).toHaveCount(0);
  await expect(page.getByText("Resources required")).toHaveCount(0);
});

test("holding a parent tags its descendants Blocked and the ancestor Blockers — display-only", async ({ page }) => {
  await openApp(page);

  // Bound once per attempt — retries re-run against the same server DB.
  const parentTitle = PARENT();
  const childTitle = CHILD();

  await page.goto("/#/tree");
  await page.getByTestId("quick-add-textarea").fill(`${parentTitle}\n\t${childTitle}`);
  await page.getByTestId("confirm-bulk-add").click();

  const parentRow = page.locator(row(parentTitle));
  const childRow = page.locator(row(childTitle));
  await expect(childRow).toBeVisible();

  const idOf = async (locator: typeof childRow) =>
    (await locator.getByTestId(/^row-menu-/).getAttribute("data-testid"))!.replace("row-menu-", "");
  const parentId = await idOf(parentRow);
  const childId = await idOf(childRow);

  // Nothing is labeled before the hold.
  await expect(parentRow.getByTestId(`blocked-chip-${parentId}`)).toHaveCount(0);
  await expect(childRow.getByTestId(`blocked-chip-${childId}`)).toHaveCount(0);

  // Hold the parent through its status cell — the picker lists the seeded
  // On hold row by its canonical id.
  await parentRow.getByLabel(`Status of ${parentTitle}`).click();
  await page.getByTestId(`status-option-${ON_HOLD_STATUS}`).click();

  // The held parent reads its own hold and carries neither label (no held
  // work beneath it, and a task is not blocked by itself).
  await expect(parentRow.getByLabel(`Status of ${parentTitle}`)).toHaveText("On hold");
  await expect(parentRow.getByTestId(`blocked-chip-${parentId}`)).toHaveCount(0);
  await expect(parentRow.getByTestId(`blockers-tag-${parentId}`)).toHaveCount(0);

  // The descendant reads Blocked — display-only: its own status cell still
  // tells the truth.
  await expect(childRow.getByTestId(`blocked-chip-${childId}`)).toBeVisible();
  await expect(childRow.getByLabel(`Status of ${childTitle}`)).toHaveText("Todo");

  // Now hold the child too: the parent gains Blockers (held work beneath),
  // the child stays Blocked (the ancestor still holds it) while its own
  // status reads the hold, and the child's own row carries no Blockers tag
  // (it has no held descendant).
  await childRow.getByLabel(`Status of ${childTitle}`).click();
  await page.getByTestId(`status-option-${ON_HOLD_STATUS}`).click();

  await expect(parentRow.getByTestId(`blockers-tag-${parentId}`)).toBeVisible();
  await expect(childRow.getByLabel(`Status of ${childTitle}`)).toHaveText("On hold");
  await expect(childRow.getByTestId(`blocked-chip-${childId}`)).toBeVisible();
  await expect(childRow.getByTestId(`blockers-tag-${childId}`)).toHaveCount(0);
});
