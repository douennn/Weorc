// lib/table.ts — pure view math for the table-shaped tree view.
// No React, no I/O: flatten with collapse +
// filter-in-place + search force-expand, sibling sort with nulls-last, the
// filter predicate, and the column config model. The UI (Table rows & cell
// editors, Search box & filter bar) renders whatever this returns.

import type { Size, Status, TaskRecord } from "@/lib/types";
import type { TreeNode } from "@/lib/tree";
import { shiftISO } from "@/lib/day";

// --- columns ---------------------------------------------------------------

export type ColumnId =
  | "title"
  | "status"
  | "priority"
  | "size"
  | "due"
  | "progress"
  | "span"
  | "goals"
  | "completed";

/** Every field column is togglable from the Columns menu (the leading
 * controls and trailing row-menu frames are structural, never toggled). */
export type ColumnPrefs = Record<ColumnId, boolean>;

export interface ColumnDef {
  id: ColumnId;
  label: string;
  /** Fixed pixel width, or "flex" to share the remainder. */
  width: number | "flex";
  /** Which sort key the header cycles; null = not sortable. */
  sortable: SortKey | null;
}

export const DEFAULT_COLUMN_PREFS: ColumnPrefs = {
  title: true,
  status: true,
  priority: true,
  size: true,
  due: true,
  progress: true,
  span: true,
  goals: true,
  completed: false,
};

/** Canonical column order. */
export const COLUMN_DEFS: ColumnDef[] = [
  { id: "title", label: "Task", width: "flex", sortable: "title" },
  { id: "status", label: "Status", width: 132, sortable: "status" },
  { id: "priority", label: "Priority", width: 92, sortable: "priority" },
  { id: "size", label: "Size", width: 84, sortable: "size" },
  { id: "due", label: "Due", width: 112, sortable: "due" },
  { id: "progress", label: "Progress", width: 96, sortable: "progress" },
  { id: "span", label: "Span", width: 112, sortable: "span" },
  { id: "goals", label: "Goals", width: "flex", sortable: null },
  { id: "completed", label: "Completed", width: 112, sortable: null },
];

/** The rendered column set for the given prefs, in canonical order. */
export function activeColumns(prefs: ColumnPrefs): ColumnDef[] {
  return COLUMN_DEFS.filter((c) => prefs[c.id]);
}

// --- column widths (user resize) -------------------------------------------

/** id → user-resized pixel width. Absent = the column's default (a flex
 * column shares the remainder). Persisted with the view prefs; a resized
 * flex column becomes fixed. */
export type ColumnWidths = Partial<Record<ColumnId, number>>;

/** The floor a drag cannot cross — a crushed column is useless. The title
 * keeps a wider floor: it carries the tree. */
export const minColumnWidth = (id: ColumnId): number => (id === "title" ? 160 : 60);

/** A column's effective width: the user's resize wins, else the def's
 * fixed width, else undefined (flex shares the remainder). */
export function colWidth(def: ColumnDef, widths: ColumnWidths): number | undefined {
  return widths[def.id] ?? (def.width === "flex" ? undefined : def.width);
}

/** The trailing frame: the row's ⋮ menu plus the root button beside it.
 * It is fixed — never resizable, like the leading frame — so it is a
 * constant every width calculation shares. 44px held the ⋮ alone; the
 * second control needs 68px. */
export const TRAILING_FRAME = 68;

/** The horizontal-scroll floor: the fixed frames (the auto-sized leading
 * controls column + the trailing row controls) plus every active column at
 * its effective width; an unresized flex column counts its share estimate
 * (title 260, other 160). `MIN_TABLE_WIDTH` is also the ScrollContainer's
 * own minWidth — the scrollport's floor, so the wrapper (not the page) is
 * the horizontal scrollport and the sticky trailing rail pins to the
 * visible edge. The TABLE's floor is conditional (see `minTableWidth`). */
export const MIN_TABLE_WIDTH = 980;

export function minTableWidth(columns: ColumnDef[], widths: ColumnWidths, leading = 158): number {
  const fixed = columns.reduce((sum, c) => sum + (colWidth(c, widths) ?? (c.id === "title" ? 260 : 160)), 0);
  // The scroll floor guards squeezing — work only unpinned columns can
  // receive. With every column pinned there is no absorber left: raising
  // the table over the pins' sum would leave the gap ownerless for the
  // browser to redistribute over the columns (pin values drifting from
  // pixels), so the floor yields to the declared sum. The wrapper's own
  // minWidth floor is separate and unconditional.
  const hasFlex = columns.some((c) => colWidth(c, widths) === undefined);
  return Math.max(hasFlex ? MIN_TABLE_WIDTH : 0, fixed + leading + TRAILING_FRAME);
}

/** Per-column minimums for the flexible columns — the title carries the
 * tree so it keeps a wider floor; the rest share equally. */
export function flexMinWidth(c: ColumnDef): number {
  return c.id === "title" ? 260 : 160;
}

/** Explicit width for every active column, so the browser has no slack to
 * redistribute over the neighbours (the neighbour bug).
 *
 * The browser gives any surplus between the table's width and the sum of
 * the <col> widths to every column, so the sum must equal the width
 * EXACTLY. Fixed columns take their effective width (user resize, else the
 * measured cell box, else the declared default); the flexible columns split
 * what remains in proportion to their minimums, the last one taking the
 * rounding remainder. */
export function planColumnWidths(
  columns: ColumnDef[],
  widths: ColumnWidths,
  tableWidth: number,
  leading: number,
  measured?: Map<ColumnId, number>,
): Map<ColumnId, number> {
  const fixedOf = (c: ColumnDef): number | undefined => widths[c.id] ?? measured?.get(c.id) ?? (c.width === "flex" ? undefined : c.width);
  const fixedSum = columns.reduce((sum, c) => sum + (fixedOf(c) ?? 0), 0);
  const flexCols = columns.filter((c) => fixedOf(c) === undefined);
  const totalMin = flexCols.reduce((sum, c) => sum + flexMinWidth(c), 0);
  const remainder = tableWidth - fixedSum - leading - TRAILING_FRAME;

  const plan = new Map<ColumnId, number>();
  let left = remainder;
  flexCols.forEach((c, i) => {
    // The last flex column takes the rounding remainder so the widths sum
    // EXACTLY to the table width — no slack to redistribute.
    const share = i === flexCols.length - 1 ? left : Math.round((remainder * flexMinWidth(c)) / totalMin);
    left -= share;
    plan.set(c.id, share);
  });
  for (const c of columns) {
    const fixed = fixedOf(c);
    if (fixed !== undefined) plan.set(c.id, fixed);
  }
  return plan;
}

// --- sort ------------------------------------------------------------------

export type SortKey = "title" | "status" | "priority" | "size" | "due" | "progress" | "span";
export interface SortState {
  key: SortKey;
  dir: "asc" | "desc";
}

/** Header click cycle: unsorted → asc → desc → unsorted (tree position). */
export function cycleSort(current: SortState | null, key: SortKey): SortState | null {
  if (!current || current.key !== key) return { key, dir: "asc" };
  if (current.dir === "asc") return { key, dir: "desc" };
  return null;
}

/** id → sort rank: every status by its rank (own-able = orderable). */
export function statusSortRank(statuses: Status[]): Map<string, number> {
  return new Map(statuses.map((s) => [s.id, s.rank]));
}

/** id → point value (XS=1 S=2 M=3 L=5 XL=8 — monotonic, so the raw points sort). */
export function sizeSortRank(sizes: Size[]): Map<string, number> {
  return new Map(sizes.map((s) => [s.id, s.points]));
}

/**
 * Bucket a point sum back to the nearest size LETTER (the abstract-first
 * display: numbers never surface — the sum exists for ordering only).
 * Nearest by value, ties rounding UP (a 4 sits between M=3 and L=5 → L);
 * sums below the smallest or above the largest clamp to the ends. Returns
 * null when the catalog is empty — the caller shows nothing rather than
 * inventing a letter.
 */
export function sizeLetterFor(pointsTotal: number, sizes: Size[]): string | null {
  const ordered = [...sizes].sort((a, b) => a.points - b.points);
  if (ordered.length === 0) return null;
  let best = ordered[0]!;
  let bestDist = Math.abs(pointsTotal - best.points);
  for (const s of ordered.slice(1)) {
    const dist = Math.abs(pointsTotal - s.points);
    if (dist <= bestDist) { // ties round UP (a 4 between M=3 and L=5 → L)
      best = s;
      bestDist = dist;
    }
  }
  return best.name;
}

const baseOrder = (a: TaskRecord, b: TaskRecord): number =>
  a.position.localeCompare(b.position) || a.id.localeCompare(b.id);

/**
 * Sibling comparator for the active sort. Nulls (unset fields) sort last in
 * BOTH directions; ties fall back to tree position.
 */
export function compareTasks(
  a: TaskRecord,
  b: TaskRecord,
  sort: SortState | null,
  statusRank: Map<string, number>,
  sizeRank: Map<string, number>,
): number {
  if (!sort) return baseOrder(a, b);
  const sign = sort.dir === "asc" ? 1 : -1;
  let va: string | number | null = null;
  let vb: string | number | null = null;
  switch (sort.key) {
    case "title":
      va = a.title.toLowerCase();
      vb = b.title.toLowerCase();
      break;
    case "status":
      va = a.status_id ? (statusRank.get(a.status_id) ?? null) : null;
      vb = b.status_id ? (statusRank.get(b.status_id) ?? null) : null;
      break;
    case "priority":
      va = a.priority ?? null;
      vb = b.priority ?? null;
      break;
    case "size":
      va = a.size_id ? (sizeRank.get(a.size_id) ?? null) : null;
      vb = b.size_id ? (sizeRank.get(b.size_id) ?? null) : null;
      break;
    case "due":
      va = a.due_date ?? null;
      vb = b.due_date ?? null;
      break;
    case "progress":
      // Sort by fraction done — leaves (no counts) sort last like every
      // other unset value. A 0/10 parent ranks below a 1/2 parent.
      va = a.total_count !== undefined && a.done_count !== undefined && a.total_count > 0 ? a.done_count / a.total_count : null;
      vb = b.total_count !== undefined && b.done_count !== undefined && b.total_count > 0 ? b.done_count / b.total_count : null;
      break;
    case "span":
      // The span's end is its meaning (when the subtree finishes) — the
      // range sorts by its latest date, absent spans last.
      va = a.span_end ?? null;
      vb = b.span_end ?? null;
      break;
  }
  if (va === null && vb === null) return baseOrder(a, b);
  if (va === null) return 1;
  if (vb === null) return -1;
  if (typeof va === "string" && typeof vb === "string") {
    return va.localeCompare(vb) * sign || baseOrder(a, b);
  }
  return ((va as number) - (vb as number)) * sign || baseOrder(a, b);
}

// --- filters ---------------------------------------------------------------

export type DueWindow = null | "overdue" | "today" | "week" | "none";

/** Progress states over the computed fact (leaves carry no progress). */
export type ProgressWindow = null | "untouched" | "started" | "complete";

export interface FilterSet {
  /** Status ids — OR within the dimension. */
  statuses: string[];
  /** Goal ids — OR within the dimension. */
  goals: string[];
  /** Priorities 1..4 — OR within the dimension. */
  priority: number[];
  /** Size ids — OR within the dimension. */
  size: string[];
  /** Single-select window against due_date. */
  dueWindow: DueWindow;
  /** Single-select window over the computed progress fact (parents only). */
  progressWindow: ProgressWindow;
  /** Single-select window against span_end (the subtree's finish). */
  spanWindow: DueWindow;
  /** The derived Inbox (untriaged captures). */
  inboxOnly: boolean;
  /** Done tasks hide when false (subtree-preserving — see flattenVisible). */
  showCompleted: boolean;
}

export const DEFAULT_FILTERS: FilterSet = {
  statuses: [],
  goals: [],
  priority: [],
  size: [],
  dueWindow: null,
  progressWindow: null,
  spanWindow: null,
  inboxOnly: false,
  showCompleted: true,
};

/**
 * Content filters only — the dimensions that force-expand the tree while
 * active (matches must not hide behind a collapse). showCompleted is
 * excluded: it hides done leaves without needing expansion, and it is a
 * persisted preference, so collapse must keep working while it is off.
 */
export function contentFiltersActive(f: FilterSet): boolean {
  return (
    f.statuses.length > 0 ||
    f.goals.length > 0 ||
    f.priority.length > 0 ||
    f.size.length > 0 ||
    f.dueWindow !== null ||
    f.progressWindow !== null ||
    f.spanWindow !== null ||
    f.inboxOnly
  );
}

/** The row's own done-ness: its own status is terminal (done or
 * cancelled). The tree's done presentation reads this, never the subtree
 * roll-up — a parent whose children all resolve is display-only, so it
 * keeps its own status and its place in the list; the ready badge carries
 * the collective fact. */
export function ownTerminal(task: TaskRecord): boolean {
  return task.status_type === "done" || task.status_type === "cancelled";
}

/** Case-insensitive substring — the one spelling of "does this text contain
 *  the query". An empty query matches everything, so a caller can pass the
 *  raw input straight through. */
export function matchesText(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.toLowerCase());
}

/** Case-insensitive substring on the title, trimmed first — a stray space
 *  must not hide every match. */
export function matchesQuery(task: TaskRecord, query: string): boolean {
  const q = query.trim();
  return q === "" || matchesText(task.title, q);
}

const WEEK_DAYS = 7;

/** The task's own filter verdict (visibility of descendants is flatten's job). */
export function taskPasses(task: TaskRecord, f: FilterSet, today: string): boolean {
  if (f.statuses.length > 0 && !f.statuses.includes(task.status_id)) return false;
  if (f.goals.length > 0 && !(task.goals ?? []).some((g) => f.goals.includes(g.id))) return false;
  if (f.priority.length > 0 && (task.priority === undefined || !f.priority.includes(task.priority))) return false;
  if (f.size.length > 0 && (!task.size_id || !f.size.includes(task.size_id))) return false;
  if (f.dueWindow !== null) {
    const due = task.due_date;
    if (f.dueWindow === "none" && due) return false;
    if (f.dueWindow === "overdue" && (!due || due >= today)) return false;
    if (f.dueWindow === "today" && due !== today) return false;
    if (f.dueWindow === "week" && (!due || due < today || due > shiftISO(today, WEEK_DAYS))) return false;
  }
  if (f.progressWindow !== null) {
    // The fact is parents-only; any non-null window excludes leaves
    // (subtree-preserving flatten keeps their matching ancestors visible).
    if (task.total_count === undefined || task.done_count === undefined) return false;
    const { done_count: done, total_count: total } = task;
    if (f.progressWindow === "untouched" && done !== 0) return false;
    if (f.progressWindow === "started" && !(done > 0 && done < total)) return false;
    if (f.progressWindow === "complete" && done !== total) return false;
  }
  if (f.spanWindow !== null) {
    // Windows read span_end — the subtree's finish. "No span" matches
    // leaves and undated subtrees alike.
    const end = task.span_end;
    if (f.spanWindow === "none" && end) return false;
    if (f.spanWindow === "overdue" && (!end || end >= today)) return false;
    if (f.spanWindow === "today" && end !== today) return false;
    if (f.spanWindow === "week" && (!end || end < today || end > shiftISO(today, WEEK_DAYS))) return false;
  }
  if (f.inboxOnly && !task.in_inbox) return false;
  if (!f.showCompleted && ownTerminal(task)) return false;
  return true;
}

// --- flatten ---------------------------------------------------------------

export interface ProtoRow {
  task: TaskRecord;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

interface FlattenOptions {
  /** Session-global collapsed ids; ignored while the view is filtered. */
  collapse: Set<string>;
  query: string;
  filters: FilterSet;
  sort: SortState | null;
  statusRank: Map<string, number>;
  sizeRank: Map<string, number>;
  /** Today as YYYY-MM-DD — injected so tests are deterministic. */
  today: string;
}

/**
 * The table's row model: visible rows for the current collapse set, query,
 * and filters. Visibility is subtree-preserving — a node shows when it
 * passes (query + filters) OR any descendant does, so matches never orphan.
 * Force-expand: while a query or content filter is active every visible
 * parent renders expanded (a view effect — the collapse set is never
 * mutated); with no query/filters, collapse state applies. Sort orders each
 * sibling group independently; tree position is the default.
 */
export function flattenVisible(roots: TreeNode[], opts: FlattenOptions): ProtoRow[] {
  const { collapse, query, filters, sort, statusRank, sizeRank, today } = opts;
  const forceExpand = query.trim() !== "" || contentFiltersActive(filters);
  const passes = (t: TaskRecord): boolean => matchesQuery(t, query) && taskPasses(t, filters, today);

  // Phase 1: subtree pass flags (bottom-up), so a parent can stay visible as
  // context for a matching descendant.
  const subtreePass = (node: TreeNode): boolean => {
    if (passes(node.task)) return true;
    return node.children.some(subtreePass);
  };

  const out: ProtoRow[] = [];
  const walk = (nodes: TreeNode[], depth: number): void => {
    const ordered = [...nodes].sort((a, b) => compareTasks(a.task, b.task, sort, statusRank, sizeRank));
    for (const node of ordered) {
      if (!subtreePass(node)) continue; // filtered out (no matching descendant either)
      const hasKids = node.children.length > 0;
      const expanded = forceExpand || !collapse.has(node.task.id);
      out.push({ task: node.task, depth, hasChildren: hasKids, expanded });
      if (hasKids && expanded) walk(node.children, depth + 1);
    }
  };
  walk(roots, 0);
  return out;
}
