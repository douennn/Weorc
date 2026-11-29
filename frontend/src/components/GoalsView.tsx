import { useMemo, useState } from "react";
import { Link } from "react-router";
import {
  ActionIcon,
  Badge,
  Button,
  ColorInput,
  Group,
  Menu,
  Modal,
  Paper,
  RingProgress,
  Text,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { IconDots, IconPencil, IconTarget, IconTrash } from "@tabler/icons-react";
import { ConfirmModal } from "@/components/ConfirmModal";
import { FirstRun } from "@/components/FirstRun";
import type { Goal, TaskRecord } from "@/lib/types";
import type { GoalActions } from "@/lib/goals";
import { todayLocal } from "@/lib/day";
import { goalStats, goalHref } from "@/lib/views";
import { showFailure } from "@/lib/notify";
import classes from "./GoalsView.module.css";

interface GoalsViewProps {
  records: TaskRecord[];
  goals: Goal[];
  /** The goal module's writes — non-field failures toast behind them. */
  goalActions: GoalActions;
  /** Opens the page's create modal — the first-run welcome's CTA. */
  onCreate: () => void;
}

// Goals: colored tags, never containers. An aggregate hero answers "how
// far is the whole goal world", then each card is the generated summary
// alone — ring meter + percentage, badge (with an overdue chip when a
// tagged task is past due), done/total/to-go count, the goal's notes
// excerpt, ⋮ (edit/delete). No task rows live here: this page reviews
// goals, it does not complete or untag work; the goal's own view carries
// the review. The page owns the header and the create modal; this view
// owns the cards and the edit modal behind ⋮. The whole card opens the
// goal's review page (the stretched link); the kanban and tree badges
// carry the uniform badge rule on their surfaces.
export function GoalsView({ records, goals, goalActions, onCreate }: GoalsViewProps) {
  const [editing, setEditing] = useState<Goal | null>(null);
  const [deleting, setDeleting] = useState<Goal | null>(null);
  // Derived once per records/goals change rather than once per goal per
  // render: goalStats folds over every record, so the list was doing
  // goals × records work on every render of this page. The overdue count
  // reads the same calendar-day seam the ladder does.
  const today = todayLocal();
  const cards = useMemo(
    () =>
      goals.map((goal) => {
        const stats = goalStats(records, goal.id);
        const pct = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;
        const overdue = stats.tagged.filter(
          (r) => !r.is_display_done && r.due_date != null && r.due_date !== "" && r.due_date < today,
        ).length;
        return { goal, stats, pct, overdue };
      }),
    [records, goals, today],
  );
  // The hero's task line counts TASKS: a task carrying two goals is one task.
  // The cards below sum per goal — that is their point (the Performance
  // page's goal rows carry the multi-tag disclaimer) — but a headline labelled
  // "Tasks done" must count tasks, or every double-tagged task inflates it.
  const heroTasks = useMemo(() => {
    let total = 0;
    let done = 0;
    for (const record of records) {
      if ((record.goals ?? []).length === 0) continue;
      total += 1;
      if (record.is_display_done) done += 1;
    }
    return { done, total };
  }, [records]);
  const hero = [
    { label: "Goals", value: String(cards.length) },
    { label: "Tasks done", value: `${heroTasks.done}/${heroTasks.total}` },
    { label: "In progress", value: String(cards.filter((c) => c.stats.total > 0 && c.stats.done < c.stats.total).length) },
    { label: "Complete", value: String(cards.filter((c) => c.stats.total > 0 && c.stats.done === c.stats.total).length) },
  ];

  return (
    <div className={classes.view} data-testid="goals-view">
      {goals.length === 0 ? (
        <FirstRun
          icon={<IconTarget size={28} stroke={1.5} style={{ color: "var(--mantine-color-dimmed)" }} />}
          title="No goals yet"
          line="Goals are tags on your tasks — create one, then tag tasks with it."
          cta="Create your first goal"
          onCta={onCreate}
          testid="goals-empty"
        />
      ) : (
        <>
          <Paper withBorder p="md" className={classes.hero} data-testid="goals-hero">
            <Group gap="xl">
              {hero.map((stat) => (
                <div key={stat.label}>
                  <Text size="xs" c="dimmed" tt="uppercase">
                    {stat.label}
                  </Text>
                  <Text fw={700} size="xl">
                    {stat.value}
                  </Text>
                </div>
              ))}
            </Group>
          </Paper>
          <div className={classes.grid}>
            {cards.map(({ goal, stats, pct, overdue }) => (
              <Paper key={goal.id} p="md" withBorder className={classes.card} data-testid="goal-card" data-goal={goal.name}>
                {/* Stretched link: clicking anywhere that isn't a control
                    opens the goal's review page; keyboard users get it as
                    the card's first stop. */}
                <Link
                  to={goalHref(goal.id)}
                  className={classes.cardLink}
                  aria-label={`Open ${goal.name} review`}
                  data-testid="goal-card-link"
                />
                <Group gap="md" wrap="nowrap" align="center">
                  <RingProgress
                    size={92}
                    thickness={8}
                    sections={[{ value: pct, color: goal.color || "gray" }]}
                    label={
                      <Text size="sm" fw={700} ta="center">
                        {pct}%
                      </Text>
                    }
                    data-testid="goal-progress"
                  />
                  <div className={classes.cardBody}>
                    <div className={classes.cardHeader}>
                      <Group gap="xs" wrap="nowrap">
                        <Badge color={goal.color || "gray"} size="lg" data-testid="goal-badge">
                          {goal.name}
                        </Badge>
                        {overdue > 0 && (
                          <Badge color="red" variant="light" size="sm" data-testid="goal-overdue">
                            {overdue} overdue
                          </Badge>
                        )}
                      </Group>
                      <Menu position="bottom-end" shadow="md" width={140}>
                        <Menu.Target>
                          <ActionIcon
                            size="sm"
                            variant="subtle"
                            color="gray"
                            aria-label={`Actions for goal ${goal.name}`}
                            data-testid="goal-menu"
                            className={classes.cardControl}
                          >
                            <IconDots size={14} />
                          </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item
                            leftSection={<IconPencil size={14} />}
                            onClick={() => setEditing(goal)}
                            data-testid="goal-edit"
                          >
                            Edit
                          </Menu.Item>
                          <Menu.Divider />
                          <Menu.Item
                            leftSection={<IconTrash size={14} />}
                            color="red"
                            onClick={() => setDeleting(goal)}
                            data-testid="goal-delete"
                          >
                            Delete
                          </Menu.Item>
                        </Menu.Dropdown>
                      </Menu>
                    </div>
                    <Text size="sm" c="dimmed" data-testid="goal-count">
                      {stats.done}/{stats.total} done · {stats.total - stats.done} to go
                    </Text>
                    {goal.notes && (
                      <Text size="xs" c="dimmed" mt={4} lineClamp={2} data-testid="goal-notes">
                        {goal.notes}
                      </Text>
                    )}
                  </div>
                </Group>
              </Paper>
            ))}
          </div>
        </>
      )}

      {deleting && (
        <ConfirmModal
          opened
          onClose={() => setDeleting(null)}
          title="Delete goal"
          message={
            <Text size="sm">
              Delete "{deleting.name}"? Tasks carrying it will be untagged.
            </Text>
          }
          confirmLabel="Delete"
          confirmColor="red"
          cancelTestId="goal-delete-cancel"
          confirmTestId="goal-delete-confirm"
          onConfirm={async () => {
            // The write lands (and its undo toast appears) before the
            // gate closes — a refusal keeps the gate open to retry.
            const ok = await goalActions.remove(deleting.id, deleting.name);
            if (ok) setDeleting(null);
          }}
        />
      )}

      {editing && (
        <GoalModal
          goal={editing}
          onClose={() => setEditing(null)}
          onSave={async (values) => {
            // A field refusal throws through to the modal's form; only a
            // landed write closes it.
            const ok = await goalActions.update(editing.id, { name: values.name, color: values.color });
            if (ok) setEditing(null);
          }}
        />
      )}
    </div>
  );
}

// GoalModal: create/edit a tag — Mantine useForm, on-blur validation, inline
// errors (standing preference). Shared between the page's create flow and
// this view's edit flow.
export function GoalModal({
  goal,
  onClose,
  onSave,
}: {
  goal: Goal | null;
  onClose: () => void;
  onSave: (values: { name: string; color: string }) => Promise<void>;
}) {
  const form = useForm({
    mode: "uncontrolled",
    initialValues: {
      name: goal?.name ?? "",
      color: goal?.color || "#4caf50",
    },
    validate: {
      name: (value: string) => (value.trim() ? null : "Name is required"),
    },
    validateInputOnBlur: true,
  });
  const [submitting, setSubmitting] = useState(false);

  return (
    <Modal opened onClose={onClose} title={goal ? "Edit goal" : "New goal"} centered>
      <form
        data-testid="goal-form"
        onSubmit={form.onSubmit(async (values) => {
          // One save at a time: Enter re-fires while the spinner is up.
          if (submitting) return;
          setSubmitting(true);
          try {
            await onSave(values);
          } catch (err) {
            showFailure(err, form);
          } finally {
            setSubmitting(false);
          }
        })}
      >
        <div className={classes.modalForm}>
          <TextInput
            label="Name"
            placeholder="e.g. Health, Work, Home"
            key={form.key("name")}
            {...form.getInputProps("name")}
            data-testid="goal-name-input"
          />
          <ColorInput
            label="Color"
            key={form.key("color")}
            {...form.getInputProps("color")}
            data-testid="goal-color-input"
          />
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting} data-testid="goal-save">
              {goal ? "Save" : "Create"}
            </Button>
          </Group>
        </div>
      </form>
    </Modal>
  );
}
