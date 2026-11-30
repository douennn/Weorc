import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { renderWithRouter } from "@/test/render";
import { ActionsWrapper } from "@/test/actionsWrapper";
import { stubBindings } from "@/test/bindingsStub";
import { emptyHomeStubs, homeStubs, HOME_TASKS } from "@/test/dataset";
import { routes } from "@/routes";
import { useTaskActions } from "@/lib/taskActions";
import { useAppStore } from "@/lib/store";
import type { MutationResponse, TaskRecord, WorkLogEntry } from "@/lib/types";

// Home integration over the real route table: the ladder renders as the
// Go services ordered it, a completion leaves the ladder only when the
// background reconcile lands (the nextUp slice's staleness check), and a
// completion is undoable through the chrome hotkey. Home carries no
// complete affordance — completions drive the task-actions adapter (the
// seam the tree and board use). The bindings run a small stateful backend
// (writes mutate the lists the reads serve); notify is mocked so reconcile
// edges stay quiet.
const { showErrorToastMock } = vi.hoisted(() => ({ showErrorToastMock: vi.fn() }));
vi.mock("@/lib/notify", () => ({ showErrorToast: showErrorToastMock }));

// FullCalendar mocked at the seam (the Home page mounts the schedule):
// props captured for direct invocation — these tests pin OUR wiring.
vi.mock("@fullcalendar/react", () => ({
  default: (props: Record<string, unknown>) => {
    (window as unknown as Record<string, unknown>).__fcProps = props;
    return <div data-testid="fc-standin" />;
  },
}));
vi.mock("@fullcalendar/react/interaction", () => ({
  default: {},
  Draggable: class {
    constructor() {
      /* seam */
    }
    destroy() {
      /* seam */
    }
  },
}));


interface Wire {
  method: string;
  id: string;
  body: Record<string, unknown>;
}

// Stateful home backend: one wire log for assertions; the ladder and task
// lists derive from the same in-memory set the writes mutate.
function stubHomeBackend() {
  const tasks: TaskRecord[] = HOME_TASKS.map((t) => ({ ...t }));
  const wire: Wire[] = [];
  // The interval table the schedule reads and writes (planned = logged).
  const intervalLog: WorkLogEntry[] = [];

  const log = (method: string, id: string, body: Record<string, unknown>) =>
    wire.push({ method, id, body });

  const ladderIds = new Set(["h-overdue", "h-dentist", "h-parent"]);
  const ladder = () => tasks.filter((t) => ladderIds.has(t.id) && !t.is_display_done);
  const at = (id: string) => tasks.findIndex((t) => t.id === id);
  const mutation = (task: TaskRecord, swept: TaskRecord[] = []): MutationResponse => ({
    task,
    ancestors: [],
    swept,
  });
  const markDone = (task: TaskRecord): TaskRecord => ({
    ...task,
    status_id: "s-done",
    status_name: "Done",
    status_display: "Done",
    status_type: "done",
    is_own_done: true,
    is_display_done: true,
  });
  const markTodo = (task: TaskRecord, statusID: string): TaskRecord => {
    const done = statusID === "s-done";
    return {
      ...task,
      status_id: statusID,
      status_name: done ? "Done" : "Todo",
      status_display: done ? "Done" : "Todo",
      status_type: done ? "done" : "open",
      is_own_done: done,
      is_display_done: done,
    };
  };

  // Completion: sweep:false refuses while open children exist (the
  // prompt's trigger); sweep:true completes them as `swept`.
  const complete = (id: string, sweep: boolean) => {
    const task = tasks[at(id)]!;
    const children = tasks.filter((t) => t.parent_id === task.id && !t.is_display_done);
    if (children.length > 0 && !sweep) {
      return {
        refusal: { code: "open_children", message: "completion would orphan open children" },
      };
    }
    const updated = markDone(task);
    const swept = sweep ? children.map(markDone) : [];
    tasks[at(id)] = updated;
    for (const done of swept) tasks[at(done.id)] = done;
    return { task: mutation(updated, swept) };
  };

  // PATCH: the archive flag lands alone; otherwise undo's full-field
  // write-back (recordToUpdateRequest's table) restores the row.
  const patch = (id: string, fields: Record<string, unknown>) => {
    const task = tasks[at(id)]!;
    const updated =
      fields.archived === true
        ? { ...task, archived: true }
        : markTodo(
            {
              ...task,
              title: String(fields.title ?? task.title),
              priority:
                fields.clear_priority === true
                  ? undefined
                  : typeof fields.priority === "number"
                    ? fields.priority
                    : task.priority,
              due_date: fields.due_date === "" ? undefined : ((fields.due_date as string | undefined) ?? task.due_date),
            },
            String(fields.status_id ?? task.status_id),
          );
    tasks[at(id)] = updated;
    return { task: mutation(updated) };
  };

  stubBindings({
    ...homeStubs,
    NextUp: () => ladder(),
    // Copy on read: the bindings' real answers are fresh decoded arrays —
    // handing out the live one would let a later push mutate the store's
    // slice in place (the undo snapshot would alias it).
    ListLogEntriesInRange: () => [...intervalLog],
    ListTasks: () => tasks.filter((t) => !t.archived),
    // The schedule's writes: one deterministic interval id so the undo
    // delta's static stub key can address it.
    CreateLogEntry: (taskId: string, start: string, end: string) => {
      log("CreateLogEntry", taskId, { start, end });
      const created: WorkLogEntry = {
        id: "iv-1",
        task_id: taskId,
        start_at: start,
        end_at: end,
        created_at: start,
        updated_at: start,
      };
      intervalLog.push(created);
      return { entry: created };
    },
    DeleteLogEntry: (_taskId: string, entryId: string) => {
      log("DeleteLogEntry", entryId, {});
      for (let i = 0; i < intervalLog.length; i++) {
        if (intervalLog[i]!.id === entryId) intervalLog.splice(i, 1);
      }
      return { deleted: true };
    },
    CompleteTask: (id: string, req: { sweep: boolean }) => {
      log("CompleteTask", id, req);
      return complete(id, req.sweep);
    },
    PatchTask: (id: string, req: Record<string, unknown>) => {
      log("PatchTask", id, req);
      return patch(id, req);
    },
  });
  return { wire };
}

beforeEach(() => {
  vi.clearAllMocks();
});

function rowTitle(index: number): string | null {
  return screen.getAllByTestId("next-up-row")[index]?.getAttribute("data-title") ?? null;
}

// The completion seam — Home carries no complete affordance, so the
// ladder-leaving and undo pins drive the adapter, the same gesture surface
// the tree's status cell and the board's drag use.
function completeViaAdapter(id: string) {
  const { result } = renderHook(() => useTaskActions(), { wrapper: ActionsWrapper });
  const task = useAppStore.getState().tasks!.find((t) => t.id === id)!;
  act(() => result.current.complete(task));
}

describe("home sections", () => {
  it("renders Next-up from the stubs, ladder order as given", async () => {
    stubHomeBackend();
    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("page-home");

    await waitFor(() => expect(screen.getAllByTestId("next-up-row")).toHaveLength(3));
    // Server order preserved client-side: overdue → priority → points.
    expect([0, 1, 2].map(rowTitle)).toEqual(["Pay the invoice", "Call the dentist", "Renovate kitchen"]);
    // The parent's points bucket to the letter, never a number.
    expect(screen.getByText("≈L")).toBeInTheDocument();

    // Section order: Next-up → the schedule below it.
    const nextUp = screen.getByTestId("next-up-heading");
    const schedule = screen.getByTestId("schedule-section");
    expect(nextUp.compareDocumentPosition(schedule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("an empty account greets with the first-run welcome — no hint card", async () => {
    // Static empty-account stubs — no writes, no stateful backend needed.
    stubBindings({ ...emptyHomeStubs });
    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("page-home");

    // The first-use hint card was removed (human, 2026-11-28): the empty
    // account gets the shared welcome instead of a tutorial wall — and
    // never the old hint.
    expect(screen.queryByTestId("first-use-hint")).toBeNull();
    expect(await screen.findByTestId("first-run")).toBeInTheDocument();
  });
});

describe("home gestures", () => {
  it("a completion writes sweep:false and the row leaves once reconcile lands", async () => {
    const { wire } = stubHomeBackend();
    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("page-home");
    await waitFor(() => expect(screen.getAllByTestId("next-up-row")).toHaveLength(3));

    completeViaAdapter("h-overdue");

    // The write logs, then the background reconcile refreshes the nextUp
    // slice the ladder reads — the row leaving IS that staleness check.
    await waitFor(() =>
      expect(wire).toContainEqual({ method: "CompleteTask", id: "h-overdue", body: { sweep: false, status_id: "" } }),
    );
    await waitFor(() => expect(screen.getAllByTestId("next-up-row")).toHaveLength(2));
    expect(document.querySelector('[data-testid="next-up-row"][data-title="Pay the invoice"]')).toBeNull();
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("a completion is undoable through the chrome hotkey", async () => {
    const { wire } = stubHomeBackend();
    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("page-home");
    await waitFor(() => expect(screen.getAllByTestId("next-up-row")).toHaveLength(3));

    completeViaAdapter("h-dentist");
    await waitFor(() => expect(screen.getAllByTestId("next-up-row")).toHaveLength(2));

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });

    // Undo's eager write-back restores the pre-completion fields, then the
    // reconcile converges — the row returns to the ladder.
    await waitFor(() => expect(screen.getAllByTestId("next-up-row")).toHaveLength(3));
    expect(document.querySelector('[data-testid="next-up-row"][data-title="Call the dentist"]')).not.toBeNull();
    expect(
      wire.filter((w) => w.method === "PatchTask").map((w) => w.id),
    ).toContain("h-dentist");
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });
});

describe("home schedule", () => {
  it("a drop schedules the task — receive → wire → the row wears the logged-today badge → Ctrl+Z removes it", async () => {
    const { wire } = stubHomeBackend();

    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("page-home");
    await waitFor(() => expect(screen.getAllByTestId("next-up-row")).toHaveLength(3));
    expect(
      document.querySelector('[data-testid="next-up-row"][data-title="Call the dentist"] [data-testid="next-up-logged-today"]'),
    ).toBeNull();

    // The schedule's captured props — invoke the receive exactly as
    // FullCalendar would (the event carries the task id from eventData).
    // The block sits fully inside the viewer's local day (midnight →
    // 02:00): the badge reads that day, so the times are built on the
    // same calendar and its share is a deterministic 2h at any run hour.
    const props = (window as unknown as Record<string, Record<string, unknown>>).__fcProps!;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setHours(2, 0, 0, 0);
    const setProp = vi.fn();
    const revert = vi.fn();
    const receive = props.eventReceive as (i: unknown) => void;
    await act(async () => {
      receive({ event: { id: "h-dentist", start, end, setProp }, revert });
    });

    await waitFor(() =>
      expect(wire).toContainEqual({
        method: "CreateLogEntry",
        id: "h-dentist",
        body: { start: start.toISOString(), end: end.toISOString() },
      }),
    );
    expect(setProp).toHaveBeenCalledWith("id", "iv-1");
    expect(revert).not.toHaveBeenCalled();
    // The store landing put the badge on the ladder row — the schedule's
    // whole read path (slice → badge) in one gesture.
    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="next-up-row"][data-title="Call the dentist"] [data-testid="next-up-logged-today"]'),
      ).not.toBeNull(),
    );
    expect(showErrorToastMock).not.toHaveBeenCalled();

    // The block write is undoable through the chrome hotkey: the eager
    // delta deletes it on the wire, the badge leaves with the reconcile.
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });

    await waitFor(() =>
      expect(wire).toContainEqual({ method: "DeleteLogEntry", id: "iv-1", body: {} }),
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="next-up-row"][data-title="Call the dentist"] [data-testid="next-up-logged-today"]'),
      ).toBeNull(),
    );
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });
});
