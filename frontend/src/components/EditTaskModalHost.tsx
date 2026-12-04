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
  /** The write; the modal closes only when it lands. */
  save: (task: TaskRecord, values: EditTaskValues) => Promise<boolean>;
}

// The deep-edit modal's one mount site. It tracks the LIVE record — the
// snapshot is open-time state, and undo/redo replay underneath the open
// modal must reach it (else Save writes the pre-undo values back) — keyed
// per task so a rapid close/reopen never carries input state, and closed
// only by a landed write or a jump the user confirmed. Sharing the mount
// keeps that rebind contract from drifting per surface. The jump target is
// resolved here (records live at this layer), so the modal stays a pure
// form: it reports which view was asked for, the host turns that into the
// rooted URL, the page performs the navigation.
export function EditTaskModalHost({
  target,
  records,
  statuses,
  goals,
  sizes,
  onClose,
  onNavigate,
  save,
}: EditTaskModalHostProps) {
  const task = target ? (records.find((r) => r.id === target.id) ?? target) : null;
  if (!task) return null;
  // The parent resolves here too — records live at this layer. A missing
  // parent (root, or archived out of the live set) reads null and the
  // modal offers nothing.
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
      onSave={async (values) => {
        if (await save(task, values)) onClose();
      }}
    />
  );
}
