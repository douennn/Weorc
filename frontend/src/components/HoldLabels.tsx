// HoldLabels — the derived hold vocabulary's one visual home. Orange is the
// hold color everywhere (the status color, the held dot, these labels), and
// the shape carries the meaning: BLOCKED is a filled-light badge (a state
// this task is in), BLOCKERS is an outline badge (a tag about what sits
// beneath it — the tag language the goal chips use). Display-only: nothing
// here changes completion, drag, or edits.
import { Badge } from "@mantine/core";
import type { TaskRecord } from "@/lib/types";
import { HOLD_COLOR } from "@/lib/views";

export function BlockedChip({ task }: { task: TaskRecord }) {
  if (!task.blocked) return null;
  return (
    <Badge size="xs" variant="light" color={HOLD_COLOR} data-testid={`blocked-chip-${task.id}`}>
      Blocked
    </Badge>
  );
}

export function BlockersTag({ task }: { task: TaskRecord }) {
  if (!task.blockers) return null;
  return (
    <Badge size="xs" variant="outline" color={HOLD_COLOR} data-testid={`blockers-tag-${task.id}`}>
      Blockers
    </Badge>
  );
}
