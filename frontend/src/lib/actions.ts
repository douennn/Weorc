import { ApiError } from "@/lib/api";
import type { MoveTaskRequest, TaskRecord } from "@/lib/types";

// The task-actions module's pure intent-resolution core: what the user's
// gestures MEAN, resolved from records alone — no React, no queries. The
// thin adapter (lib/taskActions.ts) wires these to the store-direct write
// path; the views keep their DnD contexts and route drop semantics here.

// classifyCompletionError: the sweep-or-cancel routing — the open_children
// conflict opens the prompt; everything else is a toast.
export function classifyCompletionError(err: unknown): "open_children" | "error" {
  if (err instanceof ApiError && err.code === "open_children") return "open_children";
  return "error";
}

// subtreeOf: the task id plus every descendant — the client-side guard that
// keeps a parent out of its own subtree (the server validates independently).
function subtreeOf(id: string, records: TaskRecord[]): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const rec of records) {
      if (rec.parent_id && out.has(rec.parent_id) && !out.has(rec.id)) {
        out.add(rec.id);
        grew = true;
      }
    }
  }
  return out;
}

// resolveIndent: nest under the previous sibling; nothing when there is none.
export function resolveIndent(task: TaskRecord, records: TaskRecord[]): MoveTaskRequest | null {
  const siblings = records.filter((t) => t.parent_id === task.parent_id);
  const index = siblings.findIndex((t) => t.id === task.id);
  const prev = index > 0 ? siblings[index - 1] : undefined;
  if (!prev) return null;
  return { parent_id: prev.id };
}

// resolveOutdent: lift to the parent's parent — top level at the root;
// nothing when the task is already a root or its parent is gone.
export function resolveOutdent(task: TaskRecord, records: TaskRecord[]): MoveTaskRequest | null {
  if (!task.parent_id) return null;
  const parent = records.find((t) => t.id === task.parent_id);
  if (!parent) return null;
  return { parent_id: parent.parent_id ?? null };
}

// resolveTreeDrop: what a tree drop means — under the target row, out to top
// level via the drop strip, or nothing (self, own descendant, empty drop).
// The views own the DnD contexts; they hand the resolved gesture here.
export function resolveTreeDrop(
  draggedID: string,
  overID: string | null,
  records: TaskRecord[],
  topLevelDropID: string,
): MoveTaskRequest | null {
  if (!overID) return null;
  const dragged = records.find((r) => r.id === draggedID);
  if (!dragged) return null;
  if (overID === topLevelDropID) {
    return dragged.parent_id ? { parent_id: null } : null;
  }
  const target = records.find((r) => r.id === overID);
  if (!target || target.id === dragged.id) return null;
  if (subtreeOf(dragged.id, records).has(target.id)) return null; // cycle guard
  return { parent_id: target.id };
}

interface MoveOption {
  value: string;
  label: string;
}

// deriveMoveOptions: the move palette's choices — top level first, then every
// task outside the dragged subtree, labelled with its breadcrumb path.
export function deriveMoveOptions(task: TaskRecord, records: TaskRecord[]): MoveOption[] {
  const blocked = subtreeOf(task.id, records);
  return [
    { value: "", label: "Top level" },
    ...records
      .filter((t) => !blocked.has(t.id))
      .map((t) => ({
        value: t.id,
        label: (t.breadcrumbs.length > 0 ? t.breadcrumbs.join(" › ") + " › " : "") + t.title,
      })),
  ];
}
