import type { ReactNode } from "react";
import { Tooltip } from "@mantine/core";
import { HOLD_COLOR, statusColor } from "@/lib/views";
import type { Status } from "@/lib/types";

// The status dot's one home: 8px round — the shape rides the shared
// `.status-dot` class — painted with the color it is handed (statusColor's
// contract: a custom hex wins, the derived hex is the fallback).
// TaskStatusDot is the task-facing rule
// over it, shared by the row's status cell, the deep-edit selector, and
// the drag overlay: the status's own colour, held overriding to orange —
// orange always says "held" (an own blocking status or an ancestor), so
// the held vocabulary keeps its meaning wherever a task's dot shows —
// unless the status carries a color of its own (a custom color wins
// everywhere, hold cues included).
export function StatusDot({ color }: { color: string }) {
  return <span className="status-dot" style={{ background: color }} />;
}

export function TaskStatusDot({ status, held }: { status: Status | undefined; held: boolean }) {
  return <StatusDot color={status?.color || (held ? HOLD_COLOR : statusColor(status))} />;
}

// StatusTooltip: the description's read-side — wraps a status dot or
// badge and shows the status's description on hover (monday's "i"-on-
// hover pattern); disabled while the status carries none.
export function StatusTooltip({ status, children }: { status: Status | undefined; children: ReactNode }) {
  return (
    <Tooltip label={status?.description} disabled={!status?.description} multiline maw={260} withinPortal>
      {children}
    </Tooltip>
  );
}
