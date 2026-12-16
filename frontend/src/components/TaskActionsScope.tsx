import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { useGoals, useSizes, useStatuses, useTasks } from "@/lib/store";
import { TaskActionsContext, useTaskActionsState } from "@/lib/taskActions";
import { EditTaskModalHost } from "@/components/EditTaskModalHost";
import { SweepPromptModal } from "@/components/SweepPromptModal";

// The task-write adapter's one home and the mount point for the two modals it drives. Both
// must mount wherever a completion can happen — miss the sweep prompt on a surface and a parent's complete silently does nothing; an open modal SURVIVES a view change (back/forward keeps typed edits, the sweep waiter answered); GoalReviewView is deliberately NOT covered (surface-local state by design).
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
        archive={actions.archive}
      />
    </TaskActionsContext.Provider>
  );
}
