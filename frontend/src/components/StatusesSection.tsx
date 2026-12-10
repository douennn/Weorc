import { useState } from "react";
import {
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  Badge,
  Button,
  ColorInput,
  Collapse,
  Group,
  Select,
  Switch,
  Text,
  Textarea,
  TextInput,
  UnstyledButton,
  VisuallyHidden,
  useMantineTheme,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import {
  IconArchive,
  IconChevronDown,
  IconChevronRight,
  IconGripVertical,
  IconPlus,
  IconRestore,
} from "@tabler/icons-react";
import { ArchiveDialog } from "@/components/ArchiveStatusDialog";
import { DragOverlayShell } from "@/components/DragOverlayShell";
import { StatusDot, StatusTooltip } from "@/components/StatusDot";
import { showErrorToast, showFailure, showSuccessToast } from "@/lib/notify";
import { statusActions, typeLabel } from "@/lib/statuses";
import { useArchivedStatuses, useStatuses, useTasks } from "@/lib/store";
import { HOLD_COLOR, statusColor, themeSwatches } from "@/lib/views";
import type { Status, StatusType } from "@/lib/types";
import classes from "./StatusesSection.module.css";

// The statuses section: every status a row on one list. Click a row to
// edit it inline; "Add status" opens a draft row at the end; the grip
// reorders (drag it, or focus it and press ↑/↓); the archive dialog moves
// the status's tasks before the row drops into the collapsed Archived
// group, where Restore returns it. Failures surface in one of two places:
// a field's refusal lands on that field in the form; every other failure
// toasts.

const TYPE_OPTIONS: { value: StatusType; label: string }[] = [
  { value: "backlog", label: "Backlog — not committed" },
  { value: "open", label: "Open — not finished" },
  { value: "done", label: "Completed — finished" },
  { value: "cancelled", label: "Cancelled — not being worked" },
];

const CAPTION =
  "Every status is a column on the Kanban board — rules read type and blocking, never names.";

interface StatusFormProps {
  /** Absent = the create draft. */
  status?: Status;
  onCancel: () => void;
  onArchive?: (status: Status) => void;
}

function StatusFormRow({ status, onCancel, onArchive }: StatusFormProps) {
  const form = useForm({
    initialValues: {
      name: status?.name ?? "",
      type: (status?.type ?? "open") as StatusType,
      blocking: status?.blocking ?? false,
      description: status?.description ?? "",
      color: status?.color ?? "",
    },
    validateInputOnBlur: true,
    validate: {
      name: (value) => (value.trim() ? null : "Name is required"),
    },
  });
  const [submitting, setSubmitting] = useState(false);
  const theme = useMantineTheme();
  const swatches = themeSwatches(theme.colors);
  // The paint the status resolves to without a custom color — Default's
  // promise — and what the field shows while the draft is empty.
  const derived = statusColor({
    ...status,
    type: form.values.type,
    blocking: form.values.blocking,
    color: "",
  });
  // The field carries the paint the status will use, so the preview and
  // the picker open on it.
  const colorValue = form.values.color || derived;
  // Only a real change is written back: the picker restores the value on
  // blur, and a paint equal to the derived one is Default rather than a
  // pin — pinning it would stop the status recoloring with its type.
  const setColor = (value: string) => {
    if (value === colorValue) return;
    // forceUpdate: false keeps form.key("color") stable — a bump remounts
    // the input and drops the typing that caused it.
    form.setFieldValue("color", value === derived ? "" : value, { forceUpdate: false });
  };

  const submit = async (values: typeof form.values) => {
    // One save at a time: Enter re-fires while the spinner is up.
    if (submitting) return;
    const name = values.name.trim();
    setSubmitting(true);
    try {
      if (status) {
        await statusActions.update(status.id, {
          name,
          type: values.type,
          blocking: values.blocking,
          description: values.description,
          color: values.color,
        });
        showSuccessToast(`Saved "${name}"`);
      } else {
        await statusActions.create({
          name,
          type: values.type,
          blocking: values.blocking,
          description: values.description,
          color: values.color,
        });
        showSuccessToast(`Added "${name}"`);
      }
      onCancel();
    } catch (err) {
      // The one router: a refusal this form owns lands on its field (the
      // duplicate name, the blocking×done rule); anything else toasts.
      showFailure(err, form);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={form.onSubmit(submit)} className={classes.form} data-testid="status-form">
      <Group align="flex-start" grow gap="xs">
        <TextInput
          label="Name"
          size="sm"
          data-testid="status-name"
          autoFocus={!status}
          key={form.key("name")}
          {...form.getInputProps("name")}
        />
        <Select
          label="Type"
          size="sm"
          data-testid="status-type"
          allowDeselect={false}
          data={TYPE_OPTIONS}
          key={form.key("type")}
          {...form.getInputProps("type")}
          renderOption={({ option }) => (
            <span data-testid={`status-type-option-${option.value}`}>{option.label}</span>
          )}
          onChange={(value) => {
            form.setFieldValue("type", (value ?? "open") as StatusType);
            // Leaving a holding-capable lifecycle (Open and Backlog) never
            // offers the server-refused combo (blocking lives on those two):
            // the switch clears and stays locked off them.
            if (value !== "open" && value !== "backlog" && form.values.blocking) form.setFieldValue("blocking", false);
          }}
        />
      </Group>
      <Textarea
        label="Description"
        description="Shown on hover over the status's dot."
        size="sm"
        minRows={2}
        autosize
        data-testid="status-description"
        key={form.key("description")}
        {...form.getInputProps("description")}
      />
      <Group align="flex-end" gap="xs">
        <ColorInput
          label="Color"
          description="Default clears back to the derived lifecycle color."
          size="sm"
          style={{ flex: 1 }}
          swatches={swatches}
          swatchesPerRow={7}
          data-testid="status-color"
          key={form.key("color")}
          {...form.getInputProps("color")}
          value={colorValue}
          onChange={setColor}
        />
        <Button
          variant="default"
          size="sm"
          onClick={() => form.setFieldValue("color", "")}
          data-testid="status-color-default"
        >
          Default
        </Button>
      </Group>
      <Switch
        label="Holds subtree"
        description="Descendants show the Blocked chip and stay out of Next-up."
        size="sm"
        disabled={form.values.type !== "open" && form.values.type !== "backlog"}
        data-testid="status-blocking"
        checked={form.values.blocking}
        onChange={(event) => form.setFieldValue("blocking", event.currentTarget.checked)}
      />
      <Group justify="space-between">
        {status && onArchive ? (
          <Button
            variant="outline"
            color="red"
            size="xs"
            leftSection={<IconArchive size={14} />}
            onClick={() => onArchive(status)}
            data-testid="status-archive"
          >
            Archive
          </Button>
        ) : (
          <span />
        )}
        <Group gap="xs">
          <Button variant="subtle" size="xs" onClick={onCancel} data-testid="status-cancel">
            Cancel
          </Button>
          <Button type="submit" size="xs" loading={submitting} data-testid="status-save">
            Save
          </Button>
        </Group>
      </Group>
    </form>
  );
}

interface LiveStatusRowProps {
  status: Status;
  onEdit: () => void;
  /** The grip's keyboard reorder (↑/↓) — hand-rolled, house pattern: custom
   * keys, pointer sensors only (no KeyboardSensor anywhere in the app). */
  onMoveBy: (id: string, delta: number) => void;
  /** One reorder in flight — the grip is disabled so a second press is
   *  refused visibly instead of posting the order the stale list computes. */
  reordering: boolean;
}

// The live row's plumbing: the dnd-kit pair, its drag-local states, and
// the grip's keyboard reorder. The overlay's face renders with none of it.
interface StatusRowDrag {
  rowRef: (el: HTMLDivElement | null) => void;
  over: boolean;
  gripRef: (el: HTMLButtonElement | null) => void;
  listeners: ReturnType<typeof useDraggable>["listeners"];
  attributes: ReturnType<typeof useDraggable>["attributes"];
  dimmed: boolean;
  reordering: boolean;
  onMoveBy: (id: string, delta: number) => void;
}

// StatusRowFace: LiveStatusRow's presentational half, the overlay's copy — a same-id
// copy renders silently inert since dnd-kit 5.0.0: dead listeners, default role=button/tabIndex=0.
function StatusRowFace({ status, onEdit, drag }: { status: Status; onEdit?: () => void; drag?: StatusRowDrag }) {
  const moveBy = drag?.onMoveBy;
  return (
    <div
      ref={drag?.rowRef}
      className={classes.row}
      data-testid={`status-row-${status.id}`}
      // Production seam: the overlay measures the row rect at drag start.
      data-status-row
      data-dragover={drag?.over ? "" : undefined}
      style={{ opacity: drag?.dimmed ? 0.4 : undefined }}
    >
      <button
        ref={drag?.gripRef}
        {...drag?.listeners}
        {...drag?.attributes}
        type="button"
        disabled={drag?.reordering}
        className={classes.grip}
        aria-label={`Reorder ${status.name}`}
        data-testid={`status-grip-${status.id}`}
        onKeyDown={
          moveBy
            ? (e) => {
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  moveBy(status.id, -1);
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  moveBy(status.id, 1);
                }
              }
            : undefined
        }
      >
        <IconGripVertical size={16} />
      </button>
      <UnstyledButton className={classes.rowMain} onClick={onEdit} data-testid={`status-edit-${status.id}`}>
        <StatusTooltip status={status}>
          <StatusDot color={statusColor(status)} />
        </StatusTooltip>
        <Text size="sm" fw={500} className={classes.name}>
          {status.name}
        </Text>
        <Text size="xs" c="dimmed">
          {typeLabel(status.type)}
        </Text>
        {status.blocking && (
          <Badge color={HOLD_COLOR} variant="light" size="xs">
            Holds subtree
          </Badge>
        )}
      </UnstyledButton>
    </div>
  );
}

// LiveStatusRow: one reorderable row — the dnd-kit pair (droppable row,
// draggable grip with an 8px activation, handle-only like the tree and
// board). The hooks live here because dnd-kit registers through them; the
// parent owns the DndContext and the reorder policy.
function LiveStatusRow({ status, onEdit, onMoveBy, reordering }: LiveStatusRowProps) {
  const { setNodeRef, isOver } = useDroppable({ id: status.id });
  // Deliberately keeps dnd-kit's defaults (role="button", tabIndex: 0):
  // this grip answers ArrowUp/ArrowDown, so its tab stop is NOT inert — it
  // is the one handle a keyboard user can operate, unlike the tree and board
  // grips (which take a presentation role and leave the tab order).
  // Disabled while a reorder runs — the press is refused visibly:
  // against a stale list a second press would post the same order.
  const { setNodeRef: setGripRef, listeners, attributes, isDragging } = useDraggable({ id: status.id, disabled: reordering });
  return (
    <StatusRowFace
      status={status}
      onEdit={onEdit}
      drag={{
        rowRef: setNodeRef,
        over: isOver,
        gripRef: setGripRef,
        listeners,
        attributes,
        dimmed: isDragging,
        reordering,
        onMoveBy,
      }}
    />
  );
}

export function StatusesSection() {
  const statuses = useStatuses();
  const archived = useArchivedStatuses();
  const tasks = useTasks();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Status | null>(null);
  // The row lifted whole: rect + grip→row correction read from the activator
  // event at drag start (dnd-kit's own rect ref is still null in the handler).
  const [dragOverlay, setDragOverlay] = useState<{
    status: Status;
    width: number;
    height: number;
    correction: { x: number; y: number };
  } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // One reorder in flight: the store only holds the new order after the
  // server answers and the status world refreshes, so a gesture inside that
  // window computes from a stale list and posts the SAME order — the second
  // arrow press was swallowed silently and the announcement lied about it.
  // The grip is disabled meanwhile, so the refusal is
  // visible instead of silent.
  const [reordering, setReordering] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const closeForm = () => {
    setCreating(false);
    setEditingId(null);
  };

  const persistOrder = async (next: Status[], moved: string, position: number) => {
    setReordering(true);
    try {
      await statusActions.reorder(next.map((s) => s.id));
      setAnnouncement(`Moved ${moved} to position ${position} of ${next.length}`);
    } catch (err) {
      // The store keeps the old order — the list snaps back with the toast.
      showErrorToast(err);
    } finally {
      setReordering(false);
    }
  };

  const moveBy = (id: string, delta: number) => {
    if (reordering) return; // the grip is disabled while a reorder runs
    const from = statuses.findIndex((s) => s.id === id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= statuses.length) return;
    const next = [...statuses];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    void persistOrder(next, moved.name, to + 1);
  };

  const dropOn = (activeId: string, targetId: string) => {
    if (reordering) return; // the grip is disabled while a reorder runs
    const from = statuses.findIndex((s) => s.id === activeId);
    const to = statuses.findIndex((s) => s.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...statuses];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    void persistOrder(next, moved.name, to + 1);
  };

  const restore = async (status: Status) => {
    try {
      await statusActions.restore(status.id);
    } catch (err) {
      // A name taken while archived refuses with the server's copy.
      showErrorToast(err);
    }
  };

  return (
    <section data-testid="statuses-section">
      <Group justify="space-between" mb={4}>
        <Text fw={600} size="sm">
          Statuses
        </Text>
        <Button
          size="xs"
          leftSection={<IconPlus size={14} />}
          onClick={() => {
            setEditingId(null);
            setCreating(true);
          }}
          data-testid="add-status"
        >
          Add status
        </Button>
      </Group>
      <Text size="xs" c="dimmed" mb="sm">
        {CAPTION}
      </Text>

      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        // Always re-measure at drag time — the house rule from the tree
        // (its height must be fresh at drop time).
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragStart={(event) => {
          const status = statuses.find((s) => s.id === String(event.active.id));
          const target = event.activatorEvent.target as Element | null;
          const row = target?.closest?.("[data-status-row]") as HTMLElement | null;
          const gripRect = (target?.closest?.("button") as HTMLElement | null)?.getBoundingClientRect();
          const rowRect = row?.getBoundingClientRect();
          setDragOverlay(
            status && rowRect && gripRect
              ? {
                  status,
                  width: Math.round(rowRect.width),
                  height: Math.round(rowRect.height),
                  correction: {
                    x: Math.round(rowRect.left - gripRect.left),
                    y: Math.round(rowRect.top - gripRect.top),
                  },
                }
              : null,
          );
        }}
        onDragEnd={(event) => {
          setDragOverlay(null);
          if (event.over) dropOn(String(event.active.id), String(event.over.id));
        }}
        onDragCancel={() => setDragOverlay(null)}
      >
      <div className={classes.list}>
        {statuses.map((status) =>
          editingId === status.id ? (
            <div className={classes.row} key={status.id}>
              <StatusFormRow status={status} onCancel={closeForm} onArchive={setArchiveTarget} />
            </div>
          ) : (
            <LiveStatusRow
              key={status.id}
              status={status}
              reordering={reordering}
              onEdit={() => {
                setCreating(false);
                setEditingId(status.id);
              }}
              onMoveBy={moveBy}
            />
          ),
        )}
        {creating && (
          <div className={classes.row} data-testid="status-draft">
            <StatusFormRow onCancel={closeForm} onArchive={setArchiveTarget} />
          </div>
        )}
      </div>
      <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
        {dragOverlay && (
          <DragOverlayShell testid="status-row-drag-overlay" width={dragOverlay.width} height={dragOverlay.height} correction={dragOverlay.correction}>
            <StatusRowFace status={dragOverlay.status} />
          </DragOverlayShell>
        )}
      </DragOverlay>
      </DndContext>

      <VisuallyHidden aria-live="polite" data-testid="reorder-announcer">
        {announcement}
      </VisuallyHidden>

      {archived.length > 0 && (
        <div className={classes.archivedGroup}>
          <UnstyledButton
            className={classes.archivedToggle}
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            data-testid="archived-toggle"
          >
            {showArchived ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
            <Text size="xs" fw={500}>
              Archived ({archived.length})
            </Text>
          </UnstyledButton>
          <Collapse expanded={showArchived}>
            <div className={classes.list}>
              {archived.map((status) => (
                <div className={classes.row} key={status.id} data-testid={`archived-row-${status.id}`}>
                  <StatusTooltip status={status}>
                    <StatusDot color={statusColor(status)} />
                  </StatusTooltip>
                  <Text size="sm" className={classes.name}>
                    {status.name}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {typeLabel(status.type)}
                  </Text>
                  <Button
                    size="xs"
                    variant="subtle"
                    ml="auto"
                    leftSection={<IconRestore size={14} />}
                    onClick={() => void restore(status)}
                    data-testid={`restore-status-${status.id}`}
                  >
                    Restore
                  </Button>
                </div>
              ))}
            </div>
          </Collapse>
        </div>
      )}

      {archiveTarget && (
        <ArchiveDialog
          status={archiveTarget}
          live={statuses}
          taskCount={tasks.filter((t) => t.status_id === archiveTarget.id).length}
          onClose={() => setArchiveTarget(null)}
          onArchived={() => {
            setArchiveTarget(null);
            setEditingId(null);
          }}
        />
      )}
    </section>
  );
}
