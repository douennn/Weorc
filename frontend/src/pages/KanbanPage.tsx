import { useState } from "react";
import { Group } from "@mantine/core";
import { KanbanView } from "@/components/KanbanView";
import { SortPicker } from "@/components/SortPicker";
import type { NextUpSort } from "@/lib/nextUpSort";
import { RootBar } from "@/components/RootBar";
import { SearchBox } from "@/components/SearchBox";
import { UndoRedoButtons } from "@/components/UndoRedoButtons";
import { useTaskActions } from "@/lib/taskActions";
import { useGoals, useStatuses, useSizes, useTasks } from "@/lib/store";
import { useRootParam } from "@/lib/rootParam";
import { rootState } from "@/lib/views";

// The status board — TreePage's composition over the same store and
// rooting contract: `?root=<id>` IS the root (URL is the state), the RootBar
// above the columns carries exit/stepping/stale, and the sweep prompt mounts
// here because drag-to-Done routes through the sweep-aware complete. The
// task-actions adapter is the gesture seam; the board resolves which drop
// means what.
export default function KanbanPage() {
  const records = useTasks();
  const statuses = useStatuses();
  const sizes = useSizes();
  const goals = useGoals();
  const actions = useTaskActions();
  const [rootId, onRoot] = useRootParam();
  // The toolbar's query — component-local like the tree's; filtering is
  // view math (KanbanView's leaves derivation).
  const [query, setQuery] = useState("");
  // The board's sort — transient per session (the ladder is the default),
  // the same contract Home's picker has; the view owns display order.
  const [sort, setSort] = useState<NextUpSort | null>(null);

  const { path, resolving } = rootState(records, rootId);
  // A root the load doesn't contain is not a root: full world + the
  // RootBar's stale notice, never a board that disagrees with its URL.
  const effectiveRoot = resolving ? rootId : null;

  return (
    <div data-testid="page-kanban" className="fill-column">
      <RootBar
        rootId={rootId}
        path={path}
        resolving={resolving}
        onRoot={onRoot}
        onDismissStale={() => onRoot(null)}
      />
      {/* The tree's toolbar, board edition: search + the page-level
          undo/redo pair (session history is chrome-wide — Ctrl+Z works on
          every view). No completed lens (done always shows — deferred with
          the filters model) and no columns menu (the card layout has no
          configurable columns). */}
      <Group gap="md" align="center" mb="xs">
        <SearchBox value={query} onChange={setQuery} />
        <div style={{ flex: 1 }} />
        <SortPicker sort={sort} onChange={setSort} testidPrefix="kanban-sort" label="kanban" />
        <UndoRedoButtons />
      </Group>
      {/* The columns own horizontal scroll; this region scrolls a long
          board vertically. Display-flex column so the board can stretch to
          the view height (columns are full-height lanes, not content boxes)
          while still growing past it — flex-basis auto keeps the content
          taller than the view scrollable. The 8px top pad clears the column
          drop indicator — its dashed outline draws 4px above the box (2px
          outline + 2px offset) and must not slide under the RootBar's row. */}
      <div className="fill-column fill-scroll" style={{ paddingTop: 8 }}>
        <KanbanView
          records={records}
          statuses={statuses}
          sizes={sizes}
          goals={goals}
          rootId={effectiveRoot}
          query={query}
          sort={sort}
          actions={{
            onComplete: actions.complete,
            onMoveStatus: actions.moveStatus,
            onReRoot: onRoot,
            // The "+" lands the card in its column's status, under the
            // board's root (top level when unrooted — the Inbox default).
            onAdd: (title, statusId) => actions.add(title, effectiveRoot ?? undefined, statusId),
            // Title click: the deep-edit modal — the same seam the tree
            // row's title and menu open.
            onOpenEdit: actions.editDetails,
            onSetPriority: actions.setPriority,
            onSetSize: actions.setSize,
            onSetDueDate: actions.setDueDate,
            onSetGoals: actions.setGoals,
          }}
        />
      </div>
    </div>
  );
}
