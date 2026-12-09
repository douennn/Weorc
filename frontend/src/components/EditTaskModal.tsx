import { useEffect, useRef, useState } from "react";
import { Button, Grid, Group, Modal, MultiSelect, Select, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { DatePickerInput } from "@mantine/dates";
import { useForm } from "@mantine/form";
import { IconArrowDown, IconLayoutKanban, IconListTree } from "@tabler/icons-react";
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
  /** The parent record — resolved by the host (records live at its
   * layer); null/absent for a root task. Drives the parent-copy buttons:
   * the parent's own priority/due/goals shown beside the field's input
   * while they differ from what the form holds, with a one-shot copy that
   * fills the FIELD — save-gated like every other field, so Save commits
   * the copy and Cancel drops it. */
  parent?: TaskRecord | null;
  /** The status catalog — every status is pickable (all are own-able). */
  statuses: Status[];
  goals: Goal[];
  sizes: Size[];
  onClose: () => void;
  /** Gated jump out: root the named view at this task. The host resolves
   * the target and navigates — the modal only says which view. */
  onJump: (view: RootView) => void;
  onSave: (values: EditTaskValues) => Promise<void>;
}

// The form's view of the task's fields — THE one spelling of the form's
// shape: the initial bind builds from it, and sameFormContent/rebindDelta
// below fold over its keys, so a field added here is gated and rebound by
// construction (no list to extend).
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

// EditTaskModal: the deep edit — Mantine useForm, on-blur validation, inline
// errors (deep edit is a modal, never a route).
// Everything the row gestures don't cover: title, status, description,
// priority, the due date, goal tags, size — plus the Work Notes journal and the
// Work Log calendar, whose writes are immediate (never gated on Save).
// The status selector is save-gated like the other fields: the pick binds
// the form, Save writes it (the adapter routes a done pick through the
// sweep-aware complete), Cancel discards it.
// All field inputs share one size (sm) so the form reads as one system;
// the description keeps its larger writing surface. Dates are Mantine
// DatePickerInput, which binds YYYY-MM-DD strings directly (DateStringValue
// is a string), so the form's string state and the save contract stay
// plain strings.
// Actions live in the MODAL HEADER (top bar) — the placement rule's
// toolbar-class branch: a modal whose actions
// go beyond cancel/confirm gets the header, page-toolbar style; simple
// forms confirm in a centered footer. This one carries Undo/Redo (the
// session-wide stacks — same seam as the page pair), the Tree/Kanban
// root jumps, then Cancel/Save. A jump leaves only when the
// form is clean; a dirty form asks first (the ask modal below — a dirty
// jump must not drop typed edits silently). Save is type=submit wired to
// the form via the HTML form attribute — the header is outside the <form>
// element.
// Layout: at 88vh, two equal field columns (10) + a wider scheduler
// column (4 of 14); the description — the large input — spans both field
// columns. The left region scrolls as one;
// the scheduler fills the height. Stacks to one column below md.
// The title autofocuses — the row-title click lands here.
// (EditTaskValues lives in lib/types — the write module consumes it and lib
// never imports components.)

// ParentCopyButton: the parent's value AS the copy button, riding beside the
// input on its own line (the field's label stays above) — display and copy are
// one element where a dimmed value beside a separate Copy button used to sit
// under the input. The value carries no prefix: the down arrow says where it
// comes from (the parent sits above in the tree) and the button's title/aria
// spells the whole sentence. The split is a fixed 70/30 against the input (the
// sibling flexes into the rest): the pair reads as one form line, and the value
// truncates inside it — a parent's goal list runs long (the full value rides
// the title).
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
        // yellow/light = the repo's attention idiom (the stale-root alert's
        // colour+variant): a suggestion worth noticing, not a filled block
        // shouting over the inputs it sits beside.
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

// fieldEq: the shape's equality — goals compare order-wise (a reordered
// but identical tag set is not a content change); everything else is value
// equality. The key check is the one special case both folds inherit.
function fieldEq(key: keyof FormShape, a: FormShape[keyof FormShape], b: FormShape[keyof FormShape]): boolean {
  if (key === "goals") return sameGoals(a as string[], b as string[]);
  return a === b;
}

// sameFormContent: the dirty-jump gate — the rebind fires on a CONTENT
// change only: the post-write reconcile refetches every record, so
// reference churn with identical content has nothing to rebind (rebinding
// would clobber captured edits after a save that failed post-landing).
// Folds over the shape's keys, so the gate covers every form field by
// construction.
function sameFormContent(a: FormShape, b: FormShape): boolean {
  return (Object.keys(a) as Array<keyof FormShape>).every((key) => fieldEq(key, a[key], b[key]));
}

// rebindDelta: the fields the rebind writes — the live record moved the
// field since prev AND live disagrees with what the form shows. Per field:
// a moved field follows live (undo wins over a stale form); a form-only
// edit is kept (the unlanded fields of a failed save are exactly that —
// the retry needs them); live == form needs no write at all, and the
// caller skips an empty delta, because setValues would remount the keyed
// inputs and drop focus for nothing. Folds over the shape's keys with the
// shared equality, so every form field is rebound by construction.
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

export function EditTaskModal({ task, parent, statuses, goals, sizes, onClose, onJump, onSave }: EditTaskModalProps) {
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

  // Undo/redo replaying under the open modal changes the live task: rebind,
  // or Save writes the pre-undo values back — an uncontrolled form never
  // re-reads initialValues, and reset() would restore the ORIGINAL
  // snapshot (the very values undo replaced). The null check skips the
  // mount run: the inputs already bind, and re-setting them would churn focus.
  // The rebind writes only the fields rebindDelta marks — no busy deferral
  // is needed: the done-first completion lands on a status the form already
  // shows (no write), and an in-flight write captured its values at submit,
  // so nothing mid-save can be corrupted by writing live's moved fields.
  // Reference churn with unchanged content moves no field either.
  const prevForm = useRef<FormShape | null>(null);
  const { setValues, values } = form;
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const next = initialFromTask(task);
    if (prevForm.current) {
      const delta = rebindDelta(prevForm.current, next, values);
      if (Object.keys(delta).length > 0) setValues(delta);
    }
    prevForm.current = next;
  }, [task, values, setValues]);

  // The title takes focus on open and keeps it: a modal opened from the row
  // menu loses the race to that menu's late focus return (10ms, after the
  // autofocus pass) — the refocus seam re-takes it once that has settled.
  const titleRef = useRef<HTMLInputElement>(null);
  useRefocusOnOpen(titleRef);

  // The pending jump: null = no ask open. The ask overlays the modal (the
  // sweep-prompt-over-modal mount), so Escape/outside-click cancel IT, not
  // the edit modal — Mantine listens for Escape per open modal on window,
  // hence closeOnEscape on the modal below is gated while this is set.
  const [pendingJump, setPendingJump] = useState<RootView | null>(null);

  // Ungated jump: leaving matters for same-route navigation too — editTarget
  // is page-hook state, so /tree → /tree?root=x keeps the page (and this
  // modal) mounted; onClose is what actually closes it.
  const jump = (view: RootView) => {
    onClose();
    onJump(view);
  };

  // The gate: dirty = the form differs from the LIVE record — the rebind's
  // own comparison (sameFormContent), not Mantine's isDirty: its dirty
  // snapshot is only taken at initialize/resetDirty, so the undo-rebind's
  // setValues would leave a pristine-but-rebound form reading dirty.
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

  // The status selector's dot tracks the FORM's pick — a pick shows its
  // colour before Save lands it (the row's task rule over the bound id).
  // useWatchValue, not form.values: getInputProps writes picks with
  // forceUpdate:false, so an uncontrolled pick re-renders nothing on its
  // own (the first one only slips through because it flips the field's
  // dirty flag) — the subscription is what repaints the dot every time.
  const pickedID = form.useWatchValue("status_id");
  const pickedStatus = statuses.find((s) => s.id === pickedID);

  // The parent suggestion bands. Watched, not read at render: an
  // uncontrolled form re-renders nothing on its own (the status dot's
  // seam), and the comparison is against what the FORM holds — a pick
  // that matches the parent silences the hint, and the copy itself clears
  // it. Each offer is the parent's value BESIDE ITS INPUT (the
  // ParentCopyButton above, riding the field's inputContainer). The copy
  // fills the field (save-gated like every other field), so the dirty
  // gate, undo rebind, and Save contract all carry it unchanged.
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
  // Goals compare as SETS, not order-wise (sameGoals' fold is for content
  // equality): a reordered but identical tag set is not a difference to
  // close, and an empty parent has nothing to offer.
  const offerGoals =
    parentGoalIDs.length > 0 &&
    !(watchedGoals.length === parentGoalIDs.length && parentGoalIDs.every((id) => watchedGoals.includes(id)));
  // The warn: a form date LATER than the parent's is a violation the line
  // under the field names (ISO dates compare lexicographically). Annotate
  // only — the rule is warn, never refuse, so Save always goes through.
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
        // The default close button is dropped — Cancel is the close affordance.
        withCloseButton={false}
        title={
          <Group justify="space-between" style={{ flex: 1 }} gap="xs" wrap="nowrap">
            <Text fw={500} size="lg">
              Edit task
            </Text>
            <Group gap="xs" wrap="nowrap">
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
              <Button variant="subtle" size="xs" onClick={onClose} data-testid="edit-cancel">
                Cancel
              </Button>
              <Button type="submit" form="edit-task-form" size="xs" loading={busy} data-testid="edit-save">
                Save
              </Button>
            </Group>
          </Group>
        }
        centered
        size="92%"
        // Full-height columns: the body is a fixed viewport-relative box and
        // never scrolls as a whole — each column scrolls itself, and the
        // scheduler column gets the full height to show more of the day.
        // The title wrapper must stretch, or the action group sits next to
        // the title text instead of at the right edge.
        styles={{
          title: { flex: 1, minWidth: 0 },
          header: {
            padding: "var(--mantine-spacing-xs) var(--mantine-spacing-sm)",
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
            padding: "var(--mantine-spacing-xs)",
          },
        }}
      >
        <form
          id="edit-task-form"
          data-testid="edit-task-form"
          onSubmit={form.onSubmit(async (values) => {
            // One save at a time: Enter re-fires while the spinner is up.
            if (busy) return;
            setBusy(true);
            try {
              await onSave(values);
            } catch (err) {
              // A field refusal propagates from the save seam — it lands
              // on its field here; anything unexpected toasts.
              showFailure(err, form);
            } finally {
              setBusy(false);
            }
          })}
          className="fill-column"
        >
          {/* 14-col grid: the field region takes 10 (split into two equal
              inner columns), the scheduler takes 4. The left region scrolls
              as one — so long content never pushes the modal past its
              height. The inner/col classes clamp the flex line (which sizes
              to content and would overflow the modal) — see the module. */}
          <Grid
            columns={14}
            style={{ flex: 1, minHeight: 0 }}
            gap="sm"
            classNames={{ inner: classes.inner, col: classes.col }}
          >
            <Grid.Col span={{ base: 14, md: 10 }} style={{ minHeight: 0, overflowY: "auto" }}>
              <Stack gap="xs" px="xs" py="sm">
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
                        // The placeholder is the task's own status name:
                      // it shows only when the bound id isn't in the
                      // catalog (the input renders empty) — exactly where
                      // naming the current status matters.
                      placeholder={task.status_name}
                        size="sm"
                        key={form.key("status_id")}
                        {...form.getInputProps("status_id")}
                        data={statuses.map((s) => ({ value: s.id, label: s.name }))}
                        // The cell editor's dot vocabulary, both halves: the
                        // trigger dot is the task rule (the status's colour,
                        // held overriding to orange — StatusEditor's
                        // trigger); the options carry statusColor (custom
                        // hex wins, else done green, blocking orange, work
                        // blue).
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
                      <Text size="xs" c="dimmed">
                        Sizes label relative size (S/M/L/XL); parents show the subtree's size as ≈letter.
                      </Text>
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

                {/* The journal, at the bottom, spanning both columns. Its
                    buttons are Mantine's default type="button", so they never
                    submit the task form (the note writes are their own seams). */}
                <WorkNotes taskID={task.id} />
              </Stack>
            </Grid.Col>

            {/* The scheduler column — full modal height, the day grid fills
                it end to end. The log's controls ride outside form semantics
                (FullCalendar) or default to type="button". */}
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
