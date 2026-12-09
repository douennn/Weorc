import { forwardRef, useMemo, useState, type HTMLAttributes } from "react";
import { ActionIcon, Group, Paper, Stack, Text, TextInput } from "@mantine/core";
import { DndContext, DragOverlay, MeasuringStrategy, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragOverEvent, type DragStartEvent } from "@dnd-kit/core";
import { IconGripVertical, IconPlus, IconSubtask } from "@tabler/icons-react";
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";
import { dueMeta, todayLocal } from "@/lib/day";
import { ladderOrder, sortNextUp, type NextUpSort } from "@/lib/nextUpSort";
import { matchesQuery, statusSortRank } from "@/lib/table";
import { buildTree, type TreeNode } from "@/lib/tree";
import { BlockedChip } from "@/components/HoldLabels";
import { StatusTooltip } from "@/components/StatusDot";
import { StatusColumnActions } from "@/components/StatusColumnActions";
import { DragOverlayCard } from "@/components/DragOverlayCard";
import { DueEditor, GoalsEditor, PriorityEditor, SizeEditor, StatusEditor } from "@/components/CellEditors";
import { showErrorToast } from "@/lib/notify";
import { statusActions } from "@/lib/statuses";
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
import { addFormCollapse } from "@/lib/focus";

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
  /** Every live task — the archive dialog counts a status's rows off it. */
  records: TaskRecord[];
}

// The overlay's payload: what follows the cursor while a drag is live —
// the grabbed card, or the carried column's header strip.
type Dragged =
  | { kind: "card"; card: TaskRecord; box: { width: number; height: number } }
  | {
      kind: "column";
      column: Status;
      /** The carried column's cards, in display order. */
      cards: TreeNode[];
      filtering: boolean;
      /** The lane's measured rect — the ghost wears the column's full footprint. */
      width: number;
      height: number;
    };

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
  // The default order = the ladder: the rungs over the leaves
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
  const board: Board = { tree, statuses, statusByID, sizes, goals, rootId, records };

  // Drag-to-status: cards drag with an 8px activation distance (checkbox
  // clicks stay native); columns are the drop targets.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  // dnd-kit moves no DOM by itself — the overlay is what follows the cursor.
  // The overlay box mirrors the grabbed element's measured rect (the card,
  // or the whole lane): every possible grab point must land INSIDE the
  // floating box or it hangs away from the cursor.
  const [dragged, setDragged] = useState<Dragged | null>(null);
  // The column drag's live placeholder: the previewed id order while a
  // grip drag is airborne (null outside one). Siblings shift to open the
  // gap as the pointer moves, and the drop commits exactly this order —
  // one rank write, the same one the settings drag posts.
  const [colOrder, setColOrder] = useState<string[] | null>(null);

  function onDragStart(event: DragStartEvent) {
    const activeID = String(event.active.id);
    // dnd-kit's own rect ref is still null when this handler fires (it's
    // populated by an effect after render) — the activator event's target
    // IS the grabbed element (the card, or the column's grip), so measure
    // it right here.
    const node = (event.activatorEvent.target as Element | null)?.closest?.("[data-column], [data-kanban-card]");
    const rect = node?.getBoundingClientRect();
    if (activeID.startsWith("colhandle:")) {
      const column = columns.find((c) => c.id === activeID.slice("colhandle:".length));
      // The preview starts at the rendered order; every move slides the
      // carried column into the hovered slot from there.
      setColOrder(columns.map((c) => c.id));
      // The ghost is the lane's own markup, so it measures the lane; the
      // overlay lands on the grip (the lane's inner edge), which the
      // ghost's own translate corrects back to the lane's top-left.
      setDragged(
        column && rect
          ? {
              kind: "column",
              column,
              cards: grouped.get(column.id) ?? [],
              filtering,
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            }
          : null,
      );
      return;
    }
    const card = records.find((r) => r.id === activeID) ?? null;
    setDragged(card && rect ? { kind: "card", card, box: { width: Math.round(rect.width), height: Math.round(rect.height) } } : null);
  }

  function onDragOver(event: DragOverEvent) {
    // The live placeholder: slide the carried column to the hovered lane's
    // slot on every move — the gap previews mid-drag and onDragEnd posts
    // this order. Card drags never preview (colOrder stays null).
    if (!colOrder) return;
    const activeID = String(event.active.id);
    if (!activeID.startsWith("colhandle:")) return;
    const overID = String(event.over?.id ?? "");
    if (!overID.startsWith("col:")) return;
    const from = colOrder.indexOf(activeID.slice("colhandle:".length));
    const to = colOrder.indexOf(overID.slice("col:".length));
    if (from < 0 || to < 0 || from === to) return;
    const next = [...colOrder];
    next.splice(to, 0, next.splice(from, 1)[0]);
    setColOrder(next);
  }

  function onDragEnd(event: DragEndEvent) {
    setDragged(null);
    // Column reorder rides the same context: the grip drags a colhandle:*
    // over the lanes' col:* droppables — resolved before the card path,
    // which would otherwise ignore it.
    const activeID = String(event.active.id);
    if (activeID.startsWith("colhandle:")) {
      // The preview already holds the final order — post it when the drag
      // actually moved the column; a drop that changed nothing writes
      // nothing (the settings drag's contract too).
      const preview = colOrder;
      setColOrder(null);
      if (preview && preview.join("\u0000") !== columns.map((c) => c.id).join("\u0000")) {
        // The same rank write the settings drag posts; a failure keeps
        // the server's order and toasts — this surface reports its own.
        void statusActions.reorder(preview).catch((err) => showErrorToast(err));
      }
      return;
    }
    if (!event.over) return;
    const task = records.find((r) => r.id === String(event.active.id));
    const status = columns.find((c) => `col:${c.id}` === String(event.over?.id));
    if (!task) return;
    const drop = resolveKanbanDrop(task, status);
    if (drop.kind === "complete") {
      actions.onComplete(task, status?.id);
    } else if (drop.kind === "move") {
      actions.onMoveStatus(task, drop.statusID);
    }
  }

  function onDragCancel() {
    // A cancelled drag (the source unmounts mid-flight) releases both
    // pieces of drag state — no ghost, no previewed order, no write.
    setDragged(null);
    setColOrder(null);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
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
          {(colOrder ? colOrder.map((id) => columns.find((c) => c.id === id)!) : columns).map((column) =>
            dragged?.kind === "column" && dragged.column.id === column.id ? (
              // The carried column has lifted out of the row: its slot is
              // the landing gap — Trello's hole — carrying data-column so
              // the rendered-order contract holds through the gap.
              <div
                key={column.id}
                data-testid={`kanban-column-gap-${column.id}`}
                data-column={column.name}
                style={{
                  minWidth: 220,
                  flex: 1,
                  borderRadius: 8,
                  border: "2px dashed var(--mantine-primary-color-5)",
                  background: "var(--mantine-primary-color-0)",
                }}
              />
            ) : (
              <KanbanColumn
                key={column.id}
                column={column}
                cards={grouped.get(column.id) ?? []}
                filtering={filtering}
                board={board}
                actions={actions}
                cardDrag={dragged?.kind === "card"}
              />
            ),
          )}
        </Group>
        {/* The wrapper is what hit-tests, so the click-transparency belongs
            here (the Paper's own copy below is belt-and-braces). */}
        <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
          {dragged?.kind === "card" ? (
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
          ) : dragged?.kind === "column" ? (
            // The column itself, rendered inert: ColumnLane is the
            // presentational half dnd-kit prescribes for DragOverlay
            // children — the hook-calling KanbanColumn in the overlay
            // would collide on draggable ids. The overlay lands on the
            // grip, so the -8 shifts the lane's padding back into place;
            // the lane's flex:1 fills the measured footprint.
            <div
              data-testid="kanban-column-ghost"
              aria-hidden="true"
              inert
              style={{
                width: dragged.width,
                height: dragged.height,
                transform: "translate(-8px, -8px)",
                display: "flex",
                flexDirection: "column",
                pointerEvents: "none",
              }}
            >
              <ColumnLane
                ghost
                column={dragged.column}
                cards={dragged.cards}
                filtering={dragged.filtering}
                board={board}
                actions={actions}
              />
            </div>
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
  /** A card is the active drag — the lane tints as its landing status.
   * A column drag tints nothing: its indicator is the landing gap. */
  cardDrag?: boolean;
}

function KanbanColumn({ column, cards, filtering, board, actions, cardDrag }: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${column.id}` });
  // Pointer-only reorder handle (the cards' rule): the keyboard route to
  // a rank write is the settings list, which answers arrows — hence the
  // presentation role and the tab-order exit.
  const { setNodeRef: setGripRef, listeners, attributes } = useDraggable({
    id: `colhandle:${column.id}`,
    attributes: { role: "presentation", tabIndex: -1 },
  });

  return (
    <ColumnLane
      column={column}
      cards={cards}
      filtering={filtering}
      board={board}
      actions={actions}
      over={isOver && cardDrag}
      drag={{
        laneRef: setNodeRef,
        grip: { ref: setGripRef, listeners, attributes },
      }}
    />
  );
}

interface ColumnLaneProps extends ColumnProps {
  /** The card-drop tint — a card landing in this status. Column drags
   * tint nothing; their indicator is the landing gap. */
  over?: boolean;
  /** The live lane's droppable ref + grip drag plumbing; absent on a ghost. */
  drag?: {
    laneRef: (el: HTMLDivElement | null) => void;
    grip: {
      ref: (el: HTMLButtonElement | null) => void;
      listeners: ReturnType<typeof useDraggable>["listeners"];
      attributes: ReturnType<typeof useDraggable>["attributes"];
    };
  };
  /** The overlay's copy: same markup, no draggable hooks (id collision). */
  ghost?: boolean;
}

// The lane's full markup — the presentational half of KanbanColumn.
// dnd-kit's DragOverlay rule: the overlay renders this, never the
// hook-calling KanbanColumn (two nodes under the same draggable id is
// undefined behavior), so the ghost carries the column's real chrome —
// grip, header, add affordance, menu, cards — pixel-identical and inert.
function ColumnLane({ column, cards, filtering, board, actions, over, drag, ghost }: ColumnLaneProps) {
  const [value, setValue] = useState("");
  // The header's "+" becomes the input — one affordance in two states,
  // instead of a permanent form at the column's foot.
  const [addingOpen, setAddingOpen] = useState(false);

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
        outline: over ? "2px dashed var(--mantine-primary-color-5)" : undefined,
        outlineOffset: -2,
        // Lane panel vs white cards: gray-0 makes the column read as a
        // column even when empty; the primary drop tint still separates from
        // the neutral lane.
        backgroundColor: over ? "var(--mantine-primary-color-0)" : "var(--mantine-color-gray-0)",
      }}
      ref={drag?.laneRef}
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
        {/* Pointer-only grip: ref/listeners ride the live drag plumbing; a
            ghost renders the identical button with neither. */}
        <button
          ref={drag?.grip.ref}
          {...drag?.grip.listeners}
          {...drag?.grip.attributes}
          type="button"
          className="icon-btn"
          role="presentation"
          tabIndex={-1}
          aria-label={`Reorder ${column.name}`}
          data-testid={`kanban-col-grip-${column.id}`}
          style={{ display: "flex", cursor: "grab" }}
        >
          <IconGripVertical size={14} />
        </button>
        <StatusTooltip status={column}>
          <Text
            size="sm"
            fw={600}
            c={statusColor(column)}
            data-testid={`kanban-column-header-${column.id}`}
          >
            {column.name}
          </Text>
        </StatusTooltip>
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
              {...addFormCollapse(value, () => setAddingOpen(false))}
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
        <StatusColumnActions column={column} />
      </div>
      <Stack gap="xs">
        {cards.map((leaf) =>
          ghost ? (
            <CardFace key={leaf.task.id} leaf={leaf} board={board} actions={actions} />
          ) : (
            <KanbanCard key={leaf.task.id} leaf={leaf} board={board} actions={actions} />
          ),
        )}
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

interface CardFaceProps extends HTMLAttributes<HTMLDivElement> {
  leaf: TreeNode;
  board: Board;
  actions: KanbanActions;
  /** The card is the drag source in flight — the lift's fade and grabbing cursor. */
  dimmed?: boolean;
}

// The card's full markup — the presentational half of KanbanCard, and
// what the drag overlay renders for a lifted card. No hooks live here:
// dnd-kit forbids one draggable id appearing in both the list and the
// overlay, so the overlay renders this while KanbanCard owns the hook.
const CardFace = forwardRef<HTMLDivElement, CardFaceProps>(function CardFace(
  { leaf, board, actions, dimmed = false, style, ...paperProps },
  ref,
) {
  const task = leaf.task;
  const done = task.is_display_done;
  const ownStatus = board.statusByID.get(task.status_id);
  // The root button roots the board one level up — at the card's parent —
  // but only when that changes the world: the parent exists (not a
  // top-level card) and is not already the root.
  const parent = task.parent_id ? findNode(board.tree, task.parent_id) : null;
  const canReRoot = parent != null && parent.task.id !== board.rootId;

  return (
    <Paper
      ref={ref}
      p="xs"
      withBorder
      data-testid="kanban-card"
      // Production seam: the drag overlay measures the grabbed card.
      data-kanban-card
      data-title={task.title}
      data-done={done || undefined}
      role="presentation"
      tabIndex={-1}
      style={{
        opacity: dimmed ? 0.4 : done ? 0.6 : 1,
        cursor: dimmed ? "grabbing" : "grab",
        touchAction: "pan-y",
        ...style,
      }}
      {...paperProps}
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
});

function KanbanCard({ leaf, board, actions }: KanbanCardProps) {
  // Pointer-only drag surface: the card itself has no keyboard path — the
  // card's cell editors (the status picker's done pick IS completion) are
  // the keyboard route — so dnd-kit's defaults would make every card on the
  // board one dead tab stop. Presentation role, out of the tab order.
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: leaf.task.id,
    attributes: { role: "presentation", tabIndex: -1 },
  });

  // The whole card is the drag source — no grip, no checkbox: completing
  // IS dragging to the Done column (resolveKanbanDrop routes it through
  // the sweep-aware handler). The 8px activation distance is what keeps
  // clicks native: a press that moves less than that never starts a drag,
  // so the title, root button, and inline editors still click.
  return <CardFace ref={setNodeRef} {...listeners} {...attributes} leaf={leaf} board={board} actions={actions} dimmed={isDragging} />;
}
