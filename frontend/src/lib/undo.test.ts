import { beforeEach, describe, expect, it, vi } from "vitest";
import { stubBindings } from "@/test/bindingsStub";
import { resetStore, useAppStore } from "@/lib/store";
import { differs, recordToUpdateRequest } from "@/lib/updateFields";
import { redo, undo } from "@/lib/undo";
import type { MutationResponse, TaskRecord, WorkLogEntry } from "@/lib/types";

// The undo mechanism: a write's applyMutation set IS the history
// entry;
// replay writes back eagerly through the api, applies the snapshot, and
// converges with the store's suppressed reconcile. Session-wide — no
// seal-on-switch grouping.

const { showErrorToastMock } = vi.hoisted(() => ({ showErrorToastMock: vi.fn() }));
vi.mock("@/lib/notify", () => ({ showErrorToast: showErrorToastMock }));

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

// Stateful server: writes mutate the record map, reads serve it, so the
// post-replay reconcile converges to the server truth. `state.refuse` flips
// the write path into failures (inverse-write refusal's lifecycle).
function stubServer(initial: TaskRecord[]) {
  const records = new Map(initial.map((r) => [r.id, r]));
  const wire: Array<{ method: string; id?: string; body: Record<string, unknown> }> = [];
  // The interval log the ranged read serves (planned = logged's table).
  const log: WorkLogEntry[] = [];
  const mutation = (task: TaskRecord): MutationResponse => ({ task, ancestors: [], swept: [] });
  const state = { refuse: false };
  // The live list: archived records keep their fields server-side (archive
  // preserves) but leave the list — the refetch converges without them.
  const live = () => [...records.values()].filter((r) => !r.archived);

  stubBindings({
    ListTasks: () => live(),
    NextUp: () => [],
    // Copy on read: the real bindings answer with a fresh decoded array —
    // a live reference would let a later splice mutate the store's slice
    // (and its undo snapshot) in place.
    ListLogEntriesInRange: () => [...log],
    PatchTask: (id: string, req: Record<string, unknown>) => {
      wire.push({ method: "PatchTask", id, body: req });
      if (state.refuse) return { reject: "server said no" };
      const found = records.get(id);
      if (!found) return { refusal: { code: "not_found", message: "no such task" } };
      const updated = { ...found, ...req };
      records.set(id, updated);
      return { task: mutation(updated) };
    },
    MoveTask: (id: string, req: Record<string, unknown>) => {
      wire.push({ method: "MoveTask", id, body: req });
      if (state.refuse) return { reject: "server said no" };
      const found = records.get(id)!;
      const updated = { ...found, ...req };
      records.set(id, updated);
      return { task: mutation(updated) };
    },
    // The interval endpoints (planned = logged): create with a fresh
    // server id, rewrite in place, hard delete — the same table the
    // schedule grid and the modal read.
    CreateLogEntry: (taskId: string, start: string, end: string) => {
      const created: WorkLogEntry = {
        id: `srv-${log.length + 1}`,
        task_id: taskId,
        start_at: start,
        end_at: end,
        created_at: start,
        updated_at: start,
      };
      wire.push({ method: "CreateLogEntry", id: taskId, body: { start, end } });
      log.push(created);
      return { entry: created };
    },
    UpdateLogEntry: (_taskId: string, entryID: string, start: string, end: string) => {
      wire.push({ method: "UpdateLogEntry", id: entryID, body: { start, end } });
      const idx = log.findIndex((e) => e.id === entryID);
      if (idx < 0) return { refusal: { code: "not_found", message: "no such log entry" } };
      log[idx] = { ...log[idx]!, start_at: start, end_at: end };
      return { entry: log[idx] };
    },
    DeleteLogEntry: (_taskId: string, entryID: string) => {
      wire.push({ method: "DeleteLogEntry", id: entryID, body: {} });
      const idx = log.findIndex((e) => e.id === entryID);
      if (idx < 0) return { refusal: { code: "not_found", message: "no such log entry" } };
      log.splice(idx, 1);
      return { deleted: true };
    },
  });
  return { records, wire, state, log };
}

// Seed the store the way production does: bootstrap's sets are suppressed
// (loading is never undoable), so the test's seeding must be too — a raw
// setState would record a junk { tasks: null } entry.
function seed(tasks: TaskRecord[], intervals: WorkLogEntry[] | null = null) {
  const temporal = useAppStore.temporal.getState();
  temporal.pause();
  useAppStore.setState({ tasks, intervals, bootstrapped: true });
  temporal.resume();
}

// A recorded write: the store's set — the same shape a write's
// applyMutation / applyIntervalChange produce (one set = one history entry).
function write(tasks: TaskRecord[]) {
  useAppStore.setState({ tasks });
}

function writeIntervals(intervals: WorkLogEntry[]) {
  useAppStore.setState({ intervals });
}

beforeEach(() => {
  resetStore();
});

describe("undo mechanism", () => {
  it("undo writes back the drifted fields, applies the snapshot, and converges", async () => {
    const server = stubServer([record({ id: "a", title: "Alpha" })]);
    seed([...server.records.values()]);

    // A rename lands: the store's set records the pre-write state.
    write([{ ...server.records.get("a")!, title: "Alpha renamed" }]);
    // The service saw the rename too (the PATCH call).
    server.records.set("a", { ...server.records.get("a")!, title: "Alpha renamed" });
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);

    await undo();

    // The eager write-back PATCHed the snapshot's title back to the server…
    const patch = server.wire.find(
      (w) => w.method === "PatchTask" && w.id === "a" && w.body.title === "Alpha",
    );
    expect(patch).toBeDefined();
    // …the store shows the snapshot (plus the reconcile's converged copy)…
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha");
    // …and the stacks moved: nothing left to undo, one redo waiting.
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
    expect(useAppStore.temporal.getState().futureStates).toHaveLength(1);
  });

  it("the replay PATCH carries the snapshot's completion time — an undo never moves it", async () => {
    const completed = record({
      id: "a",
      title: "Alpha",
      status_id: "done",
      status_type: "done",
      is_display_done: true,
      completed_at: "2026-01-02T03:04:05.000Z",
    });
    const server = stubServer([completed]);
    seed([completed]);

    // A later edit lands: the live state is done with the same time.
    const renamed = { ...completed, title: "Alpha renamed" };
    server.records.set("a", renamed);
    write([renamed]);

    await undo();

    const patch = server.wire.find((w) => w.method === "PatchTask" && w.id === "a" && w.body.title === "Alpha");
    expect(patch).toBeDefined();
    // The replay is full-field, so the status rides — and the snapshot's
    // time rides with it. Without that, the server's crossing rule would
    // stamp the completion at the moment of the undo instead.
    expect(patch!.body.status_id).toBe("done");
    expect(patch!.body.completed_at).toBe("2026-01-02T03:04:05.000Z");
    expect(useAppStore.getState().tasks?.[0]?.completed_at).toBe("2026-01-02T03:04:05.000Z");
  });

  it("redo replays forward; a new write after an undo kills the redo stack", async () => {
    stubServer([record({ id: "a", title: "Alpha" })]);
    seed([record({ id: "a", title: "Alpha" })]);
    write([record({ id: "a", title: "Alpha v2" })]);

    await undo();
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha");

    await redo();
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha v2");

    // The prototype's stack semantics: a fresh write clears the future.
    await undo();
    write([record({ id: "a", title: "Alpha v3" })]);
    expect(useAppStore.temporal.getState().futureStates).toHaveLength(0);
  });

  it("a creation undone archives it on the wire; redo restores it", async () => {
    const server = stubServer([record({ id: "a", title: "Alpha" })]);
    seed([record({ id: "a", title: "Alpha" })]);

    // A capture lands (the store gains the new record — one entry).
    const created = record({ id: "n1", title: "Captured" });
    server.records.set("n1", created);
    write([record({ id: "a", title: "Alpha" }), created]);

    await undo();

    // The record the write created is archived on the wire — the undone
    // write never happened.
    expect(
      server.wire.some((w) => w.id === "n1" && w.body.archived === true),
    ).toBe(true);
    expect(useAppStore.getState().tasks?.map((r) => r.id)).not.toContain("n1");

    await redo();
    expect(server.wire.some((w) => w.id === "n1" && w.body.archived === false)).toBe(true);
  });

  it("restores a subtree parents-first — the server never moves a row under an archived parent", async () => {
    const server = stubServer([
      record({ id: "p", title: "Parent" }),
      record({ id: "c", title: "Child", parent_id: "p" }),
    ]);
    seed([record({ id: "p", title: "Parent" }), record({ id: "c", title: "Child", parent_id: "p" })]);

    // An archive-all gesture: both leave the live list (one entry).
    server.records.set("p", { ...server.records.get("p")!, archived: true });
    server.records.set("c", { ...server.records.get("c")!, archived: true });
    write([]);

    await undo();

    // The restores hit the wire parent-first — depth ordering (depthOf).
    const restores = server.wire
      .filter((w) => w.body.archived === false)
      .map((w) => w.id);
    expect(restores).toEqual(["p", "c"]);
    expect(useAppStore.getState().tasks?.map((r) => r.id)).toEqual(["p", "c"]);
  });

  it("redo of a dissolve moves the children out before the archive takes the node", async () => {
    const server = stubServer([
      record({ id: "n", title: "Group" }),
      record({ id: "c", title: "Kid", parent_id: "n" }),
    ]);
    seed([record({ id: "n", title: "Group" }), record({ id: "c", title: "Kid", parent_id: "n" })]);

    // The dissolve lands server-side: c lifts to top level, n archives
    // (childless by then — the lift is the act that makes that true).
    const n = server.records.get("n")!;
    const c = server.records.get("c")!;
    const lifted = { ...c, parent_id: undefined, position: "0000000090" } as TaskRecord;
    server.records.set("c", lifted);
    server.records.set("n", { ...n, archived: true });
    // The landing write, then the reconcile that converges the store to
    // server truth — the stacks hold the pre-state and this truth, never
    // the landing itself.
    useAppStore.setState({ tasks: [record({ id: "n", title: "Group", archived: true }), lifted] });
    await useAppStore.getState().reconcile();

    // Undo: the node comes back, the child moves back under it.
    await undo();
    expect(server.records.get("n")!.archived).toBeFalsy();
    expect(server.records.get("c")!.parent_id).toBe("n");
    const afterUndo = server.wire.length;

    // Redo: the drift pass lifts the child WHILE the node is still live,
    // then the archive pass takes the node. The old order archived first —
    // cascade-swallowing the child the same replay still had to move.
    await redo();
    const redoWire = server.wire.slice(afterUndo);
    const moveIdx = redoWire.findIndex((w) => w.method === "MoveTask" && w.id === "c");
    const archiveIdx = redoWire.findIndex(
      (w) => w.method === "PatchTask" && w.id === "n" && w.body.archived === true,
    );
    expect(moveIdx).toBeGreaterThanOrEqual(0);
    expect(archiveIdx).toBeGreaterThan(moveIdx);
    expect(server.records.get("n")!.archived).toBe(true);
    expect(server.records.get("c")!.parent_id ?? null).toBeNull();
  });

  it("placement drift routes to the move endpoint — position and parent never ride the PATCH", async () => {
    const server = stubServer([
      record({ id: "p", title: "Parent" }),
      record({ id: "c", title: "Child", parent_id: "p", position: "0000000010" }),
    ]);
    seed([record({ id: "p", title: "Parent" }), record({ id: "c", title: "Child", parent_id: "p", position: "0000000010" })]);

    // A structural move: the child lifts to top level (fields unchanged —
    // only parent + position drift).
    const moved = record({ id: "c", title: "Child", position: "0000000090" });
    server.records.set("c", moved);
    write([record({ id: "p", title: "Parent" }), moved]);

    await undo();

    // The replay PATCHed nothing (differs ignores placement) and moved via
    // the move endpoint with the snapshot's parent + position.
    const move = server.wire.find((w) => w.method === "MoveTask" && w.id === "c");
    expect(move).toBeDefined();
    expect(move!.body).toEqual({ parent_id: "p", position: "0000000010" });
    expect(
      server.wire.some((w) => w.method === "PatchTask" && w.id === "c" && w.body.title !== undefined),
    ).toBe(false);
  });

  it("depth is capped at 50 — the oldest entry drops off", () => {
    seed([record({ id: "a", title: "v0" })]);
    for (let i = 1; i <= 60; i++) {
      write([record({ id: "a", title: `v${i}` })]);
    }
    expect(useAppStore.temporal.getState().pastStates.length).toBe(50);
  });

  it("a refused inverse write toasts, leaves the store untouched, and keeps history retryable", async () => {
    const server = stubServer([record({ id: "a", title: "Alpha" })]);
    seed([record({ id: "a", title: "Alpha" })]);
    write([record({ id: "a", title: "Alpha renamed" })]);

    server.state.refuse = true;
    await undo();

    // Toast, store untouched (the snapshot did NOT apply), history intact.
    expect(showErrorToastMock).toHaveBeenCalledWith(expect.objectContaining({ message: "server said no" }));
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha renamed");
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);

    // The server comes back: the retry lands.
    server.state.refuse = false;
    await undo();
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha");
  });

  it("undo with an empty stack is a no-op", async () => {
    stubServer([record({ id: "a", title: "Alpha" })]);
    seed([record({ id: "a", title: "Alpha" })]);

    await undo();
    await redo();

    expect(showErrorToastMock).not.toHaveBeenCalled();
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Alpha");
  });

  it("history is session-scoped: bootstrap never records, a reset drops the stacks", async () => {
    stubServer([record({ id: "a", title: "Alpha" })]);
    // Bootstrap (suppressed by the store) — no entry, nothing to undo.
    await useAppStore.getState().ensureBootstrapped().catch(() => undefined);
    // A direct slice set outside a write would record — the reset seam
    // drops the stacks instead of leaving them as undo targets.
    write([record({ id: "a", title: "Alpha v2" })]);
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);

    resetStore();
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
    expect(useAppStore.temporal.getState().futureStates).toHaveLength(0);
  });
});

describe("interval undo (planned = logged)", () => {
  const iv = (id: string, start: string): WorkLogEntry => ({
    id,
    task_id: "t1",
    start_at: start,
    end_at: "2026-11-01T10:00:00.000Z",
    created_at: start,
    updated_at: start,
  });

  it("an interval creation undone deletes it on the wire; redo re-creates", async () => {
    const server = stubServer([record({ id: "a", title: "Alpha" })]);
    const x1 = iv("x1", "2026-11-01T09:00:00.000Z");
    const x2 = iv("x2", "2026-11-02T09:00:00.000Z");
    server.log.push(x1, x2);
    seed([record({ id: "a", title: "Alpha" })], [x1]);

    // A block lands on the grid (the recorded landing — same shape as
    // applyIntervalChange's set): x2 joins, server saw it too.
    writeIntervals([x1, x2]);
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);

    await undo();

    // The creation undone → hard DELETE of x2 on the wire, slice converged.
    expect(server.wire.some((w) => w.method === "DeleteLogEntry" && w.id === "x2")).toBe(true);
    expect((useAppStore.getState().intervals ?? []).map((e) => e.id)).toEqual(["x1"]);
    expect(showErrorToastMock).not.toHaveBeenCalled();

    await redo();
    // Redo replays the creation as a create — fresh server id, same span.
    const recreate = server.wire.find(
      (w) => w.method === "CreateLogEntry" && w.body.start === x2.start_at,
    );
    expect(recreate).toBeDefined();
    await vi.waitFor(() => {
      expect((useAppStore.getState().intervals ?? []).some((e) => e.start_at === x2.start_at)).toBe(true);
    });
  });

  it("an interval delete undone replays as a create — the reconcile repairs the fresh id", async () => {
    const server = stubServer([record({ id: "a", title: "Alpha" })]);
    const x1 = iv("x1", "2026-11-01T09:00:00.000Z");
    seed([record({ id: "a", title: "Alpha" })], [x1]);

    // The delete already happened server-side (hard delete — the id is
    // gone from the table) and landed in the store as one recorded set.
    writeIntervals([]);

    await undo();

    // The replay re-created the interval — the wire carries x1's span…
    expect(
      server.wire.some((w) => w.method === "CreateLogEntry" && w.body.start === x1.start_at),
    ).toBe(true);
    // …and the snapshot's stale id was repaired by the awaited reconcile
    // (the documented contract: hard deletes can't preserve ids).
    const landed = useAppStore.getState().intervals ?? [];
    expect(landed).toHaveLength(1);
    expect(landed[0]!.id).toMatch(/^srv-/);
    expect(landed[0]!.start_at).toBe(x1.start_at);
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("a drifted interval writes the snapshot's span back and converges", async () => {
    const server = stubServer([record({ id: "a", title: "Alpha" })]);
    const at9 = iv("x1", "2026-11-01T09:00:00.000Z");
    const at14 = iv("x1", "2026-11-01T14:00:00.000Z");
    seed([record({ id: "a", title: "Alpha" })], [at9]);

    // A drag moved the block (server saw it too).
    server.log.push(at14);
    writeIntervals([at14]);

    await undo();

    // The eager write-back PATCHed the snapshot's span…
    expect(
      server.wire.some(
        (w) => w.method === "UpdateLogEntry" && w.id === "x1" && w.body.start === at9.start_at,
      ),
    ).toBe(true);
    // …and the slice converged to the repaired server truth.
    expect(useAppStore.getState().intervals?.[0]?.start_at).toBe(at9.start_at);
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });
});

describe("write-back wire contract", () => {
  it("recordToUpdateRequest sends the full field set — absent priority clears", () => {
    const wanted = record({ id: "a", title: "T", description: "D", priority: 2, size_id: "sz-m", due_date: "2026-11-01" });
    expect(recordToUpdateRequest(wanted)).toEqual({
      title: "T",
      description: "D",
      status_id: "todo",
      completed_at: "",
      priority: 2,
      size_id: "sz-m",
      start_date: "",
      due_date: "2026-11-01",
      goals: [],
    });

    const unset = record({ id: "a", title: "T" });
    expect(recordToUpdateRequest(unset).clear_priority).toBe(true);
    expect(recordToUpdateRequest(unset)).not.toHaveProperty("priority");
  });

  it("the snapshot's completion instant rides the replay — a restore never re-stamps", () => {
    const done = record({ id: "a", title: "T", status_id: "done", completed_at: "2026-01-02T03:04:05.000Z" });
    expect(recordToUpdateRequest(done).completed_at).toBe("2026-01-02T03:04:05.000Z");
    // An absent time clears rather than resurrecting one.
    expect(recordToUpdateRequest(record({ id: "a", title: "T" })).completed_at).toBe("");
    // The drift detector notices a completion-time-only difference, so the
    // replay fires when that is all that moved.
    const earlier = record({ id: "a", title: "T", status_id: "done", completed_at: "2026-01-02T03:04:05.000Z" });
    const later = record({ id: "a", title: "T", status_id: "done", completed_at: "2026-01-03T00:00:00.000Z" });
    expect(differs(earlier, later)).toBe(true);
  });

  it("differs compares every field — including goals by name and placement-agnostic", () => {
    const base = record({ id: "a", title: "T" });
    expect(differs(base, { ...base })).toBe(false);
    expect(differs(base, { ...base, title: "T2" })).toBe(true);
    expect(differs(base, { ...base, priority: undefined, size_id: "" })).toBe(false); // unset vs "" is equal
    expect(differs(base, { ...base, position: "zzz" })).toBe(false); // placement rides move, not PATCH
    const withGoal = { ...base, goals: [{ id: "g1", name: "Reno", color: "" }] };
    expect(differs(base, withGoal)).toBe(true);
  });
});
