import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetStore, useAppStore } from "@/lib/store";
import { stubBindings } from "@/test/bindingsStub";
import { TASK, GOAL, STATUS, datasetStubs } from "@/test/dataset";
import { showErrorToast } from "@/lib/notify";
import type { MutationResponse, TaskRecord } from "@/lib/types";

// The store's toast path is asserted through a mock — the failure policy
// under test is THAT it toasts, not the toast's rendering (lib/notify has
// its own seam).
vi.mock("@/lib/notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notify")>()),
  showErrorToast: vi.fn(),
}));

// The task-state store: one-time
// bootstrap, surgical MutationResponse apply + background reconcile,
// and the reset seam (slices back to null, history dropped). Real api
// client over the stubbed bindings module — same seam as the loader tests.

function taskStub(id: string, title: string): TaskRecord {
  return { ...TASK, id, title };
}

function mutation(response: Partial<MutationResponse> & { task: TaskRecord }): MutationResponse {
  return { ancestors: [], swept: [], ...response };
}

beforeEach(() => {
  resetStore();
});

describe("ensureBootstrapped", () => {
  it("loads all six slices and marks the store bootstrapped", async () => {
    stubBindings({ ...datasetStubs });

    await useAppStore.getState().ensureBootstrapped();

    const state = useAppStore.getState();
    expect(state.tasks).toEqual([TASK]);
    expect(state.nextUp).toEqual([TASK]);
    expect(state.goals?.[0]?.name).toBe("garden");
    expect(state.catalog?.statuses[0]?.id).toBe("s-todo");
    expect(state.catalog?.sizes[0]?.id).toBe("sz-s");
    // The combined planned = logged slice loads whole (bare log range).
    expect(state.intervals).toEqual([]);
    expect(state.bootstrapped).toBe(true);
  });

  it("is idempotent: later runs no-op and never refetch", async () => {
    const { TaskService } = stubBindings({ ...datasetStubs });

    await useAppStore.getState().ensureBootstrapped();
    await useAppStore.getState().ensureBootstrapped();

    expect(TaskService.ListTasks).toHaveBeenCalledTimes(1);
  });

  it("concurrent calls collapse onto one in-flight bootstrap", async () => {
    const { TaskService } = stubBindings({ ...datasetStubs });

    await Promise.all([
      useAppStore.getState().ensureBootstrapped(),
      useAppStore.getState().ensureBootstrapped(),
    ]);

    expect(TaskService.ListTasks).toHaveBeenCalledTimes(1);
  });

  it("refuses the whole bootstrap when any source fails — slices stay null, retry re-fetches", async () => {
    stubBindings({ ListTasks: [TASK] }); // the other reads missing → throw

    await expect(useAppStore.getState().ensureBootstrapped()).rejects.toThrow(/no stub/);
    const state = useAppStore.getState();
    expect(state.tasks).toBeNull();
    expect(state.catalog).toBeNull();
    expect(state.bootstrapped).toBe(false);

    // Retry after the fault clears: a fresh attempt fetches everything.
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();
    expect(useAppStore.getState().tasks).toEqual([TASK]);
  });

  it("records no history — loading is never undoable", async () => {
    stubBindings({ ...datasetStubs });

    await useAppStore.getState().ensureBootstrapped();

    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });
});

describe("applyMutation", () => {
  it("upserts the task, ancestors, and swept records surgically", async () => {
    const old = taskStub("a", "Alpha");
    stubBindings({ ...datasetStubs, ListTasks: [old] });
    await useAppStore.getState().ensureBootstrapped();

    const updated = taskStub("a", "Alpha renamed");
    const ancestor = taskStub("p", "Parent");
    const sweptChild = taskStub("s", "Swept child");
    useAppStore.getState().applyMutation(mutation({ task: updated, ancestors: [ancestor], swept: [sweptChild] }));

    const ids = (useAppStore.getState().tasks ?? []).map((r) => `${r.id}:${r.title}`);
    // Existing record replaced in place (not duplicated), new records appended.
    expect(ids).toEqual(["a:Alpha renamed", "p:Parent", "s:Swept child"]);
  });

  it("lands a capture as a new record", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();

    useAppStore.getState().applyMutation(mutation({ task: taskStub("new", "Captured") }));

    expect((useAppStore.getState().tasks ?? []).map((r) => r.id)).toContain("new");
  });

  it("the landing is the undo entry: history records the pre-write state", async () => {
    stubBindings({ ...datasetStubs, ListTasks: [taskStub("a", "Alpha")] });
    await useAppStore.getState().ensureBootstrapped();

    useAppStore.getState().applyMutation(mutation({ task: taskStub("a", "Alpha renamed") }));

    const past = useAppStore.temporal.getState().pastStates;
    expect(past).toHaveLength(1);
    expect(past[0]?.tasks?.[0]?.title).toBe("Alpha"); // pre-write snapshot
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha renamed");
  });

  it("kicks a background reconcile that converges to server truth, unrecorded", async () => {
    const serverTask = taskStub("a", "Alpha");
    stubBindings({ ...datasetStubs, ListTasks: [serverTask] });
    await useAppStore.getState().ensureBootstrapped();

    // The write's local view (surgical apply), then the server answers with
    // its full recomputed record (position/roll-ups changed server-side).
    useAppStore.getState().applyMutation(mutation({ task: taskStub("a", "Alpha v2") }));
    stubBindings({ ...datasetStubs, ListTasks: [serverTask] });

    await vi.waitFor(() => {
      expect(useAppStore.getState().tasks?.[0]).toEqual(serverTask);
    });
    // The reconcile set is suppressed — only the write itself is undoable.
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);
  });

  it("reconcile refetches the interval slice alongside tasks, unrecorded", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();

    // The server gained an interval since bootstrap; the write's
    // background reconcile must pull it in (and record nothing).
    const serverEntry = {
      id: "e1",
      task_id: "a",
      start_at: "2026-11-01T09:00:00.000Z",
      end_at: "2026-11-01T10:00:00.000Z",
      created_at: "2026-11-01T08:00:00.000Z",
      updated_at: "2026-11-01T08:00:00.000Z",
    };
    stubBindings({ ...datasetStubs, ListLogEntriesInRange: [serverEntry] });
    useAppStore.getState().applyMutation(mutation({ task: taskStub("a", "Alpha") }));

    await vi.waitFor(() => {
      expect(useAppStore.getState().intervals).toEqual([serverEntry]);
    });
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);
  });
});

describe("applyIntervalChange", () => {
  const e = (id: string, start = "2026-11-01T09:00:00.000Z") => ({
    id,
    task_id: "a",
    start_at: start,
    end_at: "2026-11-01T10:00:00.000Z",
    created_at: start,
    updated_at: start,
  });

  beforeEach(() => {
    stubBindings({ ...datasetStubs });
    return useAppStore.getState().ensureBootstrapped();
  });

  it("created prepends, updated upserts, deleted filters — one set each", () => {
    const apply = useAppStore.getState().applyIntervalChange;
    apply(e("x1"), "created");
    apply(e("x2"), "created");
    expect((useAppStore.getState().intervals ?? []).map((i) => i.id)).toEqual(["x2", "x1"]);

    apply({ ...e("x1"), start_at: "2026-11-01T11:00:00.000Z" }, "updated");
    expect(useAppStore.getState().intervals?.find((i) => i.id === "x1")?.start_at).toBe("2026-11-01T11:00:00.000Z");

    apply(e("x2"), "deleted");
    expect((useAppStore.getState().intervals ?? []).map((i) => i.id)).toEqual(["x1"]);
  });

  it("each landing is its own undo entry — recorded, never suppressed", () => {
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
    useAppStore.getState().applyIntervalChange(e("x1"), "created");
    useAppStore.getState().applyIntervalChange(e("x1"), "deleted");
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(2);
  });
});

describe("refreshGoalWorld", () => {
  it("refetches goals + tasks together, unrecorded", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();
    // A task write arms history — the goal-world refetch must not add to it.
    useAppStore.getState().applyMutation(mutation({ task: taskStub("a", "Alpha") }));

    stubBindings({
      ...datasetStubs,
      ListGoals: [{ ...GOAL, name: "garden renamed" }],
      ListTasks: [taskStub("a", "Alpha renamed")],
    });
    await useAppStore.getState().refreshGoalWorld();

    expect(useAppStore.getState().goals?.[0]?.name).toBe("garden renamed");
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha renamed");
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);
  });

  it("rejects without touching slices when either read fails", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();
    const tasksBefore = useAppStore.getState().tasks;

    stubBindings({ ListGoals: [] }); // ListTasks unstubbed → rejects
    await expect(useAppStore.getState().refreshGoalWorld()).rejects.toThrow(/no stub/);

    expect(useAppStore.getState().tasks).toEqual(tasksBefore);
    expect(useAppStore.getState().goals?.[0]?.name).toBe("garden");
  });
});

describe("refreshStatusWorld", () => {
  it("refetches the catalog (live + archived) with tasks + ladder, unrecorded", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();
    // A task write arms history — the status-world refetch must not add to it.
    useAppStore.getState().applyMutation(mutation({ task: taskStub("a", "Alpha") }));

    stubBindings({
      ...datasetStubs,
      ListStatuses: {
        statuses: [{ ...STATUS, name: "Todo renamed" }],
        archived: [{ ...STATUS, id: "s-old", name: "Retired" }],
      },
      ListTasks: [taskStub("a", "Alpha renamed")],
    });
    await useAppStore.getState().refreshStatusWorld();

    expect(useAppStore.getState().catalog?.statuses[0]?.name).toBe("Todo renamed");
    expect(useAppStore.getState().catalog?.archived.map((s) => s.id)).toEqual(["s-old"]);
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha renamed");
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);
  });

  it("rejects without touching slices when a read fails", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();
    const before = useAppStore.getState().catalog;

    stubBindings({ ListStatuses: { statuses: [], archived: [] } }); // the other reads unstubbed → reject
    await expect(useAppStore.getState().refreshStatusWorld()).rejects.toThrow(/no stub/);

    expect(useAppStore.getState().catalog).toEqual(before);
  });
});

describe("resync", () => {
  it("re-reads every slice together, keeps the old data until the new lands, records nothing", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();

    stubBindings({ ...datasetStubs, ListTasks: [taskStub("a", "Fresh from server")] });
    await useAppStore.getState().resync();

    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Fresh from server");
    // The reconnect changed nothing about the bootstrap contract.
    expect(useAppStore.getState().bootstrapped).toBe(true);
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("keeps the current slices and toasts when the re-read fails", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();

    // One answer, five unstubbed reads — the all-or-nothing load refuses.
    stubBindings({ ListSizes: [] });
    await useAppStore.getState().resync();

    expect(useAppStore.getState().tasks).toEqual([TASK]);
    expect(useAppStore.getState().catalog?.sizes).toHaveLength(1);
    expect(showErrorToast).toHaveBeenCalled();
  });
});

describe("resetStore", () => {
  it("drops every slice, disarms the bootstrap, and clears the history stack", async () => {
    stubBindings({ ...datasetStubs, ListTasks: [taskStub("a", "Alpha")] });
    await useAppStore.getState().ensureBootstrapped();
    useAppStore.getState().applyMutation(mutation({ task: taskStub("b", "Beta") }));
    expect(useAppStore.temporal.getState().pastStates.length).toBeGreaterThan(0);

    resetStore();

    const state = useAppStore.getState();
    expect(state.tasks).toBeNull();
    expect(state.nextUp).toBeNull();
    expect(state.goals).toBeNull();
    expect(state.catalog).toBeNull();
    expect(state.intervals).toBeNull();
    expect(state.bootstrapped).toBe(false);
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("clearing is not itself undoable", async () => {
    stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();

    resetStore();

    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
    expect(useAppStore.temporal.getState().futureStates).toHaveLength(0);
  });

  it("a post-reset bootstrap re-fetches the catalog", async () => {
    const { CatalogService } = stubBindings({ ...datasetStubs });
    await useAppStore.getState().ensureBootstrapped();
    resetStore();

    await useAppStore.getState().ensureBootstrapped();

    expect(CatalogService.ListStatuses).toHaveBeenCalledTimes(2);
    expect(useAppStore.getState().catalog?.statuses).toHaveLength(1);
  });
});
