import { useState } from "react";
import { ActionIcon, Anchor, Badge, Button, Group, Text, Textarea, UnstyledButton } from "@mantine/core";
import { IconArrowLeft, IconChevronDown } from "@tabler/icons-react";
import { EditTaskModalHost } from "@/components/EditTaskModalHost";
import { showErrorToast } from "@/lib/notify";
import { useSuccessTick } from "@/lib/successTick";
import type { EditTaskValues, Goal, Size, Status, TaskRecord, UpdateGoalRequest } from "@/lib/types";
import { goalReviewRows } from "@/lib/views";
import { plainDate } from "@/lib/day";
import classes from "./GoalReviewView.module.css";

interface GoalReviewViewProps {
  goal: Goal;
  /** The whole task set — the goal page is unrooted, tagged tasks live anywhere. */
  records: TaskRecord[];
  /** The catalogs the deep-edit modal picks from. */
  goals: Goal[];
  sizes: Size[];
  statuses: Status[];
  /** The goal module's update — one explicit save, error policy behind it. */
  onUpdate: (id: string, req: UpdateGoalRequest) => Promise<boolean>;
  /** The task-actions adapter's deep-edit save — toast policy behind it. */
  onSaveEdit: (task: TaskRecord, values: EditTaskValues) => Promise<boolean>;
  /** The modal's jump seam — the page owns the router (this view's test
   * renders it bare, so the component never reaches for navigate itself). */
  onNavigate: (path: string) => void;
  onBack: () => void;
}

// The goal's own page: what landed for it (the display-done set, same fact
// as the card's count, laid out as its hierarchy — ancestor chains jog the
// memory without claiming completion) plus the manual review, the page's
// point. Every row's title opens the deep edit — a modal, never a route
// (the standing pref) — the same way a tree title does. Management and
// creation stay on the list; this surface reviews.
export function GoalReviewView({ goal, records, goals, sizes, statuses, onUpdate, onSaveEdit, onNavigate, onBack }: GoalReviewViewProps) {
  const rows = goalReviewRows(records, goal.id);
  // Open on arrival (the jog comes first); collapsible so the review can
  // take the whole screen.
  const [completedOpen, setCompletedOpen] = useState(true);
  // The modal tracks the LIVE record — the open-time snapshot survives an
  // undo replay underneath it, exactly as the tree page does.
  const [editing, setEditing] = useState<TaskRecord | null>(null);

  return (
    <div className={classes.view} data-testid="goal-review">
      <div className={classes.header}>
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label="Back to goals"
          onClick={onBack}
          data-testid="goal-review-back"
        >
          <IconArrowLeft size={18} />
        </ActionIcon>
        <Badge color={goal.color || "gray"} size="lg" data-testid="goal-review-badge">
          {goal.name}
        </Badge>
      </div>

      <section>
        <UnstyledButton
          className={classes.sectionToggle}
          onClick={() => setCompletedOpen((open) => !open)}
          aria-expanded={completedOpen}
          aria-controls="goal-completed-list"
          data-testid="goal-completed-toggle"
        >
          <Text fw={500} size="sm">
            Completed
          </Text>
          <IconChevronDown
            size={14}
            style={{ transform: completedOpen ? undefined : "rotate(-90deg)" }}
          />
        </UnstyledButton>
        {/* The disclosure target stays mounted — aria-controls must resolve
            even while collapsed; hidden carries the collapsed state. */}
        <div className={classes.completed} id="goal-completed-list" hidden={!completedOpen}>
          {rows.length === 0 ? (
            <Text size="sm" c="dimmed" data-testid="goal-completed-empty">
              No completed tasks for this goal yet.
            </Text>
          ) : (
            rows.map((row) => (
              <div
                key={row.task.id}
                className={classes.completedRow}
                style={{ paddingLeft: row.depth * 16 }}
                data-testid={row.member ? "goal-completed-row" : "goal-context-row"}
              >
                <Anchor
                  component="button"
                  size="sm"
                  c={row.member ? undefined : "dimmed"}
                  td={row.member ? "line-through" : undefined}
                  onClick={() => setEditing(row.task)}
                  style={{ flex: 1, textAlign: "left", cursor: "pointer" }}
                  truncate
                  data-testid={`goal-task-open-${row.task.id}`}
                >
                  {row.task.title}
                </Anchor>
                {row.member && (
                  <Text size="xs" c="dimmed" className={classes.completedDate}>
                    {plainDate(row.task.completed_at) ?? "—"}
                  </Text>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      <GoalNotes key={goal.id} goal={goal} onSave={onUpdate} />

      {/* Deep edit: a modal, never a route (standing preference); the
          adapter owns the error policy. */}
      <EditTaskModalHost
        target={editing}
        records={records}
        statuses={statuses}
        goals={goals}
        sizes={sizes}
        onClose={() => setEditing(null)}
        onNavigate={onNavigate}
        save={onSaveEdit}
      />
    </div>
  );
}

// GoalNotes: the manual review area — free text, saved explicitly. The
// draft is local; a failed save keeps it dirty, a landed one rides the
// goal-world refresh back into props.
function GoalNotes({ goal, onSave }: { goal: Goal; onSave: (id: string, req: UpdateGoalRequest) => Promise<boolean> }) {
  const [value, setValue] = useState(goal.notes ?? "");
  const [saving, setSaving] = useState(false);
  const tick = useSuccessTick();
  const dirty = value !== (goal.notes ?? "");

  async function save(): Promise<boolean> {
    setSaving(true);
    try {
      // The module's own outcome — false means it already toasted.
      return await onSave(goal.id, { notes: value });
    } catch (err) {
      // No form owns this write — a field refusal has nowhere to land.
      showErrorToast(err);
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="goal-notes" className={classes.notes}>
      <Text size="xs" c="dimmed">
        Review notes — free text for stakeholder / management review
      </Text>
      <Textarea
        value={value}
        onChange={(e) => setValue(e.currentTarget.value)}
        minRows={8}
        autosize
        maxRows={20}
        placeholder="How is it going? What has been the value add? Issues? Lessons learned"
        data-testid="goal-notes-input"
      />
      <Group justify="flex-end">
        <Button
          size="xs"
          onClick={() => void tick.run(save)}
          disabled={!dirty || tick.ticking}
          loading={saving}
          color={tick.ticking ? "green" : undefined}
          data-testid="goal-notes-save"
        >
          {tick.check ?? "Save notes"}
        </Button>
      </Group>
    </div>
  );
}
