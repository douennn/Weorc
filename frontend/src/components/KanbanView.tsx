import { useMemo, useState } from "react";
import { ActionIcon, Group, Paper, Stack, Text, TextInput } from "@mantine/core";
import { DndContext, DragOverlay, MeasuringStrategy, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { IconPlus, IconSubtask } from "@tabler/icons-react";
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";
import { dueMeta, todayLocal } from "@/lib/day";
import { ladderOrder, sortNextUp, type NextUpSort } from "@/lib/nextUpSort";
import { matchesQuery, statusSortRank } from "@/lib/table";
import { buildTree, type TreeNode } from "@/lib/tree";
import { BlockedChip } from "@/components/HoldLabels";
import { DragOverlayCard } from "@/components/DragOverlayCard";
import { DueEditor, GoalsEditor, PriorityEditor, SizeEditor, StatusEditor } from "@/components/CellEditors";
import {
  childrenNodes,
  findNode,
  flattenLeaves,
  groupByColumn,
  resolveKanbanDrop,
  statusColor,
  statusIndex,
  boardColumns,
} from "@/lib/views";

// KanbanActions: the board's intent surface. Completion routes through the
// sweep-aware handler (drag-to-Done IS completion); onMoveStatus changes a
// card's work status; onReRoot re-roots the board from the card's root
// button; onAdd creates a task in a column's status under the root;
// onOpenEdit opens the deep-edit modal (the title click); the four
// single-field setters back the cards' inline editors — the same intents
// the tree row's cell editors ride.
interface KanbanActions {
  onComplete: (task: TaskRecord, statusID?: string) => void;
  onMoveStatus: (task: TaskRecord, statusID: string) => void;
  onReRoot: (id: string | null) => void;
  onAdd: (title: string, statusId: string) => Promise<boolean>;
  onOpenEdit: (task: TaskRecord) => void;
  onSetPriority: (task: TaskRecord, priority: number | null) => void;
  onSetSize: (task: TaskRecord, sizeID: string | null) => void;
  onSetDueDate: (task: TaskRecord, date: string | null) => void;
  onSetGoals: (task: TaskRecord, goalNames: string[]) => void;
}

interface KanbanViewProps {
  records: TaskRecord[];
  statuses: Status[];
  sizes: Size[];
  goals: Goal[];
  /** Current view root; null = the whole tree is the world. */
  rootId: string | null;
  /** The toolbar's title query (lib/table.matchesQuery). */
  query: string;
  /** The sort picker's state (null = the ladder default) — owned by the
   * page toolbar, transient per session; the view owns display order. */
  sort?: NextUpSort | null;
  actions: KanbanActions;
}

// Board: the derived slice threaded to columns and cards — one derivation in
// one shape, so the column/card interfaces stay tiny.
interface Board {
  tree: TreeNode[];
  statuses: Status[];
  statusByID: Map<string, Status>;
  sizes: Size[];
  goals: Goal[];
  rootId: string | null;
}

// The board: work statuses are the columns (user-definable — never
// hardcoded names); the rooted world's leaves are the cards — the ladder's
// rungs by default (tree order feeds its tiebreak), a picker key re-sorting
// flat.
export function KanbanView({ records, statuses, sizes, goals, rootId, query, sort, actions }: KanbanViewProps) {
  const columns = useMemo(() => boardColumns(statuses), [statuses]);
  const statusByID = useMemo(() => statusIndex(statuses), [statuses]);
  const tree = useMemo(() => buildTree(records), [records]);
  // Search: title-only substring over the card itself — the same
  // matchesQuery the tree filters with. The tree shows a matching parent's
  // ROW (the board has no parent cards), so a parent-name query matches no
  // card here; a matching card needs no ancestor context (the board draws
  // none).
  const leaves = useMemo(
    () => flattenLeaves(childrenNodes(tree, rootId)).filter((leaf) => matchesQuery(leaf.task, query)),
    [tree, rootId, query],
  );
  const statusRank = useMemo(() => statusSortRank(statuses), [statuses]);
  // The default order = the ladder (2026-12-04): the rungs over the leaves
  // in tree order — the ladder's own tree-position tiebreak. An active
  // picker key re-sorts flat, the same escape Home has. The board draws
  // leaves only (no parent cards), so the sink rule has nothing to act on.
  // The comparators read TaskRecord, so the ordering runs on the tasks and
  // carries their TreeNodes along.
  const ordered = useMemo(() => {
    const tasks = leaves.map((l) => l.task);
    const ranked = sort ? sortNextUp(tasks, sort, statusRank) : ladderOrder(tasks);
    const node = new Map(leaves.map((l) => [l.task.id, l]));
    return ranked.map((t) => node.get(t.id)!);
  }, [leaves, sort, statusRank]);
  const grouped = useMemo(() => groupByColumn(ordered, columns), [ordered, columns]);
  const filtering = query.trim() !== "";
  // Deliberately a plain object, not a memo: no child opts out of renders
  // (no React.memo anywhere below), so a stable identity would gate nothing.
  const board: Board = { tree, statuses, statusByID, sizes, goals, rootId };

  // Drag-to-status: cards drag with an 8px activation distance (checkbox
  // clicks stay native); columns are the drop targets.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  // dnd-kit moves no DOM by itself — the overlay is what follows the cursor.
  // The overlay box mirrors the source card's measured rect: every possible
  // grab point must land INSIDE the floating box or it hangs away from the
  // cursor (the old fixed 240×title-line box was sized for the grip era,
  // when every grab started at the top-left corner).
  const [dragged, setDragged] = useState<{ card: TaskRecord; box: { width: number; height: number } } | null>(null);

  function onDragStart(event: DragStartEvent) {
    const card = records.find((r) => r.id === String(event.active.id)) ?? null;
    // dnd-kit's own rect ref is still null when this handler fires (it's
    // populated by an effect after render) — the activator event's target
    // IS the card (or a child of it), so measure it right here.
    const node = (event.activatorEvent.target as Element | null)?.closest?.('[data-kanban-card]');
    const rect = node?.getBoundingClientRect();
    setDragged(card && rect ? { card, box: { width: Math.round(rect.width), height: Math.round(rect.height) } } : null);
  }

  function onDragEnd(event: DragEndEvent) {
    setDragged(null);
    if (!event.over) return;
    const task = records.find((r) => r.id === String(event.active.id));
    const status = columns.find((c) => `col:${c.id}` === String(event.over?.id));
    if (!task) return;
    const drop = resolveKanbanDrop(task, status);
    if (drop.kind === "complete") {
      // Drag-to-Done IS completion — the sweep-aware handler owns it — and
      // it lands on the column the user dropped onto.
      actions.onComplete(task, status?.id);
    } else if (drop.kind === "move") {
      actions.onMoveStatus(task, drop.statusID);
    }
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
    >
      {/* Plain overflow container, not Mantine ScrollArea: dnd-kit measures
          droppable rects itself and the custom scroll wrapper threw the
          column geometry off during drag detection. The flex-column chain
          (region → this → the board) is what makes the columns full-height
          lanes: each level flex-grows into the next, and basis auto keeps
          tall content scrollable instead of compressed. */}
      <div style={{ overflowX: "auto", display: "flex", flexDirection: "column", flex: "1 0 auto" }}>
        <Group gap="md" align="stretch" wrap="nowrap" style={{ flex: "1 0 auto" }} data-testid="kanban-board">
          {columns.map((column) => (
            <KanbanColumn
              key={column.id}
              column={column}
              cards={grouped.get(column.id) ?? []}
              filtering={filtering}
              board={board}
              actions={actions}
            />
          ))}
        </Group>
        {/* The wrapper is what hit-tests, so the click-transparency belongs
            here (the Paper's own copy below is belt-and-braces). */}
        <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
          {dragged ? (
            <DragOverlayCard
              p="xs"
              style={{
                width: dragged.box.width,
                height: dragged.box.height,
                // The overlay never hit-tests: droppables resolve by pointer
                // geometry, and the clone must not swallow the drop.
                pointerEvents: "none",
              }}
            >
              <Text size="sm" fw={500} truncate>
                {dragged.card.title}
              </Text>
            </DragOverlayCard>
          ) : null}
        </DragOverlay>
      </div>
    </DndContext>
  );
}

interface ColumnProps {
  column: Status;
  cards: TreeNode[];
  /** An active query is narrowing the board — the empty voice says so. */
  filtering: boolean;
  board: Board;
  actions: KanbanActions;
}

function KanbanColumn({ column, cards, filtering, board, actions }: ColumnProps) {
  const [value, setValue] = useState("");
  // The header's "+" becomes the input — one affordance in two states,
  // instead of a permanent form at the column's foot.
  const [addingOpen, setAddingOpen] = useState(false);
  const { setNodeRef, isOver } = useDroppable({ id: `col:${column.id}` });

  return (
    <div
      style={{
        minWidth: 220,
        flex: 1,
        borderRadius: 8,
        // Constant padding so the drop highlight frames the content the way
        // the tree rows do — the tint and outline breathe instead of hugging
        // the cards, and nothing shifts when a drag starts. The ring draws
        // INSIDE the box (offset -2): the board region clips at the RootBar's
        // edge, and an outside ring slips under that clip while the column is
        // still fully visible — inset, the indicator's top edge disappears
        // only when the column's own top edge does.
        padding: 8,
        outline: isOver ? "2px dashed var(--mantine-primary-color-5)" : undefined,
        outlineOffset: -2,
        // Lane panel vs white cards: gray-0 makes the column read as a
        // column even when empty; the primary drop tint still separates from
        // the neutral lane.
        backgroundColor: isOver ? "var(--mantine-primary-color-0)" : "var(--mantine-color-gray-0)",
      }}
      ref={setNodeRef}
      data-testid={`kanban-column-${column.id}`}
      data-column={column.name}
    >
      {/* The header band: the status name as text in its status color over
          a hairline rule — the lane's title, not a pill — with the count
          beside it and the add control at the right edge. */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          marginBottom: 8,
          paddingBottom: 8,
          borderBottom: "1px solid var(--mantine-color-default-border)",
        }}
      >
        <Text
          size="sm"
          fw={600}
          c={statusColor(column)}
          data-testid={`kanban-column-header-${column.id}`}
        >
          {column.name}
        </Text>
        <Text size="xs" c="dimmed" data-testid={`kanban-column-count-${column.id}`}>
          {cards.length}
        </Text>
        <div style={{ flex: 1 }} />
        {addingOpen ? (
          <form
            style={{ width: 150 }}
            onSubmit={async (e) => {
              e.preventDefault();
              // A successful add keeps the input open for the next one;
              // Escape (or blurring away an empty draft) sends it back to
              // the "+".
              if (await actions.onAdd(value, column.id)) {
                setValue("");
              }
            }}
          >
            <TextInput
              size="xs"
              autoFocus
              placeholder={`Add to ${column.name}`}
              value={value}
              onChange={(e) => setValue(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setAddingOpen(false);
              }}
              onBlur={() => {
                // Clicking away with a half-typed title would silently lose
                // it; an EMPTY input is just an unclosed affordance, so it
                // collapses back to the "+".
                if (value.trim() === "") setAddingOpen(false);
              }}
              aria-label={`Add to ${column.name}`}
              data-testid={`kanban-add-input-${column.id}`}
            />
          </form>
        ) : (
          <ActionIcon
            variant="light"
            color="gray"
            size="sm"
            aria-label={`Add a task to ${column.name}`}
            data-testid={`kanban-add-button-${column.id}`}
            onClick={() => setAddingOpen(true)}
          >
            <IconPlus size={14} />
          </ActionIcon>
        )}
      </div>
      <Stack gap="xs">
        {cards.map((leaf) => (
          <KanbanCard key={leaf.task.id} leaf={leaf} board={board} actions={actions} />
        ))}
        {cards.length === 0 && (
          // Empty-lane voice: a quiet fact, not an apology — a lane with
          // nothing CREATED says so plainly; one the query emptied admits
          // the narrowing instead.
          <Text size="xs" c="dimmed" ta="center" p={4} data-testid={`kanban-empty-${column.id}`}>
            {filtering ? "No matches" : "No tasks yet"}
          </Text>
        )}
      </Stack>
    </div>
  );
}

interface KanbanCardProps {
  leaf: TreeNode;
  board: Board;
  actions: KanbanActions;
}

function KanbanCard({ leaf, board, actions }: KanbanCardProps) {
  const task = leaf.task;
  const done = task.is_display_done;
  const ownStatus = board.statusByID.get(task.status_id);
  // Pointer-only drag surface: the card itself has no keyboard path — the
  // card's cell editors (the status picker's done pick IS completion) are
  // the keyboard route — so dnd-kit's defaults would make every card on the
  // board one dead tab stop. Presentation role, out of the tab order.
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: task.id,
    attributes: { role: "presentation", tabIndex: -1 },
  });
  // The root button roots the board one level up — at the card's parent —
  // but only when that changes the world: the parent exists (not a
  // top-level card) and is not already the root.
  const parent = task.parent_id ? findNode(board.tree, task.parent_id) : null;
  const canReRoot = parent != null && parent.task.id !== board.rootId;

  return (
    // The whole card is the drag source — no grip, no checkbox: completing
    // IS dragging to the Done column (resolveKanbanDrop routes it through
    // the sweep-aware handler). The 8px activation distance is what keeps
    // clicks native: a press that moves less than that never starts a drag,
    // so the title, root button, and inline editors still click. touch-action
    // pan-y hands vertical pans to scrolling and keeps horizontal
    // (cross-column) gestures for the drag.
    <Paper
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      p="xs"
      withBorder
      data-testid="kanban-card"
      // Production seam: the drag overlay measures the grabbed card.
      data-kanban-card
      data-title={task.title}
      data-done={done || undefined}
      style={{
        opacity: isDragging ? 0.4 : done ? 0.6 : 1,
        cursor: isDragging ? "grabbing" : "grab",
        touchAction: "pan-y",
      }}
    >
      <div style={{ minWidth: 0 }}>
          <Group gap={4} wrap="nowrap">
            {/* The title IS the button to the deep-edit modal — same seam
                as the tree row's title. The underline says so (done cards
                keep only the strike-through). truncate needs minWidth:0 on
                the Text itself — flex children don't shrink below content
                by default. The root button rides the row's right edge —
                the card's top-right corner. */}
            <Text
              size="sm"
              component="button"
              type="button"
              td={done ? "line-through" : "underline"}
              truncate
              onClick={() => actions.onOpenEdit(task)}
              data-testid="kanban-card-title"
              className="title-btn"
              style={{ minWidth: 0, flex: 1 }}
            >
              {task.title}
            </Text>
            <BlockedChip task={task} />
            {canReRoot && (
              <button
                aria-label={`Root the board at ${parent!.task.title}`}
                data-testid={`kanban-root-${task.id}`}
                onClick={() => actions.onReRoot(parent!.task.id)}
                className="icon-btn"
                style={{ display: "flex", flexShrink: 0 }}
              >
                <IconSubtask size={14} />
              </button>
            )}
          </Group>
        {/* The inline editors in two columns under the title (natural
            widths per cell — a lone chip never stretches across); the
            status override rides the first cell when the card's own status
            differs from its column, and its done pick routes through the
            sweep-aware complete. */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 2,
            justifyItems: "start",
            marginTop: 4,
          }}
        >
          {task.status_display !== ownStatus?.name && (
            <StatusEditor
              task={task}
              statuses={board.statuses}
              onPick={(s) => (s.type === "done" ? actions.onComplete(task, s.id) : actions.onMoveStatus(task, s.id))}
              testid={`kanban-status-${task.id}`}
            />
          )}
          <PriorityEditor task={task} onSet={(p) => actions.onSetPriority(task, p)} testid={`kanban-priority-${task.id}`} />
          <GoalsEditor
            task={task}
            goals={board.goals}
            onSet={(names) => actions.onSetGoals(task, names)}
            testid={`kanban-goals-${task.id}`}
          />
          {/* Leaves carry their own size — the board is leaves-only, so
              the card always gets the editor, never the parent roll-up. */}
          <SizeEditor task={task} sizes={board.sizes} onSet={(id) => actions.onSetSize(task, id)} testid={`kanban-size-${task.id}`} />
          <DueEditor
            task={task}
            meta={dueMeta(task.due_date, todayLocal())}
            onSet={(d) => actions.onSetDueDate(task, d)}
            testid={`kanban-due-${task.id}`}
          />
        </div>
      </div>
    </Paper>
  );
}
