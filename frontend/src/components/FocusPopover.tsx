import { useState } from "react";
import { Button, Divider, Popover, Stack, Text, TextInput } from "@mantine/core";
import { matchesText } from "@/lib/table";
import type { Goal, TaskRecord } from "@/lib/types";

// Focus: the toolbar's one scope control — the two selectors the page used
// to spread across it, stacked in one dropdown, goals first then the task
// that roots the read. Every pick writes through the page (the URL owns
// both values) and closes the dropdown: each section is single-select, so
// one click is the whole answer. Charts carry no rows to root from and the
// RootBar above can only exit and step — this is the way in.
interface FocusPopoverProps {
  records: TaskRecord[];
  goals: Goal[];
  /** The root the read actually uses (null = full world). */
  rootId: string | null;
  goalId: string | null;
  onGoalChange: (id: string | null) => void;
  onRootChange: (id: string | null) => void;
}

// Option rows carry breadcrumb paths, which overflow a fixed-width
// dropdown — the label ellipses, the full path stays in the title.
const optionStyles = {
  label: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" },
} as const;

/** The breadcrumb path in front of the title, so a deep task reads where
 *  it lives rather than as a bare name — the move palette's label. */
function pathLabel(task: TaskRecord): string {
  return (task.breadcrumbs.length > 0 ? task.breadcrumbs.join(" › ") + " › " : "") + task.title;
}

export function FocusPopover({ records, goals, rootId, goalId, onGoalChange, onRootChange }: FocusPopoverProps) {
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState("");
  const filtered = records.filter((t) => matchesText(pathLabel(t), search));
  const goal = goals.find((g) => g.id === goalId) ?? null;
  const open = (next: boolean) => {
    setOpened(next);
    // Every open starts the task search fresh — a stale query would hide
    // the world the previous pick just set.
    if (next) setSearch("");
  };

  return (
    <Popover opened={opened} onChange={open} width={320} position="bottom-end" shadow="md" trapFocus withinPortal>
      <Popover.Target>
        {/* Controlled popovers wire no target click of their own — the
            trigger toggles itself. */}
        <Button size="compact-xs" variant="light" data-testid="focus-open" onClick={() => open(!opened)}>
          Focus…
          {goal && (
            <span style={{ color: "var(--mantine-color-dimmed)", fontWeight: 400 }}> · {goal.name}</span>
          )}
        </Button>
      </Popover.Target>
      <Popover.Dropdown data-testid="focus-popover">
        <Stack gap={6}>
          <Text size="xs" c="dimmed" tt="uppercase" fw={700} data-testid="focus-section-goal">
            Goal
          </Text>
          <Button
            size="xs"
            variant={goalId === null ? "light" : "subtle"}
            color="gray"
            justify="flex-start"
            styles={optionStyles}
            data-testid="focus-goal-all"
            onClick={() => {
              onGoalChange(null);
              open(false);
            }}
          >
            All goals
          </Button>
          {goals.map((g) => (
            <Button
              key={g.id}
              size="xs"
              variant={goalId === g.id ? "light" : "subtle"}
              color="gray"
              justify="flex-start"
              styles={optionStyles}
              data-testid={`focus-goal-${g.id}`}
              onClick={() => {
                onGoalChange(g.id);
                open(false);
              }}
            >
              {g.name}
            </Button>
          ))}
          {goals.length === 0 && (
            <Text size="xs" c="dimmed">
              No goals yet.
            </Text>
          )}

          <Divider />
          <Text size="xs" c="dimmed" tt="uppercase" fw={700} data-testid="focus-section-root">
            Root
          </Text>
          <TextInput
            size="xs"
            placeholder="Search tasks…"
            aria-label="Search tasks"
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
            data-testid="root-search"
          />
          <Stack gap={4} style={{ maxHeight: 240, overflowY: "auto" }} data-testid="focus-root-list">
            <Button
              size="xs"
              variant={rootId === null ? "light" : "subtle"}
              color="gray"
              justify="flex-start"
              styles={optionStyles}
              // The scroll container is a fixed-height flex column: without
              // this the rows flex-shrink to fit it and squash together
              // instead of scrolling.
              style={{ flexShrink: 0 }}
              data-testid="root-target-full"
              onClick={() => {
                onRootChange(null);
                open(false);
              }}
            >
              Full tree
            </Button>
            {filtered.map((task) => (
              // The row ellipsizes; the tooltip carries the whole path.
              <Button
                key={task.id}
                size="xs"
                variant={rootId === task.id ? "light" : "subtle"}
                color="gray"
                justify="flex-start"
                styles={optionStyles}
                style={{ flexShrink: 0 }}
                data-testid={`root-target-${task.id}`}
                title={pathLabel(task)}
                onClick={() => {
                  onRootChange(task.id);
                  open(false);
                }}
              >
                {pathLabel(task)}
              </Button>
            ))}
            {filtered.length === 0 && (
              <Text size="xs" c="dimmed">
                No matches
              </Text>
            )}
          </Stack>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
