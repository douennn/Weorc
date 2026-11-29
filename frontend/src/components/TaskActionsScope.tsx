import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { useGoals, useSizes, useStatuses, useTasks } from "@/lib/store";
import { TaskActionsContext, useTaskActionsState } from "@/lib/taskActions";
import { EditTaskModalHost } from "@/components/EditTaskModalHost";
import { SweepPromptModal } from "@/components/SweepPromptModal";

// The task-write adapter's one home: created once, provided to every page, and
// the mount point for the two modals it drives.
//
// Both modals used to be mounted by each page that could open them, guarded
// only by comments — miss the sweep prompt on a surface and a parent's
// complete silently does nothing (GoalsPage's comment spelled that failure
// out). Mounting them here makes the invariant structural: there is one
// prompt and one adapter-driven edit host, and a fifth view gets both by
// rendering inside this scope.
//
// Modal lifetime follows the ruling on ticket 09: an open modal SURVIVES a
// view change (this scope outlives every page), so a browser back/forward
// with the edit dialog open no longer discards typed edits, and the sweep
// prompt's waiter is answered by the user rather than orphaned by an unmount.
// Mantine's Modal renders in a portal, so mounting here does not move either
// dialog visually.
//
// GoalReviewView is deliberately NOT covered: it opens its deep-edit modal
// from its own surface-local state (its test renders it bare, by design), and
// its Back arrow is a deliberate exit rather than an incidental navigation.
export function TaskActionsScope({ children }: { children: ReactNode }) {
  const actions = useTaskActionsState();
  const navigate = useNavigate();
  const records = useTasks();
  const statuses = useStatuses();
  const goals = useGoals();
  const sizes = useSizes();

  return (
    <TaskActionsContext.Provider value={actions}>
      {children}
      <SweepPromptModal
        task={actions.sweepTarget?.task ?? null}
        onCancel={actions.cancelSweep}
        onConfirm={actions.confirmSweep}
      />
      <EditTaskModalHost
        target={actions.editTarget}
        records={records}
        statuses={statuses}
        goals={goals}
        sizes={sizes}
        onClose={actions.closeEdit}
        onNavigate={navigate}
        save={actions.saveEdit}
      />
    </TaskActionsContext.Provider>
  );
}
