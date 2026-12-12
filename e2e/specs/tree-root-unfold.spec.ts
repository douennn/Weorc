import { expect, test } from "@playwright/test";
import { capture, idOf, openApp, row } from "./helpers";

const RUN = Date.now().toString(36);
let attemptNo = 0;

// The unfold must not beat the re-root — it lands after the URL takes the root, so the rooted
// view commits expanded in one paint instead of flashing the old world expanded first.
test("the root button's unfold never beats the re-root", async ({ page }) => {
  await openApp(page);
  const p = `E2E unfold parent ${RUN}-${++attemptNo}`;
  const c = `E2E unfold child ${RUN}-${++attemptNo}`;
  const g = `E2E unfold grandchild ${RUN}-${++attemptNo}`;

  await page.goto("/#/tree");
  await capture(page, `${p}\n\t${c}\n\t\t${g}`);

  const parentRow = page.locator(row(p));
  await expect(parentRow).toBeVisible();
  const childRow = page.locator(row(c));
  await expect(childRow).toBeVisible();
  const id = await idOf(parentRow);

  // Fold the parent — the fold is what the old order expanded in place, before the view swapped.
  await page.getByTestId(`collapse-toggle-${id}`).click();
  await expect(childRow).toHaveCount(0);

  // Snapshot the rows at the instant history takes the root — before React re-renders.
  await page.evaluate(() => {
    const w = window as unknown as { __atPush: string[] | null };
    w.__atPush = null;
    const titles = () =>
      Array.from(document.querySelectorAll('[data-testid="task-title"]')).map((e) => e.textContent ?? "");
    const push = history.pushState.bind(history);
    history.pushState = (...args: Parameters<typeof push>) => {
      const result = push(...args);
      if (location.hash.includes("root=")) w.__atPush = titles();
      return result;
    };
  });

  await page.getByTestId(`row-root-${id}`).click();

  await expect(page).toHaveURL(new RegExp(`root=${id}`));
  await expect(childRow).toBeVisible();
  await expect(page.locator(row(g))).toBeVisible();

  const atPush = await page.evaluate(() => (window as unknown as { __atPush: string[] | null }).__atPush);
  expect(atPush).not.toBeNull();
  // The old world was still folded when the root landed — the expand came after it.
  expect(atPush).not.toContain(c);
});
