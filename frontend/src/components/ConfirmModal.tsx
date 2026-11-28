import type { ReactNode } from "react";
import { Button, Group, Modal, Stack } from "@mantine/core";

interface ConfirmModalProps {
  opened: boolean;
  /** Escape, outside click and the Cancel button all land here: the gate
   * keeps everything, and only the caller's own state closes it. */
  onClose: () => void;
  title: string;
  /** The consequence the gate states — rendered as the site renders it. */
  message: ReactNode;
  /** Everything else above the footer: a picker, a hint, the site's error line. */
  children?: ReactNode;
  confirmLabel: string;
  /** Omitted = Mantine's default colour (the sweep prompt's plain confirm). */
  confirmColor?: string;
  /** Drives the confirm button's spinner while its write is in flight. */
  confirming?: boolean;
  /** The gate's own body testid, for the suites that pin it. */
  contentTestId?: string;
  cancelTestId: string;
  confirmTestId: string;
  onConfirm: () => void;
}

// The house gate: one centered modal that states the consequence, offers
// Cancel, and names the loss behind a coloured confirm. The five gates that
// used to hand-roll this keep their own state machines at the call site —
// this component only renders the shape and the footer convention (subtle
// Cancel, confirm coloured by consequence), so every copy string, testid and
// close rule stays exactly where it was.
export function ConfirmModal({
  opened,
  onClose,
  title,
  message,
  children,
  confirmLabel,
  confirmColor,
  confirming,
  contentTestId,
  cancelTestId,
  confirmTestId,
  onConfirm,
}: ConfirmModalProps) {
  return (
    <Modal opened={opened} onClose={onClose} title={title} centered>
      <Stack gap="sm" data-testid={contentTestId}>
        {message}
        {children}
        <Group justify="flex-end">
          <Button variant="subtle" onClick={onClose} data-testid={cancelTestId}>
            Cancel
          </Button>
          <Button color={confirmColor} loading={confirming} onClick={onConfirm} data-testid={confirmTestId}>
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
