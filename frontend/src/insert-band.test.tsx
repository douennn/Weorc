import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { InsertBand } from "@/components/InsertBand";
import type { ProtoRow } from "@/lib/table";
import type { TaskActions } from "@/lib/taskActions";
import type { TaskRecord } from "@/lib/types";

// InsertBand's own surface: where the band arms, what the click commits to
// (the wire target and the modal copy), the suppression/drag gates, and the
// clamp values the spec pins. Geometry is jsdom's zero-rect world, so every
// measured box is stubbed explicitly — the component reads layout truth
// from the DOM, and these tests hand it a deliberate layout.

function record(id: string, title: string, parentID?: string): TaskRecord {
  const now = "2026-11-13T00:00:00.000Z";
  return {
    id,
    title,
    parent_id: parentID,
    status_id: "s-todo",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    in_inbox: false,
    position: "0000000010",
    created_at: now,
    updated_at: now,
    ready_to_complete: false,
    is_display_done: false,
    held: false,
    blocked: false,
    blockers: false,
    breadcrumbs: [],
  };
}

const row = (task: TaskRecord, depth: number): ProtoRow => ({ task, depth, hasChildren: false, expanded: true });

// One cast for every stubbed adapter — the tests only care about insertAt
// (and whether adding is true).
const stubActions = (insertAt = vi.fn().mockResolvedValue("new-1")) =>
  ({ insertAt, adding: false }) as unknown as TaskActions;

// The layout the stubs describe: a scrollport at (100,50)-(1000,800) with
// three 50px rows stacked from y=150. Seams land at 200 and 250; the tail
// zone starts 24px above the last row's bottom (276); the head sits at the
// first row's top (150). The scrollport's centre is 550, and the child
// picker's zone is the child rule's own span — 30%..70% of the scrollport,
// [370,730] here — so x inside it means "add child" and x outside it means
// "add task" wherever both acts exist.
const SCROLL = { left: 100, right: 1000, top: 50, bottom: 800 };
const ROW_TOPS = [150, 200, 250];
const ROW_HEIGHT = 50;
const CHILD_X = 550;
const TASK_X = 900;

function stubRect(el: Element, rect: Partial<DOMRect>) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: rect.x ?? 0,
      y: rect.y ?? 0,
      top: rect.top ?? 0,
      left: rect.left ?? 0,
      right: rect.right ?? 0,
      bottom: rect.bottom ?? 0,
      width: rect.width ?? 0,
      height: rect.height ?? 0,
      toJSON: () => ({}),
    }),
  });
}

function mount(rows: ProtoRow[], overrides: Partial<ComponentProps<typeof InsertBand>> = {}, actions?: TaskActions) {
  const onLanded = vi.fn();
  const resolvedActions = actions ?? stubActions();
  const tree = (props: Partial<ComponentProps<typeof InsertBand>>) => (
    <MantineProvider env="test">
      <div data-testid="tree-scroll" data-tree-scroll>
        <table>
          <colgroup>
            <col style={{ width: "96px" }} />
          </colgroup>
          <tbody>
            {rows.map((r) => (
              <tr key={r.task.id} data-testid="task-row" data-id={r.task.id} data-depth={r.depth} data-title={r.task.title}>
                <td>
                  <span data-testid="task-title" data-tree-title>{r.task.title}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <InsertBand
        rows={rows}
        rootId={null}
        suppressed={false}
        dragging={false}
        flashing={false}
        actions={resolvedActions}
        onLanded={onLanded}
        {...props}
        // Derived after the spread: an explicit `records` override wins,
        // otherwise the band sees exactly the rows' tasks.
        records={props.records ?? rows.map((r) => r.task)}
      />
    </MantineProvider>
  );

  const utils = render(tree(overrides));

  const scroll = document.querySelector('[data-tree-scroll]')!;
  stubRect(scroll, SCROLL);
  [...scroll.querySelectorAll('tbody tr[data-id]')].forEach((tr, i) => {
    const top = ROW_TOPS[i]!;
    stubRect(tr, { top, bottom: top + ROW_HEIGHT, left: SCROLL.left, right: SCROLL.right, height: ROW_HEIGHT, width: 900 });
    const title = tr.querySelector('[data-tree-title]')!;
    stubRect(title, { left: 120 + i * 20 });
  });

  return { ...utils, onLanded, rerenderWith: (props: Partial<ComponentProps<typeof InsertBand>>) => utils.rerender(tree({ ...overrides, ...props })) };
}

const armAt = (x: number, y: number) => fireEvent.mouseMove(window, { clientX: x, clientY: y });

async function submitTitle(title: string) {
  const user = userEvent.setup();
  await user.type(screen.getByTestId("add-child-title-input"), title);
  await user.click(screen.getByTestId("add-child-confirm"));
}

describe("InsertBand — arming and what a click commits", () => {
  const a = record("a", "Alpha");
  const b = record("b", "Beta", "a");
  const c = record("c", "Gamma", "a");

  it("the centre of the band commits Add Child — first child of the row above", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    const { onLanded } = mount([row(a, 0), row(b, 1), row(c, 1)], {}, stubActions(insertAt));

    armAt(CHILD_X, 200); // the A|B seam, centre zone
    const band = screen.getByTestId("insert-band");
    expect(band).toHaveAttribute("data-act", "child");
    expect(band.children[1]).toHaveTextContent("+ Add child");

    fireEvent.click(band);
    expect(await screen.findByTestId("add-child-form")).toHaveTextContent("Enter saves; Esc cancels.");
    // Three-dot parity: the child flow's subject line names the parent.
    expect(screen.getByText("Add child to Alpha")).toBeInTheDocument();
    expect(screen.getByTestId("add-child-confirm")).toHaveTextContent("Add child");

    await submitTitle("Nested");
    // b IS Alpha's first child: before_id carries the parent (the wire
    // refuses the pair) and lands the new row on the seam.
    expect(insertAt).toHaveBeenCalledWith("Nested", { beforeID: "b", parentID: undefined }, false);
    expect(onLanded).toHaveBeenCalledWith("new-1");
    // The modal closes on success.
    expect(screen.queryByTestId("add-child-form")).not.toBeInTheDocument();
  });

  it("outside the centre commits Add Task — before the view-top-level row below", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount(
      [row(record("x", "Top one"), 0), row(record("y", "Top two"), 0), row(record("z", "Top three"), 0)],
      {},
      stubActions(insertAt),
    );

    armAt(TASK_X, 200); // the X|Y seam, outside the centre zone
    const band = screen.getByTestId("insert-band");
    expect(band).toHaveAttribute("data-act", "task");
    expect(band.children[1]).toHaveTextContent("+ Add task");

    fireEvent.click(band);
    expect(await screen.findByTestId("add-child-form")).toBeInTheDocument();
    expect(screen.getByTestId("add-child-confirm")).toHaveTextContent("Add task");

    await submitTitle("Between");
    expect(insertAt).toHaveBeenCalledWith("Between", { beforeID: "y", parentID: undefined }, false);
  });

  it("the picker swaps the act as the pointer crosses the centre", () => {
    mount([row(record("x", "Top one"), 0), row(record("y", "Top two"), 0)]);

    armAt(TASK_X, 200);
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "task");
    armAt(CHILD_X, 200);
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "child");
    armAt(300, 200); // inside the scrollport, left of the child zone
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "task");
  });

  it("the child trigger zone IS the rule's span — the visible line arms it", () => {
    mount([row(record("x", "Top one"), 0), row(record("y", "Top two"), 0)]);

    // The child rule spans 30%..70% of the scrollport → 370..730 here;
    // the picker arms on exactly that span, so every point on the visible
    // orange line means "add child" and a step off it means "add task".
    armAt(375, 200); // just inside the line's left edge
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "child");
    armAt(365, 200); // just outside
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "task");
    armAt(725, 200); // just inside the right edge
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "child");
    armAt(735, 200);
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "task");
  });

  it("a seam whose row below cannot take a parentless row offers the child act alone", () => {
    // B is Alpha's child: a parentless row cannot render at that seam, so
    // the task act is absent — even outside the centre zone.
    mount([row(a, 0), row(b, 1), row(c, 1)]);
    armAt(TASK_X, 200);
    const band = screen.getByTestId("insert-band");
    expect(band).toHaveAttribute("data-act", "child");
    expect(band.children[1]).toHaveTextContent("+ Add child");
  });

  it("the child act aims at the first child even when a collapse hides it", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    const parent = record("p", "Parent");
    const hidden = record("h", "Hidden", "p");
    const other = record("o", "Other");
    // rows show Parent and the next top-level row; the hidden child is not
    // on screen, but it is where the new first child must land before.
    mount([row(parent, 0), row(other, 0)], { records: [parent, hidden, other] }, stubActions(insertAt));

    armAt(CHILD_X, 200); // the Parent|Other seam, centre → child
    fireEvent.click(screen.getByTestId("insert-band"));
    await submitTitle("First");
    expect(insertAt).toHaveBeenCalledWith("First", { beforeID: "h", parentID: undefined }, false);
  });

  it("the tail's child act lands under the last row", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount([row(a, 0), row(b, 1), row(c, 1)], {}, stubActions(insertAt));

    armAt(CHILD_X, 290); // inside the last row's bottom 24px, centre zone
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "child");
    fireEvent.click(screen.getByTestId("insert-band"));
    expect(await screen.findByTestId("add-child-form")).toBeInTheDocument();
    await submitTitle("At the end");
    // Gamma is childless — the child appends as its only child.
    expect(insertAt).toHaveBeenCalledWith("At the end", { beforeID: undefined, parentID: "c" }, false);
  });

  it("the tail's task act appends at the bottom of the view's top level", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount([row(a, 0), row(b, 1), row(c, 1)], {}, stubActions(insertAt));

    armAt(TASK_X, 290);
    expect(screen.getByTestId("insert-band")).toHaveAttribute("data-act", "task");
    fireEvent.click(screen.getByTestId("insert-band"));
    await submitTitle("At the end");
    // Parentless append — the bottom of the whole tree, on the tail line.
    expect(insertAt).toHaveBeenCalledWith("At the end", { beforeID: undefined, parentID: undefined }, false);
  });

  it("a rooted view's tail appends under the root — never above it", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    // The root ROW has a parent outside the rooted world: appending there
    // would land the task where the view cannot show it.
    mount([row(record("root-1", "Root task"), 0)], { rootId: "root-1" }, stubActions(insertAt));

    armAt(TASK_X, 190); // the single row's bottom (200) − 24 → the tail
    fireEvent.click(screen.getByTestId("insert-band"));
    await submitTitle("Under the root");
    expect(insertAt).toHaveBeenCalledWith("Under the root", { beforeID: undefined, parentID: "root-1" }, false);
  });

  it("the head band above the first row commits a parentless insert before it", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount([row(record("t1", "One"), 0), row(record("t2", "Two"), 0)], {}, stubActions(insertAt));

    armAt(CHILD_X, 145); // the first row's top (150) − 5
    const band = screen.getByTestId("insert-band");
    // No row above → the task act alone, wherever the pointer sits.
    expect(band).toHaveAttribute("data-act", "task");
    fireEvent.click(band);
    await submitTitle("Above all");
    expect(insertAt).toHaveBeenCalledWith("Above all", { beforeID: "t1", parentID: undefined }, false);
  });

  it("a rooted view has no head — above the root row cannot land inside the view", () => {
    mount([row(record("root-1", "Root task"), 0)], { rootId: "root-1" });
    armAt(CHILD_X, 145);
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
  });

  it("an empty tree arms one band that lands under the root", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    const { onLanded } = mount([], { rootId: "root-1" }, stubActions(insertAt));

    armAt(CHILD_X, 300);
    const band = screen.getByTestId("insert-band");
    expect(band).toHaveAttribute("data-act", "task");
    fireEvent.click(band);
    expect(await screen.findByTestId("add-child-form")).toBeInTheDocument();
    await submitTitle("First");
    expect(insertAt).toHaveBeenCalledWith("First", { beforeID: undefined, parentID: "root-1" }, false);
    expect(onLanded).toHaveBeenCalledWith("new-1");
  });

  it("the second button hands the wire the then-edit flag", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount([row(a, 0), row(b, 1), row(c, 1)], {}, stubActions(insertAt));

    armAt(CHILD_X, 200);
    fireEvent.click(screen.getByTestId("insert-band"));
    const user = userEvent.setup();
    await user.type(screen.getByTestId("add-child-title-input"), "With details");
    await user.click(screen.getByTestId("add-child-edit"));

    expect(insertAt).toHaveBeenCalledWith("With details", { beforeID: "b", parentID: undefined }, true);
    // Same close-on-success contract as the plain save.
    expect(screen.queryByTestId("add-child-form")).not.toBeInTheDocument();
  });

  it("the child pill wears the act's darker cue shade while the flash plays", () => {
    const fixture = [row(a, 0), row(b, 1), row(c, 1)];
    mount(fixture);
    armAt(CHILD_X, 200);
    const restPill = screen.getByTestId("insert-band").children[1] as HTMLElement;
    expect(restPill.style.backgroundColor).toMatch(/232, 89, 12|#e8590c/i);

    cleanup();

    mount(fixture, { flashing: true });
    armAt(CHILD_X, 200);
    const cuePill = screen.getByTestId("insert-band").children[1] as HTMLElement;
    expect(cuePill.style.backgroundColor).toMatch(/217, 72, 15|#d9480f/i);
  });

  it("arms within ±9px of a seam and the tail's 24px — and nowhere between", () => {
    mount([row(a, 0), row(b, 1), row(c, 1)]);

    armAt(CHILD_X, 191); // seam at 200, −9
    expect(screen.getByTestId("insert-band")).toBeInTheDocument();
    armAt(CHILD_X, 209); // +9
    expect(screen.getByTestId("insert-band")).toBeInTheDocument();

    // The sticky keep-box IS the band's own box (±9, an 18px strip) — not a
    // whole row below the seam.
    armAt(CHILD_X, 190); // −10
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
    armAt(CHILD_X, 210); // +10
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();

    armAt(CHILD_X, 276); // last row's bottom (300) − 24
    expect(screen.getByTestId("insert-band")).toBeInTheDocument();
    armAt(CHILD_X, 275); // −25
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
  });
});

describe("InsertBand — the gates", () => {
  const rows = [row(record("a", "Alpha"), 0), row(record("b", "Beta", "a"), 1), row(record("c", "Gamma", "a"), 1)];

  it("stands down while a sibling sort or a content filter would lie", () => {
    mount(rows, { suppressed: true });
    armAt(CHILD_X, 200);
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
  });

  it("stands down while a drag owns the pointer", () => {
    mount(rows, { dragging: true });
    armAt(CHILD_X, 200);
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
  });

  it("arms again the moment the gate lifts", () => {
    const { rerenderWith } = mount(rows, { dragging: true });
    armAt(CHILD_X, 200);
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();

    rerenderWith({ dragging: false });
    armAt(CHILD_X, 200);
    expect(screen.getByTestId("insert-band")).toBeInTheDocument();
  });

  it("renders nothing for a coarse pointer (the hover: none gate)", () => {
    mount(rows);
    const styles = [...document.querySelectorAll("style")].map((s) => s.textContent ?? "").join("\n");
    expect(styles).toContain("@media (hover: none)");
    expect(styles).toContain('[data-testid="insert-band"]');
  });
});

describe("InsertBand — geometry the spec pins", () => {
  const rows = [row(record("a", "Alpha"), 0), row(record("b", "Beta", "a"), 1), row(record("c", "Gamma", "a"), 1)];

  it("the task rule is clamped clear of the rail lane (80% band, never the lane)", () => {
    // The clamp is the task act's problem — its pill sits in the lane's
    // neighbourhood, so pin the rule where that act actually arms.
    mount([row(record("x", "Top one"), 0), row(record("y", "Top two"), 0)]);
    armAt(TASK_X, 200);
    const band = screen.getByTestId("insert-band");
    expect(band).toHaveAttribute("data-act", "task");
    const rule = band.children[0] as HTMLElement;
    expect(rule.style.left).toBe("10%");
    // 80 = TRAILING_FRAME (68) + 12px margin — ≥12px of clearance at every
    // scrollport width.
    expect(rule.style.right).toBe("max(10%, 80px)");
    expect(rule.style.height).toBe("1.6px");
    expect(rule.style.backgroundColor).toMatch(/25, 113, 194|#1971c2/i);
  });

  it("the task pill sits at the depth indent, capped short of the lane", () => {
    // The task act needs a seam whose row below is view-top-level — three
    // top-level rows, pointer outside the centre zone.
    mount([row(record("x", "Top one"), 0), row(record("y", "Top two"), 0)]);
    armAt(TASK_X, 200);
    const band = screen.getByTestId("insert-band");
    expect(band).toHaveAttribute("data-act", "task");
    const pill = band.children[1] as HTMLElement;
    // titleLeft (140) − scrollport left (100) − 10 = 30px from the band's
    // edge — and the lane cap: 164 = TRAILING_FRAME (68) + the pill's ~96.
    // (jsdom serializes calc() away, so assert the pieces, not the syntax.)
    expect(pill.style.left).toContain("min(30px");
    expect(pill.style.left).toContain("164px");
    expect(pill.textContent).toBe("+ Add task");
    expect(pill.style.backgroundColor).toMatch(/25, 113, 194|#1971c2/i);
  });

  it("the child pill rides the centre on the shorter orange rule", () => {
    mount(rows);
    armAt(CHILD_X, 200);
    const band = screen.getByTestId("insert-band");
    const rule = band.children[0] as HTMLElement;
    // The child act's rule: the shorter centred span — half the task
    // rule's reach, and nowhere near the lane it doesn't need to dodge.
    expect(rule.style.left).toBe("30%");
    expect(rule.style.right).toBe("30%");
    expect(rule.style.backgroundColor).toMatch(/232, 89, 12|#e8590c/i);
    const pill = band.children[1] as HTMLElement;
    expect(pill.style.left).toBe("50%");
    expect(pill.style.transform).toContain("translateX(-50%)");
    expect(pill.textContent).toBe("+ Add child");
    expect(pill.style.backgroundColor).toMatch(/232, 89, 12|#e8590c/i);
  });

  it("a refused save keeps the modal open and lands nothing", async () => {
    const insertAt = vi.fn().mockResolvedValue(null);
    const { onLanded } = mount(rows, {}, stubActions(insertAt));

    armAt(CHILD_X, 200);
    fireEvent.click(screen.getByTestId("insert-band"));
    await submitTitle("Nope");
    expect(await screen.findByTestId("add-child-form")).toBeInTheDocument();
    expect(onLanded).not.toHaveBeenCalled();
  });
});
