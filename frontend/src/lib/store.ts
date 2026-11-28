import { create } from "zustand";
import { temporal } from "zundo";
import { listGoals, listLogRange, listSizes, listStatuses, listTasks, nextUp } from "@/lib/api";
import { showErrorToast } from "@/lib/notify";
import type { Goal, MutationResponse, Size, Status, TaskRecord, WorkLogEntry } from "@/lib/types";

// Task-state ownership: mutable task state
// lives here, not in the router's loader data. react-router has no
// documented way to imperatively replace loader data, so instant undo needs
// a store the writes can mutate directly; the router keeps everything else
// (routing, root error boundary, HydrateFallback).
//
// Five slices, all null until bootstrap: `tasks` (the tree records),
// `nextUp`, `goals`, `catalog` (statuses + sizes — fetched once per
// session; status writes re-sync it through refreshStatusWorld, sizes
// never mutate), and `intervals` (the combined planned = logged time
// records, loaded whole — the schedule's grid and the
// task modal's Work Log are both lenses over it). There is
// deliberately NO loadError slice: a refused bootstrap throws out of the
// layout loader into the root error boundary (the prototype's loadError
// slice stays superseded).
//
// Temporal history wraps `tasks` and `intervals` (partialize), 50 deep,
// session-wide. Recording starts when writes land (the undo UX is wired
// elsewhere); the store owns only the state and the history's
// suppression rules: loading and reconciling are never undoable.

interface AppState {
  tasks: TaskRecord[] | null;
  nextUp: TaskRecord[] | null;
  goals: Goal[] | null;
  catalog: { statuses: Status[]; archived: Status[]; sizes: Size[] } | null;
  /** The combined planned = logged time records (load-all at bootstrap). */
  intervals: WorkLogEntry[] | null;
  /** One-time bootstrap done — later loader runs no-op. */
  bootstrapped: boolean;
  ensureBootstrapped: () => Promise<void>;
  /** A write's MutationResponse lands surgically (task + ancestors +
   * swept + created upserted), then a background reconcile converges with
   * the services' own answer. The landing IS the undo entry (history
   * recorded here). Resolves with that reconcile — a sequential writer
   * awaits it so its next landing can never record inside the reconcile's
   * suppressed window (a capture paste would otherwise collapse into one
   * undo step). */
  applyMutation: (response: MutationResponse) => Promise<void>;
  /** One interval gesture lands in one set — the applyMutation pattern,
   * so interval writes are undoable the moment they land. Recorded. */
  applyIntervalChange: (entry: WorkLogEntry, kind: "created" | "updated" | "deleted") => void;
  /** Non-gating refetch of tasks + nextUp + intervals after a write; never
   * recorded (a reconcile set would push a junk history entry). Failure
   * toasts — the boundary is for the initial load only. */
  reconcile: () => Promise<void>;
  /** Goal-world refetch after any goal write: goals together with the task
   * records that carry goal objects (a rename or delete changes them
   * everywhere at once). Suppressed — a goal write is not a task gesture,
   * so nothing here is undoable. nextUp is deliberately untouched: its
   * carried goal objects have no surface until Home is built. Rejects
   * without touching slices so the caller owns the failure policy. */
  refreshGoalWorld: () => Promise<void>;
  /** Status-world refetch after any status write: the catalog together
   * with the task records and the ladder a rename, type flip, archive, or
   * reassign changes everywhere at once (display names ride the records;
   * the ladder reads status facts). Suppressed — a status write is not a
   * task gesture, so nothing here is undoable. Both reads land before
   * either set, the refreshGoalWorld rule. Rejects without touching
   * slices so the caller owns the failure policy. */
  refreshStatusWorld: () => Promise<void>;
  /** Full six-slice re-read after the connection watch reconnects:
   * everything could have moved while the backend was down (another
   * window's writes, a restarted server on a different database). Lands
   * together like bootstrap — the old data stays visible until the new
   * load lands, never a null flash — and suppressed, since a reconnect is
   * not an undoable gesture. A failure toasts: the watch has just proven
   * the connection, so a refusal here is a real error, never swallowed. */
  resync: () => Promise<void>;
}

// Depth-guarded history suppression — zundo's pause/resume is a boolean,
// not refcounted, so nested suppressions must share one counter or the
// inner finally re-enables tracking early.
let suppressDepth = 0;

async function withSuppressedHistory<T>(fn: () => Promise<T>): Promise<T> {
  if (suppressDepth === 0) useAppStore.temporal.getState().pause();
  suppressDepth += 1;
  try {
    return await fn();
  } finally {
    suppressDepth -= 1;
    if (suppressDepth === 0) useAppStore.temporal.getState().resume();
  }
}

// One bootstrap in flight at a time — the idempotence seam. The loader can
// run concurrently (StrictMode, HMR) and re-runs on every navigation; both
// collapse onto this promise, and post-first-load runs no-op on
// `bootstrapped`. Cleared on failure so the boundary's retry re-fetches.
let bootstrapInFlight: Promise<void> | null = null;

// The six reads as one all-or-nothing load: allSettled makes the refusal
// deterministic — the FIRST endpoint's failure, not whichever call settled
// last — then every slice lands together. Both loaders share the reads;
// each owns its own failure policy (bootstrap rethrows to the boundary,
// resync toasts).
interface LoadedSlices {
  tasks: TaskRecord[];
  nextUp: TaskRecord[];
  goals: Goal[];
  catalog: { statuses: Status[]; archived: Status[]; sizes: Size[] };
  intervals: WorkLogEntry[];
}

async function readAllSlices(): Promise<LoadedSlices> {
  const settled = await Promise.allSettled([
    listTasks(),
    nextUp(),
    listGoals(),
    listStatuses(),
    listSizes(),
    listLogRange(),
  ]);
  const failure = settled.find((r) => r.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  const tasks = (settled[0] as PromiseFulfilledResult<{ tasks: TaskRecord[] }>).value.tasks;
  const nextUpTasks = (settled[1] as PromiseFulfilledResult<{ tasks: TaskRecord[] }>).value.tasks;
  const goals = (settled[2] as PromiseFulfilledResult<{ goals: Goal[] }>).value.goals;
  const statusLists = (settled[3] as PromiseFulfilledResult<{ statuses: Status[]; archived: Status[] }>).value;
  const sizes = (settled[4] as PromiseFulfilledResult<{ sizes: Size[] }>).value.sizes;
  const intervals = (settled[5] as PromiseFulfilledResult<{ entries: WorkLogEntry[] }>).value.entries;
  return {
    tasks,
    nextUp: nextUpTasks,
    goals,
    catalog: { statuses: statusLists.statuses, archived: statusLists.archived, sizes },
    intervals,
  };
}

export const useAppStore = create<AppState>()(
  temporal(
    (set, get) => ({
      tasks: null,
      nextUp: null,
      goals: null,
      catalog: null,
      intervals: null,
      bootstrapped: false,

      ensureBootstrapped: async () => {
        if (get().bootstrapped) return;
        if (bootstrapInFlight) return bootstrapInFlight;
        bootstrapInFlight = (async () => {
          // All-or-nothing: the layout loader awaits this before any view
          // renders, so any refusal is a real failure — throw to the
          // root error boundary, leave the slices null, retry re-fetches.
          const loaded = await readAllSlices();
          // Loading is never undoable: suppress the initial sets (the
          // pre-bootstrap null state must never become an undo target).
          await withSuppressedHistory(async () => {
            set({ ...loaded, bootstrapped: true });
          });
        })().finally(() => {
          bootstrapInFlight = null;
        });
        return bootstrapInFlight;
      },

      applyMutation: (response) => {
        // Upsert by id; existing records keep their position in the array,
        // new records (a capture, a duplicate's copies) append — buildTree
        // sorts by position anyway, and the reconcile normalizes to server
        // order.
        set((state) => {
          const byID = new Map((state.tasks ?? []).map((r) => [r.id, r]));
          for (const record of [response.task, ...response.ancestors, ...response.swept, ...(response.created ?? [])]) {
            byID.set(record.id, record);
          }
          return { tasks: [...byID.values()] };
        });
        // Returned rather than fired: the suppression this reconcile runs
        // under pauses the WHOLE history, so a landing that happens before
        // it resumes would record nothing. A sequential writer awaits this.
        return get().reconcile();
      },

      applyIntervalChange: (entry, kind) => {
        // One set per gesture = one history entry — the applyMutation
        // pattern. Deliberately NOT suppressed: this landing IS the undo
        // entry for interval writes (reconcile's refreshes are suppressed).
        set((state) => {
          const current = state.intervals ?? [];
          if (kind === "created") {
            return { intervals: [entry, ...current.filter((e) => e.id !== entry.id)] };
          }
          if (kind === "updated") {
            return { intervals: current.map((e) => (e.id === entry.id ? entry : e)) };
          }
          return { intervals: current.filter((e) => e.id !== entry.id) };
        });
      },

      // Three full reads per write: concurrent within this reconcile,
      // serial across writes, because `write()` awaits the returned promise
      // so a sequential writer's next landing cannot record inside the
      // suppressed window — a capture paste stays one undo step per line.
      // Measured 2026-11-24: one create = 3 reads, a 20-line paste = 60.
      // A read's own cost and this 3-per-write multiplier are recorded
      // together in docs/weorc-architecture.md §11 — together they are what
      // decides whether three reads is too many.
      reconcile: async () => {
        const settled = await Promise.allSettled([listTasks(), nextUp(), listLogRange()]);
        const [tasks, nextUpTasks, intervals] = settled;
        // First rejected in list order — the bootstrap's deterministic read,
        // not whichever call happened to reject first.
        const failure = settled.find((r) => r.status === "rejected");
        if (failure?.status === "rejected") {
          showErrorToast(failure.reason);
          return;
        }
        await withSuppressedHistory(async () => {
          set({
            tasks: (tasks as PromiseFulfilledResult<{ tasks: TaskRecord[] }>).value.tasks,
            nextUp: (nextUpTasks as PromiseFulfilledResult<{ tasks: TaskRecord[] }>).value.tasks,
            intervals: (intervals as PromiseFulfilledResult<{ entries: WorkLogEntry[] }>).value.entries,
          });
        });
      },

      refreshGoalWorld: async () => {
        // Both reads land before either set: a partial landing would show a
        // renamed goal beside records still carrying the old object.
        const [goals, tasks] = await Promise.all([listGoals(), listTasks()]);
        await withSuppressedHistory(async () => {
          set({ goals: goals.goals, tasks: tasks.tasks });
        });
      },

      refreshStatusWorld: async () => {
        // All three reads land before the one set: a partial landing would
        // show a renamed status beside records still carrying the old
        // display name, or a ladder that still ranks a moved task.
        const [catalog, tasks, ladder] = await Promise.all([listStatuses(), listTasks(), nextUp()]);
        await withSuppressedHistory(async () => {
          set((state) => ({
            catalog: {
              statuses: catalog.statuses,
              archived: catalog.archived,
              sizes: state.catalog?.sizes ?? [],
            },
            tasks: tasks.tasks,
            nextUp: ladder.tasks,
          }));
        });
      },

      resync: async () => {
        try {
          const loaded = await readAllSlices();
          await withSuppressedHistory(async () => {
            set(loaded);
          });
        } catch (err) {
          showErrorToast(err);
        }
      },
    }),
    { partialize: (state) => ({ tasks: state.tasks, intervals: state.intervals }), limit: 50 },
  ),
);

// The store's designated test seam: slices back to null, history cleared,
// bootstrap re-armed (the render harness calls this per render).
export function resetStore() {
  bootstrapInFlight = null;
  useAppStore.setState({ tasks: null, nextUp: null, goals: null, catalog: null, intervals: null, bootstrapped: false });
  useAppStore.temporal.getState().clear();
}

// The read API: one spelling for every slice read. The never-null hooks fall
// back to a module-level EMPTY — a per-render `?? []` hands every memo
// downstream a fresh array identity, so nothing downstream can gate on it.
// useIntervalsOrNull is the deliberate exception: the two calendar sections
// gate their loader on the load-all having landed, and that null IS the
// signal they read.
const EMPTY_TASKS: TaskRecord[] = [];
const EMPTY_NEXT_UP: TaskRecord[] = [];
const EMPTY_GOALS: Goal[] = [];
const EMPTY_STATUSES: Status[] = [];
const EMPTY_ARCHIVED: Status[] = [];
const EMPTY_SIZES: Size[] = [];
const EMPTY_INTERVALS: WorkLogEntry[] = [];

export const useTasks = (): TaskRecord[] => useAppStore((s) => s.tasks) ?? EMPTY_TASKS;
export const useNextUp = (): TaskRecord[] => useAppStore((s) => s.nextUp) ?? EMPTY_NEXT_UP;
export const useGoals = (): Goal[] => useAppStore((s) => s.goals) ?? EMPTY_GOALS;
export const useStatuses = (): Status[] => useAppStore((s) => s.catalog?.statuses) ?? EMPTY_STATUSES;
export const useArchivedStatuses = (): Status[] => useAppStore((s) => s.catalog?.archived) ?? EMPTY_ARCHIVED;
export const useSizes = (): Size[] => useAppStore((s) => s.catalog?.sizes) ?? EMPTY_SIZES;
export const useIntervals = (): WorkLogEntry[] => useAppStore((s) => s.intervals) ?? EMPTY_INTERVALS;
export const useIntervalsOrNull = (): WorkLogEntry[] | null => useAppStore((s) => s.intervals);
