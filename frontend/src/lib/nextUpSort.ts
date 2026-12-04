import type { TaskRecord } from "@/lib/types";
import { todayLocal } from "@/lib/day";

// The Next-up sort picker. The ladder (the server's NextUp order) stays the
// default — `null` means "render as given" — and each picker key re-sorts
// the ready set CLIENT-side: the tree table's division of labour (the
// server owns the SET through NextUp; the view owns display order), so no
// binding or Go change carries a display preference.
//
// Rules the ruling pinned (todo-remainder ticket "Next-up custom sorting"):
// the chosen key governs with NO overdue override outside Ladder mode;
// every key opens at its canonical direction and flips only when the same
// key is picked again; unset values sort LAST in both directions (the tree
// comparator's rule — a reversed sort never floats the undated to the
// top); ties keep ladder order, because the sort is stable and starts from
// the server's sequence.

export type NextUpSortKey = "due" | "priority" | "size" | "status" | "title";

export interface NextUpSort {
  key: NextUpSortKey;
  dir: "asc" | "desc";
}

/** The menu's rows: key plus the words naming its two directions — the
 * direction words ARE the state shown on the active row. Canonical is
 * always `asc` (earliest / p1 / smallest / rank / A–Z). */
export const NEXT_UP_SORTS: readonly { key: NextUpSortKey; label: string; asc: string; desc: string }[] = [
  { key: "due", label: "Due date", asc: "earliest first", desc: "latest first" },
  { key: "priority", label: "Priority", asc: "p1 first", desc: "p4 first" },
  { key: "size", label: "Size", asc: "smallest first", desc: "largest first" },
  { key: "status", label: "Status", asc: "rank order", desc: "reverse rank" },
  { key: "title", label: "Title", asc: "A–Z", desc: "Z–A" },
];

/** One key's comparable value; null = unset (sorts last either way). An
 * empty due string reads as unset — the ladder's own rule (legacy cleared
 * rows), and size reads points_total (the ladder's size rung, the subtree
 * sum), not the tree's own-size id. */
function sortValue(task: TaskRecord, key: NextUpSortKey, statusRank: Map<string, number>): string | number | null {
  switch (key) {
    case "due":
      return task.due_date || null;
    case "priority":
      return task.priority ?? null;
    case "size":
      return task.points_total ?? null;
    case "status":
      return task.status_id ? (statusRank.get(task.status_id) ?? null) : null;
    case "title":
      return task.title.toLowerCase();
  }
}

/** Re-sorts the ready set for an active picker choice; `null` (ladder)
 * returns the server's order untouched. */
export function sortNextUp(
  tasks: TaskRecord[],
  sort: NextUpSort | null,
  statusRank: Map<string, number>,
): TaskRecord[] {
  if (!sort) return tasks;
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...tasks].sort((a, b) => {
    const va = sortValue(a, sort.key, statusRank);
    const vb = sortValue(b, sort.key, statusRank);
    if (va === null && vb === null) return 0; // stable → ladder order holds
    if (va === null) return 1;
    if (vb === null) return -1;
    const cmp =
      typeof va === "string" && typeof vb === "string" ? va.localeCompare(vb) : (va as number) - (vb as number);
    return cmp * sign;
  });
}

// ladderOrder: the ladder's RUNGS as a client-side ordering — the board's
// default (2026-12-04). The server owns the Next-up SET; the ladder itself
// is one comparator, so this is the port of repository/nextup.go's
// nextUpLess: overdue (then earliest due) → priority desc → due asc →
// size-points asc, ties keeping the input order — the board feeds leaves in
// tree order, which IS the ladder's tree-position tiebreak. Leaves carry no
// subtree sum (points_total is the roll-up, NULL on a leaf), so the size
// rung is inert on the board exactly as it is server-side for leaves.
// The board shows leaves only — no parent cards — so the sink rule has
// nothing to act on here.
export function ladderOrder(tasks: TaskRecord[]): TaskRecord[] {
  const today = todayLocal();
  const overdue = (t: TaskRecord) => t.due_date != null && t.due_date !== "" && t.due_date < today;
  const dated = (t: TaskRecord) => t.due_date != null && t.due_date !== "";
  return [...tasks].sort((a, b) => {
    if (overdue(a) !== overdue(b)) return overdue(a) ? -1 : 1;
    if (overdue(a) && overdue(b) && a.due_date !== b.due_date) return a.due_date! < b.due_date! ? -1 : 1;

    if ((a.priority == null) !== (b.priority == null)) return a.priority == null ? 1 : -1;
    if (a.priority != null && b.priority != null && a.priority !== b.priority) return a.priority - b.priority;

    if (dated(a) !== dated(b)) return dated(a) ? -1 : 1;
    if (dated(a) && dated(b) && a.due_date !== b.due_date) return a.due_date! < b.due_date! ? -1 : 1;

    if ((a.points_total == null) !== (b.points_total == null)) return a.points_total == null ? 1 : -1;
    if (a.points_total != null && b.points_total != null && a.points_total !== b.points_total)
      return a.points_total - b.points_total;

    return 0; // stable → the input's tree order
  });
}

// parentSinks: Ladder mode's one structural rule (decided 2026-12-04) — a
// parent never renders above its own ready child. Mechanics: every task
// keeps its ladder position as its key; a parent's key becomes max(its own,
// one slot past its last ready descendant) — computed bottom-up, so chains
// sink in order. Children and childless tasks NEVER move: the bend the
// blocks shape had (a child riding family strength past a stronger
// outsider) is gone — every non-parent keeps its exact rung. Only a parent
// moves, only downward, only as far as its children require (an overdue
// parent sinking under a low-ranked child included — the badge carries the
// lateness). Ladder mode only — an active picker key is the escape and
// re-sorts flat.
export function parentSinks(tasks: TaskRecord[]): TaskRecord[] {
  const pos = new Map(tasks.map((t, i) => [t.id, i]));
  const kids = new Map<string, string[]>();
  for (const t of tasks) {
    if (t.parent_id && pos.has(t.parent_id)) {
      const k = kids.get(t.parent_id) ?? [];
      k.push(t.id);
      kids.set(t.parent_id, k);
    }
  }
  const key = new Map<string, number>();
  const eff = (id: string): number => {
    const memo = key.get(id);
    if (memo !== undefined) return memo;
    const children = kids.get(id) ?? [];
    let k = pos.get(id)!;
    if (children.length > 0) {
      k = Math.max(k, Math.max(...children.map(eff)) + 0.5);
    }
    key.set(id, k);
    return k;
  };
  for (const t of tasks) eff(t.id);
  return [...tasks].sort((x, y) => key.get(x.id)! - key.get(y.id)! || pos.get(x.id)! - pos.get(y.id)!);
}
