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
import { dueMeta, fmtDuration, todayLocal, tomorrowLocal } from "@/lib/day";
import { NEXT_UP_SORTS, parentSinks, sortNextUp, type NextUpSort, type NextUpSortKey } from "@/lib/nextUpSort";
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
  /** The combined planned = logged slice — the logged-today badge reads it. */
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

// Home — the day's page: Next-up answers "what now" beside the
// Time-Blocking Schedule that answers "when". Row badges follow the
// shipped display contracts: dates through
// dueMeta (overdue rides the flag), size points bucket to a letter —
// numbers never surface (data model doc §sizes) — and the logged-today
// badge names the task's own hours in the viewer's local day.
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
  // Ladder mode = the server's order with the sink rule applied — a parent
  // never renders above its own ready child (the view owns display order;
  // nextUpSort.ts carries the rule). An active picker key re-sorts flat:
  // the escape.
  const ordered = sort ? sortNextUp(nextUp, sort, statusRank) : parentSinks(nextUp);

  // The logged-today badge: the task's hours inside the viewer's local
  // day, clipped at both ends (a block crossing midnight contributes only
  // today's share). Planned counts — a block later today counts too,
  // because planned = logged (the Inbox rule's reading of an interval).
  // Null = no time today, no badge.
  const dayStartMs = new Date(`${today}T00:00:00`).getTime();
  const dayEndMs = new Date(`${tomorrowLocal()}T00:00:00`).getTime();
  const loggedToday = (taskID: string): string | null => {
    let ms = 0;
    for (const e of intervals) {
      if (e.task_id !== taskID) continue;
      const overlap =
        Math.min(new Date(e.end_at).getTime(), dayEndMs) - Math.max(new Date(e.start_at).getTime(), dayStartMs);
      if (overlap > 0) ms += overlap;
    }
    return ms > 0 ? `${fmtDuration(ms)} today` : null;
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
          short horizontal reach, and the grid gets the room it wants. Equal
          flex (1 1 0) — a straight 50/50 split; the columns' min-widths
          still wrap them to one column on narrow screens. Both
          stretch to the page height — the ladder column's height is a
          definite % of it, because the Group's wrap makes its flex line
          track CONTENT: without the pin the column grows with the ladder
          and the page scrolls (the list scrolls inside instead). */}
      <Group align="stretch" gap="md" wrap="wrap" style={{ flex: 1, minHeight: 0 }}>
        <div
          style={{
            flex: "1 1 0",
            minWidth: 260,
            height: "100%",
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* The section doubles as the schedule's drag source: FullCalendar's
              Draggable binds here (itemSelector picks the rows), and the guard
              keeps a drag's trailing click off the row controls. It also pins
              the heading: the ladder below it owns the scroll. */}
          <section
            data-schedule-source
            style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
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
            {/* The ladder's own scroller: the column is pinned to the
                page's height, so the list grows INSIDE it — the heading
                stays and the page never scrolls for a long ladder (the
                tree's doctrine: rows scroll inside, the window does not). */}
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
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
                  const logged = loggedToday(task.id);
                  return (
                    // Card treatment mirrors the board's cards (Paper,
                    // bordered) — the card IS the row, so the schedule's
                    // drag source and every testid ride it. The card stays
                    // bright whatever the schedule says — dimming read as
                    // "completed".
                    <Paper
                      key={task.id}
                      p="xs"
                      withBorder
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
                        {logged !== null && (
                          <Badge color="teal" variant="light" size="xs" data-testid="next-up-logged-today">
                            {logged}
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
            </div>
          </section>
        </div>
        {schedule && (
          <div style={{ flex: "1 1 0", minWidth: 380, display: "flex", flexDirection: "column" }}>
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
