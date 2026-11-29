import { expect, test, type Page } from "@playwright/test";
import { bindingsCall, capture, openApp, row } from "./helpers";

// Capture is the app's always-on gesture. This spec pins the grammar's
// breadth over the real wire, the multi-line contract, the ladder seam,
// and the line-by-line undo — everything the mocked-composer Vitest suites
// cannot see. The parser's unit behavior and both FAILURE paths (mid-paste
// "Added N of M — cause", first-line refusal) stay Vitest's: the frozen harness
// cannot manufacture server failures. The `!date` pin token is retired
// product (the ladder runs overdue → due-today → priority → position).

const RUN = Date.now().toString(36);
let attemptNo = 0;
const STORM = () => `E2E cap storm ${RUN}-${++attemptNo}`;
const GHOST = () => `E2E cap noauto ${RUN}-${++attemptNo} #e2e-cap-ghost-${RUN}`;
const LADDER = () => `E2E cap ladder ${RUN}-${++attemptNo}`;
const PLAIN = () => `E2E cap plain ${RUN}-${++attemptNo}`;
const GOAL = () => `E2E cap goal ${RUN}-${++attemptNo}`;
const MULTI = () => `E2E cap multi ${RUN}-${++attemptNo}`;
const UNDO = () => `E2E cap undo ${RUN}-${++attemptNo}`;

// The bound method's FQN: <Go import path>.<Type>.<Method> — the services
// live in internal/services, not package main.
const LIST_TASKS = "github.com/douennn/weorc/internal/services.TaskService.ListTasks";
const LIST_GOALS = "github.com/douennn/weorc/internal/services.GoalService.ListGoals";

// The server record's read shape — only the fields this spec asserts off
// the wire, because the tree cannot show them: due/size ride columns whose
// contents the row display does not prove.
type ServerTask = {
  title: string;
  priority: number | null;
  due_date: string | null;
  size_name: string | null;
  goals: { name: string }[];
};

async function makeGoal(page: Page, name: string) {
  await page.getByTestId("nav-goals").click();
  await page.getByTestId("new-goal-button").click();
  await page.getByTestId("goal-name-input").fill(name);
  await page.getByTestId("goal-save").click();
  await expect(page.locator(`[data-goal="${name}"]`)).toBeVisible();
  await page.getByTestId("nav-tree").click();
}

test("the grammar storm: every live token rides one write into the server record", async ({ page }) => {
  await openApp(page);

  // Fixture: an existing goal — goals never auto-create, so the tag must
  // resolve against one.
  const goalName = GOAL();
  await makeGoal(page, goalName);

  // The tag language: the goal name lowercased, spaces as hyphens.
  const title = STORM();
  const tag = `#${goalName.toLowerCase().replace(/\s+/g, "-")}`;
  await capture(page, `${title} p2 >2027-01-10 ~l ${tag} 2027-01-20`);

  // What the tree shows: the cleaned title (no token residue in
  // data-title), the p2 badge, the L size badge, the goal badge.
  const stormRow = page.locator(row(title));
  await expect(stormRow).toBeVisible();
  await expect(stormRow.getByText("p2")).toBeVisible();
  await expect(stormRow.getByTestId("size-badge")).toContainText("L");
  await expect(stormRow.getByText(goalName)).toBeVisible();

  // What the tree cannot show: a read-only bindings call reads the
  // server's own record — the strongest persistence proof available. The
  // `>date` claim retired with the start date: it rides nothing and leaves
  // no field behind.
  const tasks = await bindingsCall<ServerTask[]>(page, LIST_TASKS);
  const record = tasks.find((t) => t.title === title);
  expect(record.priority).toBe(2);
  expect("start_date" in record).toBe(false);
  expect(record.due_date).toBe("2027-01-20");
  expect(record.size_name).toBe("L");
  expect(record.goals.map((g: { name: string }) => g.name)).toContain(goalName);

  // The negative: an unknown #tag stays literal title text and creates
  // nothing — goals never auto-create.
  const ghost = GHOST();
  await capture(page, ghost);
  await expect(page.locator(row(ghost))).toBeVisible();
  const goals = await bindingsCall<{ name: string }[]>(page, LIST_GOALS);
  expect(goals.map((g) => g.name)).not.toContain(`e2e-cap-ghost-${RUN}`);
});

test("capture → Home: a due-today p1 row leads an undated row in the ladder", async ({ page }) => {
  await openApp(page);

  // Self-contained relative ordering: whatever else the shared DB holds
  // in its ladder, these two rows' rungs are decided by their own facts
  // (due-today outranks undated).
  const dated = LADDER();
  const undated = PLAIN();
  await capture(page, `${dated} today p1`);
  await capture(page, undated);

  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("page-home")).toBeVisible();
  const yOf = async (title: string) =>
    (await page.getByTestId("next-up-row").filter({ hasText: title }).boundingBox())!.y;
  expect(await yOf(dated)).toBeLessThan(await yOf(undated));
});

test("multi-line: the summary gates, Keep editing lands nothing, Tab-indent nests", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  const parent = MULTI();
  const child = `E2E cap multi child ${RUN}-${++attemptNo}`;
  const grand = `E2E cap multi grand ${RUN}-${++attemptNo}`;
  const composer = page.getByTestId("quick-add-textarea");
  const summary = page.getByTestId("will-create-summary");
  const preview = page.getByTestId("bulk-preview");

  // The gate is two-step: the multi-line input raises the summary (with
  // its count) and writes NOTHING; Enter reveals the line preview and
  // still writes nothing; Keep editing collapses the preview — nothing
  // lands until the explicit confirm.
  await composer.fill(`${parent}\n\t${child}\n\t\t${grand}`);
  await expect(summary).toContainText("Add 3");
  await expect(page.locator(row(parent))).toHaveCount(0);
  await composer.press("Enter");
  await expect(preview).toBeVisible();
  await expect(page.locator(row(parent))).toHaveCount(0);
  await page.getByTestId("keep-editing").click();
  await expect(preview).toHaveCount(0);
  await expect(page.locator(row(parent))).toHaveCount(0);
  await expect(page.locator(row(child))).toHaveCount(0);
  await expect(page.locator(row(grand))).toHaveCount(0);

  // The confirm lands all three, nested by Tab-indent depth.
  await page.getByTestId("confirm-bulk-add").click();
  await expect(composer).toHaveValue("");
  await expect(page.locator(row(parent))).toHaveAttribute("data-depth", "0");
  await expect(page.locator(row(child))).toHaveAttribute("data-depth", "1");
  await expect(page.locator(row(grand))).toHaveAttribute("data-depth", "2");
});

test("capture undo: each pasted line is its own history entry, archived on the wire", async ({ page }) => {
  await openApp(page);
  await page.goto("/#/tree");

  const parent = UNDO();
  const child = `E2E cap undo child ${RUN}-${++attemptNo}`;
  await capture(page, `${parent}\n\t${child}`);
  const parentRow = page.locator(row(parent));
  const childRow = page.locator(row(child));
  await expect(childRow).toBeVisible();

  // Line-by-line: Ctrl+Z reverts the LAST captured line first (the
  // ratified no-batch-grouping mechanism) …
  await page.keyboard.press("Control+z");
  await expect(childRow).toHaveCount(0);
  await expect(parentRow).toBeVisible();
  // … then the line before it.
  await page.keyboard.press("Control+z");
  await expect(parentRow).toHaveCount(0);

  // The undos wrote to the server: a reload brings neither line back.
  await page.reload();
  await expect(page.locator(row(parent))).toHaveCount(0);
  await expect(page.locator(row(child))).toHaveCount(0);
});
