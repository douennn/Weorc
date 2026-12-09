import { expect, test, type Page } from "@playwright/test";
import { bindingsCall, capture, openApp, row } from "./helpers";

// The statuses catalog over the real wire. SettingsPage.test.tsx pins
// every flow against a stateful stub — this file adds what only the
// server can prove: the real refusal copy, ranks persisted in SQLite, a
// real task reassigned on archive, and the caption's cross-view promise
// (a new status is a Kanban column).

const RUN = Date.now().toString(36);
let attemptNo = 0;
const STATUS = () => `E2E status ${RUN}-${++attemptNo}`;
const TASK = () => `E2E status task ${RUN}-${++attemptNo}`;

const LIST_STATUSES = "github.com/douennn/weorc/internal/services.CatalogService.ListStatuses";
const DONE_STATUS = "01JT3000000000000000000000"; // the seeded Done row

type StatusLists = {
  statuses: { id: string; name: string; rank: number }[];
  archived: { id: string; name: string }[];
};

async function statusLists(page: Page): Promise<StatusLists> {
  return bindingsCall<StatusLists>(page, LIST_STATUSES);
}

async function statusId(page: Page, name: string): Promise<string> {
  const found = (await statusLists(page)).statuses.find((s) => s.name === name);
  if (!found) throw new Error(`no live status named ${name}`);
  return found.id;
}

// The live row order as testids — status rows only (archived rows carry
// their own prefix), so this is exactly the rank order the server serves.
function rowOrder(page: Page) {
  return page
    .locator('[data-testid^="status-row-"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!));
}

test("create → rename → reorder persist over the wire, and the new status reaches the board", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/settings");

  // --- Create: the draft row writes through the bindings and the row appears.
  const name = STATUS();
  await page.getByTestId("add-status").click();
  await page.getByTestId("status-name").fill(name);
  await page.getByTestId("status-save").click();
  await expect(page.locator('[data-testid^="status-row-"]').filter({ hasText: name })).toBeVisible();

  const id = await statusId(page, name);

  // --- A hard reload proves the create landed in SQLite, in the UI and
  // on the server's own read.
  await page.reload();
  await expect(page.getByTestId(`status-row-${id}`)).toContainText(name);
  expect((await statusLists(page)).statuses.map((s) => s.name)).toContain(name);

  // --- Rename over the wire: the row shows the new name and the server
  // serves it (the old name is gone).
  const renamed = `${name} v2`;
  await page.getByTestId(`status-edit-${id}`).click();
  await page.getByTestId("status-name").fill(renamed);
  await page.getByTestId("status-save").click();
  await expect(page.getByTestId(`status-row-${id}`)).toContainText(renamed);
  expect((await statusLists(page)).statuses.map((s) => s.name)).not.toContain(name);

  // --- Reorder: the grip's ArrowUp is the keyboard path (the one tab
  // stop in the app that takes keys) — one rank up, announced, and the
  // list snaps to the refetched order.
  const before = await rowOrder(page);
  const from = before.indexOf(`status-row-${id}`);
  expect(from).toBeGreaterThan(0);
  await page.getByTestId(`status-grip-${id}`).press("ArrowUp");
  const expected = [...before];
  [expected[from], expected[from - 1]] = [expected[from - 1], expected[from]];
  await expect.poll(() => rowOrder(page)).toEqual(expected);
  await expect(page.getByTestId("reorder-announcer")).toHaveText(
    `Moved ${renamed} to position ${from} of ${before.length}`,
  );

  // --- Reload: the rank is server-persisted, not store state.
  await page.reload();
  await expect.poll(() => rowOrder(page)).toEqual(expected);
  await expect(page.getByTestId(`status-row-${id}`)).toContainText(renamed);

  // --- The caption's cross-view promise: a live status is a column on
  // the board, carrying its current name.
  await page.goto("/#/kanban");
  await expect(page.getByTestId(`kanban-column-${id}`)).toBeVisible();
  await expect(page.getByTestId(`kanban-column-header-${id}`)).toContainText(renamed);
});

test("the real wire refuses duplicates, reassigns on archive, guards the last Done; restore brings it back", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/settings");

  // --- The duplicate refusal with the server's exact copy, inline on
  // the name field; the draft stays open (the field keeps the input).
  await page.getByTestId("add-status").click();
  await page.getByTestId("status-name").fill("todo");
  await page.getByTestId("status-save").click();
  await expect(page.getByText("A live status named 'todo' already exists")).toBeVisible();
  await expect(page.getByTestId("status-draft")).toBeVisible();
  await page.getByTestId("status-cancel").click();

  // --- A minted status, then a task living on it (tree status cell).
  const name = STATUS();
  await page.getByTestId("add-status").click();
  await page.getByTestId("status-name").fill(name);
  await page.getByTestId("status-save").click();
  const id = await statusId(page, name);

  const title = TASK();
  await page.goto("/#/tree");
  await capture(page, title);
  const taskRow = page.locator(row(title));
  await taskRow.getByLabel(`Status of ${title}`).click();
  await page.getByTestId(`status-option-${id}`).click();
  await expect(taskRow.getByLabel(`Status of ${title}`)).toHaveText(name);

  // --- Archive from settings: the dialog counts the real task, the
  // default target is the server's create-default, and the row drops into
  // Archived.
  await page.goto("/#/settings");
  await page.getByTestId(`status-edit-${id}`).click();
  await page.getByTestId("status-archive").click();
  await expect(page.getByTestId("archive-dialog")).toBeVisible();
  await expect(page.getByText("1 task will move to")).toBeVisible();
  await page.getByTestId("archive-confirm").click();
  await expect(page.getByTestId(`status-row-${id}`)).toHaveCount(0);
  await expect(page.getByTestId("archived-toggle")).toBeVisible();

  // --- The reassignment is real: after a reload the task sits on Backlog,
  // the dialog's preselected target (the create-default mirror — the
  // lowest-rank non-blocking backlog status).
  await page.goto("/#/tree");
  await page.reload();
  await expect(taskRow.getByLabel(`Status of ${title}`)).toHaveText("Backlog");

  // --- Archived survives a reload; Restore returns the row to the live
  // list, also across a reload.
  await page.goto("/#/settings");
  await page.reload();
  await expect(page.getByTestId("archived-toggle")).toBeVisible();
  await page.getByTestId("archived-toggle").click();
  await expect(page.getByTestId(`archived-row-${id}`)).toBeVisible();
  await page.getByTestId(`restore-status-${id}`).click();
  await expect(page.getByTestId(`status-row-${id}`)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId(`status-row-${id}`)).toBeVisible();

  // --- The last-of-type guard with the server's copy: it toasts while
  // the dialog stays open — the seeded Done row never leaves the live list.
  await page.getByTestId(`status-edit-${DONE_STATUS}`).click();
  await page.getByTestId("status-archive").click();
  await page.getByTestId("archive-confirm").click();
  await expect(
    page.getByText("The last Done status can't be archived — completions write it"),
  ).toBeVisible();
  await expect(page.getByTestId("archive-dialog")).toBeVisible();
  await page.getByTestId("archive-cancel").click();
  // Closing the dialog leaves Done's edit form open — it renders without
  // the row testid, so exit edit mode before asserting the row survived.
  await page.getByTestId("status-cancel").click();
  await expect(page.getByTestId(`status-row-${DONE_STATUS}`)).toBeVisible();
});
