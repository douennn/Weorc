import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { ActionsWrapper } from "@/test/actionsWrapper";
import { stubBindings } from "@/test/bindingsStub";
import { boardStubs, BOARD_TASKS, BOARD_STATUSES } from "@/test/dataset";
import { routes } from "@/routes";
import { useTaskActions } from "@/lib/taskActions";
import { useAppStore } from "@/lib/store";
import type { MutationResponse, Status, TaskRecord } from "@/lib/types";

// Board integration over the real route table: the page's root mutation
// lands in the URL, the sweep-conflict refusal opens the prompt through the
// same handler drag-to-Done uses, and a status write is undoable through
// the chrome hotkey. The bindings run a small stateful board backend
// (writes mutate the list the reads serve, so the reconcile converge is
// honest); notify is mocked so reconcile edges stay quiet.
const { showErrorToastMock } = vi.hoisted(() => ({ showErrorToastMock: vi.fn() }));
vi.mock("@/lib/notify", () => ({ showErrorToast: showErrorToastMock }));

const statusByID = new Map(BOARD_STATUSES.map((s) => [s.id, s]));

interface Wire {
  method: string;
  body: Record<string, unknown>;
}

// Stateful board backend: one wire log for assertions, reads serve the
// current list, writes mutate it.
function stubBoardBackend() {
  const tasks: TaskRecord[] = BOARD_TASKS.map((t) => ({ ...t }));
  const wire: Wire[] = [];
  let seq = 0;

  const mutation = (task: TaskRecord): MutationResponse => ({ task, ancestors: [], swept: [] });
  const log = (method: string, body: Record<string, unknown>) => wire.push({ method, body });

  const setStatus = (task: TaskRecord, status: Status): TaskRecord => ({
    ...task,
    status_id: status.id,
    status_name: status.name,
    status_display: status.name,
    status_type: status.type,
    is_own_done: status.type === "done",
    is_display_done: status.type === "done",
  });

  stubBindings({
    ...boardStubs,
    NextUp: () => tasks.filter((t) => !t.is_display_done),
    ListTasks: () => tasks.filter((t) => !t.archived),
    // Create (the per-column "+"): build the record the mutation lands.
    CreateTask: (req: Record<string, unknown>) => {
      log("CreateTask", req);
      const status = statusByID.get(String(req.status_id ?? "")) ?? statusByID.get("s-todo")!;
      const template = tasks[0];
      const task = setStatus(
        { ...template, id: `b-new-${++seq}`, title: String(req.title), parent_id: String(req.parent_id ?? ""), position: "z9" },
        status,
      );
      tasks.push(task);
      return { task: mutation(task) };
    },
    PatchTask: (id: string, req: Record<string, unknown>) => {
      log("PatchTask", req);
      const status = statusByID.get(String(req.status_id));
      const task = tasks.find((t) => t.id === id)!;
      const updated = status ? setStatus(task, status) : task;
      tasks[tasks.indexOf(task)] = updated;
      return { task: mutation(updated) };
    },
  });
  return { wire };
}

function byTitle(title: string): Element | null {
  return document.querySelector(`[data-testid="kanban-card"][data-title="${title}"]`);
}

function columnOf(title: string): string | null {
  const card = byTitle(title);
  const column = card?.closest("[data-column]");
  return column?.getAttribute("data-column") ?? null;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// The write seam both undo tests drive: the adapter's moveStatus — the
// same intent the drag resolves to (the drag itself is browser-verified
// dnd-kit, covered by the e2e board spec).
function moveStatusViaAdapter(taskID: string, statusID: string) {
  const { result } = renderHook(() => useTaskActions(), { wrapper: ActionsWrapper });
  const task = useAppStore.getState().tasks!.find((t) => t.id === taskID)!;
  act(() => result.current.moveStatus(task, statusID));
}

describe("kanban rooting", () => {
  it("the card's root button re-roots the board through ?root=", async () => {
    stubBoardBackend();
    const user = userEvent.setup();

    const { router } = renderWithRouter(routes, ["/kanban"]);
    await screen.findByTestId("page-kanban");
    await waitFor(() => expect(byTitle("Pick tiles")).not.toBeNull());

    // Unrooted: the card's root button roots the board at the card's
    // parent — the top-level "Kitchen reno".
    const rootBtn = document.querySelector(
      '[data-testid="kanban-card"][data-title="Pick tiles"] [data-testid="kanban-root-b-tiles"]',
    );
    expect(rootBtn).not.toBeNull();

    await user.click(rootBtn!);

    // The URL IS the root (back-button-safe), and the rooted world renders
    // its root's leaves — the root itself is never a card.
    await waitFor(() => expect(router.state.location.search).toBe("?root=b-root"));
    await waitFor(() => expect(columnOf("Fit sink")).toBe("Todo"));
    expect(byTitle("Kitchen reno")).toBeNull();
  });

  it('per-column "+" creates under the board root in the column status', async () => {
    const { wire } = stubBoardBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/kanban?root=b-root"]);
    await screen.findByTestId("page-kanban");
    await waitFor(() => expect(byTitle("Pick tiles")).not.toBeNull());

    await user.click(screen.getByLabelText("Add a task to Doing"));
    const input = screen.getByLabelText("Add to Doing");
    await user.type(input, "Grout the splashback{Enter}");

    await waitFor(() =>
      expect(wire).toContainEqual({
        method: "CreateTask",
        body: { title: "Grout the splashback", parent_id: "b-root", status_id: "s-doing" },
      }),
    );
    // The new card lands in its column, under the root.
    await waitFor(() => expect(columnOf("Grout the splashback")).toBe("Doing"));
  });
});

// Completion is drag-only on the board (no checkbox); the drag→complete
// routing is the pure resolveKanbanDrop (views.test), the refusal→sweep
// path is the adapter's (task-actions.test), and the server's completion
// write is backend-tested. Nothing here clicks a completion affordance
// that no longer exists.

describe("kanban toolbar", () => {
  it("search narrows the board from the toolbar", async () => {
    stubBoardBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/kanban"]);
    await screen.findByTestId("page-kanban");
    await waitFor(() => expect(byTitle("Pick tiles")).not.toBeNull());
    expect(byTitle("Fit sink")).not.toBeNull();

    await user.type(screen.getByTestId("tree-search"), "sink");

    // Sink matches; Pick tiles / Order grout are filtered out — the board
    // keeps its columns and admits the narrowing in the empty lanes.
    await waitFor(() => expect(byTitle("Pick tiles")).toBeNull());
    expect(byTitle("Order grout")).toBeNull();
    expect(byTitle("Fit sink")).not.toBeNull();
    expect(screen.getByTestId("kanban-empty-s-doing")).toHaveTextContent("No matches");
  });

  it("the toolbar Undo button restores a status write (same history as Ctrl+Z)", async () => {
    const { wire } = stubBoardBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/kanban"]);
    await screen.findByTestId("page-kanban");
    await waitFor(() => expect(columnOf("Pick tiles")).toBe("Doing"));

    // Same write the drag's moveStatus hits (the gesture itself
    // is pure resolveKanbanDrop + browser-verified dnd-kit).
    moveStatusViaAdapter("b-tiles", "s-todo");
    await waitFor(() => expect(columnOf("Pick tiles")).toBe("Todo"));

    await user.click(screen.getByTestId("page-undo"));
    await waitFor(() => expect(columnOf("Pick tiles")).toBe("Doing"));
    const patchBodies = wire.filter((w) => w.method === "PatchTask").map((w) => w.body);
    // Write, then undo's full-field restore of the prior status.
    expect(patchBodies[0]).toMatchObject({ status_id: "s-todo" });
    expect(patchBodies[1]).toMatchObject({ status_id: "s-doing" });
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });
});

describe("kanban undo", () => {
  it("a status write through the action seam lands on the board and Ctrl+Z restores it", async () => {
    const { wire } = stubBoardBackend();

    renderWithRouter(routes, ["/kanban"]);
    await screen.findByTestId("page-kanban");
    await waitFor(() => expect(columnOf("Pick tiles")).toBe("Doing"));

    // The same write the drag's moveStatus hits (the gesture itself
    // is pure resolveKanbanDrop + browser-verified dnd-kit).
    moveStatusViaAdapter("b-tiles", "s-todo");
    await waitFor(() => expect(columnOf("Pick tiles")).toBe("Todo"));

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });

    await waitFor(() => expect(columnOf("Pick tiles")).toBe("Doing"));
    const patchBodies = wire.filter((w) => w.method === "PatchTask").map((w) => w.body);
    // Write, then undo's full-field restore of the prior status.
    expect(patchBodies[0]).toMatchObject({ status_id: "s-todo" });
    expect(patchBodies[1]).toMatchObject({ status_id: "s-doing" });
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });
});
