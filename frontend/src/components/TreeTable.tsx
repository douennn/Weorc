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
  type FilterSet,
  type ProtoRow,
  type SortKey,
  type SortState,
} from "@/lib/table";
import { useViewPrefs } from "@/lib/viewPrefs";
import { TOP_LEVEL_DROP_ID, type TaskActions } from "@/lib/taskActions";
import { resolveIndent, resolveOutdent, subtreeOf } from "@/lib/actions";
import TaskRowList, { type TaskRowActions, TaskRowFace } from "@/components/TaskRow";
import { FirstRun } from "@/components/FirstRun";
import { InsertBand } from "@/components/InsertBand";
import { DragOverlayShell } from "@/components/DragOverlayShell";
import { UndoRedoButtons } from "@/components/UndoRedoButtons";
import { SearchBox } from "@/components/SearchBox";
import { DueFilter, GoalsFilter, InboxFilter, PriorityFilter, ProgressFilter, SizeFilter, SpanFilter, StatusFilter } from "@/components/ColumnFilters";
import classes from "@/components/TreeTable.module.css";

// dnd-kit memoizes its context values on prop identity: written inline, every render
// makes new objects and every row re-renders; hoisted so the identities are stable and the memoized rows can gate.
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 8 } };
const TREE_MEASURING = { droppable: { strategy: MeasuringStrategy.Always } };

// The header's plain column label — the same dimmed small caps a sortable column shows
// inside its sort button and an unsortable one shows on its own, so both spell it once.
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
  /** A create that happened outside the band (the row menu's modal): the id that landed, so
   *  the table gives it the same landing cue. */
  landed?: string | null;
  /** Roots the view at a task (the row's root button). Handled in the
   * page, which owns the URL — the root IS the address, so the table never
   * mutates it. */
  onRootHere: (task: TaskRecord) => void;
}

// The tree view's state owner: transient state (query/sort/collapse) is component-local,
// filters and column prefs persist via useViewPrefs. The dnd shell keeps context above the table: handle-only sensors (clicks stay native), forgiving pointerWithin, Always-measuring for a fresh height at drop; drop semantics route through lib/actions.
export function TreeTable({ records, rootId, statuses, sizes, goals, actions, landed, onRootHere }: TreeTableProps) {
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
  // The rows a create left on screen against the view's predicate — without them a
  // filtered or searched create lands where nobody can see it.
  const [pinned, setPinned] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState("");
  // Sibling sort: header clicks cycle unsorted → asc → desc → unsorted (the
  // × clears); default and ties are tree position (lib/table.compareTasks).
  const [sort, setSort] = useState<SortState | null>(null);
  const [collapse, setCollapse] = useState<Set<string>>(() => new Set());

  // A create under a folded parent lands hidden, so newly-arrived records unfold their folded
  // parent; ids are diffed against the previous records so an unrelated write never unfolds one on purpose.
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
    // Deferred a frame — setState belongs in a callback, not the effect body; the pending set
    // survives a records change landing before the frame, so a rapid second write cannot swallow the first unfold.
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

  // Column resizing: the drag previews live and commits to the persisted prefs on release
  // (double-click drops the entry so flex shares again); the ref carries the drag's value so the commit reads a current number, not a stale closure.
  const [liveWidth, setLiveWidth] = useState<{ id: ColumnId; width: number } | null>(null);
  const liveWidthRef = useRef<{ id: ColumnId; width: number } | null>(null);
  const resizeRef = useRef<{ id: ColumnId; startX: number; startWidth: number } | null>(null);
  const [resizing, setResizing] = useState(false);

  // The drag cursor follows derived state with an effect owning document.body — a handler
  // write would mutate outside React's knowledge; cleanup restores the cursor on an interrupted drag.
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

  // The table grows to fit its enabled columns and scrolls horizontally instead of squashing
  // the flex columns (title/goals) to zero when the fixed column set overflows.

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
      pinned,
    });
  }, [world, collapse, query, prefs.filters, sort, statusRank, sizeRank, pinned]);

  // The leading controls column auto-fits its content (grip, chevron, deepest visible indent).
  // A <col> width is the BORDER box — padding must be inside it, or the browser renders the column wider and redistributes the surplus over every neighbour.
  const maxDepth = rows.reduce((m, r) => Math.max(m, r.depth), 0);
  const leadingWidth = Math.max(96, 59 + maxDepth * 18);

  // The scroll floor tracks the LIVE widths — a drag widens the table
  // instead of squeezing neighbours, and the scroll catches up on release.
  const minTableWidthValue = useMemo(
    () => minTableWidth(columns, effectiveWidths, leadingWidth),
    [columns, effectiveWidths, leadingWidth],
  );

  // The space the table fills is the ScrollContainer's INNER box (it shrinks when a vertical
  // scrollbar appears; the border box would not report it); a sticky cell never leaves its row, so the row spans the visible width — jsdom reports 0, declared width wins there.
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

  // Exact colgroup widths: the browser redistributes any surplus over ALL columns (the
  // neighbour bug), so the sum must equal the width exactly; Mantine's border-box reset means a <col> width includes the cell's padding.

  // The table's target width is floored to the measured space: the rail is sticky and the row
  // must span the visible width for the ⋮ + root button to float at the view's edge; computed inline — it is read exactly once per render.
  const fixedSum = columns.reduce((s, c) => s + (colWidth(c, effectiveWidths) ?? 0), 0);
  const totalMin = columns
    .filter((c) => colWidth(c, effectiveWidths) === undefined)
    .reduce((s, c) => s + flexMinWidth(c), 0);
  const tableWidth = Math.max(minTableWidthValue, fixedSum + leadingWidth + TRAILING_FRAME + totalMin, scrollportWidth);

  // Every column's explicit width — plain, not memoized: it is read once per render (the
  // colgroup), so a memo would cache a value nobody else asks for.
  const widths = planColumnWidths(columns, effectiveWidths, tableWidth, leadingWidth);

  // The rail's <col> takes whatever the plan leaves — including the span's surplus when every
  // column is pinned: the rail absorbs it rather than leaving a gap for the browser to spread over pinned neighbours.
  const trailingWidth = tableWidth - leadingWidth - columns.reduce((s, c) => s + (widths.get(c.id) ?? 0), 0);

  const filtering = query.trim() !== "" || contentFiltersActive(prefs.filters);
  // One landing cue for both create sites: the row flashes, and a create the predicate would
  // hide is pinned instead — the view shows what you just made.
  const land = useCallback(
    (id: string) => {
      setFlashId(id);
      setPinned((prev) => (filtering ? new Set(prev).add(id) : prev));
    },
    [filtering],
  );
  // The pin belongs to the predicate it defeated: the first change to the search or the
  // filters lets the row obey them again.
  const clearPinned = useCallback(() => setPinned((prev) => (prev.size === 0 ? prev : new Set())), []);
  const onSearch = (next: string) => {
    clearPinned();
    setQuery(next);
  };
  const onFilters = (next: FilterSet) => {
    clearPinned();
    setFilters(next);
  };
  const landedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!landed || landedRef.current === landed) return;
    landedRef.current = landed;
    land(landed);
  }, [landed, land]);
  // The band aims at rows: no records in the view means nothing to point at. A sorted,
  // searched or filtered view still has seams, and the pin keeps every create visible.
  const bandsSuppressed = records.length === 0;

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

  // The root button's unfold waits for the URL's root to land: clearing collapse first paints
  // the old world expanded before the view swaps, which reads as a jump.
  const unfold = useCallback((ids: Set<string>) => {
    setCollapse((prev) => {
      let next = prev;
      for (const id of ids) {
        if (!next.has(id)) continue;
        if (next === prev) next = new Set(prev);
        next.delete(id);
      }
      return next;
    });
  }, []);

  const pendingUnfold = useRef<{ root: string; ids: Set<string> } | null>(null);

  const rootHere = useCallback(
    (task: TaskRecord) => {
      const ids = subtreeOf(task.id, records);
      // Already the root — no navigation is coming, so the folds open in place.
      if (task.id === rootId) return unfold(ids);
      pendingUnfold.current = { root: task.id, ids };
      onRootHere(task);
    },
    [onRootHere, records, rootId, unfold],
  );

  // Runs before the rooted frame paints, so the rooted view commits expanded in one paint.
  useLayoutEffect(() => {
    const pending = pendingUnfold.current;
    if (!pending) return;
    pendingUnfold.current = null;
    if (pending.root === rootId) unfold(pending.ids);
  }, [rootId, unfold]);

  const onSort = useCallback((key: SortKey) => setSort((s) => cycleSort(s, key)), []);
  const onClearSort = useCallback(() => setSort(null), []);
  const onToggleColumn = useCallback(
    (id: ColumnId) => setColumns({ ...prefs.columns, [id]: !prefs.columns[id] }),
    [prefs.columns, setColumns],
  );

  // The row handler set: truthful intent handlers from the task-actions adapter, mapped to
  // the rows' narrower interface. The adapter's identity is deliberately NOT a dependency (its bag carries live modal targets — depending on it would rebuild this set on every modal open), so handlers read it through a ref at CALL time, keyed on records + the root callback (a memo capture would hold the previous one).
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
      onRootHere: rootHere,
    }),
    [records, rootHere],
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
    const f = { filters: prefs.filters, onChange: onFilters };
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
        <SearchBox value={query} onChange={onSearch} />
        <div style={{ flex: 1 }} />
        <UndoRedoButtons />
        <Switch
          size="xs"
          label="Show completed"
          checked={prefs.filters.showCompleted}
          onChange={(e) => onFilters({ ...prefs.filters, showCompleted: e.currentTarget.checked })}
          data-testid="filter-show-completed"
        />
        <ColumnsMenu columns={prefs.columns} onToggle={onToggleColumn} />
      </Group>
      {/* The wrapper is the horizontal scrollport; its minWidth floor is deliberately below the
          live table width — at minWidth={tableWidth} it never scrolled and the rail pinned to the table's off-screen edge; wide viewports the table spans it, narrow ones it scrolls and the rail sticks. */}
      <Table.ScrollContainer
        minWidth={MIN_TABLE_WIDTH}
        type="native"
        data-testid="tree-scroll"
        // Production seam: InsertBand measures against this scrollport.
        data-tree-scroll
        // Fills the flex column: the wrapper is BOTH scrollports — horizontal (columns) and
        // vertical (rows), sticky header to its top edge; full height keeps the scrollbar at the table's right/bottom edge.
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
                  {/* No grip on the LAST field column: its right edge IS the rail's edge, so a
                      drag line there reads as a resize handle for the pinned lane — a fixed frame that never resizes. */}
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
              {/* The sticky rail's header cell: Mantine's sticky header keeps the top axis, the
                  module class adds the right one, so the corner never scrolls away. */}
              <Table.Th className={classes.trailingCell} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.length === 0 ? (
              <Table.Tr>
                <Table.Td colSpan={columns.length + 2}>
                  {/* The header stays through both emptinesses — the empty state is a row
                      inside the table, not a swap-out (sort and filters stay reachable). */}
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
      {/* The insertion band: the pointer's x picks the act. Suppressed only when the view has no
          records to aim at, or while a drag owns the pointer. */}
      <InsertBand
        rows={rows}
        records={records}
        rootId={rootId}
        suppressed={bandsSuppressed}
        dragging={dragOverlay !== null}
        flashing={flashId !== null}
        actions={actions}
        onLanded={land}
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

// ResizeHandle: the header's right-edge grip for one field column. Pointer capture keeps
// the drag alive outside the header (double-click resets); frames and the last field column are not resizable — its right edge is the rail's edge.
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

// ColumnsMenu: every field column as a checklist (the frame columns — leading controls,
// trailing row menu — are structural, never toggled); selections persist via useViewPrefs.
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

// TopLevelDropZone: the drag-side Outdent — a slim dashed strip taking the dragged task
// back to the top level, rendered only while a drag is live; its id is the module's TOP_LEVEL_DROP_ID (semantics live in resolveTreeDrop).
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
