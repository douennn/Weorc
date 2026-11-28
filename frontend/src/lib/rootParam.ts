import { useCallback } from "react";
import { useSearchParams } from "react-router";
import type { TaskRecord } from "@/lib/types";

// `?root=<id>` IS the rooted view's root — the URL is the state, so a rooted
// view is shareable, back-button-safe, and refresh-safe: a root change is a
// history entry (the back button walks the roots visited), and
// preventScrollReset keeps the view's scroll position across a root switch.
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

// RootView: the edit modal's header jump targets — a jump lands in the
// tree or the board. The sidebar switcher carries `?root=` into every
// view switch (performance consumes the param too, but no jump targets
// it).
export type RootView = "tree" | "kanban";

// rootLocation: a jump's URL — the same encoding the sidebar switcher
// builds, so a jump reads as a plain view switch: a history entry (back
// walks the roots visited), shareable, refresh-safe. null rootId = the
// full world (no param).
export function rootLocation(view: RootView, rootId: string | null): string {
  return rootId ? `/${view}?root=${encodeURIComponent(rootId)}` : `/${view}`;
}

// rootTarget: where a view rooted at this task starts — the edit modal's
// jump target. Tree shows the root row itself, so it roots at the task
// (leaf or not). Kanban's root is never a card — its cards are the root's
// descendant leaves — so a task with children roots at itself and a leaf
// roots at its parent: a leaf root would render an empty board, the dead
// end the card's own re-root idiom avoids (KanbanView's canReRoot). A
// top-level leaf has no parent: null = the full world, where its card
// reads among the other top-level leaves. Children are read from the
// records the board itself draws from, so the rule fires exactly when a
// board rooted there would be empty; no parent-existence guard: archive
// cascades to the subtree, so a live task's parent is always live (a
// stale id would fall back to rootState's notice anyway).
export function rootTarget(view: RootView, task: TaskRecord, records: TaskRecord[]): string | null {
  if (view === "tree") return task.id;
  if (records.some((r) => r.parent_id === task.id)) return task.id;
  return task.parent_id ?? null;
}
