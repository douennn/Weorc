// CellEditors.tsx — inline cell editors for the table row.
// Each editor = a control showing the current value
// (dimmed "—" when unset) plus its picker; every commit routes through the
// task-actions adapter's single-field intents (setPriority/setSize/
// setStartDate/setDueDate/setGoals/moveStatus). Due and Start are Mantine
// DatePickerInput cells — they commit on pick, clear via their × affordance,
// and bind YYYY-MM-DD (the wire format, same as the deep-edit modal's
// fields).
import { useState } from "react";
import { Badge, Button, Group, Menu, MultiSelect, Popover, Stack, Text, Tooltip } from "@mantine/core";
import { DatePickerInput } from "@mantine/dates";
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";
import { localDateLabel, type DueMeta } from "@/lib/day";
import { statusColor, goalNameByID } from "@/lib/views";
import { HeldDot, StatusDot } from "@/components/StatusDot";
import { unset } from "@/components/Unset";

// Transparent, not opaque: the cell paints nothing of its own, so it takes
// the row's colour exactly — including the highlightOnHover tint (editable
// cells must not pop against the hovered row). The padding keeps
// the hit area comfortable (matches the date input's Mantine xs padding).
const cellBtn: React.CSSProperties = {
  background: "transparent",
  border: "none",
  cursor: "pointer",
  padding: "4px 10px",
  display: "flex",
  gap: 6,
  alignItems: "center",
  font: "inherit",
};

// The goal chips ARE the trigger: the whole row is one button, so clicking
// any chip (or the +N overflow) opens the picker. Chips never navigate —
// goal pages live in the Goals view — which is what keeps them legal
// inside a button.
const goalsTriggerBtn: React.CSSProperties = {
  ...cellBtn,
  padding: "2px 4px",
};

// StatusEditor: every status is pickable (all are own-able); picking a done
// status routes through the sweep-aware complete on the row side, anything
// else through moveStatus. The dot reads held/orange when the task's own
// status is blocking or an ancestor holds it (the Blocked label's
// plumbing — the full visual treatment lands with the UI phase).
export function StatusEditor({
  task,
  statuses,
  onPick,
  testid,
}: {
  task: TaskRecord;
  statuses: Status[];
  onPick: (status: Status) => void;
  testid: string;
}) {
  const held = task.blocked || statuses.some((s) => s.id === task.status_id && s.blocking);
  return (
    <Menu withinPortal position="bottom-start" shadow="md">
      <Menu.Target>
        <button data-testid={testid} style={cellBtn} aria-label={`Status of ${task.title}`}>
          <HeldDot held={held} />
          <Text size="sm" c={held ? "orange" : undefined} style={{ maxWidth: 110 }} truncate>
            {task.status_display}
          </Text>
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        {statuses
          .map((s) => (
            <Menu.Item key={s.id} leftSection={<StatusDot color={statusColor(s)} />} onClick={() => onPick(s)} data-testid={`status-option-${s.id}`}>
              {s.name}
            </Menu.Item>
          ))}
      </Menu.Dropdown>
    </Menu>
  );
}

// PriorityEditor: p1–p4 plus Clear (the clear rides clear_priority — the
// Priority-clear contract; never both fields on one wire).
export function PriorityEditor({ task, onSet, testid }: { task: TaskRecord; onSet: (p: number | null) => void; testid: string }) {
  return (
    <Menu withinPortal position="bottom-start" shadow="md">
      <Menu.Target>
        <button data-testid={testid} style={cellBtn} aria-label={`Priority of ${task.title}`}>
          {task.priority ? (
            <Badge size="xs" color={task.priority === 1 ? "red" : task.priority === 2 ? "orange" : "gray"} variant="light">
              p{task.priority}
            </Badge>
          ) : (
            unset
          )}
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        {[1, 2, 3, 4].map((p) => (
          <Menu.Item key={p} onClick={() => onSet(p)} data-testid={`priority-option-${p}`}>
            p{p}
          </Menu.Item>
        ))}
        <Menu.Divider />
        <Menu.Item disabled={task.priority === undefined} onClick={() => onSet(null)} data-testid="priority-clear">
          Clear
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

// SizeEditor: t-shirt sizes for leaves (parents show Σ in the row instead).
export function SizeEditor({ task, sizes, onSet, testid }: { task: TaskRecord; sizes: Size[]; onSet: (id: string | null) => void; testid: string }) {
  return (
    <Menu withinPortal position="bottom-start" shadow="md">
      <Menu.Target>
        <button data-testid={testid} style={cellBtn} aria-label={`Size of ${task.title}`}>
          {task.size_name ? (
            <Badge size="xs" color="teal" variant="outline">
              {task.size_name}
            </Badge>
          ) : (
            unset
          )}
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        {sizes.map((s) => (
          <Menu.Item key={s.id} onClick={() => onSet(s.id)} data-testid={`size-option-${s.id}`}>
            {s.name}
          </Menu.Item>
        ))}
        <Menu.Divider />
        <Menu.Item disabled={!task.size_id} onClick={() => onSet(null)} data-testid="size-clear">
          Clear size
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

// DateEditor: the shared date cell — a Mantine DatePickerInput that commits
// on pick (like the Menu-based editors) and clears via the dropdown's Clear
// preset. The value binds YYYY-MM-DD — the wire format — so the picked
// string is the one that rides the single-field intent; only the display is
// formatted, in the browser's locale (localDateLabel). The overdue/today
// display facts (due only) tint the input itself.
function DateEditor({
  aria,
  value,
  meta,
  onSet,
  testid,
}: {
  aria: string;
  value: string | undefined;
  meta?: DueMeta | null;
  onSet: (date: string | null) => void;
  testid: string;
}) {
  const overdue = meta?.overdue;
  const today = meta?.today;
  return (
    <DatePickerInput
      value={value || null}
      onChange={onSet}
      placeholder="—"
      aria-label={aria}
      data-testid={testid}
      // Locale display via the formatter — valueFormat is a fixed dayjs
      // pattern and cannot follow the browser's date order.
      valueFormatter={({ date }) => (typeof date === "string" ? localDateLabel(date) ?? "" : "")}
      size="xs"
      // The clear affordance lives INSIDE the dropdown — a preset row above
      // the calendar (presets=[{ value: null }]) — not as an × in the
      // input's right section (the cell stays clean text). Selecting
      // it routes the same onSet(null) as the old clear button; the
      // dropdown closes via closeOnChange.
      presets={[{ value: null, label: "Clear" }]}
      maw={150}
      styles={{
        input: {
          // Borderless inline cell — it sits among the row's other text
          // cells, so a boxed input read as out of place. Transparent so it
          // takes the row's colour (hover tint included); only the
          // overdue/today facts paint a background of their own.
          borderWidth: 0,
          fontVariantNumeric: "tabular-nums",
          color: overdue ? "var(--mantine-color-red-7)" : today ? "var(--mantine-color-yellow-9)" : undefined,
          background: today
            ? "var(--mantine-color-yellow-1)"
            : overdue
              ? "var(--mantine-color-red-0)"
              : "transparent",
        },
      }}
    />
  );
}

// DueEditor: the due date with its overdue/today display facts.
export function DueEditor({ task, meta, onSet, testid }: { task: TaskRecord; meta: DueMeta | null; onSet: (date: string | null) => void; testid: string }) {
  return <DateEditor aria={`Due date of ${task.title}`} value={task.due_date} meta={meta} onSet={onSet} testid={testid} />;
}

// StartEditor: the start date — plain date, no overdue/today facts.
export function StartEditor({ task, onSet, testid }: { task: TaskRecord; onSet: (date: string | null) => void; testid: string }) {
  return <DateEditor aria={`Start date of ${task.title}`} value={task.start_date} onSet={onSet} testid={testid} />;
}

// GoalsEditor: the chip row is the edit trigger (goal chips never link —
// goal pages live in the Goals view); the multi-select inside writes the
// full replacement by NAME (the wire contract — [] clears every tag).
export function GoalsEditor({ task, goals, onSet, testid }: { task: TaskRecord; goals: Goal[]; onSet: (names: string[]) => void; testid: string }) {
  const [picked, setPicked] = useState<string[]>(() => (task.goals ?? []).map((g) => g.id));
  const list = task.goals ?? [];
  const hidden = list.slice(2);
  return (
    <Popover
      withinPortal
      position="bottom-start"
      shadow="md"
      trapFocus
      // Reseed the draft from the task on every open: an abandoned draft
      // must not resurface, and writes from elsewhere (undo, modal save)
      // must show on the next open.
      onOpen={() => setPicked((task.goals ?? []).map((g) => g.id))}
    >
      <Popover.Target>
        <button data-testid={testid} style={goalsTriggerBtn} aria-label={`Goals of ${task.title}`}>
          {list.length === 0 ? (
            unset
          ) : (
            <Group gap={4} wrap="nowrap">
              {list.slice(0, 2).map((g) => (
                <Badge key={g.id} size="xs" variant="outline" color={g.color || "grape"} data-testid={`goal-chip-${g.name}`}>
                  {g.name}
                </Badge>
              ))}
              {hidden.length > 0 && (
                // The overflow names what it hides — the chips beyond two
                // are otherwise unreachable until a tag is dropped.
                <Tooltip label={hidden.map((g) => g.name).join(", ")}>
                  <Badge size="xs" variant="outline" color="gray" data-testid={`goal-chip-more-${task.id}`}>
                    +{hidden.length}
                  </Badge>
                </Tooltip>
              )}
            </Group>
          )}
        </button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap={6}>
          <MultiSelect
            data={goals.map((g) => ({ value: g.id, label: g.name }))}
            value={picked}
            onChange={setPicked}
            placeholder="Tag goals"
            searchable
            clearable
            aria-label={`Pick goals for ${task.title}`}
            data-testid={`goals-picker-${task.id}`}
          />
          <Button
            size="xs"
            onClick={() => {
              const nameByID = goalNameByID(goals);
              onSet(picked.map((id) => nameByID.get(id)).filter((n): n is string => Boolean(n)));
            }}
            data-testid={`goals-apply-${task.id}`}
          >
            Apply
          </Button>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
