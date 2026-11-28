import { useEffect, useMemo, useState } from "react";
import { Loader, Text } from "@mantine/core";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import interactionPlugin, { Draggable } from "@fullcalendar/react/interaction";
import enGb from "@fullcalendar/react/locales/en-gb";
// v7: the theme is a PLUGIN that carries the hashed classes onto every
// rendered element (same monarch setup as the log's grid — this component
// reuses that module's retuned .grid scope).
import themeMonarch from "@fullcalendar/react/themes/monarch";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/monarch/theme.css";
import "@fullcalendar/react/themes/monarch/palettes/blue.css";
import styles from "./WorkLogSection.module.css";
import { createWorkLog } from "@/lib/api";
import { browserLocale, fmtDuration } from "@/lib/day";
import { useIntervalWrites } from "@/lib/intervalWrites";
import { useIntervalsOrNull, useTasks } from "@/lib/store";
import { IntervalEventContent } from "@/components/IntervalEventContent";

// Minimal shapes for the calendar listeners we own — the installed
// package's event types are structural supersets (event.id/start/end,
// setProp, revert, view.type), so these keep the handlers honest without
// the package's naming roulette across versions.
interface ReceiveArg {
  event: { id: string; start: Date | null; end: Date | null; setProp: (prop: "id", value: string) => void };
  revert: () => void;
}
interface ClickArg {
  event: { id: string };
}

// The default block length — one source for the drag-meta duration, the
// calendar's own defaultTimedEventDuration, and the receive fallback
// (they must agree).
const DEFAULT_BLOCK_DURATION = "00:30:00";
const DEFAULT_BLOCK_MS = 30 * 60 * 1000;

// The grid's loaded locale data — module-stable on purpose: an inline
// array is a new reference every render, FullCalendar re-diffs the
// option, re-fires datesSet, and ScheduleSection's setState loops.
const LOCALES = [enGb];

const overlaps = (startISO: string, endISO: string, winStart: string, winEnd: string): boolean =>
  startISO < winEnd && endISO > winStart;

/**
 * Time-Blocking Schedule: Home's day/week grid over the combined
 * planned = logged slice, live tasks only. Creation happens by dragging a
 * Next-up row onto the grid (FullCalendar's external Draggable — a
 * slot-drag can't create here because an interval always belongs to a
 * task; that gesture lives in the task modal's Work Log). Drag/resize
 * rewrites the span, click selects (× deletes); every write lands through
 * the store's history-recording action. eventOverlap:false — the grid
 * refuses to place one block over another (one worker), stricter than the
 * server's per-task rule and never a 409.
 */
export function ScheduleSection() {
  const intervals = useIntervalsOrNull();
  const records = useTasks();
  const [selected, setSelected] = useState<string | null>(null);
  const { busy, guard, land, respan, remove } = useIntervalWrites();
  // The visible window (datesSet) — Σ and the empty copy answer "this
  // day/week", not the whole log. null = not yet reported (treat all).
  const [visible, setVisible] = useState<{ start: string; end: string } | null>(null);
  const [viewType, setViewType] = useState("timeGridDay");

  // Live tasks only: an archived subtree's blocks vanish with it (archive
  // semantics uniform across every view). Titles join client-side — no
  // label column (interval contract).
  const liveTitles = useMemo(
    () => new Map(records.filter((r) => !r.archived).map((r) => [r.id, r.title])),
    [records],
  );

  const byID = useMemo(() => new Map((intervals ?? []).map((e) => [e.id, e])), [intervals]);

  const events = useMemo(
    () =>
      (intervals ?? [])
        .filter((e) => liveTitles.has(e.task_id))
        .map((e) => ({
          id: e.id,
          start: e.start_at,
          end: e.end_at,
          title: liveTitles.get(e.task_id) ?? "",
          classNames: e.id === selected ? ["sched-selected"] : [],
        })),
    [intervals, liveTitles, selected],
  );

  const visibleEvents = useMemo(
    () => (visible === null ? events : events.filter((e) => overlaps(e.start, e.end, visible.start, visible.end))),
    [events, visible],
  );

  const total = useMemo(
    () => visibleEvents.reduce((sum, e) => sum + (new Date(e.end).getTime() - new Date(e.start).getTime()), 0),
    [visibleEvents],
  );
  const totalLabel = total > 0 ? fmtDuration(total) : null;

  // Open 1h above now WITHOUT locking the day: scrollTime anchors the
  // load, the full 00:00 day stays scrollable, and day view runs to
  // 32:00 (an 8h overnight buffer) so the anchor ALWAYS fits the scroll
  // range — scrollTime can't scroll past slotMax, which is what shoved
  // the line toward the bottom on tall grids late at night. Week view
  // keeps the plain 00:00–24:00 axis.
  const [anchor] = useState(() => {
    // Local wall clock: the grid's axis is the viewer's day now, so the
    // anchor reads their hours, not UTC's.
    const opened = new Date(Date.now() - 3600_000);
    return `${String(opened.getHours()).padStart(2, "0")}:${String(opened.getMinutes()).padStart(2, "0")}:00`;
  });

  // External drag: bind FullCalendar's own Draggable to the Next-up
  // section (its pointer sensor gates at 5px, so row clicks stay native —
  // HomeView owns the trailing-click guard). The row's data attributes
  // carry the event data; the drop provides the span.
  useEffect(() => {
    const source = document.querySelector<HTMLElement>("[data-schedule-source]");
    if (!source) return;
    const draggable = new Draggable(source, {
      itemSelector: '[data-task-id]',
      eventData: (element: Element) => {
        const row = element as HTMLElement;
        const taskID = row.getAttribute("data-task-id");
        if (!taskID) return undefined;
        // duration rides the drag-meta — the received event's end derives
        // from it (kept in step with the calendar's default below).
        return { id: taskID, title: row.getAttribute("data-title") ?? "", duration: DEFAULT_BLOCK_DURATION };
      },
    });
    return () => draggable.destroy();
  }, []);

  // Receive: persist the drop (the event's id IS the task id from
  // eventData), then re-key the event to the created interval so the
  // controlled `events` slice owns it; a refusal reverts FullCalendar's
  // optimistic insert.
  const onReceive = async (info: ReceiveArg): Promise<void> => {
    const taskID = info.event.id;
    const start = info.event.start;
    if (!taskID || !start) {
      info.revert();
      return;
    }
    // The receive's end can arrive null even with a default duration set
    // (the external drag-meta doesn't inherit it) — the block's length
    // falls back to the same 30-minute default eventData carries.
    const end = info.event.end ?? new Date(start.getTime() + DEFAULT_BLOCK_MS);
    const ok = await guard(async () => {
      const created = await createWorkLog(taskID, start.toISOString(), end.toISOString());
      land(created, "created");
      info.event.setProp("id", created.id);
    });
    // A refused drop must not linger in the grid — undo the optimistic
    // insert (the slice never got the record).
    if (!ok) info.revert();
  };

  return (
    // Fills the column (Home is a flex page): heading and footer fixed,
    // the grid absorbs the remaining height and scrolls inside FullCalendar
    // (the log's pattern — the modal's column owns the height there).
    // flex, not height:100% — the parent chain sizes by flex, and a
    // percentage of an auto-height parent collapses the calendar.
    <div data-testid="schedule" className="fill-column">
      {intervals === null ? (
        <div style={{ height: 120, display: "grid", placeItems: "center" }}>
          <Loader size="sm" />
        </div>
      ) : (
        <>
          <div className={styles.grid} data-testid="schedule-grid" style={{ flex: 1, minHeight: 0 }}>
            <FullCalendar
              plugins={[timeGridPlugin, interactionPlugin, themeMonarch]}
              initialView="timeGridDay"
              timeZone="local"
              // The grid's own chrome (title order, weekday columns)
              // follows the browser's language — en-gb data is loaded;
              // other languages fall back to the built-in English.
              locale={browserLocale()}
              locales={LOCALES}
              // Day view opens 1h above now; week opens at the top of the
              // axis (a shared axis across days — now-anchoring it would
              // hide every morning).
              scrollTime={viewType === "timeGridDay" ? anchor : "00:00:00"}
              headerToolbar={{ left: "prev,today,next", center: "title", right: "timeGridDay,timeGridWeek" }}
              // Day view drops the day-header row (the log's chrome call);
              // week view needs it — the title only names one date.
              dayHeaders={viewType === "timeGridWeek"}
              allDaySlot={false}
              slotMinTime="00:00:00"
              slotMaxTime={viewType === "timeGridDay" ? "32:00:00" : "24:00:00"}
              slotDuration="00:30:00"
              snapDuration="00:05:00"
              // Creation is the external drag only: a slot-drag has no task
              // to own the interval (the task modal's grid owns that
              // gesture), so the grid is not selectable here.
              droppable
              defaultTimedEventDuration={DEFAULT_BLOCK_DURATION}
              // The current-time line — FullCalendar's own (it advances
              // on the calendar's clock, no re-render needed).
              nowIndicator
              height="100%"
              events={events}
              // One worker: no block ever sits over another — the grid
              // refuses moves/resizes/drops into overlap natively.
              eventOverlap={false}
              editable={!busy}
              eventDurationEditable
              eventReceive={(info) => void onReceive(info as unknown as ReceiveArg)}
              eventDrop={respan}
              eventResize={respan}
              datesSet={(info) => {
                setViewType(info.view.type);
                setVisible({ start: info.start.toISOString(), end: info.end.toISOString() });
              }}
              eventClick={(info) => setSelected((info as unknown as ClickArg).event.id)}
              eventContent={(info) => (
                <IntervalEventContent
                  entry={byID.get(info.event.id)}
                  title={info.event.title}
                  isSelected={info.event.id === selected}
                  busy={busy}
                  deleteTestId="schedule-delete"
                  deleteAria="Delete block"
                  onDelete={(entry) => {
                    void remove(entry).then((ok) => {
                      if (ok) setSelected(null);
                    });
                  }}
                />
              )}
            />
          </div>
          {totalLabel && (
            <Text size="xs" c="dimmed" mt={4} data-testid="schedule-total">
              Σ {totalLabel} scheduled
            </Text>
          )}
        </>
      )}
    </div>
  );
}
