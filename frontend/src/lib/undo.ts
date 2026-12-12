import { useSyncExternalStore } from "react";
import { createWorkLog, deleteWorkLog, moveTask, updateTask, updateWorkLog } from "@/lib/api";
import { differs, placementDrift, recordToUpdateRequest } from "@/lib/updateFields";
import { showErrorToast } from "@/lib/notify";
import { useAppStore } from "@/lib/store";
import type { TaskRecord } from "@/lib/types";

// The sync adapter: restored snapshots re-created through Go-side writes. Capture is automatic —
// a write's applyMutation set IS the history entry (partialize wraps tasks+intervals, limit 50); undo/redo write back eagerly then apply the snapshot and converge with the suppressed reconcile; no grouping, so a paste's lines are each their own entry.

// Write-back: the wire conventions live in lib/updateFields (encoded once — recordToUpdateRequest
// / differs are imported, not re-spelled here).

// Restores run parents-first so the server never moves a row under a still-archived parent.
// Archive preserves placement server-side, so an unarchive alone restores the snapshot's position — no move needed.
function depthOf(id: string, byID: Map<string, TaskRecord>): number {
  let depth = 0;
  let current = byID.get(id);
  while (current?.parent_id) {
    current = byID.get(current.parent_id);
    depth += 1;
    if (depth > 64) break; // cycle guard; the server validates independently
  }
  return depth;
}

// replay: compute the delta against the stack top, write it back eagerly, then apply the snapshot
// and converge; any write failure aborts with the store untouched (history intact, undo retryable); one step replays ONE history entry — write count is per entry, not per stack (restore-from-archive the only multi-write step); sequential on purpose — the pool is one serialized connection, so concurrent writes queue anyway (revisit past ~50 writes with a batched Go method, not client parallelism).
async function replay(direction: "undo" | "redo"): Promise<void> {
  const temporal = useAppStore.temporal;
  const tState = temporal.getState();
  const stack = direction === "undo" ? tState.pastStates : tState.futureStates;
  const target = stack[stack.length - 1];
  if (!target) return;
  const targetTasks = target.tasks ?? [];
  const current = useAppStore.getState().tasks ?? [];
  const cur = new Map(current.map((r) => [r.id, r]));
  const tgt = new Map(targetTasks.map((r) => [r.id, r]));

  try {
    // Absent now, present in the target: restore (parents-first).
    const restores = [...tgt.values()]
      .filter((r) => !cur.has(r.id))
      .sort((a, b) => depthOf(a.id, tgt) - depthOf(b.id, tgt));
    for (const record of restores) {
      // Archive preserves fields and placement server-side (the write path early-returns on
      // the archive flag), so the unarchive alone lands the snapshot — a full-field spread or a move would be ignored no-ops.
      await updateTask(record.id, { archived: false });
    }
    // Live in both, drifted: full-field PATCH, then placement via move.
    for (const [id, live] of cur) {
      const wanted = tgt.get(id);
      if (!wanted) continue;
      if (differs(live, wanted)) await updateTask(id, recordToUpdateRequest(wanted));
      const move = placementDrift(live, wanted);
      if (move) await moveTask(id, move);
    }
    // Present now, absent from the target: the undone write created it → archive. Runs LAST on
    // purpose: a redo of a dissolve must move the children out (the drift pass) before the archive cascades over them.
    for (const id of cur.keys()) {
      if (!tgt.has(id)) await updateTask(id, { archived: true });
    }

    // Intervals ride the same three-way delta over the partialized slice. One asymmetry:
    // interval deletes are HARD, so an undone delete replays as a create with a fresh ULID — the snapshot then applies the old id and the trailing reconcile repairs it; task and interval write-backs are independent (archived tasks accept log writes, either order converges).
    const curIntervals = new Map((useAppStore.getState().intervals ?? []).map((e) => [e.id, e]));
    const tgtIntervals = new Map((target.intervals ?? []).map((e) => [e.id, e]));
    for (const [id, live] of curIntervals) {
      if (!tgtIntervals.has(id)) await deleteWorkLog(live.task_id, id);
    }
    for (const wanted of tgtIntervals.values()) {
      if (!curIntervals.has(wanted.id)) await createWorkLog(wanted.task_id, wanted.start_at, wanted.end_at);
    }
    for (const [id, live] of curIntervals) {
      const wanted = tgtIntervals.get(id);
      if (wanted && (wanted.start_at !== live.start_at || wanted.end_at !== live.end_at)) {
        await updateWorkLog(live.task_id, id, wanted.start_at, wanted.end_at);
      }
    }
  } catch (err) {
    showErrorToast(err);
    return; // eager: store untouched, history intact
  }

  // zundo's undo/redo live on the temporal store's state (getState().undo()/redo() — the store
  // api has no such methods), so state is re-read to call the current closures.
  const apply = useAppStore.temporal.getState();
  if (direction === "undo") apply.undo();
  else apply.redo();

  // Converge with the server truth (server-computed fields the snapshot cannot carry: effort
  // roll-ups, display facts, positions); the reconcile is history-suppressed — the snapshot apply was the entry.
  await useAppStore.getState().reconcile();
}

export async function undo(): Promise<void> {
  await replay("undo");
}

export async function redo(): Promise<void> {
  await replay("redo");
}

interface UndoApi {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

// History flags are reactive via the temporal store's subscription (pastStates are not reactive
// through plain reads); module scope gives a stable subscribe identity — an inline arrow would re-subscribe on every render.
const subscribeTemporal = (cb: () => void) => useAppStore.temporal.subscribe(cb);

export function useUndo(): UndoApi {
  const canUndo = useSyncExternalStore(
    subscribeTemporal,
    () => useAppStore.temporal.getState().pastStates.length > 0,
  );
  const canRedo = useSyncExternalStore(
    subscribeTemporal,
    () => useAppStore.temporal.getState().futureStates.length > 0,
  );
  return { canUndo, canRedo, undo, redo };
}
