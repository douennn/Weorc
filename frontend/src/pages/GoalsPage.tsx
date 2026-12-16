import { useCallback, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Button, Group, Text } from "@mantine/core";
import { IconPlus } from "@tabler/icons-react";
import { GoalModal, GoalsView } from "@/components/GoalsView";
import { GoalReviewView } from "@/components/GoalReviewView";
import { goalActions } from "@/lib/goals";
import { useTaskActions } from "@/lib/taskActions";
import { useGoals, useStatuses, useSizes, useTasks } from "@/lib/store";

// The goals page: two modes on one URL — `?goal=<id>` IS the open goal (the review view),
// without it the card list renders under the page-owned header; the param is page state, not rooting (the sidebar never carries it, and an unknown id silently falls back to the list — unlike `?root=`, no world narrows, so nothing to announce); no task gestures live here except the deep-edit save (sweep-aware), so the sweep prompt mounts here too.
export default function GoalsPage() {
  const records = useTasks();
  const goals = useGoals();
  const sizes = useSizes();
  const statuses = useStatuses();
  // The deep-edit save is the only task write on this page — the modal a
  // row title opens. Everything else here is goal writes or navigation.
  const actions = useTaskActions();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  const goalParam = searchParams.get("goal");
  const openGoal = goalParam ? (goals.find((g) => g.id === goalParam) ?? null) : null;

  const closeGoal = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("goal");
        return next;
      },
      { preventScrollReset: true },
    );
  }, [setSearchParams]);

  return (
    <div data-testid="page-goals" className="fill-column">
      {!openGoal && (
        <Group justify="space-between" mb="md">
          <Text fw={500} size="lg">
            Goals
          </Text>
          <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setCreating(true)} data-testid="new-goal-button">
            New goal
          </Button>
        </Group>
      )}
      <div className="fill-scroll">
        {openGoal ? (
          <GoalReviewView
            goal={openGoal}
            records={records}
            goals={goals}
            sizes={sizes}
            statuses={statuses}
            onUpdate={goalActions.update}
            onSaveEdit={actions.saveEdit}
            onArchive={actions.archive}
            onNavigate={navigate}
            onBack={closeGoal}
          />
        ) : (
          <GoalsView records={records} goals={goals} goalActions={goalActions} onCreate={() => setCreating(true)} />
        )}
      </div>
      {creating && (
        <GoalModal
          goal={null}
          onClose={() => setCreating(false)}
          onSave={async (values) => {
            const ok = await goalActions.create({ name: values.name, color: values.color });
            if (ok) setCreating(false);
          }}
        />
      )}
    </div>
  );
}
