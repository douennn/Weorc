import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { KanbanView } from "./KanbanView";
import { stubBindings } from "@/test/bindingsStub";
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";

// The board's header drives the status catalog through the real statuses
// module over the bindings stub — the stub's call history is the
// assertion seam.

function record(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
    status_id: "todo",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    in_inbox: false,
    position: "0000000010",
    created_at: "2026-10-05T00:00:00.000Z",
    updated_at: "2026-10-05T00:00:00.000Z",
    ready_to_complete: false,
    is_display_done: false,
    held: false,
    blocked: false,
    blockers: false,
    breadcrumbs: [],
    ...overrides,
  };
}

const statuses: Status[] = [
  { id: "todo", name: "Todo", type: "open", rank: 1, blocking: false },
  { id: "doing", name: "Doing", type: "open", rank: 2, blocking: false },
  { id: "done", name: "Done", type: "done", rank: 3, blocking: false },
];

const sizes: Size[] = [{ id: "sz-m", name: "M", points: 2 }];
const goals: Goal[] = [{ id: "g1", name: "garden", color: "teal" }];

// Reno (parent) → Tiles → Grout (leaf), Reno → Sink (leaf, Doing).
const records: TaskRecord[] = [
  record({ id: "reno", title: "Reno", position: "0000000010" }),
  record({ id: "tiles", title: "Tiles", parent_id: "reno", position: "0000000010" }),
  record({ id: "grout", title: "Grout", parent_id: "tiles", position: "0000000010" }),
  record({ id: "sink", title: "Sink", parent_id: "reno", position: "0000000020", status_id: "doing", status_name: "Doing", status_display: "Doing", status_type: "open" }),
];

function renderBoard(overrides: Partial<Parameters<typeof KanbanView>[0]> = {}) {
  const onReRoot = vi.fn();
  const onComplete = vi.fn();
  const onAdd = vi.fn().mockResolvedValue(true);
  const onOpenEdit = vi.fn();
  const onMoveStatus = vi.fn();
  const onSetPriority = vi.fn();
  const onSetSize = vi.fn();
  const onSetDueDate = vi.fn();
  const onSetGoals = vi.fn();
  render(
    <MemoryRouter>
      <MantineProvider env="test">
        <KanbanView
          records={records}
          statuses={statuses}
          sizes={sizes}
          goals={goals}
          rootId={null}
          query=""
          actions={{
            onComplete,
            onMoveStatus,
            onReRoot,
            onAdd,
            onOpenEdit,
            onSetPriority,
            onSetSize,
            onSetDueDate,
            onSetGoals,
          }}
          {...overrides}
        />
      </MantineProvider>
    </MemoryRouter>,
  );
  return { onReRoot, onComplete, onAdd, onOpenEdit, onMoveStatus, onSetPriority, onSetSize, onSetDueDate, onSetGoals };
}

describe("KanbanView", () => {
  it("the card title opens the deep-edit modal", async () => {
    const user = userEvent.setup();
    const { onOpenEdit } = renderBoard();
    const card = document.querySelector('[data-testid="kanban-card"][data-title="Grout"]')!;
    const title = card.querySelector('[data-testid="kanban-card-title"]')!;
    // A real button — the element and its semantics match the underline.
    expect(title.tagName).toBe("BUTTON");
    await user.click(title);
    expect(onOpenEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "grout" }));
  });

  it("the root button re-roots the board at the card's parent", async () => {
    const user = userEvent.setup();
    const { onReRoot } = renderBoard();
    await user.click(screen.getByTestId("kanban-root-grout"));
    expect(onReRoot).toHaveBeenCalledWith("tiles");
  });

  it("no root button when the parent already is the root", () => {
    renderBoard({ rootId: "reno" });
    // Sink's parent is Reno — the board's root: nothing to re-root at.
    // Grout's parent is Tiles, below the root: it keeps its button.
    expect(screen.queryByTestId("kanban-root-sink")).toBeNull();
    expect(screen.getByTestId("kanban-root-grout")).toBeInTheDocument();
  });

  it("goal chips are edit triggers — the picker opens, nothing navigates", async () => {
    const user = userEvent.setup();
    renderBoard({
      records: [record({ id: "tagged", title: "Tagged", goals: [{ id: "g1", name: "garden", color: "teal" }] })],
    });
    expect(screen.queryByRole("link", { name: "garden" })).toBeNull();
    await user.click(screen.getByTestId("goal-chip-garden"));
    expect(await screen.findByTestId("goals-picker-tagged")).toBeInTheDocument();
  });

  it("the priority badge opens the p1–p4 menu", async () => {
    const user = userEvent.setup();
    const { onSetPriority } = renderBoard();
    await user.click(screen.getByTestId("kanban-priority-grout"));
    await user.click(await screen.findByTestId("priority-option-2"));
    expect(onSetPriority).toHaveBeenCalledWith(expect.objectContaining({ id: "grout" }), 2);
  });

  it("a done status pick routes through the sweep-aware complete", async () => {
    const user = userEvent.setup();
    const { onComplete, onMoveStatus } = renderBoard({
      records: [
        record({
          id: "sink",
          title: "Sink",
          status_id: "doing",
          status_name: "Doing",
          // The override display differs from the column, so the card
          // wears the status editor.
          status_display: "Doing (override)",
          status_type: "open",
        }),
      ],
    });
    await user.click(screen.getByTestId("kanban-status-sink"));
    await user.click(await screen.findByTestId("status-option-done"));
    // The pick rides: the completion lands on the column the user chose
    // (the server defaults when a caller sends none).
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ id: "sink" }), "done");
    expect(onMoveStatus).not.toHaveBeenCalled();
  });

  it("renders one column per work status with the leaves as cards", () => {
    renderBoard();
    expect(screen.getByText("Todo")).toBeInTheDocument();
    expect(screen.getByText("Doing")).toBeInTheDocument();
    expect(screen.getByText("Done")).toBeInTheDocument();

    // Flatten to leaves: Grout and Sink are cards; Reno and Tiles are not.
    expect(screen.getAllByTestId("kanban-card")).toHaveLength(2);
    expect(screen.getByText("Grout")).toBeInTheDocument();
    expect(screen.getByText("Sink")).toBeInTheDocument();
    expect(document.querySelector('[data-testid="kanban-card"][data-title="Reno"]')).toBeNull();
    expect(document.querySelector('[data-testid="kanban-card"][data-title="Tiles"]')).toBeNull();
  });

  it("a card is not a focus stop — presentation role, out of the tab order", () => {
    renderBoard();

    // The keyboard route is the card's cell editors (a done pick of the
    // status picker IS completion), so the card itself must claim neither
    // button semantics nor a tab stop — otherwise every card on the board
    // is one dead stop before the content.
    const card = screen.getAllByTestId("kanban-card")[0]!;
    expect(card).toHaveAttribute("role", "presentation");
    expect(card).toHaveAttribute("tabindex", "-1");
  });

  it("a query narrows the board to matching cards; empty lanes admit the narrowing", () => {
    renderBoard({ query: "grout" });
    // Grout matches; Sink (doing) and the done lane are emptied by the
    // query — their voice is "No matches", not "No tasks yet".
    expect(screen.getAllByTestId("kanban-card")).toHaveLength(1);
    expect(document.querySelector('[data-testid="kanban-card"][data-title="Grout"]')).not.toBeNull();
    expect(screen.getByTestId("kanban-empty-doing")).toHaveTextContent("No matches");
    expect(screen.getByTestId("kanban-empty-done")).toHaveTextContent("No matches");
  });

  // Re-rooting is the root button's alone — the card carries no path
  // chips. Completion has no click affordance on the board either:
  // drag-to-Done IS completion (resolveKanbanDrop's pure routing is
  // unit-covered in views.test; the sweep refusal path is adapter-covered
  // in task-actions.test).

  it("the column + creates a task in that column's status under the root", async () => {
    const user = userEvent.setup();
    const { onAdd } = renderBoard({ rootId: "reno" });
    // The input lives behind the header's "+": absent until clicked.
    expect(screen.queryByLabelText("Add to Doing")).toBeNull();
    await user.click(screen.getByLabelText("Add a task to Doing"));
    const input = screen.getByLabelText("Add to Doing");
    await user.type(input, "Plumb");
    await user.keyboard("{Enter}");
    expect(onAdd).toHaveBeenCalledWith("Plumb", "doing");
  });

  it("blurring an EMPTY header input swaps back to the +", async () => {
    const user = userEvent.setup();
    renderBoard();
    await user.click(screen.getByLabelText("Add a task to Doing"));

    fireEvent.blur(screen.getByLabelText("Add to Doing"));

    expect(screen.queryByLabelText("Add to Doing")).toBeNull();
    expect(screen.getByLabelText("Add a task to Doing")).toBeInTheDocument();
  });

  it("blurring a NON-EMPTY header input keeps it open — the draft survives", async () => {
    const user = userEvent.setup();
    renderBoard();
    await user.click(screen.getByLabelText("Add a task to Doing"));
    await user.type(screen.getByLabelText("Add to Doing"), "half a title");

    fireEvent.blur(screen.getByLabelText("Add to Doing"));

    expect(screen.getByLabelText("Add to Doing")).toBeInTheDocument();
    expect(screen.queryByLabelText("Add a task to Doing")).toBeNull();
  });
});

describe("hold labels on the board", () => {
  const holdStatuses: Status[] = [
    ...statuses,
    { id: "hold", name: "On hold", type: "open", rank: 4, blocking: true },
  ];

  it("the hold status owns a column; a blocked descendant card wears the Blocked chip", () => {
    renderBoard({
      statuses: holdStatuses,
      records: [
        record({ id: "reno", title: "Reno" }),
        record({ id: "tiles", title: "Tiles", parent_id: "reno" }),
        record({ id: "grout", title: "Grout", parent_id: "tiles", blocked: true }),
        record({ id: "paint", title: "Paint", parent_id: "reno", status_id: "hold", status_name: "On hold", status_display: "On hold", status_type: "open", held: true }),
      ],
    });
    // Every status owns a column — On hold is one of them, and it holds
    // its own leaf card.
    expect(screen.getByTestId("kanban-column-hold")).toBeInTheDocument();
    expect(document.querySelector('[data-testid="kanban-card"][data-title="Paint"]')).not.toBeNull();
    expect(screen.getByTestId("blocked-chip-grout")).toBeInTheDocument();
    // The held card itself is not "blocked" — it IS the hold.
    const held = document.querySelector('[data-testid="kanban-card"][data-title="Paint"]')!;
    expect(held.querySelector('[data-testid="blocked-chip-paint"]')).toBeNull();
  });

  it("an empty lane says so", () => {
    renderBoard();
    expect(screen.getByTestId("kanban-empty-done")).toHaveTextContent("No tasks yet");
  });
});

describe("KanbanView — the ladder default", () => {
  // Two leaves in one column where tree order and ladder order disagree:
  // Alpha is first in the tree; Zulu is p1, so the ladder leads with it.
  const board = [
    record({ id: "a", title: "Alpha", position: "0000000010" }),
    record({ id: "z", title: "Zulu", position: "0000000020", priority: 1 }),
  ];
  const columnCards = () =>
    [...document.querySelectorAll('[data-testid="kanban-column-todo"] [data-testid="kanban-card"]')].map((c) =>
      c.getAttribute("data-title"),
    );

  it("cards default to the ladder — the p1 leads the tree-first card", () => {
    renderBoard({ records: board });
    expect(columnCards()).toEqual(["Zulu", "Alpha"]);
  });

  it("an active sort key re-sorts flat — the ladder is the picker's null", () => {
    renderBoard({ records: board, sort: { key: "title", dir: "asc" } });
    expect(columnCards()).toEqual(["Alpha", "Zulu"]);
  });
});

describe("board-side status editing", () => {
  // The catalog wire a status write rides: the real statusActions runs
  // over the bindings stub, and refreshStatusWorld's three re-sync reads
  // answer from the same stub — each test asserts on the stub's history.
  function statusWriteStubs(extra: Record<string, unknown> = {}) {
    return {
      ListStatuses: { statuses, archived: [] },
      ListTasks: [],
      NextUp: [],
      UpdateStatus: { status: statuses[0] },
      ReorderStatuses: { statuses },
      ...extra,
    };
  }

  it("rename lives in the header — Enter writes the name", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(statusWriteStubs());
    renderBoard();

    await user.click(screen.getByTestId("kanban-status-menu-todo"));
    await user.click(await screen.findByTestId("kanban-rename-todo"));
    const input = screen.getByTestId("kanban-rename-input-todo");
    await user.clear(input);
    await user.type(input, "Queue{Enter}");

    await waitFor(() => expect(CatalogService.UpdateStatus).toHaveBeenCalledWith("todo", { name: "Queue" }));
    expect(screen.queryByTestId("kanban-rename-input-todo")).toBeNull();
  });

  it("Escape cancels a rename — no write", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(statusWriteStubs());
    renderBoard();

    await user.click(screen.getByTestId("kanban-status-menu-todo"));
    await user.click(await screen.findByTestId("kanban-rename-todo"));
    const input = screen.getByTestId("kanban-rename-input-todo");
    await user.clear(input);
    await user.type(input, "Queue");
    await user.keyboard("{Escape}");

    expect(screen.queryByTestId("kanban-rename-input-todo")).toBeNull();
    expect(CatalogService.UpdateStatus).not.toHaveBeenCalled();
  });

  it("the color panel writes a custom color; Default clears back to derived", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(statusWriteStubs());
    renderBoard();

    await user.click(screen.getByTestId("kanban-status-menu-todo"));
    await user.click(await screen.findByTestId("kanban-color-todo"));
    // The panel opens on the color the column paints, so the picker
    // lands on it: value and preview both carry the derived paint while
    // the draft is empty (Default's promise).
    // Mantine's own preview swatch in the field's left section — the
    // overlay span carrying the inline paint:
    const swatchColor = (inputTestId: string) => {
      const swatch = screen.getByTestId(inputTestId).parentElement?.querySelector(".mantine-ColorSwatch-root");
      return [...(swatch?.querySelectorAll("span") ?? [])].find((s) => s.style.backgroundColor);
    };
    expect(screen.getByTestId("kanban-color-input-todo")).toHaveValue("#228be6");
    // jsdom's computed style normalizes colors to rgb(): #228be6 → rgb(34, 139, 230).
    expect(swatchColor("kanban-color-input-todo")).toHaveStyle({ backgroundColor: "rgb(34, 139, 230)" });
    // The field carries the derived paint, so a typed hex replaces it.
    const color = screen.getByTestId("kanban-color-input-todo") as HTMLInputElement;
    await user.type(color, "#12ab34", { initialSelectionStart: 0, initialSelectionEnd: color.value.length });
    await user.click(screen.getByTestId("kanban-color-save-todo"));
    await waitFor(() => expect(CatalogService.UpdateStatus).toHaveBeenCalledWith("todo", { color: "#12ab34" }));

    await user.click(screen.getByTestId("kanban-status-menu-todo"));
    await user.click(await screen.findByTestId("kanban-color-todo"));
    await user.click(screen.getByTestId("kanban-color-default-todo"));
    await waitFor(() => expect(CatalogService.UpdateStatus).toHaveBeenCalledWith("todo", { color: "" }));

    // Reopening after Default: the draft is empty again and the derived
    // paint is back as the current color.
    await user.click(screen.getByTestId("kanban-status-menu-todo"));
    await user.click(await screen.findByTestId("kanban-color-todo"));
    expect(screen.getByTestId("kanban-color-input-todo")).toHaveValue("#228be6");
    expect(swatchColor("kanban-color-input-todo")).toHaveStyle({ backgroundColor: "rgb(34, 139, 230)" });
  });

  it("More settings hands off to the settings surface", async () => {
    const user = userEvent.setup();
    const noop = vi.fn();
    render(
      <MemoryRouter initialEntries={["/kanban"]}>
        <MantineProvider env="test">
          <Routes>
            <Route path="/settings" element={<div data-testid="page-settings" />} />
            <Route
              path="*"
              element={
                <KanbanView
                  records={records}
                  statuses={statuses}
                  sizes={sizes}
                  goals={goals}
                  rootId={null}
                  query=""
                  actions={{
                    onComplete: noop,
                    onMoveStatus: noop,
                    onReRoot: noop,
                    onAdd: vi.fn().mockResolvedValue(true),
                    onOpenEdit: noop,
                    onSetPriority: noop,
                    onSetSize: noop,
                    onSetDueDate: noop,
                    onSetGoals: noop,
                  }}
                />
              }
            />
          </Routes>
        </MantineProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByTestId("kanban-status-menu-todo"));
    await user.click(await screen.findByTestId("kanban-more-settings-todo"));
    expect(await screen.findByTestId("page-settings")).toBeInTheDocument();
  });

  it("the column grip is pointer-only — presentation role, out of the tab order", () => {
    renderBoard();
    const grip = screen.getByTestId("kanban-col-grip-todo");
    // The keyboard route to a rank write is the settings list (it answers
    // arrows); the board's grip must not become a dead tab stop.
    expect(grip).toHaveAttribute("role", "presentation");
    expect(grip).toHaveAttribute("tabindex", "-1");
  });

  // jsdom has no layout: stub the lanes' rects so dnd-kit's collision
  // detection sees columns to hit (the settings drag's pattern).
  // data-column marks the lane roots only — the header/count testids
  // share the kanban-column- prefix and would shift the indices.
  function stubLaneRects() {
    document.querySelectorAll("[data-column]").forEach((col, i) => {
      (col as HTMLElement).getBoundingClientRect = () =>
        ({
          x: i * 240,
          y: 0,
          top: 0,
          bottom: 400,
          left: i * 240,
          right: i * 240 + 220,
          width: 220,
          height: 400,
          toJSON: () => {},
        }) as DOMRect;
    });
  }

  it("the grip drags a column onto another lane — the same rank write as settings", async () => {
    const { CatalogService } = stubBindings(statusWriteStubs());
    renderBoard();
    stubLaneRects();

    const grip = screen.getByTestId("kanban-col-grip-todo");
    fireEvent.pointerDown(grip, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 40, clientY: 10 });
    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 260, clientY: 10 });
    fireEvent.pointerUp(document, { pointerId: 1, isPrimary: true, clientX: 260, clientY: 10 });

    await waitFor(() =>
      expect(CatalogService.ReorderStatuses).toHaveBeenCalledWith(["doing", "todo", "done"]),
    );
  });

  it("the grip drag shifts siblings live — the gap previews, the drop commits it", async () => {
    const { CatalogService } = stubBindings(statusWriteStubs());
    renderBoard();
    stubLaneRects();
    const renderedOrder = () =>
      [...screen.getByTestId("kanban-board").querySelectorAll("[data-column]")].map((el) =>
        el.getAttribute("data-column"),
      );

    const grip = screen.getByTestId("kanban-col-grip-todo");
    fireEvent.pointerDown(grip, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    // Past the gate over its own lane, then across to the Doing lane: the
    // carried column slides into the hovered slot — the gap is live
    // before the drop. (Scoped to the board: the drag overlay mirrors data-column.)
    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 40, clientY: 10 });
    expect(renderedOrder()).toEqual(["Todo", "Doing", "Done"]);
    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 260, clientY: 10 });
    expect(renderedOrder()).toEqual(["Doing", "Todo", "Done"]);
    expect(screen.getByTestId("kanban-column-drag-overlay")).toBeInTheDocument();
    // The carried column's slot rides the preview as the landing gap.
    expect(within(screen.getByTestId("kanban-board")).getByTestId("kanban-column-gap-todo")).toBeInTheDocument();

    fireEvent.pointerUp(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 260, clientY: 10 });
    // The drop commits exactly the previewed order — one rank write. (No
    // post-drop DOM assertion: the stubbed ListStatuses never re-ranks, so
    // the store — and with it the lanes — can't reflect the write here.)
    await waitFor(() => expect(CatalogService.ReorderStatuses).toHaveBeenCalledWith(["doing", "todo", "done"]));
    expect(screen.queryByTestId("kanban-column-drag-overlay")).toBeNull();
  });

  it("a drop that changed nothing writes nothing", async () => {
    const { CatalogService } = stubBindings(statusWriteStubs());
    renderBoard();
    stubLaneRects();

    const grip = screen.getByTestId("kanban-col-grip-todo");
    fireEvent.pointerDown(grip, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    // Released over its own lane — the preview never moved.
    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 40, clientY: 10 });
    fireEvent.pointerUp(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 40, clientY: 10 });

    await waitFor(() => expect(screen.queryByTestId("kanban-column-drag-overlay")).toBeNull());
    expect(CatalogService.ReorderStatuses).not.toHaveBeenCalled();
  });

  it("the grip drag lifts the column in a drag overlay — cleared on drop", async () => {
    const { CatalogService } = stubBindings(statusWriteStubs());
    renderBoard();
    stubLaneRects();

    const grip = screen.getByTestId("kanban-col-grip-todo");
    fireEvent.pointerDown(grip, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    // Past the 8px gate the drag is live: the drag overlay follows the
    // cursor — the carried column's name in its status color.
    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 40, clientY: 10 });
    const overlay = screen.getByTestId("kanban-column-drag-overlay");
    // True representation: the drag overlay IS the lane's own markup — grip,
    // header, add affordance, menu, and the card itself — at the measured
    // footprint. Scoped queries: the overlay mirrors the lane's testids.
    expect(overlay).toHaveStyle({ width: "220px", height: "400px" });
    // Correction (the wrapper anchors on the grip) + the shared trail offset.
    expect(overlay).toHaveStyle({ transform: "translate(-20px, -32px)" });
    expect(within(overlay).getByTestId("kanban-column-header-todo")).toHaveTextContent("Todo");
    expect(within(overlay).getByTestId("kanban-column-count-todo")).toHaveTextContent("1");
    expect(within(overlay).getByLabelText("Reorder Todo")).toBeInTheDocument();
    expect(within(overlay).getByLabelText("Add a task to Todo")).toBeInTheDocument();
    expect(within(overlay).getByTestId("kanban-status-menu-todo")).toBeInTheDocument();
    expect(within(overlay).getByTestId("kanban-card")).toHaveTextContent("Grout");
    // The carried column has lifted out of the row — its slot is the gap.
    const board = screen.getByTestId("kanban-board");
    expect(within(board).queryByTestId("kanban-column-todo")).toBeNull();
    expect(within(board).getByTestId("kanban-column-gap-todo")).toBeInTheDocument();

    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 260, clientY: 10 });
    fireEvent.pointerUp(document, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 260, clientY: 10 });
    await waitFor(() => expect(CatalogService.ReorderStatuses).toHaveBeenCalled());
    expect(screen.queryByTestId("kanban-column-drag-overlay")).toBeNull();
    // The lane is back in the row — the gap closes with the drag.
    expect(within(screen.getByTestId("kanban-board")).getByTestId("kanban-column-todo")).toBeInTheDocument();
  });

  it("the card drag lifts the real card in a drag overlay — cleared on drop", async () => {
    renderBoard();
    stubLaneRects();

    // The card is its own active node: no correction, the measured rect (the
    // seam rides data-kanban-card on CardFace).
    const card = document.querySelector('[data-testid="kanban-card"][data-title="Grout"]') as HTMLElement;
    card.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, bottom: 80, left: 0, right: 200, width: 200, height: 80, toJSON: () => {} }) as DOMRect;

    fireEvent.pointerDown(card, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, buttons: 1, clientX: 24, clientY: 24 });

    const overlay = screen.getByTestId("kanban-card-drag-overlay");
    expect(overlay).toHaveStyle({ width: "200px", height: "80px" });
    // True representation: the drag overlay IS the card — its testids
    // mirrored inside the wrapper (scoped queries, the column precedent).
    expect(within(overlay).getByTestId("kanban-card")).toBeInTheDocument();
    expect(within(overlay).getByTestId("kanban-card-title")).toHaveTextContent("Grout");

    fireEvent.pointerUp(document, { pointerId: 1, isPrimary: true, clientX: 24, clientY: 24 });
    await waitFor(() => expect(screen.queryByTestId("kanban-card-drag-overlay")).toBeNull());
  });
});
