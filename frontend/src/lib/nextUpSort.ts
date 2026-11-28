import type { TaskRecord } from "@/lib/types";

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
