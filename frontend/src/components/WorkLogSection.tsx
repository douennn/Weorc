import { useMemo, useState } from "react";
import { Group, Loader, Text } from "@mantine/core";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import enGb from "@fullcalendar/react/locales/en-gb";
// v7: the theme is a PLUGIN that carries the hashed classes onto every
// rendered element — importing the CSS alone loads the rules but never
// applies them (the unstyled-grid bug this section shipped with).
import themeMonarch from "@fullcalendar/react/themes/monarch";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/monarch/theme.css";
import "@fullcalendar/react/themes/monarch/palettes/blue.css";
import styles from "./WorkLogSection.module.css";
import { createWorkLog } from "@/lib/api";
import { browserLocale, fmtDuration } from "@/lib/day";
import { useIntervalWrites } from "@/lib/intervalWrites";
import { useIntervalsOrNull } from "@/lib/store";
import { IntervalEventContent } from "@/components/IntervalEventContent";
import type { WorkLogEntry } from "@/lib/types";

// Centring geometry — measured on the built app (e2e stack, 2026-11-14),
// pinned as constants because scrollTime must be computed at mount, before
// FullCalendar's DOM exists. Re-measure if the monarch theme, the modal
// chrome, or FullCalendar's own chrome changes; the scrollTime comment
// spells out what each term measures.
const CHROME_PX = 194;
const COUNT_ROW_PX = 21;
const PX_PER_HOUR = 74;
// The axis floor the anchor clamps to: the −08:00 mirror of the
// slotMaxTime 32:00 runway (same reasoning, other end of the day). The
// anchor is now − half the span, so an early-morning now needs grid
// BEFORE midnight; measured half-spans run 2.4–3.1h (see the scrollTime
// comment), so 8h covers any real viewport the way the late-night +8h
// does. Keep in step with slotMinTime — the centred-open tests pin both.
const SLOT_MIN_MS = -8 * 3_600_000;

// The grid's loaded locale data — module-stable on purpose: an inline
// array is a new reference every render and FullCalendar re-diffs the
// option each time it changes.
const LOCALES = [enGb];

interface WorkLogSectionProps {
  taskID: string;
  /** The task's creation instant — the log refuses starts before it. */
  taskCreatedAt: string;
}

/**
 * WorkLog: the task's time section. A day grid over the task's
 * intervals — planned or logged (planned = logged: one table, one lens).
 * Drag a slot to create, click a block to select it (× deletes),
 * drag/resize to correct. NO timer ever and NO per-entry note: the log is
 * pure time — the journal owns prose. The grid refuses ranges predating
 * the task and ranges overlapping another entry; future ranges are legal
 * (planning IS logging). Entries render from the store's interval slice
 * (no per-open fetch) and every write lands through the store's
 * history-recording action — undoable like any task gesture. The section
 * fills its parent (the modal's calendar column owns the height).
 */
export function WorkLogSection({ taskID, taskCreatedAt }: WorkLogSectionProps) {
  const storeIntervals = useIntervalsOrNull();
  // This task's lens over the combined slice — the same records the
  // schedule's grid draws for this task.
  const entries = useMemo(
    () => (storeIntervals === null ? null : storeIntervals.filter((e) => e.task_id === taskID)),
    [storeIntervals, taskID],
  );
  const [selected, setSelected] = useState<WorkLogEntry | null>(null);
  const { busy, guard, land, respan, remove } = useIntervalWrites();
  // Switching tasks resets selection during render (the lint-clean adjust
  // pattern); entries follow the filter above.
  const [loadedFor, setLoadedFor] = useState(taskID);
  if (loadedFor !== taskID) {
    setLoadedFor(taskID);
    setSelected(null);
  }

  const events = useMemo(
    () =>
      (entries ?? []).map((e) => ({
        id: e.id,
        start: e.start_at,
        end: e.end_at,
        title: fmtDuration(new Date(e.end_at).getTime() - new Date(e.start_at).getTime()),
        classNames: e.id === selected?.id ? ["wl-selected"] : [],
      })),
    [entries, selected],
  );

  const total = useMemo(
    () => (entries ?? []).reduce((sum, e) => sum + (new Date(e.end_at).getTime() - new Date(e.start_at).getTime()), 0),
    [entries],
  );
  // fmtDuration rounds minutes FIRST — the hand-rolled split printed "0h 60m"
  // for a 59m40s total, and it is the formatter the block labels already use.
  const totalLabel = total > 0 ? fmtDuration(total) : null;

  // Centre on now. scrollTime puts its anchor at the TOP of the scroller
  // (FullCalendar scrolls to y = timeFrac × contentHeight), so the centred
  // anchor is now − half the visible span. The span is viewport geometry:
  //   0.88·innerHeight  the modal content height (EditTaskModal: 88vh)
  //   − 194px           fixed chrome — 82 modal header/padding + 24 work-log
  //                     title row + 88 FullCalendar toolbar & now-indicator
  //                     (no viewport term; the indicator's chrome is why
  //                     this is 194, not the 76 a toolbar-only grid takes)
  //   − 21px            the count row, when the log has entries (363 → 342)
  //   ÷ 74px/hour       the grid's pitch — 37px per 30-min slot (label spans
  //                     73.9–74.0; scrollHeight 2367px / 32h ≈ 73.97)
  // The anchor is "when this modal opened", not whatever a later re-render
  // thinks — the clock is read once, in the mount initializer (the
  // ScheduleSection anchor's shape; render-time Date.now() is impure), and
  // the span recomputes from it when entries land (the count-row term).
  // Clamped to the axis floor (slotMinTime's −08:00): beyond it there is
  // no grid to scroll into. The mirror runway binds only for half-spans
  // past 8h — no real viewport — so in practice an early-morning now
  // centres ACROSS midnight, the way a late-night one centres past it
  // (the 32:00 runway, the other end of the same argument).
  const [mountMs] = useState(() => Date.now());
  const scrollTime = useMemo(() => {
    const gridPx = Math.max(
      0,
      0.88 * window.innerHeight - CHROME_PX - ((entries?.length ?? 0) > 0 ? COUNT_ROW_PX : 0),
    );
    const halfSpanMs = (gridPx / PX_PER_HOUR / 2) * 3_600_000;
    // The mount's time-of-day on the viewer's clock — the axis runs
    // local (timeZone "local"), so the anchor reads the wall clock.
    const opened = new Date(mountMs);
    const msOfDay =
      opened.getHours() * 3_600_000 +
      opened.getMinutes() * 60_000 +
      opened.getSeconds() * 1_000 +
      opened.getMilliseconds();
    const anchor = Math.max(SLOT_MIN_MS, msOfDay - halfSpanMs);
    // Signed: a pre-midnight anchor is a negative duration from today's
    // start (FullCalendar parses the sign) — it renders as the previous
    // evening's slots.
    const sign = anchor < 0 ? "-" : "";
    const abs = Math.abs(anchor);
    const h = Math.floor(abs / 3_600_000);
    const m = Math.floor((abs % 3_600_000) / 60_000);
    return `${sign}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
  }, [mountMs, entries]);

  // Overlap is impossible on one task — you can't work it twice at once.
  // The server enforces the same rule; the grid refuses the drag so the
  // user never creates a clash. Adjacent intervals are legal.
  const overlaps = (startISO: string, endISO: string): boolean =>
    (entries ?? []).some(
      (e) => new Date(e.start_at).getTime() < new Date(endISO).getTime() && new Date(e.end_at).getTime() > new Date(startISO).getTime(),
    );

  return (
    <div data-testid="work-log" style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <Group justify="space-between" mb={4} style={{ flexShrink: 0 }}>
        <Text size="sm" fw={500}>
          Work log{totalLabel ? ` — ${totalLabel}` : ""}
        </Text>
        {entries === null && <Loader size="xs" />}
      </Group>
      {/* Gate the calendar on entries: scrollTime is honoured only at
          initial mount, and the count row (entries present) is a term of
          the centred anchor's span — mount too early and the scroll lands
          on a layout that then shifts, with no re-scroll to follow it. */}
      {entries === null ? (
        <div style={{ flex: 1, minHeight: 0, display: "grid", placeItems: "center" }}>
          <Loader size="sm" />
        </div>
      ) : (
      <div className={styles.grid} data-testid="work-log-grid" style={{ flex: 1, minHeight: 0 }}>
        <FullCalendar
          plugins={[timeGridPlugin, interactionPlugin, themeMonarch]}
          initialView="timeGridDay"
          timeZone="local"
          // The grid's own chrome (title order, weekday columns)
          // follows the browser's language — en-gb data is loaded;
          // other languages fall back to the built-in English.
          locale={browserLocale()}
          locales={LOCALES}
          scrollTime={scrollTime}
          // FullCalendar's own current-time line — it advances on the
          // calendar's clock, no re-render needed.
          nowIndicator
          headerToolbar={{ left: "prev,next", center: "title", right: "" }}
          // No day-header row: the toolbar title already names the date,
          // and the badge row was half the section's chrome.
          dayHeaders={false}
          allDaySlot={false}
          // The full clock with a runway at both ends of midnight:
          // −08:00 through 32:00 — entries at any hour are viewable,
          // selectable, and logged in place, and the runways give the
          // centred anchor scroll range on either side (scrollTime can't
          // scroll past slotMax or before slotMin: without the runs the
          // clamps would pin a late-night now to the bottom edge or an
          // early-morning one to the top; ScheduleSection's day view runs
          // the same late-night runway).
          slotMinTime="-08:00:00"
          slotMaxTime="32:00:00"
          slotDuration="00:30:00"
          snapDuration="00:05:00"
          selectable
          selectMirror
          // Drag-only creation: a click (no pointer travel) never fires a
          // selection — only a deliberate drag logs time.
          selectMinDistance={8}
          height="100%"
          events={events}
          // Predating and overlapping ranges are refused at the grid (the
          // server enforces both); future ranges are legal — planning IS
          // logging, so the old future clause is gone.
          selectAllow={(span) => {
            const start = new Date(span.startStr).getTime();
            return start >= new Date(taskCreatedAt).getTime() && !overlaps(span.startStr, span.endStr);
          }}
          select={(info) => {
            // Deliberate drags are honored exactly as dragged — the old
            // 30-min click default is gone with click-creation itself.
            const start = info.start.toISOString();
            const end = info.end.toISOString();
            info.view.calendar.unselect();
            void guard(async () => {
              const created = await createWorkLog(taskID, start, end);
              land(created, "created");
              setSelected(created);
            });
          }}
          eventClick={(info) => {
            const entry = (entries ?? []).find((e) => e.id === info.event.id);
            if (entry) setSelected(entry);
          }}
          editable={!busy}
          eventDurationEditable
          // Pure-time blocks: duration + times, no per-entry note (the
          // journal owns prose — calendar = when, journal = what). Click
          // selects; the selected block shows × for delete. Drag/resize
          // rewrites the interval.
          eventContent={(info) => (
            <IntervalEventContent
              entry={(entries ?? []).find((e) => e.id === info.event.id)}
              title={info.event.title}
              isSelected={info.event.id === selected?.id}
              busy={busy}
              deleteTestId="work-log-delete"
              deleteAria="Delete entry"
              onDelete={(entry) => {
                void remove(entry).then((ok) => {
                  if (ok) setSelected(null);
                });
              }}
            />
          )}
          eventDrop={respan}
          eventResize={respan}
        />
      </div>
      )}

      {entries !== null && entries.length > 0 && (
        <Text size="xs" c="dimmed" mt={4} style={{ flexShrink: 0 }} data-testid="work-log-count">
          {entries.length} {entries.length === 1 ? "entry" : "entries"} · {totalLabel} total
        </Text>
      )}
    </div>
  );
}
