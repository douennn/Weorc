import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { Button, Checkbox, Group, Menu, Stack, Switch, Table, Text, Tooltip } from "@mantine/core";
import { IconMinus, IconPlus } from "@tabler/icons-react";
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";
import { todayLocal } from "@/lib/day";
import { buildTree } from "@/lib/tree";
import type { TreeNode } from "@/lib/tree";
import { worldNodes } from "@/lib/views";
import {
  activeColumns,
  colWidth,
  COLUMN_DEFS,
  contentFiltersActive,
  cycleSort,
  flattenVisible,
  flexMinWidth,
  minColumnWidth,
  MIN_TABLE_WIDTH,
  minTableWidth,
  planColumnWidths,
  sizeSortRank,
  statusSortRank,
  TRAILING_FRAME,
  type ColumnDef,
  type ColumnId,
  type ColumnPrefs,
  type ColumnWidths,
  type ProtoRow,
  type SortKey,
  type SortState,
} from "@/lib/table";
import { useViewPrefs } from "@/lib/viewPrefs";
import { TOP_LEVEL_DROP_ID, type TaskActions } from "@/lib/taskActions";
import { resolveIndent, resolveOutdent } from "@/lib/actions";
import TaskRowList, { type TaskRowActions, TaskRowFace } from "@/components/TaskRow";
import { FirstRun } from "@/components/FirstRun";
import { InsertBand } from "@/components/InsertBand";
import { DragOverlayShell } from "@/components/DragOverlayShell";
import { UndoRedoButtons } from "@/components/UndoRedoButtons";
import { SearchBox } from "@/components/SearchBox";
import { DueFilter, GoalsFilter, InboxFilter, PriorityFilter, ProgressFilter, SizeFilter, SpanFilter, StatusFilter } from "@/components/ColumnFilters";
import classes from "@/components/TreeTable.module.css";

// dnd-kit derives its context values with useMemo over the IDENTITY of these
// props: `useSensor` memoizes on `[sensor, options]` and
// `useMeasuringConfiguration` on the inner config object. Written inline they
// are new objects on every render, so every context value is new and every
// row — each of which calls useDraggable/useDroppable — re-renders no matter
// how stable its own props are. Hoisted so the identities are stable and the
// memoized rows can actually gate.
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 8 } };
const TREE_MEASURING = { droppable: { strategy: MeasuringStrategy.Always } };

// The header's plain column label — the same dimmed small caps a sortable
// column shows inside its sort button and an unsortable one shows on its
// own, so both spell it once.
const HEADER_LABEL_STYLE: React.CSSProperties = { fontSize: 12, fontWeight: 500, color: "var(--mantine-color-dimmed)" };

interface TreeTableProps {
  records: TaskRecord[];
  /** The rooted view's root node; null = the full world. */
  rootId: string | null;
  statuses: Status[];
  sizes: Size[];
  goals: Goal[];
  /** The task-actions adapter — gestures resolve through it (the row
   * handlers widen as more affordances land). */
  actions: TaskActions;
  /** Roots the view at a task (the row's root button). Handled in the
   * page, which owns the URL — the root IS the address, so the table never
   * mutates it. */
  onRootHere: (task: TaskRecord) => void;
}

// The tree view's state owner. Transient state —
// query, sort, collapse — is component-local; filters and column prefs
// persist via useViewPrefs. Row production runs through
// lib/table.flattenVisible: filter-in-place, force-expand while querying,
// sibling sort. The rows render as the approved Sheet table (sticky header,
// comfortable rows). Every gesture is wired: the status-cell complete,
// title→edit-modal, row menu/archive, the structure writes, the cell
// editors, and the add-child/edit-details modals. Selection is
// dropped outright.
//
// The dnd shell keeps the context ABOVE
// the table so rows register with one shared context; handle-only sensors
// (8px activation) so clicks stay native; forgiving
// pointerWithin collisions (the grip's translated rect misses flat adjacent
// rows); MeasuringStrategy.Always so the tree's height is fresh at drop
// time; drop semantics route through the pure core (lib/actions).
export function TreeTable({ records, rootId, statuses, sizes, goals, actions, onRootHere }: TreeTableProps) {
  const sensors = useSensors(useSensor(PointerSensor, POINTER_SENSOR_OPTIONS));
  // The row lifted whole: rect + grip→row correction read from the activator
  // event at drag start (dnd-kit's own rect ref is still null in the handler).
  const [dragOverlay, setDragOverlay] = useState<{
    row: ProtoRow;
    width: number;
    height: number;
    correction: { x: number; y: number };
  } | null>(null);
  // The landing cue: the row the band just inserted flashes blue for 0.7s.
  // Cleared on a timer; a second insert replaces the first.
  const [flashId, setFlashId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // Sibling sort: header clicks cycle unsorted → asc → desc → unsorted (the
  // × clears); default and ties are tree position (lib/table.compareTasks).
  const [sort, setSort] = useState<SortState | null>(null);
  const [collapse, setCollapse] = useState<Set<string>>(() => new Set());

  // A create under a folded parent lands hidden — the landing cue would
  // flash nothing. Any newly-arrived record whose parent is folded unfolds
  // that parent, so every insert path (the band's child act, the row menu's
  // Add child…) shows what it created where it was asked for. The ids are
  // diffed against the previous records so an unrelated write never
  // unfolds a parent the user folded on purpose.
  const knownIds = useRef<Set<string> | null>(null);
  const pendingUnfolds = useRef<Set<string>>(new Set());
  useEffect(() => {
    const prev = knownIds.current;
    knownIds.current = new Set(records.map((r) => r.id));
    if (prev) {
      for (const r of records) {
        if (r.parent_id && !prev.has(r.id)) pendingUnfolds.current.add(r.parent_id);
      }
    }
    if (pendingUnfolds.current.size === 0) return;
    // Deferred a frame — setState belongs in a callback, not the effect
    // body (the same seam InsertBand's first measure uses). The pending set
    // survives a records change landing before the frame does, so a rapid
    // second write cannot swallow the first one's unfold.
    const frame = requestAnimationFrame(() => {
      const unfolds = pendingUnfolds.current;
      pendingUnfolds.current = new Set();
      setCollapse((c) => {
        let next = c;
        for (const id of unfolds) {
          if (next.has(id)) {
            if (next === c) next = new Set(c);
            next.delete(id);
          }
        }
        return next;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [records]);
  const { prefs, setFilters, setColumns, setWidths } = useViewPrefs();

  // Column resizing: a drag previews the
  // width live and commits it to the persisted prefs on release;
  // double-clicking the handle resets the column (drops the entry — flex
  // shares again). The ref carries the drag's value so the commit reads a
  // current number, not a stale closure.
  const [liveWidth, setLiveWidth] = useState<{ id: ColumnId; width: number } | null>(null);
  const liveWidthRef = useRef<{ id: ColumnId; width: number } | null>(null);
  const resizeRef = useRef<{ id: ColumnId; startX: number; startWidth: number } | null>(null);
  const [resizing, setResizing] = useState(false);

  // The drag cursor follows the drag state instead of being written into
  // document.body from a handler: a handler write would mutate a value
  // outside React's knowledge, so the state is derived and an effect owns
  // the body — the shape that makes the mutation declarative rather than
  // hidden. Cleanup restores the cursor even if the drag is interrupted by
  // an unmount.
  useEffect(() => {
    if (!resizing) return;
    document.body.style.cursor = "col-resize";
    return () => {
      document.body.style.cursor = "";
    };
  }, [resizing]);

  useEffect(() => {
    if (!flashId) return;
    const timer = window.setTimeout(() => setFlashId(null), 900);
    return () => window.clearTimeout(timer);
  }, [flashId]);

  const statusRank = useMemo(() => statusSortRank(statuses), [statuses]);
  const sizeRank = useMemo(() => sizeSortRank(sizes), [sizes]);
  const columns = useMemo(() => activeColumns(prefs.columns), [prefs.columns]);

  const world = useMemo(() => worldNodes(buildTree(records), rootId), [records, rootId]);

  // The table grows to fit its enabled columns and scrolls horizontally
  // instead of squashing the flex columns (title/goals) to zero when the
  // fixed column set overflows the container.

  // What the colgroup renders: the live drag width lands before the
  // persisted map so the header tracks the pointer.
  const effectiveWidths: ColumnWidths = useMemo(
    () => (liveWidth ? { ...prefs.widths, [liveWidth.id]: liveWidth.width } : prefs.widths),
    [liveWidth, prefs.widths],
  );

  const onResizeStart = (e: ReactPointerEvent<HTMLSpanElement>, c: ColumnDef) => {
    // The rendered box is authoritative — it's what the drag is resizing.
    const th = e.currentTarget.closest("th");
    const rectWidth = th ? Math.round(th.getBoundingClientRect().width) : 0;
    const fallback = widths.get(c.id) ?? (c.width === "flex" ? 240 : c.width);
    resizeRef.current = { id: c.id, startX: e.clientX, startWidth: rectWidth || fallback };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setResizing(true);
  };

  const onResizeMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const d = resizeRef.current;
    if (!d) return;
    const next = { id: d.id, width: Math.max(minColumnWidth(d.id), d.startWidth + Math.round(e.clientX - d.startX)) };
    liveWidthRef.current = next;
    setLiveWidth(next);
  };

  const onResizeEnd = () => {
    const dragged = liveWidthRef.current;
    resizeRef.current = null;
    liveWidthRef.current = null;
    setLiveWidth(null);
    setResizing(false);
    if (dragged) setWidths({ ...prefs.widths, [dragged.id]: dragged.width });
  };

  const onResizeReset = (id: ColumnId) => {
    resizeRef.current = null;
    liveWidthRef.current = null;
    setLiveWidth(null);
    setResizing(false);
    if (prefs.widths[id] === undefined) return;
    const next = { ...prefs.widths };
    delete next[id];
    setWidths(next);
  };

  // Every parent id in the current world — collapse-all's target set.
  const parentIds = useMemo(() => {
    const ids: string[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.children.length > 0) ids.push(n.task.id);
        walk(n.children);
      }
    };
    walk(world);
    return ids;
  }, [world]);

  const rows = useMemo(() => {
    return flattenVisible(world, {
      collapse,
      query,
      filters: prefs.filters,
      sort,
      statusRank,
      sizeRank,
      today: todayLocal(),
    });
  }, [world, collapse, query, prefs.filters, sort, statusRank, sizeRank]);

  // The leading controls column auto-fits its content (it holds a
  // grip and a chevron — no wasted width, no resize grip of its own):
  // grip 14 + gap 5 + chevron 16, the cell's 12px side paddings, plus the
  // deepest VISIBLE indent (18px per level — collapses shrink it back) and
  // the leading cell's 24px side padding. The header's collapse-all/
  // expand-all pair sets the floor. A <col> width is the BORDER box —
  // padding must be inside it, or the browser renders the column wider
  // than asked and the surplus gets redistributed over every neighbour.
  const maxDepth = rows.reduce((m, r) => Math.max(m, r.depth), 0);
  const leadingWidth = Math.max(96, 59 + maxDepth * 18);

  // The scroll floor tracks the LIVE widths — a drag widens the table
  // instead of squeezing neighbours, and the scroll catches up on release.
  const minTableWidthValue = useMemo(
    () => minTableWidth(columns, effectiveWidths, leadingWidth),
    [columns, effectiveWidths, leadingWidth],
  );

  // The space the table has to fill: the ScrollContainer's INNER box — the
  // table's own containing block (it carries the 980px floor, and its width
  // shrinks when a vertical scrollbar appears, which the scrollport's own
  // border box would not report). The table spans it because a sticky cell
  // never leaves its row: at the declared width alone the row stops where
  // the columns stop, stranding the rail mid-view on a wide screen.
  // Measured before paint (layout effect) so the first frame is already
  // right; the observer keeps it current across window resizes, sidebar
  // collapses, and scrollbar toggles. jsdom reports 0 — no layout — which
  // leaves the declared width in charge there.
  const tableRef = useRef<HTMLTableElement>(null);
  const [scrollportWidth, setScrollportWidth] = useState(0);
  useLayoutEffect(() => {
    const inner = tableRef.current?.parentElement;
    if (!inner) return;
    const measure = () => setScrollportWidth(inner.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  // Exact colgroup widths — every column explicit (the neighbour bug:
  // resizing A also resized its NEIGHBOUR). The browser redistributes any
  // surplus between the table's width and the sum of the <col> widths over
  // ALL columns, so the sum must equal the width EXACTLY.
  //
  // The widths are the DECLARED widths, not measured boxes: Mantine's
  // global reset sets `box-sizing: border-box` on every element, so a <col>
  // width already includes the cell's 24px of `horizontalSpacing` padding.
  // Fixed columns take their effective width; the flexible columns
  // (title/goals) split what remains in proportion to their minimums, the
  // last one taking the rounding remainder. A drag therefore moves space
  // only between the dragged column and the flex ones.

  // The table's target width: the declared sum, floored so a narrow
  // viewport scrolls instead of crushing the columns, and floored to the
  // measured space as well — the rail is sticky, and a sticky cell never
  // leaves its own row, so the row itself has to span the visible width for
  // the ⋮ + root button to float at the view's right edge. Computed inline
  // rather than memoized — it feeds `widths`, which is the only consumer, so
  // a memo here would cache a value that is read exactly once per render.
  const fixedSum = columns.reduce((s, c) => s + (colWidth(c, effectiveWidths) ?? 0), 0);
  const totalMin = columns
    .filter((c) => colWidth(c, effectiveWidths) === undefined)
    .reduce((s, c) => s + flexMinWidth(c), 0);
  const tableWidth = Math.max(minTableWidthValue, fixedSum + leadingWidth + TRAILING_FRAME + totalMin, scrollportWidth);

  // Every column's explicit width — the sum equals tableWidth exactly, so
  // the browser has no slack to hand to the neighbours. Plain, not memoized:
  // it is read once per render (the colgroup), so a memo would cache a value
  // nobody else asks for.
  const widths = planColumnWidths(columns, effectiveWidths, tableWidth, leadingWidth);

  // The rail's own <col> takes whatever the plan leaves — the flex columns'
  // share is already subtracted, so this is TRAILING_FRAME, plus the span's
  // surplus when every column is pinned and no flex column can absorb it.
  // The rail absorbs that case rather than leaving a gap for the browser to
  // spread over pinned neighbours (which would drag the rendered widths off
  // their declared ones).
  const trailingWidth = tableWidth - leadingWidth - columns.reduce((s, c) => s + (widths.get(c.id) ?? 0), 0);

  const filtering = query.trim() !== "" || contentFiltersActive(prefs.filters);
  // The bands hide whenever the screen would lie about where the task
  // lands: a sibling sort reorders the display, and a query/filter can
  // make the new row invisible the moment it appears. An empty account
  // hides them entirely — the first-run welcome owns that space (the
  // band's own empty-tree arm still serves a rooted view whose subtree is
  // empty but has records behind it).
  const bandsSuppressed = sort !== null || filtering || records.length === 0;

  const onToggleCollapse = useCallback((id: string) => {
    setCollapse((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const onCollapseAll = useCallback(() => setCollapse(new Set(parentIds)), [parentIds]);
  const onExpandAll = useCallback(() => setCollapse(new Set()), []);

  const onSort = useCallback((key: SortKey) => setSort((s) => cycleSort(s, key)), []);
  const onClearSort = useCallback(() => setSort(null), []);
  const onToggleColumn = useCallback(
    (id: ColumnId) => setColumns({ ...prefs.columns, [id]: !prefs.columns[id] }),
    [prefs.columns, setColumns],
  );

  // The row handler set — truthful intent handlers from the task-actions
  // adapter, mapped to the rows' narrower interface. The row handlers
  // widen as more affordances land.
  //
  // The adapter's identity is deliberately NOT a dependency. The bag carries
  // live modal targets — the pages read moveTarget / addChildTarget off it —
  // so it must hand out a fresh object whenever a target changes, and opening
  // a modal is exactly a moment when no row prop has changed. Depending on it
  // would rebuild this set on every modal open and push every row through the
  // gate for nothing. Each handler reads the adapter through a ref at CALL
  // time instead, so this set is keyed on the two things that do change what
  // a row renders: the records, and the page's root callback.
  //
  // Call time, not memo time: a store write lands new records and a new
  // adapter in the same render, and a value captured while this memo runs
  // would still be the previous one — an indent resolved against records the
  // write has already replaced.
  const actionsRef = useRef(actions);
  useLayoutEffect(() => {
    actionsRef.current = actions;
  }, [actions]);

  const rowActions: TaskRowActions = useMemo(
    () => ({
      onComplete: (task, statusID) => actionsRef.current.complete(task, statusID),
      // Title click and Enter-on-row open the deep-edit modal — the
      // same seam the row menu's "Edit details…" opens.
      onOpenEdit: (task) => actionsRef.current.editDetails(task),
      onArchive: (task) => actionsRef.current.archive(task),
      onArchiveSubtree: (task) => actionsRef.current.archiveSubtree(task),
      onDuplicate: (task, cascade) => actionsRef.current.duplicate(task, cascade),
      onIndentToggle: (task, indent) => actionsRef.current.indentToggle(task, indent),
      // The menu's disabled states are the pure core's answers — an enabled
      // item always has a resolvable target (no dead clicks).
      canIndent: (t) => resolveIndent(t, records) !== null,
      canOutdent: (t) => resolveOutdent(t, records) !== null,
      onMove: (task) => actionsRef.current.move(task),
      onMoveStatus: (task, statusID) => actionsRef.current.moveStatus(task, statusID),
      onSetPriority: (task, priority) => actionsRef.current.setPriority(task, priority),
      onSetSize: (task, sizeID) => actionsRef.current.setSize(task, sizeID),
      onSetDueDate: (task, date) => actionsRef.current.setDueDate(task, date),
      onSetGoals: (task, goalNames) => actionsRef.current.setGoals(task, goalNames),
      onAddChildOpen: (task) => actionsRef.current.openAddChild(task),
      onEditDetails: (task) => actionsRef.current.editDetails(task),
      onRootHere,
    }),
    [records, onRootHere],
  );

  function onDragStart(event: DragStartEvent) {
    const target = event.activatorEvent.target as Element | null;
    const rowEl = target?.closest?.("[data-tree-row]") as HTMLElement | null;
    const gripRect = (target?.closest?.("button") as HTMLElement | null)?.getBoundingClientRect();
    const rect = rowEl?.getBoundingClientRect();
    const row = rows.find((r) => r.task.id === String(event.active.id)) ?? null;
    setDragOverlay(
      row && rect && gripRect
        ? {
            row,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            correction: { x: Math.round(rect.left - gripRect.left), y: Math.round(rect.top - gripRect.top) },
          }
        : null,
    );
  }

  function onDragEnd(event: DragEndEvent) {
    setDragOverlay(null);
    actions.treeDrop(String(event.active.id), event.over ? String(event.over.id) : null);
  }

  function onDragCancel() {
    // Escape/resize/visibility/pointercancel all land here; without this
    // the drag overlay, the suppressed band and the strip strand until the next drag.
    setDragOverlay(null);
  }

  const headerCell = (c: ColumnDef) => {
    const f = { filters: prefs.filters, onChange: setFilters };
    const filter = (() => {
      switch (c.id) {
        case "title":
          // The Inbox filter rides
          // the always-visible title header.
          return <InboxFilter {...f} />;
        case "status":
          return <StatusFilter {...f} statuses={statuses} />;
        case "goals":
          return <GoalsFilter {...f} goals={goals} />;
        case "priority":
          return <PriorityFilter {...f} />;
        case "size":
          return <SizeFilter {...f} sizes={sizes} />;
        case "due":
          return <DueFilter {...f} />;
        case "progress":
          return <ProgressFilter {...f} />;
        case "span":
          return <SpanFilter {...f} />;
        default:
          return null;
      }
    })();
    if (c.sortable) {
      return (
        <Group gap={4} wrap="nowrap">
          <SortHeader label={c.label} sortKey={c.sortable} sort={sort} onSort={onSort} onClear={onClearSort} />
          {filter}
        </Group>
      );
    }
    return (
      <Group gap={4} wrap="nowrap">
        <span style={HEADER_LABEL_STYLE}>{c.label}</span>
        {filter}
      </Group>
    );
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
      collisionDetection={pointerWithin}
      measuring={TREE_MEASURING}
    >
      <Stack gap="sm" style={{ flex: 1, minHeight: 0 }}>
      <Group gap="md" align="center">
        <SearchBox value={query} onChange={setQuery} />
        <div style={{ flex: 1 }} />
        <UndoRedoButtons />
        <Switch
          size="xs"
          label="Show completed"
          checked={prefs.filters.showCompleted}
          onChange={(e) => setFilters({ ...prefs.filters, showCompleted: e.currentTarget.checked })}
          data-testid="filter-show-completed"
        />
        <ColumnsMenu columns={prefs.columns} onToggle={onToggleColumn} />
      </Group>
      {/* The header stays through both emptinesses — the empty state is a
          row inside the table, not a swap-out (sort, filters remain
          reachable to loosen the query; the first-run row points at the
          capture bar). */}
      {/* The wrapper is the horizontal scrollport: its minWidth is the
          980px FLOOR, deliberately below the live table width — at the
          minWidth={tableWidth} the wrapper never scrolled internally
          (the page did instead), which is why the sticky trailing rail
          would have pinned to the table's own off-screen
          edge. Wide viewports: the table spans the wrapper (the flex
          columns take the span), so the rail's row reaches the wrapper's
          right edge and the rail floats at the view's edge; narrow: the
          wrapper scrolls and the rail sticks to it. */}
      <Table.ScrollContainer
        minWidth={MIN_TABLE_WIDTH}
        type="native"
        data-testid="tree-scroll"
        // Production seam: InsertBand measures against this scrollport.
        data-tree-scroll
        // Fills the flex column: the wrapper is BOTH scrollports
        // now — horizontal (columns) and vertical (rows) — and the sticky
        // header sticks to its top edge. Full height even with few rows, so
        // the scrollbar always lives at the table's right/bottom edge.
        style={{ flex: 1, minHeight: 0 }}
      >
        <Table
          ref={tableRef}
          stickyHeader
          verticalSpacing={10}
          horizontalSpacing={12}
          layout="fixed"
          highlightOnHover
          style={{ width: tableWidth, tableLayout: "fixed" }}
        >
          <colgroup>
            <col style={{ width: leadingWidth }} />
            {columns.map((c) => (
              <col key={c.id} style={{ width: widths.get(c.id) }} />
            ))}
            <col style={{ width: trailingWidth }} />
          </colgroup>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>
                <Group gap={8} wrap="nowrap">
                  <Tooltip label="Collapse all" withinPortal>
                    <button className={classes.headerBtn} onClick={onCollapseAll} aria-label="Collapse all" data-testid="header-collapse-all">
                      <IconMinus size={15} />
                    </button>
                  </Tooltip>
                  <Tooltip label="Expand all" withinPortal>
                    <button className={classes.headerBtn} onClick={onExpandAll} aria-label="Expand all" data-testid="header-expand-all">
                      <IconPlus size={15} />
                    </button>
                  </Tooltip>
                </Group>
              </Table.Th>
              {columns.map((c, i) => (
                <Table.Th key={c.id}>
                  {headerCell(c)}
                  {/* No grip on the LAST field column: its right edge IS the
                      rail's edge, so a drag line there reads as a resize
                      handle for the pinned lane — a fixed frame that never
                      resizes. The column keeps its width model (flex share or
                      declared); it just can't be hand-resized. */}
                  {i < columns.length - 1 && (
                    <ResizeHandle
                      column={c}
                      onStart={onResizeStart}
                      onMove={onResizeMove}
                      onEnd={onResizeEnd}
                      onReset={onResizeReset}
                    />
                  )}
                </Table.Th>
              ))}
              {/* The header cell of the sticky trailing rail — Mantine's
                  sticky header keeps the top axis; the module class adds
                  the right one, so the corner never scrolls away. */}
              <Table.Th className={classes.trailingCell} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.length === 0 ? (
              <Table.Tr>
                <Table.Td colSpan={columns.length + 2}>
                  {/* The header stays through both emptinesses — the state is
                      a row inside the table, not a swap-out: a query keeps
                      its "no matches" answer, and a first-run account gets
                      the shared welcome instead of a bare grid. */}
                  {filtering ? (
                    <Text size="sm" c="dimmed" data-testid="tree-no-matches" py="md">
                      No tasks match.
                    </Text>
                  ) : (
                    <FirstRun />
                  )}
                </Table.Td>
              </Table.Tr>
            ) : (
              <TaskRowList
                rows={rows}
                columns={columns}
                statuses={statuses}
                sizes={sizes}
                goals={goals}
                query={query}
                onToggleCollapse={onToggleCollapse}
                actions={rowActions}
                flashId={flashId ?? undefined}
              />
            )}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      </Stack>
      {/* The insertion band — hover a seam or the tail; the pointer's x
          picks the act (centre = add child, outside = add task). Fixed
          layer over the scrollport; the flash it triggers rides the row
          through flashId. Suppressed while the screen would lie (sort /
          filter) or while a drag owns the pointer. */}
      <InsertBand
        rows={rows}
        records={records}
        rootId={rootId}
        suppressed={bandsSuppressed}
        dragging={dragOverlay !== null}
        flashing={flashId !== null}
        actions={actions}
        onLanded={setFlashId}
      />
      {/* Drag-only affordance: the strip exists while a drag is live. */}
      {dragOverlay && <TopLevelDropZone />}
      {/* A real table with this view's width plan: a bare <tr> would fall
          into the browser's anonymous table at different cell widths. */}
      <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
        {dragOverlay && (
          <DragOverlayShell testid="tree-row-drag-overlay" width={dragOverlay.width} height={dragOverlay.height} correction={dragOverlay.correction}>
            <Table
              stickyHeader
              verticalSpacing={10}
              horizontalSpacing={12}
              layout="fixed"
              // The live row is transparent over the page; the floating
              // copy fills its own box with the page's surface color.
              style={{ width: tableWidth, tableLayout: "fixed", backgroundColor: "var(--mantine-color-body)" }}
            >
              <colgroup>
                <col style={{ width: leadingWidth }} />
                {columns.map((c) => (
                  <col key={c.id} style={{ width: widths.get(c.id) }} />
                ))}
                <col style={{ width: trailingWidth }} />
              </colgroup>
              <Table.Tbody>
                <TaskRowFace row={dragOverlay.row} columns={columns} statuses={statuses} sizes={sizes} goals={goals} query={query} onToggleCollapse={onToggleCollapse} actions={rowActions} />
              </Table.Tbody>
            </Table>
          </DragOverlayShell>
        )}
      </DragOverlay>
    </DndContext>
  );
}

// ResizeHandle: the header's right-edge grip for one field column.
// Pointer capture keeps the drag alive outside the header; double-click
// resets the column to its default width. The leading/trailing frames are
// not resizable, and neither is the LAST field column — its right edge is
// the rail's edge, where a grip would read as a handle for the rail.
function ResizeHandle({
  column,
  onStart,
  onMove,
  onEnd,
  onReset,
}: {
  column: ColumnDef;
  onStart: (e: ReactPointerEvent<HTMLSpanElement>, c: ColumnDef) => void;
  onMove: (e: ReactPointerEvent<HTMLSpanElement>) => void;
  onEnd: () => void;
  onReset: (id: ColumnId) => void;
}) {
  return (
    <span
      className={classes.resizeHandle}
      data-testid={`resize-${column.id}`}
      aria-label={`Resize ${column.label}`}
      onPointerDown={(e) => onStart(e, column)}
      onPointerMove={onMove}
      onPointerUp={onEnd}
      onPointerCancel={onEnd}
      onDoubleClick={() => onReset(column.id)}
    />
  );
}

// SortHeader: the sort cycle — click asc, again desc, × clears back to
// tree position (the default).
function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  onClear,
}: {
  label: string;
  sortKey: SortKey;
  sort: SortState | null;
  onSort: (key: SortKey) => void;
  onClear: () => void;
}) {
  const active = sort?.key === sortKey;
  return (
    <Group gap={4} wrap="nowrap">
      <button className={classes.sortBtn} onClick={() => onSort(sortKey)} data-testid={`sort-${sortKey}`}>
        <span style={HEADER_LABEL_STYLE}>{label}</span>
        <span style={{ opacity: active ? 1 : 0.3, fontSize: 10 }} aria-hidden>
          {active ? (sort!.dir === "asc" ? "▲" : "▼") : "▲▼"}
        </span>
      </button>
      {active && (
        <button className={classes.sortClear} onClick={onClear} aria-label={`Clear ${label} sort`} data-testid={`sort-clear-${sortKey}`}>
          ×
        </button>
      )}
    </Group>
  );
}

// ColumnsMenu: every field column as a checklist (the frame columns —
// leading controls, trailing row menu — are structural, never toggled).
// Selections persist via useViewPrefs.
function ColumnsMenu({ columns, onToggle }: { columns: ColumnPrefs; onToggle: (id: ColumnId) => void }) {
  return (
    <Menu withinPortal position="bottom-end" shadow="md" closeOnClickOutside>
      <Menu.Target>
        <Button
          size="xs"
          radius="xl"
          variant="outline"
          color="gray"
          rightSection={<span style={{ fontSize: 9 }}>▾</span>}
          data-testid="columns-menu"
        >
          Columns
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Columns</Menu.Label>
        {COLUMN_DEFS.map((c) => (
          <Menu.Item
            key={c.id}
            closeMenuOnClick={false}
            leftSection={
              <Checkbox
                size="xs"
                checked={columns[c.id]}
                onChange={() => onToggle(c.id)}
                data-testid={`column-opt-${c.id}`}
                aria-label={`${c.label} column`}
                style={{ pointerEvents: "none" }}
              />
            }
            onClick={() => onToggle(c.id)}
            data-testid={`column-row-${c.id}`}
          >
            {c.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

// TopLevelDropZone: the drag-side Outdent — a slim dashed strip under the
// tree that takes the dragged task back to the top level. Rendered only
// while a drag is live; it lights up like every other drop target. Its id is
// the module's TOP_LEVEL_DROP_ID — the semantics live in resolveTreeDrop.
function TopLevelDropZone() {
  const { setNodeRef, isOver } = useDroppable({ id: TOP_LEVEL_DROP_ID });
  return (
    <div
      ref={setNodeRef}
      data-testid="top-level-drop"
      style={{
        border: `2px dashed ${isOver ? "var(--mantine-primary-color-5)" : "var(--mantine-color-border)"}`,
        borderRadius: 8,
        padding: "8px 0",
        textAlign: "center",
        color: isOver ? "var(--mantine-primary-color-7)" : "var(--mantine-color-dimmed)",
        backgroundColor: isOver ? "var(--mantine-primary-color-0)" : undefined,
        fontSize: 13,
        marginTop: 4,
      }}
    >
      Drop here to move to top level
    </div>
  );
}
