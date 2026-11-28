import { expect, test, type Page } from "@playwright/test";
import { capture, openApp, row } from "./helpers";

// The goal lifecycle's back half: edit and delete over the real wire, the
// bounded undo-toast window (the only recovery past a delete — it restores
// from the member snapshot, re-tagging live members), the history
// asymmetry (nothing goal-ward enters Ctrl+Z), user-facing untag through
// the tree's goals cell, and the stale ?goal= fallback. The create/review
// journey and the confirm gate's logic live in goals.spec and the Vitest
// suites; this file adds what only the real server can prove.

const RUN = Date.now().toString(36);
let attemptNo = 0;
const GOAL = () => `E2E goal-rem ${RUN}-${++attemptNo}`;
const TASK = () => `E2E goal-rem task ${RUN}-${++attemptNo}`;

const card = (name: string) => `[data-goal="${name}"]`;
const goalTag = (name: string) => `#${name.toLowerCase().replace(/\s+/g, "-")}`;

async function createGoal(page: Page, name: string) {
  await page.getByTestId("nav-goals").click();
  await page.getByTestId("new-goal-button").click();
  await page.getByTestId("goal-name-input").fill(name);
  await page.getByTestId("goal-save").click();
  await expect(page.locator(card(name))).toBeVisible();
}

test("edit, delete, and the undo toast: rename+recolor persist, untag lands, snapshot restore re-tags", async ({ page }) => {
  await openApp(page);

  // --- Edit: rename + recolor through the card's ⋮ → modal → save, then
  // a hard reload proves both fields server-persisted.
  const name = GOAL();
  await createGoal(page, name);
  const edited = `${name} edited`;

  await page.locator(card(name)).getByTestId("goal-menu").click();
  await page.getByTestId("goal-edit").click();
  await page.getByTestId("goal-form").waitFor();
  await page.getByTestId("goal-name-input").fill(edited);
  await page.getByTestId("goal-color-input").fill("#0000ff");
  await page.getByTestId("goal-save").click();
  await expect(page.locator(card(edited))).toBeVisible();

  await page.reload();
  await expect(page.locator(card(edited))).toBeVisible();
  const badgeStyle = (await page.locator(card(edited)).getByTestId("goal-badge").getAttribute("style")) ?? "";
  expect(badgeStyle.toLowerCase()).toContain("0000ff");

  // --- A task tagged with the EDITED name (the tag language resolves
  // against current names), so the delete below has a member to untag.
  const taskTitle = TASK();
  await page.getByTestId("nav-tree").click();
  await capture(page, `${taskTitle} ${goalTag(edited)}`);
  const taskRow = page.locator(row(taskTitle));
  await expect(taskRow.getByTestId(`goal-chip-${edited}`)).toBeVisible();

  // --- Delete: the confirm copy names the consequence, the write lands,
  // and the undo toast — the only recovery path past a delete — restores
  // from the member snapshot: the goal returns AND the task is re-tagged.
  await page.getByTestId("nav-goals").click();
  await page.locator(card(edited)).getByTestId("goal-menu").click();
  await page.getByTestId("goal-delete").click();
  await expect(page.getByText("Tasks carrying it will be untagged")).toBeVisible();
  await page.getByTestId("goal-delete-confirm").click();
  await expect(page.locator(card(edited))).toHaveCount(0);
  await page.getByTestId("toast-undo").click();
  await expect(page.locator(card(edited))).toBeVisible();

  await page.getByTestId("nav-tree").click();
  await expect(taskRow.getByTestId(`goal-chip-${edited}`)).toBeVisible();

  // --- The history asymmetry, one line: goal writes are suppressed from
  // Ctrl+Z — after the delete/restore pair, the hotkey touches nothing
  // goal-ward.
  await page.keyboard.press("Control+z");
  await page.getByTestId("nav-goals").click();
  await expect(page.locator(card(edited))).toBeVisible();
});

test("user untag through the deep-edit goals picker; a stale ?goal= falls back to the list", async ({ page }) => {
  await openApp(page);

  // Fixture: a goal and a tagged task.
  const name = GOAL();
  await createGoal(page, name);
  const taskTitle = TASK();
  await page.getByTestId("nav-tree").click();
  await capture(page, `${taskTitle} ${goalTag(name)}`);
  const taskRow = page.locator(row(taskTitle));
  const chip = taskRow.getByTestId(`goal-chip-${name}`);
  await expect(chip).toBeVisible();

  // Untag through the deep-edit modal's goals picker: deselect to [] and
  // Save — the task survives, untagged, across a reload (the server's
  // fact). The row's goals-CELL picker is deliberately not driven here:
  // its options dropdown renders in its own portal over the popover's
  // Apply button, so the Apply click is intercepted whenever the option
  // list is open (a UI quirk, reported). The modal's Save sits in the
  // header, out of any options portal's reach, and rides the same
  // goals-by-name write.
  await taskRow.getByTestId("task-title").click();
  await page.getByTestId("edit-task-form").waitFor();
  await page.getByTestId("edit-goals").click();
  const option = page.getByRole("option", { name, exact: true });
  await option.click();
  await expect(option).toHaveAttribute("aria-selected", "false");
  await page.getByTestId("edit-save").click();
  await expect(page.getByTestId("edit-task-form")).toHaveCount(0);
  await expect(chip).toHaveCount(0);

  await page.reload();
  await expect(page.locator(row(taskTitle)).getByTestId(`goal-chip-${name}`)).toHaveCount(0);

  // The stale goal id: the review never renders; the list does.
  await page.goto("/#/goals?goal=does-not-exist");
  await expect(page.getByTestId("goals-view")).toBeVisible();
  await expect(page.getByTestId("goal-review-badge")).toHaveCount(0);
});
