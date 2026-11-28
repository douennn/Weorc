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
// zone starts 24px above the last row's bottom (276).
const SCROLL = { left: 100, right: 1000, top: 50, bottom: 800 };
const ROW_TOPS = [150, 200, 250];
const ROW_HEIGHT = 50;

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

  it("arms a seam and commits before_id for the row below", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    const { onLanded } = mount([row(a, 0), row(b, 1), row(c, 1)], {}, stubActions(insertAt));

    armAt(500, 200); // the A|B boundary
    const band = screen.getByTestId("insert-band");
    expect(band).toBeInTheDocument();

    fireEvent.click(band);
    expect(await screen.findByTestId("add-child-form")).toHaveTextContent("Enter saves; Esc cancels.");

    await submitTitle("Nested");
    expect(insertAt).toHaveBeenCalledWith("Nested", { beforeID: "b", parentID: undefined }, false);
    expect(onLanded).toHaveBeenCalledWith("new-1");
    // The modal closes on success.
    expect(screen.queryByTestId("add-child-form")).not.toBeInTheDocument();
  });

  it("a gap between siblings targets that sibling", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount([row(record("x", "Top one"), 0), row(record("y", "Top two"), 0), row(record("z", "Top three"), 0)], {}, stubActions(insertAt));

    armAt(500, 200);
    fireEvent.click(screen.getByTestId("insert-band"));
    await submitTitle("Between");
    expect(insertAt).toHaveBeenCalledWith("Between", { beforeID: "y", parentID: undefined }, false);
  });

  it("the tail appends to the last row's parent", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount([row(a, 0), row(b, 1), row(c, 1)], {}, stubActions(insertAt));

    armAt(500, 290); // inside the last row's bottom 24px
    fireEvent.click(screen.getByTestId("insert-band"));
    expect(await screen.findByTestId("add-child-form")).toBeInTheDocument();
    await submitTitle("At the end");
    expect(insertAt).toHaveBeenCalledWith("At the end", { beforeID: undefined, parentID: "a" }, false);
  });

  it("a top-level tail carries no parent — the create appends at top level", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount([row(record("t1", "One"), 0), row(record("t2", "Two"), 0)], {}, stubActions(insertAt));

    armAt(500, 290);
    fireEvent.click(screen.getByTestId("insert-band"));
    await submitTitle("Top tail");
    expect(insertAt).toHaveBeenCalledWith("Top tail", { beforeID: undefined, parentID: undefined }, false);
  });

  it("a rooted view's tail appends under the root — never above it", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    // The root ROW has a parent outside the rooted world: appending there
    // would land the task where the view cannot show it.
    mount([row(record("root-1", "Root task"), 0)], { rootId: "root-1" }, stubActions(insertAt));

    armAt(500, 190); // the single row's bottom (200) − 24 → the tail
    fireEvent.click(screen.getByTestId("insert-band"));
    await submitTitle("Under the root");
    expect(insertAt).toHaveBeenCalledWith("Under the root", { beforeID: undefined, parentID: "root-1" }, false);
  });

  it("an empty tree arms one band that lands under the root", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    const { onLanded } = mount([], { rootId: "root-1" }, stubActions(insertAt));

    armAt(500, 300);
    const band = screen.getByTestId("insert-band");
    fireEvent.click(band);
    expect(await screen.findByTestId("add-child-form")).toBeInTheDocument();
    await submitTitle("First");
    expect(insertAt).toHaveBeenCalledWith("First", { beforeID: undefined, parentID: "root-1" }, false);
    expect(onLanded).toHaveBeenCalledWith("new-1");
  });

  it("the second button hands the wire the then-edit flag", async () => {
    const insertAt = vi.fn().mockResolvedValue("new-1");
    mount([row(a, 0), row(b, 1), row(c, 1)], {}, stubActions(insertAt));

    armAt(500, 200);
    fireEvent.click(screen.getByTestId("insert-band"));
    const user = userEvent.setup();
    await user.type(screen.getByTestId("add-child-title-input"), "With details");
    await user.click(screen.getByTestId("add-child-edit"));

    expect(insertAt).toHaveBeenCalledWith("With details", { beforeID: "b", parentID: undefined }, true);
    // Same close-on-success contract as the plain save.
    expect(screen.queryByTestId("add-child-form")).not.toBeInTheDocument();
  });

  it("the pill wears the cue's darker blue while the flash plays", () => {
    const fixture = [row(a, 0), row(b, 1), row(c, 1)];
    mount(fixture);
    armAt(500, 200);
    const restPill = screen.getByTestId("insert-band").children[1] as HTMLElement;
    expect(restPill.style.backgroundColor).toMatch(/25, 113, 194|#1971c2/i);

    cleanup();

    mount(fixture, { flashing: true });
    armAt(500, 200);
    const cuePill = screen.getByTestId("insert-band").children[1] as HTMLElement;
    expect(cuePill.style.backgroundColor).toMatch(/11, 79, 158|#0b4f9e/i);
  });

  it("arms within ±9px of a seam and the tail's 24px — and nowhere between", () => {
    mount([row(a, 0), row(b, 1), row(c, 1)]);

    armAt(500, 191); // seam at 200, −9
    expect(screen.getByTestId("insert-band")).toBeInTheDocument();
    armAt(500, 209); // +9
    expect(screen.getByTestId("insert-band")).toBeInTheDocument();

    // The sticky keep-box IS the band's own box (±9, an 18px strip) — not a
    // whole row below the seam.
    armAt(500, 190); // −10
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
    armAt(500, 210); // +10
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();

    armAt(500, 276); // last row's bottom (300) − 24
    expect(screen.getByTestId("insert-band")).toBeInTheDocument();
    armAt(500, 275); // −25
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
  });
});

describe("InsertBand — the gates", () => {
  const rows = [row(record("a", "Alpha"), 0), row(record("b", "Beta", "a"), 1), row(record("c", "Gamma", "a"), 1)];

  it("stands down while a sibling sort or a content filter would lie", () => {
    mount(rows, { suppressed: true });
    armAt(500, 200);
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
  });

  it("stands down while a drag owns the pointer", () => {
    mount(rows, { dragging: true });
    armAt(500, 200);
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();
  });

  it("arms again the moment the gate lifts", () => {
    const { rerenderWith } = mount(rows, { dragging: true });
    armAt(500, 200);
    expect(screen.queryByTestId("insert-band")).not.toBeInTheDocument();

    rerenderWith({ dragging: false });
    armAt(500, 200);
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

  it("the rule is clamped clear of the rail lane (80% band, never the lane)", () => {
    mount(rows);
    armAt(500, 200);
    const band = screen.getByTestId("insert-band");
    const rule = band.children[0] as HTMLElement;
    expect(rule.style.left).toBe("10%");
    // 80 = TRAILING_FRAME (68) + 12px margin — ≥12px of clearance at every
    // scrollport width.
    expect(rule.style.right).toBe("max(10%, 80px)");
    expect(rule.style.height).toBe("1.6px");
  });

  it("the pill sits at the depth indent, capped short of the lane", () => {
    mount(rows);
    armAt(500, 200);
    const band = screen.getByTestId("insert-band");
    const pill = band.children[1] as HTMLElement;
    // titleLeft (140) − scrollport left (100) − 10 = 30px from the band's
    // edge — and the lane cap: 164 = TRAILING_FRAME (68) + the pill's ~96.
    // (jsdom serializes calc() away, so assert the pieces, not the syntax.)
    expect(pill.style.left).toContain("min(30px");
    expect(pill.style.left).toContain("164px");
    expect(pill.textContent).toBe("+ Add task");
  });

  it("a refused save keeps the modal open and lands nothing", async () => {
    const insertAt = vi.fn().mockResolvedValue(null);
    const { onLanded } = mount(rows, {}, stubActions(insertAt));

    armAt(500, 200);
    fireEvent.click(screen.getByTestId("insert-band"));
    await submitTitle("Nope");
    expect(await screen.findByTestId("add-child-form")).toBeInTheDocument();
    expect(onLanded).not.toHaveBeenCalled();
  });
});
