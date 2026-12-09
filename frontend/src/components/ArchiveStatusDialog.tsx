import { useState } from "react";
import { Select, Text } from "@mantine/core";
import { ConfirmModal } from "@/components/ConfirmModal";
import { showErrorToast } from "@/lib/notify";
import { createDefaultStatus, statusActions } from "@/lib/statuses";
import type { Status } from "@/lib/types";

interface ArchiveDialogProps {
  status: Status;
  live: Status[];
  taskCount: number;
  onClose: () => void;
  /** Close the dialog and the edit row it opened from. */
  onArchived: () => void;
}

// ArchiveDialog: the archive confirmation with the reassign picker — one
// component behind both surfaces (the settings row and the board column
// header), so the dialog copy and the write path can never drift apart.
export function ArchiveDialog({ status, live, taskCount, onClose, onArchived }: ArchiveDialogProps) {
  // Mirror the server's create-default rule over the valid targets (every
  // live status but the one leaving), so the preselect is exactly what an
  // empty choice resolves to.
  const targets = live.filter((s) => s.id !== status.id);
  const [target, setTarget] = useState<string | null>(createDefaultStatus(targets)?.id ?? null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      await statusActions.archive(status.id, target ?? "");
      onArchived();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmModal
      opened
      onClose={onClose}
      title={`Archive "${status.name}"?`}
      message={
        taskCount > 0 ? (
          <>
            <Text size="sm">
              {taskCount} {taskCount === 1 ? "task" : "tasks"} will move to
            </Text>
            <Select
              aria-label="Move tasks to"
              data-testid="archive-target"
              data={targets.map((s) => ({ value: s.id, label: s.name }))}
              value={target}
              onChange={setTarget}
              allowDeselect={false}
            />
            <Text size="xs" c="dimmed">
              Restore later from Archived — tasks stay where they move.
            </Text>
          </>
        ) : (
          <Text size="sm">No tasks sit on this status. Restore later from Archived.</Text>
        )
      }
      confirmLabel="Archive"
      confirmColor="red"
      confirming={busy}
      contentTestId="archive-dialog"
      cancelTestId="archive-cancel"
      confirmTestId="archive-confirm"
      onConfirm={() => void submit()}
    />
  );
}
