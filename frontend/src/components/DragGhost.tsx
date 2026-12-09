import { Fragment } from "react";
import { Badge, Group, Progress, Text } from "@mantine/core";
import { DragOverlayCard } from "@/components/DragOverlayCard";
import { TaskStatusDot } from "@/components/StatusDot";
import { unset } from "@/components/Unset";
import { dueMeta, localDateLabel, todayLocal } from "@/lib/day";
import { ownTerminal, type ColumnDef, type ColumnId } from "@/lib/table";
import { HOLD_COLOR } from "@/lib/views";
import type { Status, TaskRecord } from "@/lib/types";

// The tree's drag ghost: a picture of the row being dragged, not the row
// itself. Same facts and formatting as the row's leading cells — status,
// priority, due, progress — restricted to the columns the view has enabled,
// so what you see in the ghost is what you saw in the row.
//
// Read-only on purpose: every one of the row's real cells is a control (a
// menu, a date picker), and this element sits in a pointer-events: none
// overlay during a drag — controls here would look actionable, be reachable
// by tab, and do nothing.
const GHOST_CELLS: ColumnId[] = ["status", "priority", "due", "progress"];

interface DragGhostProps {
  task: TaskRecord;
  /** The columns the tree view currently has enabled. */
  columns: ColumnDef[];
  /** The catalog the task-dot rule reads. */
  statuses: Status[];
}

export function DragGhost({ task, columns, statuses }: DragGhostProps) {
  const done = ownTerminal(task);
  const held = task.blocked || statuses.some((s) => s.id === task.status_id && s.blocking);
  const meta = dueMeta(task.due_date, todayLocal());

  const cell = (id: ColumnId) => {
    switch (id) {
      case "status":
        // The dot rides the shared task rule (the row's trigger and the
        // modal selector paint it too), so the ghost carries no colour
        // literal of its own.
        return (
          <Fragment key="status">
            <TaskStatusDot status={statuses.find((s) => s.id === task.status_id)} held={held} />
            <Text size="sm" c={held ? HOLD_COLOR : undefined} truncate style={{ maxWidth: 110 }}>
              {task.status_name}
            </Text>
          </Fragment>
        );
      case "priority":
        return task.priority ? (
          <Badge key="priority" size="xs" variant="light" color={task.priority === 1 ? "red" : task.priority === 2 ? "orange" : "gray"}>
            p{task.priority}
          </Badge>
        ) : (
          <Fragment key="priority">{unset}</Fragment>
        );
      case "due":
        return task.due_date ? (
          <Text
            key="due"
            size="xs"
            truncate
            style={{
              fontVariantNumeric: "tabular-nums",
              color: meta?.overdue
                ? "var(--mantine-color-red-7)"
                : meta?.today
                  ? "var(--mantine-color-yellow-9)"
                  : undefined,
            }}
          >
            {localDateLabel(task.due_date)}
          </Text>
        ) : (
          <Fragment key="due">{unset}</Fragment>
        );
      case "progress":
        return task.total_count !== undefined && task.done_count !== undefined ? (
          <Group key="progress" gap={4} wrap="nowrap">
            <Progress
              value={task.total_count > 0 ? (task.done_count / task.total_count) * 100 : 0}
              size={5}
              style={{ width: 44 }}
            />
            <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
              {task.done_count}/{task.total_count}
            </Text>
          </Group>
        ) : null;
      default:
        return null;
    }
  };

  return (
    <DragOverlayCard
      p="8px"
      radius="sm"
      style={{
        // The cells are fixed-width (a badge, a date, a bar): at 420 the flex
        // row squeezed them AND the title, because every flex child shrinks
        // by default. 640 lets the cells keep their natural width while
        // still capping the title — the wrapper is max-content, so without a
        // cap a long title would run the width of the table.
        maxWidth: 640,
        // Trail the cursor instead of sitting on the seam it points at —
        // the drop rule is a 1.6px line, which is exactly what a pill on the
        // cursor hides. A child transform composes with the wrapper's, so
        // this must NOT go on the DragOverlay (its style overrides the
        // positioning transform outright).
        transform: "translate(-12px, -24px)",
      }}
    >
      <Group gap={8} wrap="nowrap">
        <Text
          size="sm"
          fw={500}
          truncate
          style={{
            flex: 1,
            minWidth: 0,
            textDecoration: done ? "line-through" : undefined,
          }}
        >
          {task.title}
        </Text>
        {/* The cells keep their natural width — only the title absorbs the
            shrink when the cap bites. */}
        <Group gap={8} wrap="nowrap" style={{ flexShrink: 0 }}>
          {columns.filter((c) => GHOST_CELLS.includes(c.id)).map((c) => (
            <Fragment key={c.id}>{cell(c.id)}</Fragment>
          ))}
        </Group>
      </Group>
    </DragOverlayCard>
  );
}
