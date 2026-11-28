import { Button, Group } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { ApiError } from "@/lib/api";

// Toast placement lives at the mount (main.tsx's `<Notifications
// position>`): one spelling for where toasts land; these helpers carry only
// what makes their toast theirs — colour, timing, the undo button.

// The one error→string seam: whatever the failure is, this is its text —
// an object carrying a message (an ApiError's refusal, a Go error's own)
// speaks for itself; anything else reads as the generic line. One
// extraction, one fallback spelling, so no surface can invent its own.
export function errorMessage(err: unknown): string {
  const message =
    err && typeof err === "object" && "message" in err
      ? (err as { message?: unknown }).message
      : undefined;
  return message !== undefined && message !== null && String(message) !== ""
    ? String(message)
    : "Something went wrong";
}

// One toast shape for surfaced failures: the extractor's text, red.
export function showErrorToast(err: unknown) {
  notifications.show({ message: errorMessage(err), color: "red" });
}

// The shape a surface needs to receive a field refusal — Mantine's
// useForm provides both members.
interface RoutableForm {
  values: Record<string, unknown>;
  setFieldError(field: string, message: string): void;
}

// The one failure router: an ApiError naming a key the form owns lands on
// that field — the server's copy, inline; every other failure toasts. One
// rule instead of a per-form whitelist to drift.
export function showFailure(err: unknown, form: RoutableForm): void {
  if (err instanceof ApiError && err.field && err.field in form.values) {
    form.setFieldError(err.field, err.message);
    return;
  }
  showErrorToast(err);
}

// The success toast for form saves.
export function showSuccessToast(message: string): void {
  notifications.show({ message, color: "green" });
}

// The undo toast: the message carries its own Undo button — Mantine's
// notification message is a ReactNode. The window is bounded by design:
// past autoClose the goal has no restore surface (there is no archived-goal
// browser), so this toast IS the delete's undo, not a hint of one. Undo
// dismisses first, so a failed restore reports as an error toast instead of
// leaving a button that cannot work again.
export function showUndoToast(message: string, onUndo: () => void): void {
  const id = notifications.show({
    color: "green",
    autoClose: 8000,
    message: (
      <Group gap={6}>
        <span>{message}</span>
        <Button
          size="xs"
          variant="light"
          data-testid="toast-undo"
          onClick={() => {
            notifications.hide(id);
            onUndo();
          }}
        >
          Undo
        </Button>
      </Group>
    ),
  });
}
