import { useMemo, useState } from "react";
import { Group, Loader, Text } from "@mantine/core";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import enGb from "@fullcalendar/react/locales/en-gb";
// v7: the theme is a PLUGIN that carries the hashed classes onto every rendered element —
// importing the CSS alone loads the rules but never applies them.
import themeMonarch from "@fullcalendar/react/themes/monarch";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/monarch/theme.css";
import "@fullcalendar/react/themes/monarch/palettes/blue.css";
import styles from "./WorkLogSection.module.css";
import { createWorkLog } from "@/lib/api";
import { fmtDuration } from "@/lib/day";
import { locale, weekStartDay } from "@/lib/locale";
import { useIntervalWrites } from "@/lib/intervalWrites";
import { useIntervalsOrNull } from "@/lib/store";
import { IntervalEventContent } from "@/components/IntervalEventContent";
import type { WorkLogEntry } from "@/lib/types";

// Centring geometry — measured on the built app, pinned as constants because scrollTime must
// be computed at mount, before FullCalendar's DOM exists; re-measure if the monarch theme, the modal chrome, or FullCalendar's chrome changes.
const CHROME_PX = 194;
const COUNT_ROW_PX = 21;
const PX_PER_HOUR = 74;
// The axis floor the anchor clamps to: the anchor is now − half the span, so an early-morning
// now needs grid BEFORE midnight; 8h covers any real viewport — keep in step with slotMinTime (the centred-open tests pin both).
const SLOT_MIN_MS = -8 * 3_600_000;

// The grid's loaded locale data — module-stable on purpose: an inline array is a new
// reference every render and FullCalendar re-diffs the option each time it changes.
const LOCALES = [enGb];

interface WorkLogSectionProps {
  taskID: string;
}

/** WorkLog: the task's time section — planned = logged (one table, one lens); NO timer, NO
 * per-entry note (the journal owns prose); overlap is the grid's only refusal (server-enforced); entries render from the store's interval slice (no per-open fetch); every write lands through the store's history-recording action — undoable. */
export function WorkLogSection({ taskID }: WorkLogSectionProps) {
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
  // fmtDuration rounds minutes FIRST and is the formatter the block labels already use.
  const totalLabel = total > 0 ? fmtDuration(total) : null;

  // Centre on now: scrollTime puts its anchor at the TOP of the scroller, so the centred
  // anchor is now − half the visible span; the clock is read once in the mount initializer (render-time Date.now() is impure) and clamps to the axis floor.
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
    // Signed: a pre-midnight anchor is a negative duration from today's start (FullCalendar
    // parses the sign) — it renders as the previous evening's slots.
    const sign = anchor < 0 ? "-" : "";
    const abs = Math.abs(anchor);
    const h = Math.floor(abs / 3_600_000);
    const m = Math.floor((abs % 3_600_000) / 60_000);
    return `${sign}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
  }, [mountMs, entries]);

  // Overlap is impossible on one task — the server enforces the same rule, and the grid
  // refuses the drag so the user never creates a clash; adjacent intervals are legal.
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
      {/* Gate the calendar on entries: scrollTime is honoured only at initial mount and the
          count row is a term of the centred anchor's span — mount too early and the scroll lands on a layout that then shifts, with no re-scroll to follow it. */}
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
          // The grid's own chrome follows the locale pref — en-gb data is loaded;
          // other languages fall back to the built-in English.
          locale={locale()}
          locales={LOCALES}
          firstDay={weekStartDay()}
          scrollTime={scrollTime}
          // FullCalendar's own current-time line — it advances on the
          // calendar's clock, no re-render needed.
          nowIndicator
          headerToolbar={{ left: "prev,next", center: "title", right: "" }}
          // No day-header row: the toolbar title already names the date,
          // and the badge row was half the section's chrome.
          dayHeaders={false}
          allDaySlot={false}
          // Runways at both ends of midnight (−08:00→32:00): entries at any hour are viewable
          // and logged in place, and the centred anchor gets scroll range either side — scrollTime can't scroll past slotMax or before slotMin (the clamps would pin a late-night now to the bottom edge).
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
          // Overlap is the grid's only refusal (the server enforces it
          // too) — any date is loggable, back-fill included.
          selectAllow={(span) => !overlaps(span.startStr, span.endStr)}
          select={(info) => {
            // Deliberate drags are honored exactly as dragged — a click never
            // creates.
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
          // Pure-time blocks: duration + times, no per-entry note (calendar = when, journal =
          // what); click selects, the selected block shows ×, drag/resize rewrites the interval.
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
