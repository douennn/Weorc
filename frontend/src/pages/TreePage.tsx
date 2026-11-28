import { useCallback } from "react";
import { AddChildModal } from "@/components/AddChildModal";
import { MovePaletteModal } from "@/components/MovePaletteModal";
import { RootBar } from "@/components/RootBar";
import { TreeTable } from "@/components/TreeTable";
import { useTaskActions } from "@/lib/taskActions";
import { useGoals, useStatuses, useSizes, useTasks } from "@/lib/store";
import { useRootParam } from "@/lib/rootParam";
import { rootState } from "@/lib/views";
import type { TaskRecord } from "@/lib/types";

// The tree view: the approved Sheet table over the store's task records.
// The task-actions adapter is the gesture seam —
// completion (the Status cell's done-pick) routes through it, and its
// targets open the sweep prompt, the move palette, and the add-child /
// edit-details modals.
// Rooting: `?root=<id>` IS the root — the URL is the state, so a rooted
// view is shareable, back-button-safe, and refresh-safe. Entry is the
// row's root button (parents only), exit is the RootBar above the table;
// a root the load no longer contains falls back to the full tree and says
// so. Capture is unaffected — the composer lands root lines in the Inbox.
export default function TreePage() {
  const records = useTasks();
  const statuses = useStatuses();
  const sizes = useSizes();
  const goals = useGoals();
  const actions = useTaskActions();
  const [rootId, onRoot] = useRootParam();

  // Stable across ordinary renders: useRootParam's setter is memoized on the
  // search params, so this identity only moves when the query string does —
  // which re-derives the world anyway. An inline arrow here would hand the
  // table a fresh callback on every render, and the row handler set keys on
  // it: the memo gate would never hold.
  const onRootHere = useCallback((task: TaskRecord) => onRoot(task.id), [onRoot]);

  const { path, resolving } = rootState(records, rootId);

  // The view draws the full world unless the URL's root actually resolves —
  // an archived or stale id is not a root, and the RootBar says why rather
  // than letting the address bar disagree with the screen.
  const effectiveRoot = resolving ? rootId : null;

  // The row-menu add-child save: one append under the target — optionally
  // handing the fresh record straight to the deep-edit modal (the modal's
  // second button). A refusal toasts inside the adapter and keeps the modal
  // open for retry.
  const addChild = async (title: string, thenEdit: boolean): Promise<boolean> => {
    const id = await actions.insertAt(title, { parentID: actions.addChildTarget!.id }, thenEdit);
    if (id) actions.closeAddChild();
    return id !== null;
  };

  return (
    // Flex column filling main: the RootBar sits
    // at top, the table fills the rest and scrolls its rows inside itself.
    // The negative bottom margin absorbs Mantine AppShell's padding so the
    // table's bottom (and its row scrollbar) reaches the viewport edge —
    // var-driven, so it tracks --app-shell-padding.
    <div
      data-testid="page-tree"
      className="fill-column"
      style={{ marginBottom: "calc(-1 * var(--app-shell-padding, 1rem))" }}
    >
      <RootBar
        rootId={rootId}
        path={path}
        resolving={resolving}
        onRoot={onRoot}
        onDismissStale={() => onRoot(null)}
      />
      <TreeTable
        records={records}
        rootId={effectiveRoot}
        statuses={statuses}
        sizes={sizes}
        goals={goals}
        actions={actions}
        onRootHere={onRootHere}
      />
      {/* Keyed per target — the palette's search state resets per move. */}
      {actions.moveTarget && (
        <MovePaletteModal
          key={actions.moveTarget.id}
          target={actions.moveTarget}
          records={records}
          onConfirm={actions.confirmMove}
          onClose={actions.cancelMove}
        />
      )}

      {/* Add child: the row menu's modal flow. Keyed by task — a rapid
          close/reopen must not carry input state across tasks. On success
          the adapter's insertAt resolves the new id and the modal closes;
          a failure toasts and keeps it open for retry. The second button
          creates and opens the deep-edit modal on the new task. */}
      {actions.addChildTarget && (
        <AddChildModal
          key={actions.addChildTarget.id}
          task={actions.addChildTarget}
          adding={actions.adding}
          onClose={actions.closeAddChild}
          onSave={(title) => addChild(title, false)}
          onSaveAndEdit={(title) => addChild(title, true)}
        />
      )}
    </div>
  );
}
