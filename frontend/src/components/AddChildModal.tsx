import { useRef, useState } from "react";
import { Button, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { useRefocusOnOpen } from "@/lib/focus";
import type { TaskRecord } from "@/lib/types";

export interface AddChildModalProps {
  /** The parent subject — fills the default copy (the row-menu flow). */
  task?: TaskRecord;
  /** Retargeted copy for the insertion flow (explicit wins over task's). */
  heading?: string;
  submitLabel?: string;
  onClose: () => void;
  onSave: (title: string) => Promise<boolean>;
  /** The second button: create, then open the deep-edit modal on the new
   *  task. Rendered only when given — the flows without it keep
   *  their exact surface. */
  onSaveAndEdit?: (title: string) => Promise<boolean>;
  adding: boolean;
}

// AddChildModal: the row menu's "Add child…" flow (it
// replaces the per-row form rows), and the insertion band's title prompt
// with retargeted copy.
// Title-only capture, matching the bottom bar's one-liner spirit;
// Enter saves, Escape closes.
export function AddChildModal({ task, heading, submitLabel, onClose, onSave, onSaveAndEdit, adding }: AddChildModalProps) {
  const [value, setValue] = useState("");
  const title = heading ?? (task ? `Add child to ${task.title}` : "Add task");
  const submit = submitLabel ?? "Add child";
  const inputRef = useRef<HTMLInputElement>(null);
  useRefocusOnOpen(inputRef);

  // One save for both buttons; the flag only picks the handler, so a
  // refused save keeps the typed value either way (the caller toasts).
  const save = async (thenEdit: boolean): Promise<void> => {
    const clean = value.trim();
    // One save at a time: Enter re-fires while the spinner is up.
    if (!clean || adding) return;
    const handler = thenEdit && onSaveAndEdit ? onSaveAndEdit : onSave;
    if (await handler(clean)) {
      setValue("");
    }
  };

  return (
    <Modal opened onClose={onClose} title={title} centered>
      <form
        data-testid="add-child-form"
        onSubmit={async (e) => {
          e.preventDefault();
          await save(false);
        }}
      >
        <Stack gap="sm">
          <TextInput
            label="Title"
            value={value}
            onChange={(e) => setValue(e.currentTarget.value)}
            data-testid="add-child-title-input"
            // Mantine's Modal owns focus while it is open and targets
            // [data-autofocus] explicitly — React's autoFocus gets moved
            // off by the trap (it landed back on the row-menu button), which
            // is why the deep-edit modal's title carries this attribute.
            // useRefocusOnOpen re-takes it from the menu's late return.
            data-autofocus
            ref={inputRef}
          />
          {/* Key hints only — the placement statement is the band itself,
              never copy: the modal does not restate where the task will go. */}
          <Text size="xs" c="dimmed">
            Enter saves; Esc cancels.
          </Text>
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>
              Cancel
            </Button>
            {onSaveAndEdit && (
              <Button
                variant="default"
                onClick={() => void save(true)}
                loading={adding}
                disabled={!value.trim()}
                data-testid="add-child-edit"
              >
                {"Add & edit details"}
              </Button>
            )}
            <Button type="submit" loading={adding} disabled={!value.trim()} data-testid="add-child-confirm">
              {submit}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
