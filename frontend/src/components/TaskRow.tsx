import { memo, type ReactNode } from "react";
import { Chip, Group, Menu, Progress, Table, Text, Tooltip } from "@mantine/core";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { IconChevronRight, IconSubtask, IconGripVertical } from "@tabler/icons-react";
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";
import type { ColumnDef, ColumnId, ProtoRow } from "@/lib/table";
import { ownTerminal, sizeLetterFor, TRAILING_FRAME } from "@/lib/table";
import { dueMeta, plainDate, todayLocal } from "@/lib/day";
import { DueEditor, GoalsEditor, PriorityEditor, SizeEditor, StatusEditor } from "@/components/CellEditors";
import { BlockersTag, BlockedChip } from "@/components/HoldLabels";
import { unset } from "@/components/Unset";
import classes from "@/components/TreeTable.module.css";

/** The row's handler set — truthful intent handlers from the task-actions
 * adapter. Title gestures open the edit modal;
 * cell writes ride the granular intents. */
export interface TaskRowActions {
  /** The sweep-aware complete — the server's open_children refusal routes
   * to the prompt through the adapter, never here. Completion gestures are
   * the Status cell's done-picks only. */
  onComplete: (task: TaskRecord, statusID?: string) => void;
  /** Title click / Enter on the focused row — opens the deep-edit modal. */
  onOpenEdit: (task: TaskRecord) => void;
  /** Single archive — the row only; on a parent the server dissolves it
   * (the live children lift to the grandparent first), on a leaf it is
   * the same act as the cascade. */
  onArchive: (task: TaskRecord) => void;
  /** Cascade archive — the subtree leaves together. */
  onArchiveSubtree: (task: TaskRecord) => void;
  /** Duplicate — the row alone, or the live subtree behind the cascade
   * flag (the menu's two items). */
  onDuplicate: (task: TaskRecord, cascade: boolean) => void;
  /** Tab/Shift+Tab and the menu's Indent/Outdent — the pure core resolves
   * whether the gesture means anything before the wire sees it. The can*
   * predicates are those same resolvers' answers, so a disabled menu item
   * is exactly an unresolvable gesture (first
   * sibling/top level, made true by construction). */
  onIndentToggle: (task: TaskRecord, indent: boolean) => void;
  canIndent: (task: TaskRecord) => boolean;
  canOutdent: (task: TaskRecord) => boolean;
  /** Opens the move palette — placement happens there. */
  onMove: (task: TaskRecord) => void;
  /** Status cell: non-done picks move the status; done picks route through
   * the sweep-aware complete (the view resolves which). */
  onMoveStatus: (task: TaskRecord, statusID: string) => void;
  /** The four granular single-field intents — each one field through the
   * post-write seam; null/"" clears the nullable columns. */
  onSetPriority: (task: TaskRecord, priority: number | null) => void;
  onSetSize: (task: TaskRecord, sizeID: string | null) => void;
  onSetDueDate: (task: TaskRecord, date: string | null) => void;
  /** Goals write by NAME (the wire contract); the picker selects ids. */
  onSetGoals: (task: TaskRecord, goalNames: string[]) => void;
  /** Opens the add-child modal (the row menu's "Add child…" flow). */
  onAddChildOpen: (task: TaskRecord) => void;
  /** Opens the deep-edit modal — a modal, never a route. */
  onEditDetails: (task: TaskRecord) => void;
  /** Roots the view at this task — the tree draws its subtree as the whole
   * world. Rendered only on rows with children (a leaf has nothing to root
   * at), so it is never a disabled item. */
  onRootHere: (task: TaskRecord) => void;
}

interface RowListProps {
  /** Flat rows from lib/table.flattenVisible — depth and expansion included. */
  rows: ProtoRow[];
  /** The active field columns (lib/table.activeColumns); the frame columns
   * (leading controls, trailing menu) are added by the row itself. */
  columns: ColumnDef[];
  /** The catalogs the cell editors pick from. */
  statuses: Status[];
  sizes: Size[];
  goals: Goal[];
  /** Active search query — titles highlight their matches. */
  query: string;
  onToggleCollapse: (id: string) => void;
  actions: TaskRowActions;
  /** The row the insertion band just created — it wears the landing flash. */
  flashId?: string;
}

// The table rows. Rows render flat — children arrive
// as sibling rows from flattenVisible. Every gesture is
// wired: the status-cell complete, title→edit-modal, row menu + archive,
// the structure writes, the inline cell editors, and the
// add-child/edit-details modals.
export default function TaskRowList(props: RowListProps) {
  return (
    <>
      {props.rows.map((row) => (
        <TaskRow key={row.task.id} {...props} row={row} />
      ))}
    </>
  );
}

function highlightMatch(title: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return title;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = title.split(new RegExp(`(${escaped})`, "ig"));
  return parts.map((part, i) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={i} style={{ background: "var(--mantine-color-yellow-2)", color: "inherit", borderRadius: 2 }}>
        {part}
      </mark>
    ) : (
      <span key={i}>{part}</span>
    ),
  );
}

// The live row's plumbing — the dnd-kit pair plus drag-local states; the
// overlay's face renders with none of it.
interface TaskRowDrag {
  rowRef: (el: HTMLTableRowElement | null) => void;
  over: boolean;
  gripRef: (el: HTMLButtonElement | null) => void;
  listeners: ReturnType<typeof useDraggable>["listeners"];
  attributes: ReturnType<typeof useDraggable>["attributes"];
  dimmed: boolean;
}

// TaskRowFace: TaskRow's presentational half, the overlay's copy — a same-id copy
// renders silently inert since dnd-kit 5.0.0: dead listeners, default role=button/tabIndex=0.
interface TaskRowFaceProps {
  row: ProtoRow;
  columns: ColumnDef[];
  statuses: Status[];
  sizes: Size[];
  goals: Goal[];
  query: string;
  onToggleCollapse: (id: string) => void;
  actions: TaskRowActions;
  /** The row the insertion band just created — it wears the landing flash. */
  flashId?: string;
  drag?: TaskRowDrag;
}

export function TaskRowFace({
  row,
  columns,
  statuses,
  sizes,
  goals,
  query,
  onToggleCollapse,
  actions,
  flashId,
  drag,
}: TaskRowFaceProps) {
  const task = row.task;
  const depth = row.depth;
  const hasChildren = row.hasChildren;
  // Done-ness is the row's own status. The subtree roll-up is display-only,
  // so a parent whose children all resolve stays an open row here — the
  // ready badge carries the collective fact instead of the dim.
  const done = ownTerminal(task);
  const ready = task.ready_to_complete;
  const meta = dueMeta(task.due_date, todayLocal());

  // The title IS a button to the deep-edit modal — no inline edit
  // state lives in the row.
  const openEdit = () => actions.onOpenEdit(task);

  const titleCell = (
    <Group gap={6} wrap="nowrap" style={{ paddingLeft: depth * 18, maxWidth: "100%" }}>
      <Tooltip label={task.title} multiline maw={420} withinPortal openDelay={400}>
        <Text
          size="sm"
          truncate
          component="button"
          type="button"
          onClick={openEdit}
          data-testid="task-title"
          // Production seam: the insertion band anchors the new row's pill
          // at this element's left edge.
          data-tree-title
          className="title-btn"
          style={{
            // Done rows keep only the strike-through: they still open the
            // modal, but the strike is their done marker.
            textDecoration: done ? "line-through" : "underline",
            flex: 1,
          }}
        >
          {highlightMatch(task.title, query)}
        </Text>
      </Tooltip>
      <BlockedChip task={task} />
      <BlockersTag task={task} />
      {ready && (
        <Chip size="xs" checked color="teal" data-testid="ready-chip">
          ready
        </Chip>
      )}
    </Group>
  );

  const cell = (id: ColumnId): ReactNode => {
    switch (id) {
      case "title":
        return titleCell;
      case "status":
        // Every status is pickable; a done pick routes through the
        // sweep-aware complete — the server's completion semantics,
        // resolved by the view.
        return (
          <StatusEditor
            task={task}
            statuses={statuses}
            onPick={(s) => (s.type === "done" ? actions.onComplete(task, s.id) : actions.onMoveStatus(task, s.id))}
            testid={`task-status-${task.id}`}
          />
        );
      case "priority":
        return <PriorityEditor task={task} onSet={(p) => actions.onSetPriority(task, p)} testid={`priority-cell-${task.id}`} />;
      case "size":
        return hasChildren ? (
          task.points_total !== undefined ? (
            // Abstract-first display: the Σ of points buckets back to the
            // nearest letter — numbers never surface.
            <Text size="xs" c="dimmed" data-testid="effort-total">
              ≈{sizeLetterFor(task.points_total, sizes) ?? "?"}
            </Text>
          ) : (
            // Read-only by design (locked: sizes live on leaves, parents roll
            // up) — a plain dimmed dash, deliberately NOT the interactive
            // unset an editable SizeEditor shows, so it can't read as clickable.
            <Text size="xs" c="dimmed" data-testid={`size-readonly-${task.id}`}>
              —
            </Text>
          )
        ) : (
          <SizeEditor
            task={task}
            sizes={sizes}
            onSet={(id) => actions.onSetSize(task, id)}
            testid={task.size_name ? "size-badge" : `size-cell-${task.id}`}
          />
        );
      case "due":
        return <DueEditor task={task} meta={meta} onSet={(d) => actions.onSetDueDate(task, d)} testid={`due-cell-${task.id}`} />;
      case "progress":
        // Progress by count — the server's computed fact, multi-member
        // subtrees only (leaves carry neither count). Display-only: it
        // changes nothing about status, the ladder, or filters.
        return task.total_count !== undefined && task.done_count !== undefined ? (
          <Group gap={4} wrap="nowrap" data-testid={`progress-${task.id}`}>
            <Progress
              value={task.total_count > 0 ? (task.done_count / task.total_count) * 100 : 0}
              size={5}
              style={{ width: 44 }}
            />
            <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
              {task.done_count}/{task.total_count}
            </Text>
          </Group>
        ) : (
          unset
        );
      case "span":
        // The descendant date span — the subtree's footprint (first logged
        // interval / latest due), shown only when it says something. Own
        // dates stay authoritative (the due column).
        return task.span_start || task.span_end ? (
          <Text size="xs" c="dimmed" data-testid={`span-${task.id}`} style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
            {task.span_start ? plainDate(task.span_start) : "…"}–{task.span_end ? plainDate(task.span_end) : "…"}
          </Text>
        ) : (
          unset
        );
      case "goals":
        return <GoalsEditor task={task} goals={goals} onSet={(n) => actions.onSetGoals(task, n)} testid={`goals-cell-${task.id}`} />;
      case "completed":
        return (
          <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
            {plainDate(task.completed_at) ?? "—"}
          </Text>
        );
    }
  };

  return (
    <Table.Tr
      ref={drag?.rowRef}
      data-testid="task-row"
      // Production seam: the overlay measures the row rect at drag start.
      data-tree-row
      data-drop-over={drag?.over || undefined}
      data-id={task.id}
      data-title={task.title}
      data-done={done || undefined}
      data-ready={ready || undefined}
      data-depth={depth}
      className={flashId === task.id ? classes.insertFlash : undefined}
      // Focusable by click (−1: never a Tab stop) — the row's own keydown
      // handler only fires when the row IS the event target, which a
      // browser delivers only from a focused element.
      tabIndex={-1}
      style={{
        opacity: drag?.dimmed ? 0.4 : done ? 0.55 : undefined,
        backgroundColor: drag?.over ? "var(--mantine-primary-color-1)" : ready ? "var(--mantine-color-green-0)" : undefined,
        // No outline here: the drop state is this tint plus the accent
        // bar on the leading cell (TreeTable.module.css) — both paint in
        // the row's own pass, so they snap with the row on every engine.
      }}
      onKeyDown={(e) => {
        // Only gestures on the row itself; keydowns bubbling from a child
        // control (a cell editor's menu) are that control's business.
        if (e.target !== e.currentTarget) return;
        if (e.key === "Tab") {
          // Indent (Tab): under the previous sibling; outdent (Shift+Tab):
          // next sibling of the parent — both resolve in the pure core.
          // Only take the key when the gesture resolves — a focused row
          // must never trap Tab (focus moves on at an unresolvable spot).
          const indent = !e.shiftKey;
          if (indent ? !actions.canIndent(task) : !actions.canOutdent(task)) return;
          e.preventDefault();
          actions.onIndentToggle(task, indent);
        }
        if (e.key === "Enter") {
          e.preventDefault();
          openEdit();
        }
      }}
    >
      {/* Leading frame, sized by the colgroup (auto-fit to the grip,
          chevron and the deepest visible indent): grip fixed at the row
          edge, chevron staircase padded by depth. */}
      <Table.Td>
        <Group gap={5} wrap="nowrap">
          <button
            ref={drag?.gripRef}
            {...drag?.listeners}
            {...drag?.attributes}
            data-testid="drag-handle"
            className="icon-btn"
            style={{ cursor: "grab", touchAction: "none", flexShrink: 0 }}
          >
            <IconGripVertical size={14} />
          </button>
          <Group gap={5} wrap="nowrap" style={{ paddingLeft: depth * 18 }}>
          {hasChildren ? (
            <button
              onClick={() => onToggleCollapse(task.id)}
              aria-label={row.expanded ? `Collapse ${task.title}` : `Expand ${task.title}`}
              data-testid={`collapse-toggle-${task.id}`}
              className="icon-btn"
              style={{ display: "flex" }}
            >
              <IconChevronRight size={16} style={{ transform: row.expanded ? "rotate(90deg)" : "none", transition: "transform .12s" }} />
            </button>
          ) : (
            <span style={{ width: 16 }} />
          )}
          </Group>
        </Group>
      </Table.Td>

      {columns.map((c) => (
        <Table.Td key={c.id}>{cell(c.id)}</Table.Td>
      ))}

      {/* Trailing frame: the root button sits beside the row menu, since
          "Root here" is a per-row gesture rather than one more item in the
          menu list. The frame is 44px for the ⋮ alone; two controls need it
          wider, and that width is read from the column def — the column can
          span wider still (the view's surplus lands on the rail when every
          field column is pinned), but never narrower, so the controls can't
          be crowded. Sticky to the scroll viewport's right edge (module
          class) — it must never scroll away. */}
      <Table.Td style={{ width: TRAILING_FRAME }} className={classes.trailingCell}>
        <Group gap={2} wrap="nowrap" justify="flex-end">
          {hasChildren && (
            <button
              aria-label={`Root the view at ${task.title}`}
              data-testid={`row-root-${task.id}`}
              onClick={() => actions.onRootHere(task)}
              className="icon-btn"
              style={{ display: "flex" }}
            >
              <IconSubtask  size={16} />
            </button>
          )}
          <RowMenu task={task} actions={actions} hasChildren={hasChildren} />
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}

function TaskRowImpl(props: RowListProps & { row: ProtoRow }) {
  const task = props.row.task;
  // Drag handle (listeners live here, not on the row — clicks stay native);
  // the row itself is the drop target. 8px activation
  // on the sensor keeps clicks from becoming drags.
  // Pointer-only: the grip has no keyboard path — the row menu's Indent /
  // Outdent / Move to… is the keyboard equivalent — so dnd-kit's default
  // role="button" + tabIndex:0 would be a focus stop that does nothing (and
  // a virtual-cursor user a "Drag …" button that ignores them). The grip
  // takes a presentation role and leaves the tab order; its aria-label goes
  // with the role, since assistive tech discards a label on a presentation
  // element anyway.
  const { attributes, listeners, setNodeRef: setDragRef, isDragging } = useDraggable({
    id: task.id,
    attributes: { role: "presentation", tabIndex: -1 },
  });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: task.id });
  return (
    <TaskRowFace
      {...props}
      drag={{ rowRef: setDropRef, over: isOver, gripRef: setDragRef, listeners, attributes, dimmed: isDragging }}
    />
  );
}

// Memoized: a row re-renders only when one of its props changes identity.
// That gate holds because everything upstream is stable across a
// table-internal re-render (a resize drag, a collapse toggle): the
// flattened `rows` array is memoized upstream, the handler set is memoized
// in TreeTable, and the dnd-kit context is stable there too (its sensors
// and measuring config are hoisted module consts — a fresh context value
// would re-render every row regardless of its props, which is what made
// every row re-render per pointermove before). Default shallow compare is
// deliberate: it gates only when EVERY prop is reference-equal, which is
// correct by construction, where a custom comparator would have to name
// every field that can change a row.
const TaskRow = memo(TaskRowImpl);

// RowMenu: the explicit affordances that have no inline gesture. Every
// item's handler is real (the no-dead-items principle). Indent/Outdent
// disable honestly (first sibling/top level has
// nothing to resolve). The cascade variants exist only where they differ
// from their plain sibling — a leaf has no subtree to widen into.
function RowMenu({
  task,
  actions,
  hasChildren,
}: {
  task: TaskRecord;
  actions: TaskRowActions;
  hasChildren: boolean;
}) {
  return (
    <Menu withinPortal position="right">
      <Menu.Target>
        <button
          aria-label={`Actions for ${task.title}`}
          data-testid={`row-menu-${task.id}`}
          style={{ border: "none", background: "transparent", cursor: "pointer" }}
        >
          ⋮
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => actions.onEditDetails(task)} data-testid={`menu-edit-${task.id}`}>
          Edit details…
        </Menu.Item>
        <Menu.Item onClick={() => actions.onMove(task)} data-testid={`menu-move-${task.id}`}>
          Move to…
        </Menu.Item>
        <Menu.Item onClick={() => actions.onAddChildOpen(task)} data-testid={`menu-add-child-${task.id}`}>
          Add child…
        </Menu.Item>
        <Menu.Item onClick={() => actions.onIndentToggle(task, true)} disabled={!actions.canIndent(task)}>
          Indent
        </Menu.Item>
        <Menu.Item onClick={() => actions.onIndentToggle(task, false)} disabled={!actions.canOutdent(task)}>
          Outdent
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item onClick={() => actions.onDuplicate(task, false)} data-testid={`menu-duplicate-${task.id}`}>
          Duplicate
        </Menu.Item>
        {hasChildren && (
          <Menu.Item onClick={() => actions.onDuplicate(task, true)} data-testid={`menu-duplicate-subtree-${task.id}`}>
            Duplicate subtree
          </Menu.Item>
        )}
        <Menu.Item color="red" onClick={() => actions.onArchive(task)} data-testid={`menu-archive-${task.id}`}>
          Archive
        </Menu.Item>
        {hasChildren && (
          <Menu.Item color="red" onClick={() => actions.onArchiveSubtree(task)} data-testid={`menu-archive-subtree-${task.id}`}>
            Archive subtree
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
