import type { Goal, Status, TaskRecord } from "@/lib/types";
import { buildTree, type TreeNode } from "@/lib/tree";

// Pure view math for the client-side views — everything derived from the
// one full-tree load; view switches are instant, no per-view fetches.

// boardColumns: the board's columns — every status, by rank (all statuses
// are own-able).
export function boardColumns(statuses: Status[]): Status[] {
  return [...statuses].sort((a, b) => a.rank - b.rank);
}

// The derived palette in hex — the theme's …-6 steps, which the status
// migration seeds as the built-ins' colors, so a seeded status and a
// Default one paint the same. Hex, not the scale name: only a hex
// survives every reader — the dot paints it raw and the color field's
// picker parses it.
export const HOLD_COLOR = "#fd7e14";

// statusColor: the dot/header paint. The status's own color (a custom
// hex) wins everywhere — the derived palette is the fallback: done green,
// cancelled gray, hold orange (the held vocabulary keeps its meaning),
// backlog violet, open blue. Partial on purpose: callers holding only the
// fields that decide the paint (a form's draft) pass those.
export function statusColor(status: Partial<Status> | undefined): string {
  if (!status) return "#868e96";
  if (status.color) return status.color;
  if (status.type === "done") return "#40c057";
  if (status.type === "cancelled") return "#868e96";
  if (status.blocking) return HOLD_COLOR;
  if (status.type === "backlog") return "#7950f2";
  return "#228be6";
}

export function statusIndex(statuses: Status[]): Map<string, Status> {
  return new Map(statuses.map((s) => [s.id, s]));
}

// themeSwatches: the ColorInput's swatch row — the …-6 step of every
// theme scale, the exact step the dots paint with, so a pick is always a
// color the rest of the app can render. A scale short of ten contributes
// nothing.
export function themeSwatches(colors: Record<string, readonly unknown[]>): string[] {
  return Object.values(colors)
    .map((scale) => scale[6])
    .filter((hex): hex is string => typeof hex === "string");
}

// goalNameByID: id → name lookup. A goal picker selects ids while the wire
// spells goals by NAME, so every surface crossing that seam resolves names
// through this one map.
export function goalNameByID(goals: Goal[]): Map<string, string> {
  return new Map(goals.map((g) => [g.id, g.name]));
}

export function findNode(nodes: TreeNode[], id: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.task.id === id) return node;
    const found = findNode(node.children, id);
    if (found) return found;
  }
  return undefined;
}

// worldNodes: what a rooted view draws from. The tree view shows the root
// node itself (you can still complete and edit it); an unknown root falls
// back to the full tree.
export function worldNodes(tree: TreeNode[], rootId: string | null): TreeNode[] {
  if (!rootId) return tree;
  const node = findNode(tree, rootId);
  return node ? [node] : tree;
}

// rootState: everything the rooted view needs to render, derived from the
// URL and the one full-tree load. `resolving` is the truth about the root
// — a URL that names a task the load doesn't contain (archived, deleted,
// stale) is NOT a root, so the caller renders the full world and says why,
// rather than silently disagreeing with its own address bar.
// The walk goes parent links up, root-inclusive and top-level-first.
export function rootState(records: TaskRecord[], rootId: string | null): {
  path: TaskRecord[];
  resolving: boolean;
} {
  if (!rootId) return { path: [], resolving: false };

  const byId = new Map(records.map((r) => [r.id, r]));
  const root = byId.get(rootId);
  // Not in the load → the root does not resolve. Half a path would render
  // a breadcrumb trail that lies about where the view is rooted.
  if (!root) return { path: [], resolving: false };

  const path: TaskRecord[] = [];
  const seen = new Set<string>();
  let cursor: TaskRecord | undefined = root;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    path.unshift(cursor);
    cursor = cursor.parent_id ? byId.get(cursor.parent_id) : undefined;
  }
  return { path, resolving: true };
}

// subtreeRecords: the root plus every descendant over flat records — the
// scope a rooted read (Performance) aggregates over, in the shape the
// store hands out. No root, or an id the load doesn't contain, is the full
// world — callers gate on rootState's `resolving` before passing an id.
export function subtreeRecords(records: TaskRecord[], rootId: string | null): TaskRecord[] {
  if (!rootId) return records;
  const root = records.find((r) => r.id === rootId);
  if (!root) return records;
  const kidsOf = new Map<string, TaskRecord[]>();
  for (const r of records) {
    if (!r.parent_id) continue;
    const bucket = kidsOf.get(r.parent_id);
    if (bucket) bucket.push(r);
    else kidsOf.set(r.parent_id, [r]);
  }
  const out: TaskRecord[] = [root];
  const seen = new Set([root.id]);
  const queue = [root];
  while (queue.length > 0) {
    for (const kid of kidsOf.get(queue.pop()!.id) ?? []) {
      if (seen.has(kid.id)) continue;
      seen.add(kid.id);
      out.push(kid);
      queue.push(kid);
    }
  }
  return out;
}

// childrenNodes: the root's direct children — the kanban world. The root
// itself is never a card; RootBar is its representation.
export function childrenNodes(tree: TreeNode[], rootId: string | null): TreeNode[] {
  if (!rootId) return tree;
  const node = findNode(tree, rootId);
  return node ? node.children : tree;
}

// flattenLeaves: DFS tree order — one card per leaf. The default board
// flatten: a 5-level tree and a 2-level tree render identically.
export function flattenLeaves(nodes: TreeNode[]): TreeNode[] {
  const leaves: TreeNode[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.children.length === 0) leaves.push(node);
      else walk(node.children);
    }
  };
  walk(nodes);
  return leaves;
}

// groupByColumn: leaves bucketed by their own status, tree position
// preserved inside each column. Every status owns a column (status_id is a
// plain foreign key to a user-definable table), so there is no catch-all
// bucket.
export function groupByColumn(leaves: TreeNode[], columns: Status[]): Map<string, TreeNode[]> {
  const grouped = new Map<string, TreeNode[]>(columns.map((c) => [c.id, []]));
  for (const leaf of leaves) {
    grouped.get(leaf.task.status_id)?.push(leaf);
  }
  return grouped;
}

// KanbanDrop: what a card drop means — Done IS completion (the caller routes
// it through the sweep-aware handler), other columns change status, the same
// column is nothing. Pure, so the drag-to-Done contract is unit-covered.
type KanbanDrop =
  | { kind: "complete" }
  | { kind: "move"; statusID: string }
  | { kind: "none" };

export function resolveKanbanDrop(task: TaskRecord, column: Status | undefined): KanbanDrop {
  if (!column || column.id === task.status_id) return { kind: "none" };
  if (column.type === "done") {
    // Drag-to-Done IS completion — even for a card that already reads
    // display-done: the act is idempotent server-side (it keeps the instant
    // and lands on the picked column), so the drop routes instead of
    // vanishing. Dropping onto the card's own status
    // is caught by the same-column check above.
    return { kind: "complete" };
  }
  return { kind: "move", statusID: column.id };
}

// goalStats: the generated summary behind a goal card — the tagged tasks
// and the display-done fraction (progress = the server's fact).
export function goalStats(records: TaskRecord[], goalID: string) {
  const tagged = records.filter((r) => (r.goals ?? []).some((g) => g.id === goalID));
  const done = tagged.filter((r) => r.is_display_done).length;
  return { tagged, done, total: tagged.length };
}

// goalHref: the Goals view's links to each goal's review page. Task-level
// goal chips never link — they edit — so this is the only navigation seam.
export function goalHref(goalID: string): string {
  return `/goals?goal=${goalID}`;
}

// ReviewRow: one line of the review page's hierarchy — the task, whether it
// IS a completed member of the goal (the row that carries the date), and
// its indent depth.
interface ReviewRow {
  task: TaskRecord;
  member: boolean;
  depth: number;
}

// goalReviewRows: the completed set for the review page, in hierarchy order
// — every ancestor chain that leads to a completed member, pruned to those
// chains alone (flat rows + depth indent, the tree table's idiom). Ancestors
// ride as context rows: they place the work without claiming completion of
// their own. Empty ⇔ nothing completed for the goal.
export function goalReviewRows(records: TaskRecord[], goalID: string): ReviewRow[] {
  const members = new Set(
    goalStats(records, goalID)
      .tagged.filter((r) => r.is_display_done)
      .map((r) => r.id),
  );
  if (members.size === 0) return [];

  const keep = (nodes: TreeNode[]): TreeNode[] => {
    const kept: TreeNode[] = [];
    for (const node of nodes) {
      const children = keep(node.children);
      if (members.has(node.task.id) || children.length > 0) kept.push({ ...node, children });
    }
    return kept;
  };

  const rows: ReviewRow[] = [];
  const flatten = (nodes: TreeNode[], depth: number) => {
    for (const node of nodes) {
      rows.push({ task: node.task, member: members.has(node.task.id), depth });
      flatten(node.children, depth + 1);
    }
  };
  flatten(keep(buildTree(records)), 0);
  return rows;
}
