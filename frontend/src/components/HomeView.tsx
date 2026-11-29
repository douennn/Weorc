import { useRef, useState, type ReactNode } from "react";
import { ActionIcon, Badge, Group, Menu, Paper, Stack, Text } from "@mantine/core";
import {
  IconArrowDown,
  IconArrowUp,
  IconArrowsSort,
  IconArrowsUpDown,
  IconCheck,
} from "@tabler/icons-react";
import { FirstRun } from "@/components/FirstRun";
import type { Size, Status, TaskRecord, WorkLogEntry } from "@/lib/types";
import { browserLocale, dueMeta, localHM, todayLocal } from "@/lib/day";
import { NEXT_UP_SORTS, sortNextUp, type NextUpSort, type NextUpSortKey } from "@/lib/nextUpSort";
import { sizeLetterFor, statusSortRank } from "@/lib/table";

interface HomeViewActions {
  /** Title click: the deep-edit modal — the same seam every view opens. */
  onOpenEdit: (task: TaskRecord) => void;
}

interface HomeViewProps {
  /** The locked ladder, server-ordered — rendered as given unless the sort
   * picker says otherwise (the next-up read owns the SET; the picker owns
   * display order, the tree table's division of labour). */
  nextUp: TaskRecord[];
  sizes: Size[];
  /** Status catalog — the picker's Status key orders by rank through it. */
  statuses: Status[];
  /** The combined planned = logged slice — the scheduled chips read it. */
  intervals: WorkLogEntry[];
  actions: HomeViewActions;
  /** True while the account holds no tasks at all — the first-run welcome
   * replaces the ordinary "Nothing ready" copy (which would misread as a
   * broken app on a brand-new install). */
  firstRun?: boolean;
  /** The Time-Blocking Schedule section, slotted between Next-up and
   * Unsorted (the drag target sits right below its source). */
  schedule?: ReactNode;
}

const weekdayShort = (iso: string): string => new Date(iso).toLocaleDateString(browserLocale(), { weekday: "short" });

// Home — the day's page: Next-up answers "what now" (its chips say where
// the work is scheduled) beside the Time-Blocking Schedule that answers
// "when". Row badges follow the shipped display contracts: dates through
// dueMeta (overdue rides the flag), size points bucket to a letter —
// numbers never surface (data model doc §sizes).
export function HomeView({ nextUp, sizes, statuses, intervals, actions, firstRun, schedule }: HomeViewProps) {
  const today = todayLocal();
  // The sort picker: null = the ladder (server order, the default). Every
  // key opens at its canonical asc direction; only re-picking the ACTIVE
  // key flips it (the ruling's per-key rule — a fresh key never inherits a
  // reversed direction).
  const [sort, setSort] = useState<NextUpSort | null>(null);
  const pickSort = (key: NextUpSortKey) =>
    setSort((cur) => (cur?.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  const statusRank = statusSortRank(statuses);
  const ordered = sortNextUp(nextUp, sort, statusRank);

  // The scheduled chip: the earliest block still ahead (ongoing counts),
  // day named only when it isn't today, +N for the blocks behind it.
  // "Today" and the weekday read the viewer's calendar day — the same day
  // the schedule grid draws the block on.
  const now = new Date();
  const nowISO = now.toISOString();
  const scheduledChip = (taskID: string): { label: string; more: number } | null => {
    const blocks = intervals
      .filter((e) => e.task_id === taskID && e.end_at > nowISO)
      .sort((a, b) => a.start_at.localeCompare(b.start_at));
    const first = blocks[0];
    if (!first) return null;
    const range = `${localHM(first.start_at)}–${localHM(first.end_at)}`;
    const sameLocalDay = new Date(first.start_at).toDateString() === now.toDateString();
    const day = sameLocalDay ? "" : `${weekdayShort(first.start_at)} `;
    return { label: `${day}${range}`, more: blocks.length - 1 };
  };

  // Gesture guard for the schedule's external drag: FullCalendar rides
  // pointer events, and a drag that ends (or aborts) over a row can still
  // deliver a click to the title/checkbox. Pointer travel past 8px — the
  // tree's activation distance — arms a short window in which row clicks
  // are swallowed.
  const guard = useRef({ x: 0, y: 0, traveling: false, until: 0 });

  return (
    // Flex column filling the page: the two-column row takes the remaining
    // height, and each column scrolls its own content (the grid scrolls
    // inside FullCalendar).
    <Stack gap="md" data-testid="home-view" style={{ flex: 1, minHeight: 0 }}>
      {/* Two columns: the ladder beside its drop target — the drag is a
          short horizontal reach, and the grid gets the room it wants. Flex
          basis (not grow alone) so narrow screens wrap to one column. Both
          stretch to the page height. */}
      <Group align="stretch" gap="md" wrap="wrap" style={{ flex: 1, minHeight: 0 }}>
        <div style={{ flex: "1 1 320px", minWidth: 260, overflowY: "auto" }}>
          {/* The section doubles as the schedule's drag source: FullCalendar's
              Draggable binds here (itemSelector picks the rows), and the guard
              keeps a drag's trailing click off the row controls. */}
          <section
            data-schedule-source
            onPointerDown={(e) => {
              guard.current.x = e.clientX;
              guard.current.y = e.clientY;
              guard.current.traveling = false;
            }}
            onPointerMove={(e) => {
              if (e.buttons > 0 && !guard.current.traveling && Math.hypot(e.clientX - guard.current.x, e.clientY - guard.current.y) > 8) {
                guard.current.traveling = true;
              }
            }}
            onPointerUp={() => {
              if (guard.current.traveling) {
                guard.current.until = Date.now() + 400;
                guard.current.traveling = false;
              }
            }}
            onClickCapture={(e) => {
              if (Date.now() < guard.current.until) {
                e.stopPropagation();
                e.preventDefault();
              }
            }}
          >
            <Group justify="space-between" mb={4} wrap="nowrap">
              <Text fw={600} size="sm" data-testid="next-up-heading">
                Next-up
              </Text>
              {/* The picker: ladder is the default (ArrowsSort icon); an
                  active key wears its direction arrow so the button itself
                  shows which way the list currently reads. */}
              <Menu withinPortal position="bottom-end" shadow="md" width={210}>
                <Menu.Target>
                  <ActionIcon
                    variant="subtle"
                    size="sm"
                    color={sort ? "teal" : "gray"}
                    data-testid="next-up-sort"
                    aria-label={
                      sort
                        ? `Sort next-up: ${NEXT_UP_SORTS.find((s) => s.key === sort.key)!.label} — ${
                            sort.dir === "asc"
                              ? NEXT_UP_SORTS.find((s) => s.key === sort.key)!.asc
                              : NEXT_UP_SORTS.find((s) => s.key === sort.key)!.desc
                          }`
                        : "Sort next-up: ladder order"
                    }
                  >
                    {sort === null ? (
                      <IconArrowsSort size={16} />
                    ) : sort.dir === "asc" ? (
                      <IconArrowUp size={16} />
                    ) : (
                      <IconArrowDown size={16} />
                    )}
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>Sort by</Menu.Label>
                  <Menu.Item
                    data-testid="next-up-sort-ladder"
                    leftSection={sort === null ? <IconCheck size={14} /> : <span style={{ width: 14 }} />}
                    onClick={() => setSort(null)}
                  >
                    Ladder (default)
                  </Menu.Item>
                  <Menu.Divider />
                  {NEXT_UP_SORTS.map((s) => {
                    const active = sort?.key === s.key;
                    const dir = active ? sort!.dir : "asc";
                    return (
                      <Menu.Item
                        key={s.key}
                        data-testid={`next-up-sort-${s.key}`}
                        data-dir={dir}
                        title={active ? "Click to flip direction" : undefined}
                        leftSection={active ? <IconCheck size={14} /> : <span style={{ width: 14 }} />}
                        rightSection={
                          active ? (
                            <Group gap={4} wrap="nowrap">
                              <Text size="xs" c="dimmed">
                                {dir === "asc" ? s.asc : s.desc}
                              </Text>
                              {/* The flip glyph: the row's words show WHERE
                                  it reads now; this says it can change. */}
                              <IconArrowsUpDown size={14} />
                            </Group>
                          ) : undefined
                        }
                        onClick={() => pickSort(s.key)}
                      >
                        {s.label}
                      </Menu.Item>
                    );
                  })}
                </Menu.Dropdown>
              </Menu>
            </Group>
            {nextUp.length === 0 ? (
              firstRun ? (
                <FirstRun />
              ) : (
                <Text size="sm" c="dimmed" data-testid="next-up-empty">
                  Nothing ready — everything else is done or on hold.
                </Text>
              )
            ) : (
              <Stack gap={6}>
                {ordered.map((task) => {
                  const meta = dueMeta(task.due_date, today);
                  const chip = scheduledChip(task.id);
                  // Style flips only on a FUTURE placement — the card
                  // dulls exactly when the chip names an upcoming block;
                  // past placements leave the card bright.
                  const placed = chip !== null;
                  return (
                    // Card treatment mirrors the board's cards (Paper,
                    // bordered) — the card IS the row, so the schedule's
                    // drag source and every testid ride it.
                    <Paper
                      key={task.id}
                      p={placed ? 4 : "xs"}
                      withBorder
                      // A future-scheduled task dulls AND shrinks — the
                      // bright, tall cards are the ones with no upcoming
                      // block (the chip names it).
                      style={placed ? { opacity: 0.45 } : undefined}
                      data-testid="next-up-row"
                      data-title={task.title}
                      data-task-id={task.id}
                    >
                      <Group gap="xs" wrap="nowrap">
                        <Text
                          size="sm"
                          component="button"
                          type="button"
                          truncate
                          onClick={() => actions.onOpenEdit(task)}
                          data-testid="next-up-title"
                          className="title-btn"
                          style={{
                            // The underline stays the affordance — the tree
                            // row's convention — now with a real button
                            // (focus ring, Enter/Space) behind it.
                            textDecoration: "underline",
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          {task.title}
                        </Text>
                        {task.priority !== undefined && (
                          <Badge color={task.priority === 1 ? "red" : "gray"} size="xs" data-testid="next-up-priority">
                            p{task.priority}
                          </Badge>
                        )}
                        {meta && (
                          <Badge
                            color={meta.overdue ? "red" : "gray"}
                            size="xs"
                            data-testid={meta.overdue ? "next-up-overdue" : "next-up-due"}
                          >
                            {meta.label}
                          </Badge>
                        )}
                        {chip && (
                          <Badge color="gray" variant="light" size="xs" data-testid="next-up-scheduled">
                            {chip.label}
                            {chip.more > 0 ? ` (+${chip.more})` : ""}
                          </Badge>
                        )}
                        {task.points_total !== undefined && (
                          <Text size="xs" c="dimmed" data-testid="next-up-size">
                            ≈{sizeLetterFor(task.points_total, sizes) ?? "?"}
                          </Text>
                        )}
                      </Group>
                    </Paper>
                  );
                })}
              </Stack>
            )}
          </section>
        </div>
        {schedule && (
          <div style={{ flex: "2 1 480px", minWidth: 380, display: "flex", flexDirection: "column" }}>
            {/* The bridge: a flex item with a definite height (a plain
                block section would collapse to content and starve the
                grid of its height). */}
            <section data-testid="schedule-section" className="fill-column">
              {schedule}
            </section>
          </div>
        )}
      </Group>
    </Stack>
  );
}
