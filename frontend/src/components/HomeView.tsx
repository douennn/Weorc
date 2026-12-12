import { useRef, useState, type ReactNode } from "react";
import { Badge, Group, Paper, Stack, Text } from "@mantine/core";
import { FirstRun } from "@/components/FirstRun";
import { SortPicker } from "@/components/SortPicker";
import type { Size, Status, TaskRecord, WorkLogEntry } from "@/lib/types";
import { dueMeta, fmtDuration, todayLocal, tomorrowLocal } from "@/lib/day";
import { parentSinks, sortNextUp, type NextUpSort } from "@/lib/nextUpSort";
import { sizeLetterFor, statusSortRank } from "@/lib/table";

interface HomeViewActions {
  /** Title click: the deep-edit modal — the same seam every view opens. */
  onOpenEdit: (task: TaskRecord) => void;
}

interface HomeViewProps {
  /** The ladder, server-ordered — rendered as given unless the sort picker says otherwise (the
   * next-up read owns the SET, the picker owns display order). */
  nextUp: TaskRecord[];
  sizes: Size[];
  /** Status catalog — the picker's Status key orders by rank through it. */
  statuses: Status[];
  /** The combined planned = logged slice — the logged-today badge reads it. */
  intervals: WorkLogEntry[];
  actions: HomeViewActions;
  /** True while the account holds no tasks at all — the first-run welcome replaces the
   * ordinary "Nothing ready" copy, which would misread as a broken app on a new install. */
  firstRun?: boolean;
  /** The Time-Blocking Schedule section, slotted between Next-up and
   * Unsorted (the drag target sits right below its source). */
  schedule?: ReactNode;
}

// Home — the day's page: Next-up answers "what now" beside the Time-Blocking Schedule that
// answers "when". Row badges follow the shipped contracts: overdue rides the flag through dueMeta, size points bucket to a letter (numbers never surface), logged-today names the task's own local-day hours.
export function HomeView({ nextUp, sizes, statuses, intervals, actions, firstRun, schedule }: HomeViewProps) {
  const today = todayLocal();
  // The sort picker's state: null = the ladder (server order, the default), transient per
  // session — the view owns display order; the per-key flip rule lives in SortPicker.
  const [sort, setSort] = useState<NextUpSort | null>(null);
  const statusRank = statusSortRank(statuses);
  // Ladder mode = the server's order with the sink rule applied — a parent never renders above
  // its own ready child (nextUpSort.ts carries the rule); an active picker key re-sorts flat: the escape.
  const ordered = sort ? sortNextUp(nextUp, sort, statusRank) : parentSinks(nextUp);

  // The logged-today badge: the task's hours inside the viewer's local day, clipped at both
  // ends (a midnight-crossing block contributes only today's share); planned counts (planned = logged); null = no badge.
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

  // Gesture guard for the schedule's external drag: FullCalendar rides pointer events, and a
  // drag that ends (or aborts) over a row can still deliver a click to the title/checkbox; pointer travel past 8px arms a short window in which row clicks are swallowed.
  const guard = useRef({ x: 0, y: 0, traveling: false, until: 0 });

  return (
    // Flex column filling the page: the two-column row takes the remaining height, and each
    // column scrolls its own content (the grid scrolls inside FullCalendar).
    <Stack gap="md" data-testid="home-view" style={{ flex: 1, minHeight: 0 }}>
      {/* Two columns: the ladder beside its drop target — equal flex (1 1 0), min-widths wrap
          to one column on narrow screens, and BOTH stretch to the page height: the ladder column's height must be a definite % because the Group's wrap makes its flex line track CONTENT (without the pin the page scrolls). */}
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
          {/* The section doubles as the schedule's drag source: FullCalendar's Draggable binds
              here, and the guard keeps a drag's trailing click off the row controls; it also pins the heading — the ladder below owns the scroll. */}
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
              {/* The picker — SortPicker owns the button/menu and the per-key flip rule; the
                  ladder is the default (ArrowsSort icon), an active key wears its direction arrow. */}
              <SortPicker sort={sort} onChange={setSort} />
            </Group>
            {/* The ladder's own scroller: the column is pinned to the page's height, so the list
                grows INSIDE it — the heading stays and the page never scrolls (rows scroll inside, the window does not). */}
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
                    // Card treatment mirrors the board's cards — the card IS the row, so the
                    // schedule's drag source and every testid ride it; it stays bright whatever the schedule says — dimming read as "completed".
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
                            // The underline is the affordance — the tree row's convention — and
                            // it is a real button behind it (focus ring, Enter/Space).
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
            {/* The bridge: a flex item with a definite height — a plain block section would
                collapse to content and starve the grid of its height. */}
            <section data-testid="schedule-section" className="fill-column">
              {schedule}
            </section>
          </div>
        )}
      </Group>
    </Stack>
  );
}
