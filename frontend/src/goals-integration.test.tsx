import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { GOALS, goalsPageStubs } from "@/test/dataset";
import { routes } from "@/routes";
import { useAppStore } from "@/lib/store";
import type { Goal, TaskRecord } from "@/lib/types";

// Goals integration over the real route table: goal writes run the real
// api client against a stateful backend — writes mutate the catalog the
// reads serve, so a card that changes proves the goal-world refresh
// actually refetched. Delete's undo rides the captured toast callback.
// notify is mocked at both seams (the module imports both).
const { showErrorToastMock, showUndoToastMock } = vi.hoisted(() => ({
  showErrorToastMock: vi.fn(),
  showUndoToastMock: vi.fn(),
}));
vi.mock("@/lib/notify", () => ({
  showErrorToast: showErrorToastMock,
  showUndoToast: showUndoToastMock,
}));

interface Wire {
  method: string;
  args: unknown[];
}

// The dataset reads — everything else on the wire is a write.
const READS = new Set([
  "ListTasks",
  "NextUp",
  "ListGoals",
  "ListStatuses",
  "ListSizes",
  "ListLogEntriesInRange",
]);
const writesOf = (wire: Wire[]) => wire.filter((w) => !READS.has(w.method));

// Stateful goal backend: one wire log for assertions, reads serve the
// current catalog, writes mutate it; a deleted goal is stashed so the
// unarchive path can restore it (the server's snapshot replay).
function stubGoalBackend() {
  const catalog: Goal[] = GOALS.map((g) => ({ ...g }));
  const archived = new Map<string, Goal>();
  const wire: Wire[] = [];
  let seq = 0;
  const tasks: TaskRecord[] = goalsPageStubs.ListTasks.map((t) => ({ ...t }));
  const byId = (id: string) => tasks.find((t) => t.id === id);
  const log = (method: string, ...args: unknown[]) => wire.push({ method, args });

  stubBindings({
    ...goalsPageStubs,
    // Stateful tasks: the deep-edit done-save (complete → PATCH) mutates
    // the list the reads serve, so the post-write reconcile converges to
    // server truth instead of reverting the write.
    ListTasks: () => {
      log("ListTasks");
      return tasks.filter((t) => !t.archived);
    },
    ListGoals: () => {
      log("ListGoals");
      return [...catalog];
    },
    // The done-save's completion: honest open-children semantics over the
    // fixture (gp-sow's open child gp-compost refuses sweep=false), then
    // the sweep stamps the subtree done and the PATCH lands the fields.
    CompleteTask: (id: string, req: { sweep: boolean }) => {
      log("CompleteTask", id, req);
      const root = byId(id);
      if (!root) return { refusal: { code: "not_found", message: "no such task" } };
      const descendants = tasks.filter((t) => t.parent_id === id);
      const open = descendants.filter((t) => t.status_type !== "done");
      if (open.length > 0 && !req.sweep) {
        return { refusal: { code: "open_children", message: "subtree still has open work" } };
      }
      const stamp = (t: TaskRecord): TaskRecord => ({
        ...t,
        status_id: "s-done",
        status_name: "Done",
        status_display: "Done",
        status_type: "done",
        is_own_done: true,
        is_display_done: true,
        completed_at: "2026-11-13T10:00:00.000Z",
      });
      const swept = req.sweep ? descendants.map(stamp) : [];
      for (const s of swept) tasks[tasks.findIndex((t) => t.id === s.id)] = s;
      const done = stamp(root);
      tasks[tasks.findIndex((t) => t.id === id)] = done;
      return { task: { task: done, ancestors: [], swept } };
    },
    PatchTask: (id: string, req: Partial<TaskRecord>) => {
      log("PatchTask", id, req);
      const idx = tasks.findIndex((t) => t.id === id);
      const updated: TaskRecord = { ...tasks[idx], ...req };
      tasks[idx] = updated;
      return { task: { task: updated, ancestors: [], swept: [] } };
    },
    CreateGoal: (req: { name: string; color: string }) => {
      log("CreateGoal", req);
      const goal: Goal = { id: `g-new-${++seq}`, name: String(req.name), color: String(req.color ?? "") };
      catalog.push(goal);
      return { goal };
    },
    UpdateGoal: (id: string, req: Partial<Goal>) => {
      log("UpdateGoal", id, req);
      // Replace, never mutate: the store holds these objects (copy-on-read
      // shares the elements) — an in-place edit would rewrite store state
      // with no setState.
      const index = catalog.findIndex((g) => g.id === id);
      catalog[index] = { ...catalog[index]!, ...req };
      return { goal: { ...catalog[index]! } };
    },
    DeleteGoal: (id: string) => {
      log("DeleteGoal", id);
      const index = catalog.findIndex((g) => g.id === id);
      if (index < 0) return { refusal: { code: "not_found", message: "no such goal" } };
      archived.set(id, catalog[index]);
      catalog.splice(index, 1);
      return { deleted: true };
    },
    UnarchiveGoal: (id: string) => {
      log("UnarchiveGoal", id);
      const goal = archived.get(id);
      if (!goal) return { refusal: { code: "not_found", message: "no such goal" } };
      archived.delete(id);
      catalog.push(goal);
      return { goal: { ...goal } };
    },
  });
  return { wire, tasks };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("goals integration", () => {
  it("create lands through the modal, refreshes the goal world, records nothing", async () => {
    const { wire } = stubGoalBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/goals"]);
    await screen.findByTestId("page-goals");
    expect(screen.getAllByTestId("goal-card")).toHaveLength(2);

    await user.click(screen.getByTestId("new-goal-button"));
    await user.type(screen.getByTestId("goal-name-input"), "Renovation");
    await user.click(screen.getByTestId("goal-save"));

    // The new card only appears because the post-write refetch read the
    // stateful catalog — the refresh IS the visible proof.
    await waitFor(() => expect(screen.getAllByTestId("goal-card")).toHaveLength(3));
    expect(screen.getByText("Renovation")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("goal-form")).not.toBeInTheDocument());

    expect(wire).toContainEqual({
      method: "CreateGoal",
      args: [{ name: "Renovation", color: "#4caf50" }],
    });
    // Bootstrap + refresh, both slices (carried goal objects).
    expect(wire.filter((w) => w.method === "ListGoals")).toHaveLength(2);
    expect(wire.filter((w) => w.method === "ListTasks")).toHaveLength(2);
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("edit through the card menu renames the card via the refresh", async () => {
    const { wire } = stubGoalBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/goals"]);
    await screen.findByTestId("page-goals");

    await user.click(screen.getAllByTestId("goal-menu")[0]);
    await user.click(await screen.findByTestId("goal-edit"));
    const nameInput = screen.getByTestId("goal-name-input");
    await user.clear(nameInput);
    await user.type(nameInput, "Garden plot");
    await user.click(screen.getByTestId("goal-save"));

    await waitFor(() => expect(screen.getByText("Garden plot")).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByTestId("goal-form")).not.toBeInTheDocument());
    expect(wire).toContainEqual({
      method: "UpdateGoal",
      args: ["g1", { name: "Garden plot", color: "#00ff00" }],
    });
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("delete runs the confirm gate, then the toast's undo restores the goal", async () => {
    const { wire } = stubGoalBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/goals"]);
    await screen.findByTestId("page-goals");

    // Confirm gate first — nothing written until confirmed.
    await user.click(screen.getAllByTestId("goal-menu")[0]);
    await user.click(await screen.findByTestId("goal-delete"));
    expect(screen.getByTestId("goal-delete-confirm")).toBeInTheDocument();
    expect(wire.filter((w) => w.method === "DeleteGoal")).toHaveLength(0);

    await user.click(screen.getByTestId("goal-delete-confirm"));
    await waitFor(() => expect(screen.getAllByTestId("goal-card")).toHaveLength(1));
    expect(showUndoToastMock).toHaveBeenCalledTimes(1);

    // Fire the captured Undo — the stateful backend restores the goal, and
    // the refetch is what brings the card back.
    const onUndo = showUndoToastMock.mock.calls[0]![1] as () => void;
    onUndo();

    await waitFor(() => expect(screen.getAllByTestId("goal-card")).toHaveLength(2));
    expect(wire).toContainEqual({ method: "UnarchiveGoal", args: ["g1"] });
    expect(showErrorToastMock).not.toHaveBeenCalled();
    // Both refreshes (delete + undo) stayed out of history.
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("?goal= swaps to the review and back — navigation, not state", async () => {
    stubGoalBackend();
    const user = userEvent.setup();

    const { router } = renderWithRouter(routes, ["/goals"]);
    await screen.findByTestId("page-goals");

    await user.click(screen.getAllByTestId("goal-card-link")[0]);
    await waitFor(() => expect(router.state.location.search).toBe("?goal=g1"));
    await screen.findByTestId("goal-review");
    expect(screen.getByTestId("goal-notes-input")).toBeInTheDocument();

    await user.click(screen.getByTestId("goal-review-back"));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await screen.findByTestId("goals-view");
  });

  it("the review's done-status save sweeps here too — the prompt mounts on this page", async () => {
    const { wire, tasks } = stubGoalBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/goals?goal=g1"]);
    await screen.findByTestId("goal-review");

    // gp-sow rides the review as the completed member's context row —
    // openable, non-done, with an open child (gp-compost) beneath it.
    await user.click(screen.getByTestId("goal-task-open-gp-sow"));
    await screen.findByTestId("edit-task-form");

    // Pick Done in the modal's status selector (save-gated — nothing until Save).
    await user.click(screen.getByTestId("edit-status"));
    await user.click(await screen.findByTestId("edit-status-option-s-done"));
    await user.click(screen.getByTestId("edit-save"));

    // The 409 opens the sweep prompt MOUNTED ON THIS PAGE (the mount was the
    // gap — GoalsPage had no completion gesture before the modal gained one).
    await screen.findByTestId("sweep-prompt");
    expect(showErrorToastMock).not.toHaveBeenCalled(); // conflict routed, not toasted
    expect(screen.getByTestId("edit-task-form")).toBeInTheDocument(); // save waits
    expect(writesOf(wire)).toHaveLength(1); // sweep=false only

    await user.click(screen.getByTestId("sweep-confirm"));

    // Sweep lands, then the field PATCH, and the modal closes only on the
    // landed write.
    await waitFor(() => expect(screen.queryByTestId("edit-task-form")).not.toBeInTheDocument());
    expect(writesOf(wire).map((w) => `${w.method}:${String(w.args[0])}`)).toEqual([
      "CompleteTask:gp-sow",
      "CompleteTask:gp-sow",
      "PatchTask:gp-sow",
    ]);
    // The completion carries the status the save picked — the
    // sweep retry carries it too — and the field PATCH sends none.
    expect(writesOf(wire)[0]!.args[1]).toEqual({ sweep: false, status_id: "s-done" });
    expect(writesOf(wire)[1]!.args[1]).toEqual({ sweep: true, status_id: "s-done" });
    // The completion carried the status — the field PATCH sends no status_id.
    expect(writesOf(wire)[2]!.args[1]).not.toHaveProperty("status_id");
    expect(showErrorToastMock).not.toHaveBeenCalled();

    // The sweep stamped the subtree: gp-sow and its open child are done.
    expect(tasks.find((t) => t.id === "gp-sow")?.status_type).toBe("done");
    expect(tasks.find((t) => t.id === "gp-compost")?.status_type).toBe("done");
  });
});
