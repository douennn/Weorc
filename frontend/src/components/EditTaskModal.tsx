import { useEffect, useRef, useState } from "react";
import { ActionIcon, Breadcrumbs, Button, Grid, Group, Modal, MultiSelect, Select, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { DatePickerInput } from "@mantine/dates";
import { useForm } from "@mantine/form";
import { IconArrowDown, IconLayoutKanban, IconListTree, IconTrash, IconX } from "@tabler/icons-react";
import { WorkLogSection } from "@/components/WorkLogSection";
import { WorkNotes } from "@/components/WorkNotes";
import { StatusDot, StatusTooltip, TaskStatusDot } from "@/components/StatusDot";
import { ConfirmModal } from "@/components/ConfirmModal";
import { UndoRedoButtons } from "@/components/UndoRedoButtons";
import { duePresets, localDateLabel } from "@/lib/day";
import { showFailure } from "@/lib/notify";
import { statusColor } from "@/lib/views";
import { useRefocusOnOpen } from "@/lib/focus";
import type { RootView } from "@/lib/rootParam";
import classes from "./EditTaskModal.module.css";
import type { EditTaskValues, Goal, Size, Status, TaskRecord } from "@/lib/types";

interface EditTaskModalProps {
  task: TaskRecord;
  /** The parent record — resolved by the host; null/absent for a root task. Drives the
   * parent-copy buttons: a one-shot copy that fills the FIELD, save-gated like every field (Save commits, X drops). */
  parent?: TaskRecord | null;
  /** The status catalog — every status is pickable (all are own-able). */
  statuses: Status[];
  goals: Goal[];
  sizes: Size[];
  onClose: () => void;
  /** Gated jump out: root the named view at this task. The host resolves
   * the target and navigates — the modal only says which view. */
  onJump: (view: RootView) => void;
  onSave: (values: EditTaskValues, thenClose: boolean) => Promise<void>;
  /** Archives the task; the host closes the modal once the write lands. */
  onArchive: () => Promise<void>;
}

// The form's view of the task's fields — THE one spelling of the form's shape: a field
// added here is gated and rebound by construction (no list to extend).
const initialFromTask = (task: TaskRecord) => ({
  title: task.title,
  description: task.description ?? "",
  status_id: task.status_id,
  priority: task.priority !== undefined ? String(task.priority) : null,
  due_date: task.due_date ?? "",
  goals: (task.goals ?? []).map((g) => g.id),
  size_id: task.size_id ?? null,
});

type FormShape = ReturnType<typeof initialFromTask>;

// EditTaskModal: the deep edit — Mantine useForm, on-blur validation, inline errors. Actions
// live in the modal header: a dirty jump never drops typed edits silently.

// ParentCopyButton: the parent's value AS the copy button — display and copy are one element
// (no prefix; the down arrow says where it comes from); the fixed 70/30 split reads as one form line with the input.
function ParentCopyButton({
  value,
  onCopy,
  testid,
  copyTestid,
  ariaLabel,
}: {
  value: string;
  onCopy: () => void;
  testid: string;
  copyTestid: string;
  ariaLabel: string;
}) {
  return (
    <Group gap={6} wrap="nowrap" style={{ flex: "0 0 30%" }} data-testid={testid}>
      <Button
        // yellow/light = the repo's attention idiom: a suggestion worth noticing, not a filled
        // block shouting over the inputs it sits beside.
        variant="light"
        color="yellow"
        // sm = 2.25rem — the exact height of the sm inputs it sits beside,
        // so the pair reads as one form line.
        size="sm"
        onClick={onCopy}
        title={ariaLabel}
        data-testid={copyTestid}
        aria-label={ariaLabel}
        style={{ width: "100%" }}
        rightSection={<IconArrowDown size={14} />}
        styles={{ label: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }}
      >
        {value}
      </Button>
    </Group>
  );
}

function sameGoals(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

// fieldEq: the shape's equality — goals compare order-wise (a reordered but identical tag
// set is not a content change); the key check is the one special case both folds inherit.
function fieldEq(key: keyof FormShape, a: FormShape[keyof FormShape], b: FormShape[keyof FormShape]): boolean {
  if (key === "goals") return sameGoals(a as string[], b as string[]);
  return a === b;
}

// sameFormContent: the dirty-jump gate — the rebind fires on a CONTENT change only:
// reference churn with identical content has nothing to rebind (rebinding would clobber captured edits after a save that failed post-landing).
function sameFormContent(a: FormShape, b: FormShape): boolean {
  return (Object.keys(a) as Array<keyof FormShape>).every((key) => fieldEq(key, a[key], b[key]));
}

// rebindDelta: the fields the rebind writes — a moved field follows live (undo wins over a
// stale form), a form-only edit is kept (the retry needs a failed save's unlanded fields); an empty delta is skipped — setValues would remount the keyed inputs and drop focus.
function rebindDelta(prev: FormShape, live: FormShape, form: FormShape): Partial<FormShape> {
  const delta: Partial<FormShape> = {};
  for (const key of Object.keys(prev) as Array<keyof FormShape>) {
    if (!fieldEq(key, live[key], prev[key]) && !fieldEq(key, live[key], form[key])) {
      Object.assign(delta, { [key]: live[key] });
    }
  }
  return delta;
}

// The header's root jumps — compact icon buttons like the row's root
// affordance; the words ride aria-label/title.
const ROOT_JUMPS: { view: RootView; Icon: typeof IconListTree; label: string; testid: string }[] = [
  { view: "tree", Icon: IconListTree, label: "Tree", testid: "edit-root-tree" },
  { view: "kanban", Icon: IconLayoutKanban, label: "Kanban", testid: "edit-root-kanban" },
];

export function EditTaskModal({ task, parent, statuses, goals, sizes, onClose, onJump, onSave, onArchive }: EditTaskModalProps) {
  const form = useForm({
    mode: "uncontrolled",
    initialValues: initialFromTask(task),
    validate: {
      title: (value: string) => (value.trim() ? null : "Title is required"),
      priority: (value: string | null) => {
        if (value === null || value === "") return null;
        const n = Number(value);
        return n >= 1 && n <= 4 ? null : "Priority is p1–p4";
      },
    },
    validateInputOnBlur: true,
  });

  // Undo/redo under the open modal changes the live task: an uncontrolled form never
  // re-reads initialValues and reset() would restore the ORIGINAL snapshot (the values undo replaced) — so the effect rebinds only the fields rebindDelta marks; the null check skips the mount run.
  const prevForm = useRef<FormShape | null>(null);
  const { setValues, values } = form;
  // Which button sent the current save — one save at a time, and only that button spins.
  const [saving, setSaving] = useState<"save" | "save-close" | null>(null);
  useEffect(() => {
    const next = initialFromTask(task);
    if (prevForm.current) {
      const delta = rebindDelta(prevForm.current, next, values);
      if (Object.keys(delta).length > 0) setValues(delta);
    }
    prevForm.current = next;
  }, [task, values, setValues]);

  // The title takes focus on open and keeps it: a modal opened from the row menu loses the
  // race to that menu's late focus return (10ms after the autofocus pass) — the refocus seam re-takes it once that settles.
  const titleRef = useRef<HTMLInputElement>(null);
  useRefocusOnOpen(titleRef);

  // The pending jump: the ask overlays the modal, so Escape/outside-click cancel IT — Mantine
  // listens for Escape per open modal on window, hence closeOnEscape is gated while this is set.
  const [pendingJump, setPendingJump] = useState<RootView | null>(null);

  // Ungated jump: same-route navigation (/tree → /tree?root=x) keeps the page and this modal
  // mounted; onClose is what actually closes it.
  const jump = (view: RootView) => {
    onClose();
    onJump(view);
  };

  // The gate: dirty = the rebind's own comparison (sameFormContent), not Mantine's isDirty:
  // its snapshot is only taken at initialize/resetDirty, so the undo-rebind's setValues would leave a pristine-but-rebound form reading dirty.
  const requestJump = (view: RootView) => {
    if (!sameFormContent(initialFromTask(task), form.values)) {
      setPendingJump(view);
      return;
    }
    jump(view);
  };

  const cancelJump = () => setPendingJump(null);
  const confirmJump = () => {
    const view = pendingJump;
    setPendingJump(null);
    if (view) jump(view);
  };

  // The host closes on Save & close only once the write lands, so a refusal keeps the modal up.
  const save = async (thenClose: boolean) => {
    // One save at a time: Enter re-fires while the spinner is up.
    if (saving !== null) return;
    if ((await form.validate()).hasErrors) return;
    setSaving(thenClose ? "save-close" : "save");
    try {
      await onSave(form.getValues(), thenClose);
    } catch (err) {
      // A field refusal propagates from the save seam — it lands on its field here;
      // anything unexpected toasts.
      showFailure(err, form);
    } finally {
      setSaving(null);
    }
  };

  // The status selector's dot tracks the FORM's pick: useWatchValue, not form.values —
  // getInputProps writes picks with forceUpdate:false, so an uncontrolled pick re-renders nothing on its own; the subscription is what repaints the dot.
  const pickedID = form.useWatchValue("status_id");
  const pickedStatus = statuses.find((s) => s.id === pickedID);

  // The parent suggestion bands: watched, not read at render (an uncontrolled form
  // re-renders nothing); compared against what the FORM holds (a pick matching the parent silences the hint), and the copy is save-gated so the dirty gate, undo rebind, and Save contract carry it.
  const watchedPriority = form.useWatchValue("priority");
  const watchedDue = form.useWatchValue("due_date");
  const watchedGoals = form.useWatchValue("goals");
  const parentPriority = parent?.priority;
  const parentDue = parent?.due_date ?? "";
  const parentGoals = parent?.goals ?? [];
  const parentGoalIDs = parentGoals.map((g) => g.id);
  const offerPriority =
    parentPriority !== undefined &&
    parentPriority !== null &&
    (watchedPriority === null || watchedPriority === "" || Number(watchedPriority) !== parentPriority);
  const offerDue = parentDue !== "" && parentDue !== watchedDue;
  // Goals compare as SETS (a reordered but identical tag set is not a difference to close);
  // an empty parent has nothing to offer.
  const offerGoals =
    parentGoalIDs.length > 0 &&
    !(watchedGoals.length === parentGoalIDs.length && parentGoalIDs.every((id) => watchedGoals.includes(id)));
  // The warn: a form date LATER than the parent's is a violation the line under the field
  // names (ISO dates compare lexicographically); warn, never refuse — Save always goes through.
  const dueIsLater = parentDue !== "" && watchedDue !== "" && watchedDue > parentDue;
  const copyPriority = () => {
    if (parentPriority !== undefined && parentPriority !== null) form.setFieldValue("priority", String(parentPriority));
  };
  const copyDue = () => form.setFieldValue("due_date", parentDue);
  const copyGoals = () => form.setFieldValue("goals", parentGoalIDs);

  return (
    <>
      <Modal
        opened
        onClose={onClose}
        closeOnEscape={pendingJump === null}
        // The top bar: title left, actions right (the tree toolbar's shape).
        // The default close button is dropped — the X in the action row is the close affordance.
        withCloseButton={false}
        title={
          <Group justify="space-between" style={{ flex: 1 }} gap="xs" wrap="nowrap">
            <Text fw={500} size="lg">
              Edit task
            </Text>
            <Group gap="xs" wrap="nowrap">
              <ActionIcon
                variant="subtle"
                color="red"
                aria-label="Archive"
                title="Archive this task"
                data-testid="edit-archive"
                onClick={() => void onArchive()}
              >
                <IconTrash size={16} />
              </ActionIcon>
              <UndoRedoButtons testidPrefix="edit" />
              {ROOT_JUMPS.map(({ view, Icon, label, testid }) => (
                <Button
                  key={view}
                  variant="default"
                  size="xs"
                  onClick={() => requestJump(view)}
                  aria-label={`Root ${label} at ${task.title}`}
                  title={`Root ${label} at ${task.title}`}
                  data-testid={testid}
                >
                  <Icon size={16} />
                </Button>
              ))}
              <Button
                type="submit"
                form="edit-task-form"
                size="xs"
                loading={saving === "save"}
                disabled={saving !== null}
                data-testid="edit-save"
              >
                Save
              </Button>
              <Button
                variant="default"
                size="xs"
                loading={saving === "save-close"}
                disabled={saving !== null}
                onClick={() => void save(true)}
                data-testid="edit-save-close"
              >
                Save &amp; close
              </Button>
              <ActionIcon
                variant="subtle"
                color="gray"
                aria-label="Close"
                title="Close without saving"
                data-testid="edit-close"
                onClick={onClose}
              >
                <IconX size={16} />
              </ActionIcon>
            </Group>
          </Group>
        }
        centered
        size="92%"
        // Full-height columns: the body never scrolls as a whole — each column scrolls itself,
        // the scheduler gets the full height; the title wrapper must stretch or the action group sits next to the title text.
        styles={{
          title: { flex: 1, minWidth: 0 },
          header: {
            // Bottom halved — the gap under the action row was pure air.
            padding: "var(--mantine-spacing-xs) var(--mantine-spacing-sm) 6px",
            minHeight: 0,
          },
          content: { height: "88vh", display: "flex", flexDirection: "column" },
          // Mantine's default body padding wastes space at this size — the
          // grid's own gap carries the separation.
          body: {
            flex: 1,
            minHeight: 0,
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
            // Top halved — with the form's own top padding above the trail, the two
            // together were the space this modal could least afford.
            padding: "6px var(--mantine-spacing-xs) var(--mantine-spacing-xs)",
          },
        }}
      >
        <form
          id="edit-task-form"
          data-testid="edit-task-form"
          onSubmit={form.onSubmit(() => save(false))}
          className="fill-column"
        >
          {/* 14-col grid: the field region takes 10 (two equal inner columns), the scheduler 4;
              the left region scrolls as one so long content never pushes the modal past its height; the inner/col classes clamp the overflowing flex line. */}
          <Grid
            columns={14}
            style={{ flex: 1, minHeight: 0 }}
            gap="sm"
            classNames={{ inner: classes.inner, col: classes.col }}
          >
            <Grid.Col span={{ base: 14, md: 10 }} style={{ minHeight: 0, overflowY: "auto" }}>
              <Stack gap="xs" px="xs" pt={8} pb="sm">
                {/* Absolute — the record's own breadcrumbs, not the view's root — and inert:
                    context for the fields below, not a navigation surface. */}
                {task.breadcrumbs.length > 0 && (
                  <Breadcrumbs data-testid="edit-breadcrumbs" separator="/">
                    {task.breadcrumbs.map((title, i) => (
                      <Text key={`${title}-${i}`} size="xs" c="dimmed">
                        {title}
                      </Text>
                    ))}
                    <Text size="xs" fw={700}>
                      {task.title}
                    </Text>
                  </Breadcrumbs>
                )}
                {/* The remaining inputs — two equal sub-columns. */}
                <Grid gap="xs">
                  <Grid.Col span={{ base: 12, sm: 6 }}>
                    <Stack gap="xs">
                      <TextInput
                        label="Title"
                        size="sm"
                        data-autofocus
                        ref={titleRef}
                        key={form.key("title")}
                        {...form.getInputProps("title")}
                        data-testid="edit-title"
                      />
                      <Select
                        label="Status"
                        // The placeholder is the task's own status name: it shows only when the
                        // bound id isn't in the catalog (the input renders empty) — exactly where naming it matters.
                      placeholder={task.status_name}
                        size="sm"
                        key={form.key("status_id")}
                        {...form.getInputProps("status_id")}
                        data={statuses.map((s) => ({ value: s.id, label: s.name }))}
                        // The dot vocabulary both halves: the trigger dot is the task rule (the
                        // status's colour, held overriding to orange); the options carry statusColor (custom hex wins, else done green, blocking orange, work blue).
                        leftSection={
                          <StatusTooltip status={pickedStatus}>
                            <TaskStatusDot
                              status={pickedStatus}
                              held={task.blocked || Boolean(pickedStatus?.blocking)}
                            />
                          </StatusTooltip>
                        }
                        renderOption={({ option }) => (
                          <Group gap={6} wrap="nowrap" data-testid={`edit-status-option-${option.value}`}>
                            <StatusTooltip status={statuses.find((s) => s.id === option.value)}>
                              <StatusDot color={statusColor(statuses.find((s) => s.id === option.value))} />
                            </StatusTooltip>
                            {option.label}
                          </Group>
                        )}
                        data-testid="edit-status"
                      />
                      <Select
                        label="Priority"
                        placeholder="Unset"
                        inputContainer={(children) => (
                          <Group gap={6} wrap="nowrap" align="center" style={{ minWidth: 0 }}>
                            <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
                            {offerPriority && (
                              <ParentCopyButton
                                value={`p${parentPriority}`}
                                onCopy={copyPriority}
                                testid="edit-priority-suggestion"
                                copyTestid="edit-priority-copy"
                                ariaLabel={`Copy the parent's p${parentPriority} down`}
                              />
                            )}
                          </Group>
                        )}
                        size="sm"
                        key={form.key("priority")}
                        {...form.getInputProps("priority")}
                        data={[
                          { value: "1", label: "p1" },
                          { value: "2", label: "p2" },
                          { value: "3", label: "p3" },
                          { value: "4", label: "p4" },
                        ]}
                        clearable
                        data-testid="edit-priority"
                      />
                    </Stack>
                  </Grid.Col>
                  <Grid.Col span={{ base: 12, sm: 6 }}>
                    <Stack gap="xs">
                      <MultiSelect
                        label="Goals"
                        placeholder="Tag goals"
                        inputContainer={(children) => (
                          <Group gap={6} wrap="nowrap" align="center" style={{ minWidth: 0 }}>
                            <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
                            {offerGoals && (
                              <ParentCopyButton
                                value={parentGoals.map((g) => g.name).join(", ")}
                                onCopy={copyGoals}
                                testid="edit-goals-suggestion"
                                copyTestid="edit-goals-copy"
                                ariaLabel="Copy the parent's goals down"
                              />
                            )}
                          </Group>
                        )}
                        size="sm"
                        key={form.key("goals")}
                        {...form.getInputProps("goals")}
                        data={goals.map((g) => ({ value: g.id, label: g.name }))}
                        clearable
                        data-testid="edit-goals"
                      />
                      <Select
                        label="Size"
                        placeholder="Unset"
                        size="sm"
                        key={form.key("size_id")}
                        {...form.getInputProps("size_id")}
                        data={sizes.map((s) => ({ value: s.id, label: s.name }))}
                        clearable
                        data-testid="edit-size"
                      />
                      <DatePickerInput
                        label="Due date"
                        inputContainer={(children) => (
                          <Group gap={6} wrap="nowrap" align="center" style={{ minWidth: 0 }}>
                            <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
                            {offerDue && (
                              <ParentCopyButton
                                value={localDateLabel(parentDue) ?? parentDue}
                                onCopy={copyDue}
                                testid="edit-due-suggestion"
                                copyTestid="edit-due-copy"
                                ariaLabel="Copy the parent's due date down"
                              />
                            )}
                          </Group>
                        )}
                        placeholder="Pick a date"
                        valueFormatter={({ date }) => (typeof date === "string" ? localDateLabel(date) ?? "" : "")}
                        size="sm"
                        value={form.values.due_date || null}
                        onChange={(v) => form.setFieldValue("due_date", v ?? "")}
                        // The capture grammar's phrases, one tap each — the same
                        // three words parse.ts resolves from typed capture.
                        presets={duePresets()}
                        clearable
                        data-testid="edit-due"
                      />
                      {dueIsLater && (
                        <Text size="xs" c="dimmed" data-testid="edit-due-warning">
                          — child is due after
                        </Text>
                      )}
                    </Stack>
                  </Grid.Col>
                </Grid>

                {/* The large input — spans both field columns. */}
                <Textarea
                  label="Description"
                  size="sm"
                  autosize
                  minRows={6}
                  maxRows={14}
                  placeholder="What is this task about?"
                  key={form.key("description")}
                  {...form.getInputProps("description")}
                  data-testid="edit-description"
                />

                {/* The journal, at the bottom, spanning both columns. Its buttons are Mantine's
                    default type="button", so they never submit the task form (note writes are their own seams). */}
                <WorkNotes taskID={task.id} />
              </Stack>
            </Grid.Col>

            {/* The scheduler column — full modal height; the log's controls ride outside form
                semantics (FullCalendar) or default to type="button". */}
            <Grid.Col
              span={{ base: 14, md: 4 }}
              style={{ minHeight: 0, display: "flex", flexDirection: "column" }}
            >
              <WorkLogSection taskID={task.id} />
            </Grid.Col>
          </Grid>
        </form>
      </Modal>

      {/* The dirty-jump ask: a jump must not drop typed edits silently, so
          the confirm names the loss and Cancel keeps everything. */}
      {pendingJump !== null && (
        <ConfirmModal
          opened
          onClose={cancelJump}
          title="Unsaved changes"
          message={
            <Text size="sm">
              Your changes to "{task.title}" haven&apos;t been saved. Jump to {pendingJump === "tree" ? "Tree" : "Kanban"} and
              discard them — or cancel to keep editing.
            </Text>
          }
          confirmLabel={"Discard & jump"}
          confirmColor="red"
          contentTestId="edit-root-ask"
          cancelTestId="edit-root-ask-cancel"
          confirmTestId="edit-root-ask-confirm"
          onConfirm={confirmJump}
        />
      )}
    </>
  );
}
