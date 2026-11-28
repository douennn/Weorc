import { beforeEach, describe, expect, it, vi } from "vitest";
import { goalActions } from "@/lib/goals";
import { resetStore, useAppStore } from "@/lib/store";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs } from "@/test/dataset";

// The goal module over the real api client and the real store — the same
// seam the store tests use. Goal writes answer with the bindings' result
// structs ({goal} / {deleted}), so the shared backend serves every goal
// method: writes acknowledge (and mutate the catalog, so the post-write
// refetch proves the seam), reads serve it; the unarchive path restores the
// deleted goal into the same catalog.

const { showErrorToastMock, showUndoToastMock } = vi.hoisted(() => ({
  showErrorToastMock: vi.fn(),
  showUndoToastMock: vi.fn(),
}));
vi.mock("@/lib/notify", () => ({
  showErrorToast: showErrorToastMock,
  showUndoToast: showUndoToastMock,
}));

const createdGoal = { id: "g9", name: "Focus", color: "#000" };

function goalBackend() {
  const garden = { id: "g1", name: "garden", color: "#00ff00" };
  const catalog = [createdGoal, garden];
  // The store holds these objects (copy-on-read shares the elements): a
  // write replaces the catalog entry — an in-place edit would rewrite
  // store state with no setState.
  let archived: (typeof garden) | undefined;
  return {
    ListGoals: () => [...catalog],
    CreateGoal: () => ({ goal: createdGoal }),
    UpdateGoal: () => {
      const index = catalog.findIndex((g) => g.id === "g1");
      catalog[index] = { ...catalog[index]!, name: "garden renamed" };
      return { goal: { ...catalog[index]! } };
    },
    DeleteGoal: () => {
      const index = catalog.findIndex((g) => g.id === "g1");
      archived = catalog[index];
      catalog.splice(index, 1);
      return { deleted: true };
    },
    UnarchiveGoal: () => {
      const restored = archived ?? garden;
      if (!catalog.some((g) => g.id === restored.id)) catalog.push(restored);
      return { goal: { ...restored } };
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
});

describe("goal writes — refresh the goal world, history suppressed", () => {
  it("create lands, refetches goals + tasks, records nothing", async () => {
    const { TaskService, GoalService } = stubBindings({ ...datasetStubs, ...goalBackend() });
    await useAppStore.getState().ensureBootstrapped();

    const ok = await goalActions.create({ name: "Focus", color: "#000" });

    expect(ok).toBe(true);
    expect(GoalService.CreateGoal).toHaveBeenCalledTimes(1);
    // Bootstrap + the post-write refetch, for both slices (carried goal objects).
    expect(GoalService.ListGoals).toHaveBeenCalledTimes(2);
    expect(TaskService.ListTasks).toHaveBeenCalledTimes(2);
    expect(useAppStore.getState().goals?.some((g) => g.name === "Focus")).toBe(true);
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("update and remove follow the same mapping", async () => {
    const { GoalService } = stubBindings({ ...datasetStubs, ...goalBackend() });
    await useAppStore.getState().ensureBootstrapped();

    const updated = await goalActions.update("g1", { name: "garden renamed" });
    expect(updated).toBe(true);
    expect(GoalService.UpdateGoal).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().goals?.some((g) => g.name === "garden renamed")).toBe(true);

    const removed = await goalActions.remove("g1", "garden");
    expect(removed).toBe(true);
    expect(GoalService.DeleteGoal).toHaveBeenCalledTimes(1);
    // The landed delete offers its undo — the toast is the restore surface.
    expect(showUndoToastMock).toHaveBeenCalledTimes(1);
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("the toast's undo restores the goal — unarchive + refresh, still unrecorded", async () => {
    const { GoalService } = stubBindings({ ...datasetStubs, ...goalBackend() });
    await useAppStore.getState().ensureBootstrapped();

    await goalActions.remove("g1", "garden");
    expect(useAppStore.getState().goals?.some((g) => g.id === "g1")).toBe(false);

    // Fire the captured Undo.
    const onUndo = showUndoToastMock.mock.calls[0]![1] as () => void;
    onUndo();

    await vi.waitFor(() => expect(useAppStore.getState().goals?.some((g) => g.id === "g1")).toBe(true));
    expect(GoalService.UnarchiveGoal).toHaveBeenCalledTimes(1);
    // Both refetches (delete + undo) stayed out of history.
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("a failed undo toasts the error — the window closed for good", async () => {
    stubBindings({
      ...datasetStubs,
      ...goalBackend(),
      UnarchiveGoal: {
        refusal: {
          code: "validation",
          message: "a goal with this name already exists",
          field: "name",
        },
      },
    });
    await useAppStore.getState().ensureBootstrapped();

    await goalActions.remove("g1", "garden");
    expect(showErrorToastMock).not.toHaveBeenCalled();

    const onUndo = showUndoToastMock.mock.calls[0]![1] as () => void;
    onUndo();
    await vi.waitFor(() => expect(showErrorToastMock).toHaveBeenCalledTimes(1));
  });

  it("a refusal naming a field propagates — the form that owns the write routes it", async () => {
    stubBindings({
      ...datasetStubs,
      ListGoals: [],
      CreateGoal: {
        refusal: { code: "validation", message: "name already exists", field: "name" },
      },
    });
    await useAppStore.getState().ensureBootstrapped();

    await expect(goalActions.create({ name: "dupe" })).rejects.toMatchObject({
      name: "ApiError",
      field: "name",
      message: "name already exists",
    });
    // Propagation means NOT toasted here — the receiving surface decides.
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("a failure without a field toasts and returns false — the modal stays open", async () => {
    stubBindings({
      ...datasetStubs,
      ListGoals: [],
      CreateGoal: {
        refusal: { code: "conflict", message: "the catalog is closed" },
      },
    });
    await useAppStore.getState().ensureBootstrapped();

    const ok = await goalActions.create({ name: "dupe" });

    expect(ok).toBe(false);
    expect(showErrorToastMock).toHaveBeenCalled();
  });
});
