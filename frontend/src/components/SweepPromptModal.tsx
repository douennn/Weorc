import { Text } from "@mantine/core";
import { ConfirmModal } from "@/components/ConfirmModal";
import type { TaskRecord } from "@/lib/types";

interface SweepPromptModalProps {
  /** The task whose completion hit open children; null keeps the modal closed. */
  task: TaskRecord | null;
  onCancel: () => void;
  onConfirm: () => void;
}

// The sweep-or-cancel prompt: the adapter passes a target (null = closed)
// and owns both answers — the sweep write vs the dismiss — this is the
// surface, now the house gate's copy over the shared shape.
export function SweepPromptModal({ task, onCancel, onConfirm }: SweepPromptModalProps) {
  return (
    <ConfirmModal
      opened={task !== null}
      onClose={onCancel}
      title="Open children"
      message={
        <Text size="sm">
          "{task?.title}" still has open work in its subtree. Completing it sweeps the
          open children first — or cancel to leave it as is.
        </Text>
      }
      confirmLabel={"Sweep children & complete"}
      contentTestId="sweep-prompt"
      cancelTestId="sweep-cancel"
      confirmTestId="sweep-confirm"
      onConfirm={onConfirm}
    />
  );
}
