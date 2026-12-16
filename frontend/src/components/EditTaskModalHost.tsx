import { EditTaskModal } from "@/components/EditTaskModal";
import { rootLocation, rootTarget, type RootView } from "@/lib/rootParam";
import type { EditTaskValues, Goal, Size, Status, TaskRecord } from "@/lib/types";

interface EditTaskModalHostProps {
  /** The open-time snapshot (the adapter's editTarget or a page's local
   * target); null keeps the modal closed. */
  target: TaskRecord | null;
  records: TaskRecord[];
  /** The status catalog — the modal's selector picks from it. */
  statuses: Status[];
  goals: Goal[];
  sizes: Size[];
  onClose: () => void;
  /** The jump seam: the page navigates to the built root URL (the modal
   * never reaches for the router — the pages own that). */
  onNavigate: (path: string) => void;
  /** The write; Save & close closes the modal only when it lands. */
  save: (task: TaskRecord, values: EditTaskValues) => Promise<boolean>;
  /** The archive write; the modal closes only when it lands. */
  archive: (task: TaskRecord) => Promise<boolean>;
}

// The deep-edit modal's one mount site: it tracks the LIVE record (undo/redo replay under the
// open modal must reach it, else Save writes the pre-undo values back), keyed per task so close/reopen never carries input state, closed only by Save & close's landed write, a landed archive, the X, or a confirmed jump — sharing the mount keeps the rebind contract from drifting per surface.
export function EditTaskModalHost({
  target,
  records,
  statuses,
  goals,
  sizes,
  onClose,
  onNavigate,
  save,
  archive,
}: EditTaskModalHostProps) {
  const task = target ? (records.find((r) => r.id === target.id) ?? target) : null;
  if (!task) return null;
  // The parent resolves here because records live at this layer; a missing parent (root, or
  // archived out of the live set) reads null and the modal offers nothing.
  const parent = task.parent_id ? (records.find((r) => r.id === task.parent_id) ?? null) : null;
  return (
    <EditTaskModal
      key={task.id}
      task={task}
      parent={parent}
      statuses={statuses}
      goals={goals}
      sizes={sizes}
      onClose={onClose}
      onJump={(view: RootView) => onNavigate(rootLocation(view, rootTarget(view, task, records)))}
      onSave={async (values, thenClose) => {
        const landed = await save(task, values);
        if (thenClose && landed) onClose();
      }}
      onArchive={async () => {
        if (await archive(task)) onClose();
      }}
    />
  );
}
