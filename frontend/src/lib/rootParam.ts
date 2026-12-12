import { useCallback } from "react";
import { useSearchParams } from "react-router";
import type { TaskRecord } from "@/lib/types";

// `?root=<id>` IS the rooted view's root — the URL is the state, so a rooted view is
// shareable, back-button-safe and refresh-safe: a root change is a history entry, and preventScrollReset keeps the view's scroll position across a root switch.
export function useRootParam(): [string | null, (id: string | null) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const rootId = searchParams.get("root");
  const setRoot = useCallback(
    (id: string | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (id === null) next.delete("root");
          else next.set("root", id);
          return next;
        },
        { preventScrollReset: true },
      );
    },
    [setSearchParams],
  );
  return [rootId, setRoot];
}

// RootView: the edit modal's header jump targets — a jump lands in the tree or the board. The
// sidebar switcher carries `?root=` into every view switch (performance consumes the param too, but no jump targets it).
export type RootView = "tree" | "kanban";

// rootLocation: a jump's URL — the same encoding the sidebar switcher builds, so a jump reads
// as a plain view switch: a history entry, shareable, refresh-safe. null rootId = the full world.
export function rootLocation(view: RootView, rootId: string | null): string {
  return rootId ? `/${view}?root=${encodeURIComponent(rootId)}` : `/${view}`;
}

// rootTarget: where a view rooted at this task starts. Tree shows the root row itself, so it
// roots at the task (leaf or not). Kanban's root is never a card — a task with children roots at itself and a leaf roots at its parent (a leaf root would render an empty board, the dead end re-root avoids); a top-level leaf roots at null (the full world). Children come from the records the board draws from, so the rule fires exactly when a board rooted there would be empty; no parent-existence guard (archive cascades — a live task's parent is always live).
export function rootTarget(view: RootView, task: TaskRecord, records: TaskRecord[]): string | null {
  if (view === "tree") return task.id;
  if (records.some((r) => r.parent_id === task.id)) return task.id;
  return task.parent_id ?? null;
}
