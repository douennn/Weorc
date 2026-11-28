import { useState } from "react";
import { Button, Modal, Stack, Text, TextInput } from "@mantine/core";
import type { TaskRecord } from "@/lib/types";
import { deriveMoveOptions } from "@/lib/actions";
import { matchesText } from "@/lib/table";

interface MovePaletteModalProps {
  /** The task being moved. Mounted per target (page keys it) — state resets. */
  target: TaskRecord;
  records: TaskRecord[];
  /** The picked node is the parent; null means top level. */
  onConfirm: (parentID: string | null) => void;
  onClose: () => void;
}

// Move palette: substring search over tasks;
// the picked node is the parent. Options come from the pure core —
// deriveMoveOptions leads with top level, labels with breadcrumb paths, and
// excludes the dragged subtree (the cycle guard's UI twin).
export function MovePaletteModal({ target, records, onConfirm, onClose }: MovePaletteModalProps) {
  const [search, setSearch] = useState("");
  const options = deriveMoveOptions(target, records);
  const filtered = options.filter((o) => matchesText(o.label, search));

  function confirm(value: string) {
    setSearch("");
    onConfirm(value === "" ? null : value);
  }

  return (
    <Modal opened onClose={onClose} title="Move to…" centered>
      <Stack gap="sm" data-testid="move-palette">
        <TextInput
          placeholder="Search tasks…"
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          data-testid="move-search"
        />
        <Stack gap={2} mih={120} maw={420} style={{ overflowY: "auto" }}>
          {filtered.map((option) => (
            <Button
              key={option.value}
              size="xs"
              variant="light"
              justify="flex-start"
              onClick={() => confirm(option.value)}
              data-testid={`move-target-${option.value === "" ? "top" : option.value}`}
            >
              {option.label}
            </Button>
          ))}
          {filtered.length === 0 && (
            <Text size="xs" c="dimmed">
              No matches
            </Text>
          )}
        </Stack>
      </Stack>
    </Modal>
  );
}
