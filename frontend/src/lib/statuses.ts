import { archiveStatus, createStatus, reorderStatuses, restoreStatus, updateStatus } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import type { CreateStatusRequest, Status, StatusType, UpdateStatusRequest } from "@/lib/types";

// The status module's intent handlers — direct api writes (bare Status /
// {archived} answers, never a mutation envelope), then one suppressed
// refetch of the status world: a rename or type flip changes the display
// facts on every task record, an archive moves tasks, and none of it is a
// task gesture — nothing here is undoable (restore is archive's undo).
// Errors propagate instead of toasting: the caller routes each failure —
// a field's refusal lands on the form's field, every other failure toasts
// at the caller (the form, restore, reorder, the archive dialog).

async function writeStatusWorld<T>(write: () => Promise<T>): Promise<T> {
  const result = await write();
  await useAppStore.getState().refreshStatusWorld();
  return result;
}

export const statusActions = {
  create: (req: CreateStatusRequest) => writeStatusWorld(() => createStatus(req)),
  update: (id: string, req: UpdateStatusRequest) => writeStatusWorld(() => updateStatus(id, req)),
  archive: (id: string, reassignTo: string) => writeStatusWorld(() => archiveStatus(id, reassignTo)),
  restore: (id: string) => writeStatusWorld(() => restoreStatus(id)),
  reorder: (order: string[]) => writeStatusWorld(() => reorderStatuses(order)),
};

// typeLabel: the fixed plain-language word for a lifecycle value — the
// row's type column. The axis is the closed set the rules read; these
// labels are UI vocabulary, not data.
export function typeLabel(type: StatusType): string {
  switch (type) {
    case "backlog":
      return "Backlog";
    case "open":
      return "Open";
    case "done":
      return "Completed";
    case "cancelled":
      return "Cancelled";
  }
}

// createDefaultStatus: the archive dialog's opening reassign pick — the
// client mirror of the server's create-default rule (lowest-rank live
// backlog status, non-blocking preferred), so the preselect is exactly
// what an empty choice resolves to.
export function createDefaultStatus(statuses: Status[]): Status | undefined {
  return [...statuses]
    .filter((s) => s.type === "backlog")
    .sort((a, b) => Number(a.blocking) - Number(b.blocking) || a.rank - b.rank || a.name.localeCompare(b.name))[0];
}
