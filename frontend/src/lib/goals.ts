import { ApiError, createGoal, deleteGoal, unarchiveGoal, updateGoal } from "@/lib/api";
import { showErrorToast, showUndoToast } from "@/lib/notify";
import { useAppStore } from "@/lib/store";
import type { CreateGoalRequest, UpdateGoalRequest } from "@/lib/types";

// The goal module's intent handlers — direct api writes (a bare Goal / {deleted}, never a
// mutation envelope), then one suppressed refetch of the goal world: a rename or delete changes the goal objects on every task record, but a goal write is not a task gesture (nothing undoable); untag is absent — a task write riding setGoals records undo for free; non-field failures toast, field refusals propagate to the form.

async function writeGoalWorld(write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
    await useAppStore.getState().refreshGoalWorld();
    return true;
  } catch (err) {
    // A refusal naming a field belongs on the form that asked for the
    // write — it propagates; every other failure toasts here.
    if (err instanceof ApiError && err.field) throw err;
    showErrorToast(err);
    return false;
  }
}

export const goalActions = {
  create: (req: CreateGoalRequest) => writeGoalWorld(() => createGoal(req)),
  update: (id: string, req: UpdateGoalRequest) => writeGoalWorld(() => updateGoal(id, req)),
  // Delete is confirmed at the surface; the module owns the post-write toast policy: a landed
  // delete offers its undo — the toast window IS the restore surface (no archived-goal browser exists past it).
  remove: async (id: string, name: string): Promise<boolean> => {
    let ok: boolean;
    try {
      ok = await writeGoalWorld(() => deleteGoal(id));
    } catch (err) {
      // No form owns a delete — a field refusal has nowhere to land.
      showErrorToast(err);
      return false;
    }
    if (ok) {
      showUndoToast(`Deleted "${name}"`, () => {
        void (async () => {
          try {
            await unarchiveGoal(id);
            await useAppStore.getState().refreshGoalWorld();
          } catch (err) {
            showErrorToast(err);
          }
        })();
      });
    }
    return ok;
  },
};

export type GoalActions = typeof goalActions;
