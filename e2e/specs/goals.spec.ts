import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

// Per-attempt note text: the review's Save enables only when the draft is
// dirty — a fixed sentence collides with the value a previous run already
// persisted (the button stays disabled on the accumulated volume).
const RUN = Date.now().toString(36);
let attemptNo = 0;

// Goals journey, real backend: create a goal through the header, capture a
// tagged subtree (tab-nested, #tag resolving against the goal just created),
// complete one child through the tree's status cell, then walk the review:
// hierarchy (the open ancestor as context above the completed member), the
// review input with an explicit save, and back to the list.
//
// Shape notes: the untagged parent stays context because one child remains
// open (display-done rolls up — all-done ancestors would read as members,
// and the count on the card would move with it). The specs share one volume
// per run — and Playwright retries reuse it — so creation steps are guarded:
// the assertions state the converged end state, not a first-attempt-only one.

test("goals: create, review the hierarchy, write the review, back to the list", async ({ page }) => {
  await openApp(page);

  await page.getByTestId("nav-goals").click();
  await expect(page.getByTestId("page-goals")).toBeVisible();

  // Create the goal — guarded for convergent retries. The empty state is
  // a fresh-volume fact: other specs' fixture goals may already occupy
  // the list, so it is only asserted when nothing else did.
  const card = page.locator('[data-goal="Garden"]');
  if (!(await card.isVisible())) {
    if ((await page.locator("[data-goal]").count()) === 0) {
      await expect(page.getByTestId("goals-empty")).toBeVisible();
    }
    await page.getByTestId("new-goal-button").click();
    await page.getByTestId("goal-name-input").fill("Garden");
    await page.getByTestId("goal-save").click();
    await expect(card).toBeVisible();
  }

  // Capture the subtree from the sticky composer (global chrome, so this
  // runs on the tree): multi-line goes through the will-create summary and
  // its explicit confirm. Wait for the table before counting rows — a guard
  // that races the render would capture twice.
  await page.getByTestId("nav-tree").click();
  await expect(page.getByTestId("task-row").first()).toBeVisible();
  const childRow = page.getByTestId("task-row").filter({ hasText: "Sow tomatoes" });
  if ((await childRow.count()) === 0) {
    const composer = page.getByTestId("quick-add-textarea");
    await composer.fill("Garden overhaul\n\tSow tomatoes #Garden\n\tLeave beds fallow #Garden");
    await expect(page.getByTestId("will-create-summary")).toContainText("Add 3 tasks?");
    await page.getByTestId("confirm-bulk-add").click();
    await expect(childRow).toBeVisible();
  }

  // Complete the tagged child through the status cell (a leaf — no sweep).
  // Picking Done on an already-done row is the adapter's guarded no-op, so a
  // retry converges instead of failing.
  await childRow.getByRole("button", { name: "Status of Sow tomatoes" }).click();
  await page.getByRole("menuitem", { name: "Done", exact: true }).click();

  // The list: summary only — two tagged members, one done — and no
  // completion gestures anywhere on this page.
  await page.getByTestId("nav-goals").click();
  await expect(page.locator('[data-goal="Garden"]')).toContainText("1/2 done");
  await expect(page.getByTestId("goal-complete")).toHaveCount(0);

  // The whole card is the way in.
  await page.locator('[data-goal="Garden"]').getByTestId("goal-card-link").click();
  await expect(page).toHaveURL(/\/goals\?goal=/);
  await expect(page.getByTestId("goal-review-badge")).toHaveText("Garden");

  // The completed set as hierarchy: the untagged ancestor as context (its
  // other child is open, so it does not roll up to done), the completed
  // member indented under it; the open tagged sibling prunes away.
  await expect(page.getByTestId("goal-context-row")).toContainText("Garden overhaul");
  await expect(page.getByTestId("goal-completed-row")).toContainText("Sow tomatoes");
  await expect(page.getByText("Leave beds fallow")).toHaveCount(0);

  // The review is the page's point: write it, save it explicitly — the gate
  // closes only when the landed write comes back refreshed. Minted per
  // attempt so the draft is always dirty, even against an accumulated DB.
  const note = `Value add: fresh tomatoes ${RUN}-${++attemptNo}. Lessons: sow earlier.`;
  await page.getByTestId("goal-notes-input").fill(note);
  await page.getByTestId("goal-notes-save").click();
  await expect(page.getByTestId("goal-notes-save")).toBeDisabled();

  // Back to the list, then reopen: the saved review survived the round trip.
  await page.getByTestId("goal-review-back").click();
  await expect(page).toHaveURL("/#/goals");
  await expect(page.getByTestId("goals-view")).toBeVisible();

  await page.locator('[data-goal="Garden"]').getByTestId("goal-card-link").click();
  await expect(page.getByTestId("goal-notes-input")).toHaveValue(/fresh tomatoes/);
});
