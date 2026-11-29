// The task-write seam: the write helper every gesture shares, and the
// useTaskActions adapter the views consume.
//
// Write contract: a gesture calls lib/api.ts directly. The bindings answer
// with the MutationResponse, which lands in the task-state store through
// applyMutation — that landing IS the undo entry (the hotkeys are wired
// elsewhere). A refusal throws out of api.ts as ApiError; infrastructure
// failures reject with the Go error's message. Neither is converted into a
// response shape anywhere — the toast policy and the sweep classifier read
// the error where it is thrown.
//
// Update decoding: `""` is a real value (it clears the nullable columns —
// size, dates), so the update builders write it explicitly rather than
// skipping it; the create side omits what it did not parse.
//
// The adapter reads tasks/goals from the store, writes through the one
// write helper, and owns the modal-target state and the toast policy.
// Gesture intents that pure resolution covers (indent/outdent, tree drop,
// move palette) run the lib/actions resolvers first — the wire only ever
// sees resolved requests.
import { createContext, useContext, useRef, useState } from "react";
import { ApiError, completeTask, createTask, duplicateTask, moveTask, updateTask } from "@/lib/api";
import { classifyCompletionError, resolveIndent, resolveOutdent, resolveTreeDrop } from "@/lib/actions";
import { useAppStore, useGoals, useStatuses, useTasks } from "@/lib/store";
import { goalNameByID } from "@/lib/views";
import { editValuesToUpdateRequest } from "@/lib/updateFields";
import { showErrorToast } from "@/lib/notify";
import type { CreateTaskRequest, EditTaskValues, MutationResponse, TaskRecord } from "@/lib/types";

// The droppable id of the tree's bottom strip — dropping there moves the
// dragged task out to top level (the view registers the droppable; the
// semantics live in lib/actions).
export const TOP_LEVEL_DROP_ID = "top-level-drop";

// The one write helper, shared by the adapter's gestures and the capture
// composer: the call runs, its MutationResponse lands in the store (the
// history entry), and the landing's reconcile settles before the response
// returns — so a sequential writer (the paste loop, the save flow) never
// starts its next landing inside the previous one's suppressed window.
// A refusal throws as ApiError — callers whose flow depends on the outcome
// catch it, fire-and-forget callers let it reach the toast policy.
export async function write(work: () => Promise<MutationResponse>): Promise<MutationResponse> {
  const response = await work();
  await useAppStore.getState().applyMutation(response);
  return response;
}

// The save flow's failure policy: a refusal naming a field propagates —
// the deep-edit modal's form routes it inline; anything else toasts here
// and reads as a failed save (the modal stays open, nothing written).
const failSave = (err: unknown): false => {
  if (err instanceof ApiError && err.field) throw err;
  showErrorToast(err);
  return false;
};

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

/**
 * The task-actions adapter, store-direct: reads tasks/goals from the
 * store, writes through the one write helper, which applies each
 * MutationResponse back to the store — the landing is the undo entry, and
 * the background reconcile converges with the Go services' own answer.
 * Interaction state and the toast policy live here.
 */
export function useTaskActionsState() {
  const records = useTasks();
  const goals = useGoals();
  const statuses = useStatuses();

  const [sweepTarget, setSweepTarget] = useState<{ task: TaskRecord; statusID?: string } | null>(null);
  // The target carries the done status the user was aiming at: the sweep
  // retry must land on the PICKED column, not the create-default one.
  // The save flow's sweep waiter: a done-status save that hits open_children
  // parks HERE (the page prompt opens) until confirm/cancel answers it —
  // the row gesture below has no waiter and keeps its fire-and-forget path.
  const sweepWaiter = useRef<((confirmed: boolean) => void) | null>(null);
  const [moveTarget, setMoveTarget] = useState<TaskRecord | null>(null);
  const [editTarget, setEditTarget] = useState<TaskRecord | null>(null);
  const [addChildTarget, setAddChildTarget] = useState<TaskRecord | null>(null);
  const [adding, setAdding] = useState(false);

  // The toast policy lives here, spelled once: fire-and-forget handlers
  // surface failures; `add` returns the outcome. The save flow runs its
  // own policy (failSave — field refusals propagate to the modal's form).
  const attempt = (work: () => Promise<unknown>): Promise<boolean> =>
    work().then(
      () => true,
      (err: unknown) => {
        showErrorToast(err);
        return false;
      },
    );
  const fire = (work: () => Promise<unknown>): void => {
    void attempt(work);
  };

  // Create via the capture seam (the board's per-column "+"). The composer's
  // sequential threading stays in the composer; these paths create one task
  // under a known parent — optionally straight into a work status (the
  // column that owned the "+").
  const add = async (title: string, parentID?: string, statusID?: string): Promise<boolean> => {
    const clean = title.trim();
    if (!clean) return false;
    setAdding(true);
    try {
      return await attempt(async () => {
        const req: CreateTaskRequest = { title: clean };
        if (parentID) req.parent_id = parentID;
        if (statusID) req.status_id = statusID;
        await write(() => createTask(req));
      });
    } finally {
      setAdding(false);
    }
  };

  // Insertion at a point (the band's save, and the title modal's): ONE
  // create carrying before_id — the service implies the parent from that
  // sibling and takes the midpoint key, so the row lands exactly where the
  // band pointed. thenEdit hands the FRESH record from the response (never a
  // store read — the caller's props are a render behind) straight to the
  // deep-edit modal. Returns the new id; null on refusal (toast above).
  const insertAt = async (
    title: string,
    target: { beforeID?: string; parentID?: string },
    thenEdit = false,
  ): Promise<string | null> => {
    const clean = title.trim();
    if (!clean) return null;
    setAdding(true);
    try {
      const req: CreateTaskRequest = { title: clean };
      if (target.beforeID) req.before_id = target.beforeID;
      if (target.parentID) req.parent_id = target.parentID;
      const data = await write(() => createTask(req));
      if (thenEdit) setEditTarget(data.task);
      return data.task.id;
    } catch (err) {
      showErrorToast(err);
      return null;
    } finally {
      setAdding(false);
    }
  };

  // statusID is the cell or column the user aimed at — the completion lands
  // on it (the server defaults when it is absent). A task that already reads
  // display-done routes too: the completion act is idempotent server-side
  // (it keeps the instant and still moves onto the picked status), so a pick
  // on finished work changes the status instead of vanishing.
  const complete = (task: TaskRecord, statusID?: string) => {
    // Completion is deliberate, never automatic (locked design).
    fire(async () => {
      try {
        await write(() => completeTask(task.id, false, statusID));
      } catch (err) {
        // The refusal reads back as the ApiError it is, so the ported
        // classifier routes the sweep conflict to the prompt; everything
        // else throws into the toast policy.
        if (classifyCompletionError(err)) {
          setSweepTarget({ task, statusID });
          return;
        }
        throw err;
      }
    });
  };

  // The drain both gate outcomes share: claim the armed waiter, close the
  // prompt, resolve the save flow that awaits it. False = no waiter armed,
  // so the caller runs its own fallback.
  const resolveSweep = (confirmed: boolean): boolean => {
    const waiter = sweepWaiter.current;
    if (!waiter) return false;
    sweepWaiter.current = null;
    setSweepTarget(null);
    waiter(confirmed);
    return true;
  };

  const confirmSweep = () => {
    if (resolveSweep(true)) return;
    const target = sweepTarget;
    setSweepTarget(null);
    if (!target) return;
    fire(() => write(() => completeTask(target.task.id, true, target.statusID)));
  };
  const cancelSweep = () => {
    if (resolveSweep(false)) return;
    setSweepTarget(null);
  };

  // The palette is where placement happens; the row menu only opens it.
  // (The palette derives its own options from target+records — the hook
  // keeps no dead copy.)
  const move = (task: TaskRecord) => setMoveTarget(task);
  const confirmMove = (parentID: string | null) => {
    const task = moveTarget;
    setMoveTarget(null);
    if (!task) return;
    // null parent is the Go contract's top-level meaning (its repository
    // reads nil and "" the same way), so the resolved value rides as-is.
    fire(() => write(() => moveTask(task.id, { parent_id: parentID })));
  };
  const cancelMove = () => setMoveTarget(null);

  const indentToggle = (task: TaskRecord, indent: boolean) => {
    const req = indent ? resolveIndent(task, records) : resolveOutdent(task, records);
    if (req) fire(() => write(() => moveTask(task.id, req)));
  };

  // Views keep their DnD contexts; drop semantics route through the pure
  // core (cycle guard, self-drop, top-level strip all resolve to nothing).
  const treeDrop = (draggedID: string, overID: string | null) => {
    const req = resolveTreeDrop(draggedID, overID, records, TOP_LEVEL_DROP_ID);
    if (req) fire(() => write(() => moveTask(draggedID, req)));
  };

  // Kanban drag-to-status: non-Done columns change the status; drag-to-Done
  // IS completion and routes through `complete` (the view resolves which).
  const moveStatus = (task: TaskRecord, statusID: string) => {
    fire(() => write(() => updateTask(task.id, { status_id: statusID })));
  };

  // The priority cell's write: set p1–p4, or clear — the clear is its own
  // wire signal (clear_priority), mutually exclusive with priority.
  const setPriority = (task: TaskRecord, priority: number | null) => {
    fire(() => write(() => updateTask(task.id, priority === null ? { clear_priority: true } : { priority })));
  };

  // The remaining single-value cell writes: each one field; "" clears the
  // nullable columns server-side.
  const setSize = (task: TaskRecord, sizeID: string | null) => {
    fire(() => write(() => updateTask(task.id, { size_id: sizeID ?? "" })));
  };

  const setDueDate = (task: TaskRecord, date: string | null) => {
    fire(() => write(() => updateTask(task.id, { due_date: date ?? "" })));
  };

  // Goals write by NAME (the wire contract): the picker selects ids; the
  // translation lives with the write. Full replacement — [] clears every tag.
  const setGoals = (task: TaskRecord, goalNames: string[]) => {
    fire(() => write(() => updateTask(task.id, { goals: goalNames })));
  };

  // Single archive: the row only — on a parent the service dissolves it
  // (live children lift to the grandparent first); on a leaf the two
  // archive modes are the same act.
  const archive = (task: TaskRecord) => {
    fire(() => write(() => updateTask(task.id, { archived: true, dissolve: true })));
  };

  // Cascade archive: the whole subtree leaves together.
  const archiveSubtree = (task: TaskRecord) => {
    fire(() => write(() => updateTask(task.id, { archived: true })));
  };

  // Duplicate: one call — the row, or the live subtree behind the cascade
  // flag. The envelope's `created` lands the whole copy as the undo entry,
  // like every write.
  const duplicate = (task: TaskRecord, cascade: boolean) => {
    fire(() => write(() => duplicateTask(task.id, cascade)));
  };

  const editDetails = (task: TaskRecord) => setEditTarget(task);
  const closeEdit = () => setEditTarget(null);

  // Add child via the row menu's modal (the per-row form rows stay dead).
  const openAddChild = (task: TaskRecord) => setAddChildTarget(task);
  const closeAddChild = () => setAddChildTarget(null);

  // The deep-edit modal's save: the form contract → the write contract
  // (goal ids → names via the store's catalog; empty priority means clear;
  // size null → ""). Status rides its own rules (the save-flow decision):
  // unchanged → stripped (an unchanged done status would re-stamp
  // completed_at); non-done change → rides the one PATCH; done change →
  // complete FIRST (awaited), the open_children conflict opening the page's
  // sweep prompt — cancel there aborts the whole save with nothing written
  // — then the field PATCH without the status (the completion applied it).
  const saveEdit = async (task: TaskRecord, values: EditTaskValues): Promise<boolean> => {
    const nameByID = goalNameByID(goals);
    const statusChanged = values.status_id !== task.status_id;
    // A status_id reaches the form only through a pick from this same
    // catalog or a rebind of a record it lists — so this lookup can't miss
    // a done id: nothing rides the plain PATCH as done without the
    // completion first, which is the invariant the stamp depends on.
    const donePick = statusChanged && statuses.find((s) => s.id === values.status_id)?.type === "done";

    const body = editValuesToUpdateRequest(values, (id) => nameByID.get(id));
    if (!statusChanged || donePick) delete body.status_id;

    if (donePick) {
      // Complete-first: the completion carries the status. Cancel is the
      // prompt's own answer (not a failure — no toast), so it is handled
      // outside the throw-only policy; refusal failures run through
      // failSave.
      let completed: boolean;
      try {
        completed = await completeForSave(task, values.status_id);
      } catch (err) {
        return failSave(err);
      }
      if (!completed) return false;
    }
    try {
      await write(() => updateTask(task.id, body));
      return true;
    } catch (err) {
      return failSave(err);
    }
  };

  // The save flow's completion half (complete-first, awaited): sweep=false
  // first; on open_children the page prompt opens and this promise waits
  // for its answer — confirm retries sweep=true, cancel resolves false with
  // nothing written. Any other refusal throws into the caller's toast policy.
  const completeForSave = async (task: TaskRecord, statusID?: string): Promise<boolean> => {
    const send = async (sweep: boolean): Promise<ApiError | null> => {
      try {
        await write(() => completeTask(task.id, sweep, statusID));
        return null;
      } catch (err) {
        if (err instanceof ApiError) return err;
        throw err;
      }
    };

    const first = await send(false);
    if (!first) return true;
    if (!classifyCompletionError(first)) throw first;
    setSweepTarget({ task, statusID });
    const confirmed = await new Promise<boolean>((resolve) => {
      sweepWaiter.current = resolve;
    });
    if (!confirmed) return false;
    const swept = await send(true);
    if (swept) throw swept;
    return true;
  };

  return {
    add,
    adding,
    insertAt,
    complete,
    confirmSweep,
    cancelSweep,
    sweepTarget,
    move,
    moveTarget,
    confirmMove,
    cancelMove,
    indentToggle,
    treeDrop,
    moveStatus,
    setPriority,
    setSize,
    setDueDate,
    setGoals,
    archive,
    archiveSubtree,
    duplicate,
    editDetails,
    editTarget,
    closeEdit,
    addChildTarget,
    openAddChild,
    closeAddChild,
    saveEdit,
  };
}

export type TaskActions = ReturnType<typeof useTaskActionsState>;

// The one instance's home. The provider (components/TaskActionsScope.tsx)
// creates the adapter once and every page reads it from here, so there is one
// sweepTarget / editTarget in the app instead of one per mounted page — four
// copies of "the sweep prompt must be mounted wherever a completion can
// happen" become one mount that cannot be forgotten.
export const TaskActionsContext = createContext<TaskActions | null>(null);

export function useTaskActions(): TaskActions {
  const actions = useContext(TaskActionsContext);
  if (!actions) {
    throw new Error("useTaskActions must be used inside <TaskActionsScope>");
  }
  return actions;
}
