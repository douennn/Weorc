import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { BOARD_STATUSES, TASK, datasetStubs } from "@/test/dataset";
import { useTaskActions } from "@/lib/taskActions";
import { useAppStore } from "@/lib/store";
import { routes } from "@/routes";
import type { MutationResponse, TaskRecord } from "@/lib/types";
import type { RouteObject } from "react-router";

// The task-actions adapter over the real api client:
// the probe's gestures call the write functions directly, and only the
// bindings module is
// stubbed — the stateful backend below mutates its record map so the
// post-write reconcile converges to service truth, exactly like production.

const { showErrorToastMock } = vi.hoisted(() => ({ showErrorToastMock: vi.fn() }));
vi.mock("@/lib/notify", () => ({ showErrorToast: showErrorToastMock }));


function taskStub(id: string, title: string, over: Partial<TaskRecord> = {}): TaskRecord {
  return { ...TASK, id, title, ...over };
}

interface Wire {
  method: string;
  args: unknown[];
}

const keyOf = (w: Wire) => `${w.method}:${String(w.args[0])}`;
const bodyOf = (w: Wire) => w.args[1] as Record<string, unknown>;

// Stateful backend: writes mutate the map, reads serve it. `refuseFirst`
// answers the first write with a refusal — the open_children conflict's
// lifecycle (refuse once, then the sweep lands).
function stubBackend(opts: { refuseFirst?: { code: string; message: string; field?: string }; goals?: { id: string; name: string; color: string }[]; statuses?: typeof BOARD_STATUSES } = {}) {
  const records = new Map<string, TaskRecord>([
    ["p", taskStub("p", "Kitchen reno")],
    // "a" before "c": siblings resolve in array order, so "a" is "c"'s
    // previous sibling and the indent gesture has a target.
    ["a", taskStub("a", "Order cabinet hardware", { parent_id: "p", position: "0000000005" })],
    ["c", taskStub("c", "Pick tile samples", { parent_id: "p" })],
  ]);
  let refused = 0;
  const wire: Wire[] = [];
  const mutation = (task: TaskRecord): MutationResponse => ({
    task,
    ancestors: task.parent_id && records.has(task.parent_id) ? [records.get(task.parent_id)!] : [],
    swept: [],
  });

  // Every write lands through here: the refusal lifecycle first, then the
  // merge into the record map (the reconcile's source of truth).
  const write = (method: string, id: string, body: Record<string, unknown>) => {
    wire.push({ method, args: [id, body] });
    if (opts.refuseFirst && refused < 1) {
      refused++;
      return { refusal: opts.refuseFirst };
    }
    const task = records.get(id);
    if (!task) return { refusal: { code: "not_found", message: "no such task" } };
    const updated: TaskRecord = { ...task, ...body };
    records.set(id, updated);
    return { task: mutation(updated) };
  };

  stubBindings({
    ListTasks: () => [...records.values()],
    NextUp: () => [],
    ListLogEntriesInRange: () => [],
    ListGoals: () => opts.goals ?? [],
    ListStatuses: () => ({ statuses: opts.statuses ?? BOARD_STATUSES, archived: [] }),
    ListSizes: () => datasetStubs.ListSizes,
    CreateTask: (req: Record<string, unknown>) => {
      const id = `n-${records.size}`;
      const created = taskStub(id, String(req.title ?? ""), {
        parent_id: typeof req.parent_id === "string" ? req.parent_id : undefined,
      });
      records.set(id, created);
      wire.push({ method: "CreateTask", args: [req] });
      return { task: mutation(created) };
    },
    PatchTask: (id: string, req: Record<string, unknown>) => write("PatchTask", id, req),
    CompleteTask: (id: string, req: Record<string, unknown>) => write("CompleteTask", id, req),
    MoveTask: (id: string, req: Record<string, unknown>) => write("MoveTask", id, req),
  });
  return { wire };
}

// The probe: a route patched under `shell` that exposes the adapter's
// intents as buttons and renders the modal-target state + the store's view
// of the records (the surgical apply's observable).
function Probe() {
  const actions = useTaskActions();
  const records = useAppStore((s) => s.tasks) ?? [];
  const [saveResult, setSaveResult] = useState("none");
  const byId = (id: string) => records.find((r) => r.id === id)!;
  const save = (values: Parameters<typeof actions.saveEdit>[1]) =>
    void actions.saveEdit(byId("p"), values).then(
      (ok) => setSaveResult(String(ok)),
      (err: unknown) => setSaveResult(`threw:${err instanceof Error ? err.message : String(err)}`),
    );
  return (
    <div data-testid="probe">
      <button onClick={() => actions.complete(byId("c"))}>complete</button>
      <button onClick={() => actions.complete(byId("c"), "s-accepted")}>complete-picked</button>
      <button onClick={() => actions.confirmSweep()}>confirm-sweep</button>
      <button onClick={() => actions.cancelSweep()}>cancel-sweep</button>
      <button onClick={() => actions.indentToggle(byId("c"), true)}>indent-child</button>
      <button onClick={() => actions.indentToggle(byId("a"), true)}>indent-first</button>
      <button onClick={() => actions.treeDrop("c", "p")}>drop-valid</button>
      <button onClick={() => actions.treeDrop("c", "c")}>drop-self</button>
      <button onClick={() => actions.setPriority(byId("p"), null)}>clear-priority</button>
      <button
        onClick={() =>
          save({
            title: "Kitchen reno",
            description: "v2",
            status_id: "s-todo", // p's own status — unchanged, must not ride
            priority: "3",
            due_date: "2026-11-01",
            goals: ["g1"],
            size_id: null,
          })
        }
      >
        save-edit
      </button>
      <button
        onClick={() =>
          save({
            title: "Kitchen reno",
            description: "",
            status_id: "s-doing", // non-done change — rides the one PATCH
            priority: null,
            due_date: "",
            goals: [],
            size_id: null,
          })
        }
      >
        save-status
      </button>
      <button
        onClick={() =>
          save({
            title: "Kitchen reno",
            description: "",
            status_id: "s-done", // done change — complete-first, then PATCH
            priority: null,
            due_date: "",
            goals: [],
            size_id: null,
          })
        }
      >
        save-done
      </button>
      <button onClick={() => void actions.add("Fresh child", "p")}>add-child</button>
      <span data-testid="sweep-target">{actions.sweepTarget?.task.id ?? "none"}</span>
      <span data-testid="save-result">{saveResult}</span>
      <span data-testid="record-titles">{records.map((r) => r.title).join("|")}</span>
    </div>
  );
}

function renderProbe() {
  const withProbe = routes.map((route) =>
    route.id === "root"
      ? {
          ...route,
          children: [
            ...(route.children ?? []).map((child) =>
              child.id === "shell"
                ? { ...child, children: [...(child.children ?? []), { id: "probe", path: "probe", Component: Probe }] }
                : child,
            ),
          ],
        }
      : route,
  ) as RouteObject[];
  return renderWithRouter(withProbe, ["/probe"]);
}

const click = async (label: string) => {
  await userEvent.click(await screen.findByRole("button", { name: label }));
};

describe("useTaskActions — gestures through the write path", () => {
  it("a done pick on a task that already reads display-done still completes, with the picked status", async () => {
    const backend = stubBackend();
    renderProbe();
    await screen.findByTestId("probe");

    // The finished-parent case: "c" already reads display-done. The old guard
    // returned here without touching the wire — the pick vanished.
    await waitFor(() =>
      expect((useAppStore.getState().tasks ?? []).some((r) => r.id === "c")).toBe(true),
    );
    const tasks = useAppStore.getState().tasks ?? [];
    useAppStore.setState({
      tasks: tasks.map((r) =>
        r.id === "c" ? { ...r, is_display_done: true, status_type: "done", status_id: "s-done" } : r,
      ),
    });
    await waitFor(() =>
      expect(useAppStore.getState().tasks?.find((r) => r.id === "c")?.is_display_done).toBe(true),
    );

    await click("complete-picked");

    await waitFor(() => expect(backend.wire.some((w) => keyOf(w) === "CompleteTask:c")).toBe(true));
    const wire = backend.wire.find((w) => keyOf(w) === "CompleteTask:c")!;
    // The completion lands on the column the user aimed at (the server
    // defaults when a caller sends no status).
    expect(bodyOf(wire)).toMatchObject({ sweep: false, status_id: "s-accepted" });
  });

  it("an open_children conflict opens the sweep prompt; confirming sweeps", async () => {
    const backend = stubBackend({ refuseFirst: { code: "open_children", message: "subtree still has open work" } });

    renderProbe();
    await screen.findByTestId("probe");

    await click("complete");
    // The conflict routes to the prompt, not a toast.
    await waitFor(() => expect(screen.getByTestId("sweep-target")).toHaveTextContent("c"));
    expect(showErrorToastMock).not.toHaveBeenCalled();

    // Confirming clears the prompt and sends sweep: true — the second write,
    // past the one refusal.
    await click("confirm-sweep");
    await waitFor(() => expect(screen.getByTestId("sweep-target")).toHaveTextContent("none"));
    await waitFor(() =>
      expect(
        backend.wire.some((w) => w.method === "CompleteTask" && bodyOf(w).sweep === true),
      ).toBe(true),
    );
  });

  it("cancelling the sweep prompt dismisses it and sends nothing", async () => {
    const backend = stubBackend({ refuseFirst: { code: "open_children", message: "subtree still has open work" } });

    renderProbe();
    await screen.findByTestId("probe");

    await click("complete");
    await waitFor(() => expect(screen.getByTestId("sweep-target")).toHaveTextContent("c"));

    // Cancel: the prompt closes; the subtree is untouched — no second write.
    await userEvent.click(await screen.findByRole("button", { name: "cancel-sweep" }));
    await waitFor(() => expect(screen.getByTestId("sweep-target")).toHaveTextContent("none"));
    await new Promise((r) => setTimeout(r, 50));
    expect(backend.wire.filter((w) => w.method === "CompleteTask")).toHaveLength(1);
  });

  it("indent resolves through the pure core — first sibling resolves to nothing", async () => {
    const backend = stubBackend();

    renderProbe();
    await screen.findByTestId("probe");

    // "a" is the first child: resolveIndent finds no previous sibling → no
    // request leaves the client.
    await click("indent-first");
    await waitFor(() => expect(backend.wire.filter((w) => w.method === "MoveTask")).toHaveLength(0));

    // "c" has "a" before it: the same gesture moves under "a" — the
    // resolver's answer, not the click's.
    await click("indent-child");
    await waitFor(() =>
      expect(
        backend.wire.some(
          (w) => keyOf(w) === "MoveTask:c" && bodyOf(w).parent_id === "a",
        ),
      ).toBe(true),
    );
  });

  it("the cycle guard drops a self-drop on the floor; a valid drop moves", async () => {
    const backend = stubBackend();

    renderProbe();
    await screen.findByTestId("probe");

    await click("drop-self");
    await waitFor(() => expect(backend.wire.filter((w) => w.method === "MoveTask")).toHaveLength(0));

    await click("drop-valid");
    await waitFor(() =>
      expect(
        backend.wire.some(
          (w) => keyOf(w) === "MoveTask:c" && bodyOf(w).parent_id === "p",
        ),
      ).toBe(true),
    );
  });

  it("priority clear rides its own wire signal", async () => {
    const backend = stubBackend();

    renderProbe();
    await screen.findByTestId("probe");

    await click("clear-priority");

    await waitFor(() =>
      expect(
        backend.wire.some((w) => w.method === "PatchTask" && bodyOf(w).clear_priority === true),
      ).toBe(true),
    );
  });

  it("saveEdit translates the form contract — goal ids to names, size null to \"\", empty priority to clear, unchanged status never rides", async () => {
    const backend = stubBackend({ goals: [{ id: "g1", name: "Reno", color: "" }] });

    renderProbe();
    await screen.findByTestId("probe");

    await click("save-edit");

    await waitFor(() => expect(backend.wire.some((w) => keyOf(w) === "PatchTask:p")).toBe(true));
    const patch = backend.wire.find((w) => keyOf(w) === "PatchTask:p")!;
    expect(bodyOf(patch)).toMatchObject({
      title: "Kitchen reno",
      description: "v2",
      priority: 3,
      due_date: "2026-11-01",
      size_id: "", // null clears — the wire signal, not an omission
      goals: ["Reno"], // ids translated to the wire's name-language
    });
    // The re-stamp trap: an unchanged status_id would move completed_at
    // on every save — it is stripped, never sent.
    expect(bodyOf(patch)).not.toHaveProperty("status_id");
    await waitFor(() => expect(screen.getByTestId("save-result")).toHaveTextContent("true"));
  });

  it("saveEdit propagates a refusal naming a field — no toast; the caller's form routes it", async () => {
    stubBackend({
      refuseFirst: { code: "validation", message: "priority must be 1..4", field: "priority" },
    });

    renderProbe();
    await screen.findByTestId("probe");

    await click("save-edit");

    await waitFor(() =>
      expect(screen.getByTestId("save-result")).toHaveTextContent("threw:priority must be 1..4"),
    );
    // Propagation means NOT toasted here — the deep-edit form decides.
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("a non-done status change rides the single PATCH alongside the fields", async () => {
    const backend = stubBackend();

    renderProbe();
    await screen.findByTestId("probe");

    await click("save-status");

    await waitFor(() => expect(screen.getByTestId("save-result")).toHaveTextContent("true"));
    const writes = backend.wire.filter((w) => w.method !== "CreateTask");
    expect(writes).toHaveLength(1); // one PATCH, no completion round
    expect(keyOf(writes[0]!)).toBe("PatchTask:p");
    expect(bodyOf(writes[0]!).status_id).toBe("s-doing");
  });

  it("a done status save completes first — the field PATCH follows only the landed completion", async () => {
    const backend = stubBackend();

    renderProbe();
    await screen.findByTestId("probe");

    await click("save-done");

    await waitFor(() => expect(screen.getByTestId("save-result")).toHaveTextContent("true"));
    expect(backend.wire.map((w) => keyOf(w))).toEqual(["CompleteTask:p", "PatchTask:p"]);
    expect(bodyOf(backend.wire[0]!).sweep).toBe(false);
    // The completion applied the status itself — the field PATCH carries no
    // status_id (a re-send would re-stamp completed_at).
    expect(bodyOf(backend.wire[1]!)).not.toHaveProperty("status_id");
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("open_children parks the save behind the sweep prompt; confirming sweeps, then the fields patch", async () => {
    const backend = stubBackend({ refuseFirst: { code: "open_children", message: "subtree still has open work" } });

    renderProbe();
    await screen.findByTestId("probe");

    await click("save-done");

    // The conflict opens the prompt and the save WAITS — no toast, no PATCH.
    await waitFor(() => expect(screen.getByTestId("sweep-target")).toHaveTextContent("p"));
    expect(screen.getByTestId("save-result")).toHaveTextContent("none");
    expect(showErrorToastMock).not.toHaveBeenCalled();
    expect(backend.wire.filter((w) => w.method !== "CreateTask")).toHaveLength(1);

    await click("confirm-sweep");

    await waitFor(() => expect(screen.getByTestId("save-result")).toHaveTextContent("true"));
    await waitFor(() => expect(screen.getByTestId("sweep-target")).toHaveTextContent("none"));
    const writes = backend.wire.filter((w) => w.method !== "CreateTask");
    expect(writes.map((w) => keyOf(w))).toEqual([
      "CompleteTask:p",
      "CompleteTask:p",
      "PatchTask:p",
    ]);
    expect(bodyOf(writes[1]!).sweep).toBe(true);
    expect(bodyOf(writes[2]!)).not.toHaveProperty("status_id");
  });

  it("sweep-cancel aborts the whole save — nothing written, no toast, result false", async () => {
    const backend = stubBackend({ refuseFirst: { code: "open_children", message: "subtree still has open work" } });

    renderProbe();
    await screen.findByTestId("probe");

    await click("save-done");
    await waitFor(() => expect(screen.getByTestId("sweep-target")).toHaveTextContent("p"));

    await click("cancel-sweep");

    await waitFor(() => expect(screen.getByTestId("save-result")).toHaveTextContent("false"));
    // The refusal's own write is the only one on the wire — the cancel
    // wrote nothing (the prompt's "leave it as is" means the whole save).
    expect(backend.wire.filter((w) => w.method !== "CreateTask")).toHaveLength(1);
    expect(backend.wire.some((w) => keyOf(w) === "PatchTask:p")).toBe(false);
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("add creates through the capture route — a child under its parent", async () => {
    const backend = stubBackend();

    renderProbe();
    await screen.findByTestId("probe");

    await click("add-child");

    await waitFor(() => expect(screen.getByTestId("record-titles")).toHaveTextContent("Fresh child"));
    const create = backend.wire.find((w) => w.method === "CreateTask")!;
    expect(create.args[0]).toMatchObject({ title: "Fresh child", parent_id: "p" });
  });
});
