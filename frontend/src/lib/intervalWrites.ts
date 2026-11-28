import { useState } from "react";
import { deleteWorkLog, updateWorkLog } from "@/lib/api";
import { showErrorToast } from "@/lib/notify";
import { useAppStore } from "@/lib/store";
import type { WorkLogEntry } from "@/lib/types";

// The structural core of FullCalendar's drag/resize info (event + revert),
// so lib stays free of the calendar package while the sections pass the
// package's own info straight through.
export interface RespanInfo {
  event: { id: string; start: Date | null; end: Date | null };
  revert: () => void;
}

// The interval writes' shared seam behind both calendar sections: one guard
// (busy flag, failure toast, outcome), one landing (the store set IS the
// history entry), the drag/resize rewrite with revert-on-refusal, and
// delete. Everything not here — lifecycle, creation gesture, overlap policy,
// chrome — is what genuinely differs between the schedule and the task log.
export function useIntervalWrites() {
  const [busy, setBusy] = useState(false);

  // One guard for every write: busy while in flight, a failure toast — and
  // the outcome, so callers whose UI already moved can undo the move.
  const guard = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (err) {
      showErrorToast(err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const land = (entry: WorkLogEntry, kind: "created" | "updated" | "deleted") =>
    useAppStore.getState().applyIntervalChange(entry, kind);

  // One drag/resize rewrite behind both calendar handlers: a refused write
  // reverts the optimistic move — the sections' events only re-render from
  // the store slice, so without the revert the block would keep showing the
  // refused time. Lookup reads the store slice directly (both sections'
  // derived views are lenses over it).
  const respan = async (info: RespanInfo): Promise<void> => {
    const entry = (useAppStore.getState().intervals ?? []).find((e) => e.id === info.event.id);
    const start = info.event.start;
    const end = info.event.end;
    if (!entry || !start || !end) {
      info.revert();
      return;
    }
    const ok = await guard(async () => {
      const updated = await updateWorkLog(entry.task_id, entry.id, start.toISOString(), end.toISOString());
      land(updated, "updated");
    });
    if (!ok) info.revert();
  };

  const remove = async (entry: WorkLogEntry): Promise<boolean> =>
    guard(async () => {
      await deleteWorkLog(entry.task_id, entry.id);
      land(entry, "deleted");
    });

  return { busy, guard, land, respan, remove };
}
