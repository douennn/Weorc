import { statusColor } from "@/lib/views";
import type { Status } from "@/lib/types";

// The status dot's one home: 8px round — the shape rides the shared
// `.status-dot` class — painted with the Mantine scale step its colour name
// names. TaskStatusDot is the task-facing rule over it, shared by the row's
// status cell, the deep-edit selector, and the drag ghost: the status's own
// colour, held overriding to orange — orange always says "held" (an own
// blocking status or an ancestor), so the held vocabulary keeps its meaning
// wherever a task's dot shows.
export function StatusDot({ color }: { color: string }) {
  return <span className="status-dot" style={{ background: `var(--mantine-color-${color}-6)` }} />;
}

export function TaskStatusDot({ status, held }: { status: Status | undefined; held: boolean }) {
  return <StatusDot color={held ? "orange" : statusColor(status)} />;
}
