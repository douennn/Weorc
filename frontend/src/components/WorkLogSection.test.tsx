import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import userEvent from "@testing-library/user-event";
import { WorkLogSection } from "@/components/WorkLogSection";
import { resetStore, useAppStore } from "@/lib/store";
import { stubBindings } from "@/test/bindingsStub";
import type { WorkLogEntry } from "@/lib/types";

// Work Log section contract: the task's lens over the store's interval
// slice (planned = logged — no per-open fetch), drag-select creates
// (predating/overlapping ranges refused at the grid; future ranges are
// legal), click selects (× deletes), totals derived. The grid opens
// centred on the current time — scrollTime = now − half the visible span,
// now-indicator drawn, the day running −08:00 → 32:00 so the anchor always
// has scroll range on both sides of midnight. Every write lands through
// the store's history-recording
// action — a refusal records nothing. FullCalendar is mocked at the seam —
// these tests pin OUR wiring, not the calendar's internals.

const TASK_ID = "t1";
const CREATED_AT = "2026-10-01T00:00:00.000Z";
const PAST = "2026-10-15T14:00:00.000Z";
const PAST_END = "2026-10-15T15:30:00.000Z";
const FUTURE = "2027-03-01T10:00:00.000Z";
const FUTURE_END = "2027-03-01T11:00:00.000Z";

let entries: WorkLogEntry[];

vi.mock("@fullcalendar/react", () => ({
  default: (props: Record<string, unknown>) => {
    const events = (props.events ?? []) as { id: string; title: string; classNames?: string[] }[];
    (window as unknown as Record<string, unknown>).__fcProps = props;
    const renderContent = (id: string) => {
      const fn = props.eventContent as ((i: unknown) => React.ReactNode) | undefined;
      return fn ? fn({ event: { id, title: events.find((e) => e.id === id)?.title ?? "" } }) : id;
    };
    return (
      <div data-testid="fc-standin">
        {events.map((e) => (
          <div
            key={e.id}
            data-testid={`fc-event-${e.id}`}
            onClick={() => (props.eventClick as (i: unknown) => void)?.({ event: { id: e.id } })}
          >
            {e.classNames?.includes("wl-selected") ? "[selected] " : ""}
            {e.classNames?.includes("wl-selected") ? renderContent(e.id) : e.title}
          </div>
        ))}
        <button
          data-testid="fc-select"
          onClick={() =>
            (props.select as (i: unknown) => void)?.({
              start: new Date(PAST),
              end: new Date(PAST_END),
              view: { calendar: { unselect: () => {} } },
            })
          }
        />
      </div>
    );
  },
}));

const entry = (id: string, start: string, end: string): WorkLogEntry => ({
  id,
  task_id: TASK_ID,
  start_at: start,
  end_at: end,
  created_at: start,
  updated_at: start,
});

// Seed the store slice the production path leaves it in: suppressed (a
// raw setState would record junk history — loading is never undoable).
function seedIntervals(work: WorkLogEntry[]) {
  entries = work;
  const temporal = useAppStore.temporal.getState();
  temporal.pause();
  useAppStore.setState({ intervals: work, bootstrapped: true });
  temporal.resume();
}

const slice = () => useAppStore.getState().intervals ?? [];
const history = () => useAppStore.temporal.getState().pastStates;

// Write-side stubs only — the section never reads over the wire; the
// component lands each successful write into the store itself.
function stubLogWrites() {
  return stubBindings({
    CreateLogEntry: (_taskId: string, start: string, end: string) => ({
      entry: entry("n-new", start, end),
    }),
    UpdateLogEntry: (_taskId: string, entryId: string, start: string, end: string) => {
      const target = entries.find((e) => e.id === entryId)!;
      return { entry: { ...target, start_at: start, end_at: end } };
    },
    DeleteLogEntry: () => ({ deleted: true }),
  });
}

const fcProps = () => (window as unknown as Record<string, Record<string, unknown>>).__fcProps!;

const renderSection = () =>
  render(
    <MantineProvider env="test">
      <WorkLogSection taskID={TASK_ID} taskCreatedAt={CREATED_AT} />
    </MantineProvider>,
  );

beforeEach(() => {
  resetStore();
  entries = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("WorkLogSection", () => {
  it("renders the store slice with duration/times and total; click selects (delete appears)", async () => {
    seedIntervals([
      entry("n1", "2026-10-15T09:00:00.000Z", "2026-10-15T10:00:00.000Z"),
      entry("n2", PAST, PAST_END),
    ]);
    renderSection();

    await screen.findByTestId("work-log-count");
    expect(screen.getByTestId("work-log-count")).toHaveTextContent("2 entries");
    expect(screen.getByTestId("work-log-count")).toHaveTextContent("2h 30m total");

    await userEvent.click(screen.getByTestId("fc-event-n1"));
    expect(screen.getByTestId("fc-event-n1")).toHaveTextContent("[selected]");
    // The selected block offers delete; nothing else — pure time.
    expect(screen.getByTestId("work-log-delete")).toBeInTheDocument();
    expect(screen.queryByTestId("work-log-note")).not.toBeInTheDocument();
  });

  it("the total rounds through fmtDuration — a sub-minute remainder never prints 60 minutes", async () => {
    // 59m40s: the hand-rolled formatter split hours first and printed
    // "0h 60m"; fmtDuration rounds minutes first and prints "1h".
    seedIntervals([entry("odd", "2026-10-15T09:00:00.000Z", "2026-10-15T09:59:40.000Z")]);
    renderSection();

    await screen.findByTestId("work-log-count");
    expect(screen.getByTestId("work-log-count")).toHaveTextContent("1h total");
    expect(screen.getByTestId("work-log-count")).not.toHaveTextContent("60m");
    expect(screen.getByText(/Work log — 1h/)).toBeInTheDocument();
  });

  it("drag-select creates, lands in the store slice, and records the undo entry", async () => {
    seedIntervals([entry("n1", "2026-10-15T09:00:00.000Z", "2026-10-15T10:00:00.000Z")]);
    stubLogWrites();
    renderSection();
    await screen.findByTestId("fc-select");

    // The selectAllow guard: predating and overlapping spans are refused;
    // FUTURE spans are legal — planning IS logging (the old clause is gone).
    expect(fcProps().selectAllow).toBeDefined();
    // Drag-only creation: a click (zero pointer travel) never registers.
    expect(fcProps().selectMinDistance).toBeGreaterThan(0);
    const allow = fcProps().selectAllow as (s: { startStr: string; endStr: string }) => boolean;
    expect(allow({ startStr: FUTURE, endStr: FUTURE_END })).toBe(true);
    expect(allow({ startStr: "2020-01-01T10:00:00Z", endStr: "2020-01-01T11:00:00Z" })).toBe(false);
    expect(allow({ startStr: "2026-10-15T09:30:00Z", endStr: "2026-10-15T10:30:00Z" })).toBe(false);
    expect(allow({ startStr: PAST, endStr: PAST_END })).toBe(true);

    const before = history().length;
    await userEvent.click(screen.getByTestId("fc-select"));
    await waitFor(() => expect(screen.getByTestId("fc-event-n-new")).toBeInTheDocument());

    // The new entry is selected — ready to delete, nothing to type…
    expect(screen.getByTestId("work-log-delete")).toBeInTheDocument();
    // …it lives in the store slice (one set = one history entry)…
    expect(slice().some((e) => e.id === "n-new")).toBe(true);
    expect(history().length).toBe(before + 1);
  });

  it("click selects; delete removes the entry from the slice and records it", async () => {
    seedIntervals([entry("n1", PAST, PAST_END)]);
    const { TaskService } = stubLogWrites();
    renderSection();
    await screen.findByTestId("fc-event-n1");

    await userEvent.click(screen.getByTestId("fc-event-n1"));
    const before = history().length;
    await userEvent.click(screen.getByTestId("work-log-delete"));
    await waitFor(() => expect(screen.queryByTestId("fc-event-n1")).not.toBeInTheDocument());

    expect(TaskService.DeleteLogEntry).toHaveBeenCalledWith(TASK_ID, "n1");
    expect(slice().some((e) => e.id === "n1")).toBe(false);
    expect(history().length).toBe(before + 1);
    // Empty log: the count line unmounts.
    expect(screen.queryByTestId("work-log-count")).not.toBeInTheDocument();
  });

  it("a failed create surfaces the server message and records nothing", async () => {
    seedIntervals([]);
    stubBindings({
      CreateLogEntry: {
        refusal: {
          code: "overlap",
          message: "the interval overlaps another entry on this task",
          field: "start_at",
        },
      },
    });
    renderSection();
    await screen.findByTestId("fc-select");
    const before = history().length;
    const show = vi.spyOn(notifications, "show");

    await userEvent.click(screen.getByTestId("fc-select"));
    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("overlaps"), color: "red" }),
      ),
    );
    // A refusal must not land: slice untouched, no history entry.
    expect(slice()).toHaveLength(0);
    expect(history().length).toBe(before);
  });
});

describe("WorkLogSection — drag/resize rewrite", () => {
  // The calendar is stubbed at the seam (top of file): its props are
  // captured on window.__fcProps, so the drag handlers are invokable
  // exactly as FullCalendar would invoke them — info carries the new span
  // and the revert the calendar listens to.
  const respanInfo = (start: string, end: string, revert: () => void) => ({
    event: { id: "n1", start: new Date(start), end: new Date(end) },
    revert,
  });
  const NEW_START = "2026-10-15T16:00:00.000Z";
  const NEW_END = "2026-10-15T17:00:00.000Z";

  it("drag and resize ride one shared handler", async () => {
    seedIntervals([]);
    stubLogWrites();
    renderSection();
    await screen.findByTestId("fc-select");

    expect(fcProps().eventDrop).toBe(fcProps().eventResize);
  });

  it("a refused drag reverts the calendar and keeps the entry's span", async () => {
    seedIntervals([entry("n1", PAST, PAST_END)]);
    stubBindings({
      UpdateLogEntry: {
        refusal: {
          code: "overlap",
          message: "the interval overlaps another entry on this task",
          field: "start_at",
        },
      },
    });
    renderSection();
    await screen.findByTestId("fc-event-n1");

    const revert = vi.fn();
    const show = vi.spyOn(notifications, "show");
    const drop = fcProps().eventDrop as (i: unknown) => void | Promise<void>;
    await act(async () => {
      await drop(respanInfo(NEW_START, NEW_END, revert));
    });

    // The refusal surfaces as a toast, the calendar's optimistic move is
    // undone, and the store slice never saw a new span.
    expect(revert).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("overlaps"), color: "red" }),
    );
    const events = fcProps().events as Array<{ id: string; start: string }>;
    expect(events.find((e) => e.id === "n1")!.start).toBe(PAST);
    expect(slice().find((e) => e.id === "n1")!.start_at).toBe(PAST);
  });

  it("an accepted drag lands the new span in the slice without a revert", async () => {
    seedIntervals([entry("n1", PAST, PAST_END)]);
    stubLogWrites();
    renderSection();
    await screen.findByTestId("fc-event-n1");

    const revert = vi.fn();
    const drop = fcProps().eventDrop as (i: unknown) => void | Promise<void>;
    await act(async () => {
      await drop(respanInfo(NEW_START, NEW_END, revert));
    });

    await waitFor(() => {
      const events = fcProps().events as Array<{ id: string; start: string }>;
      expect(events.find((e) => e.id === "n1")!.start).toBe(NEW_START);
    });
    expect(revert).not.toHaveBeenCalled();
    expect(slice().find((e) => e.id === "n1")!.start_at).toBe(NEW_START);
  });
});

describe("WorkLogSection — centred open", () => {
  // The centred-open contract, restated independently of the component's
  // constants: 88vh modal content − fixed chrome − count row, over the
  // grid's 74px/hour, halved, off the viewer's clock (the grid runs
  // timeZone="local"), clamped at the axis floor (−08:00, the slotMinTime
  // mirror). A drift between the two spellings must fail here, not ship.
  const centredAnchor = (nowMs: number, hasEntries: boolean) => {
    const gridPx = 0.88 * window.innerHeight - 194 - (hasEntries ? 21 : 0);
    const now = new Date(nowMs);
    const msOfDay =
      now.getHours() * 3_600_000 + now.getMinutes() * 60_000 + now.getSeconds() * 1_000 + now.getMilliseconds();
    const anchor = Math.max(-8 * 3_600_000, msOfDay - (gridPx / 74 / 2) * 3_600_000);
    const sign = anchor < 0 ? "-" : "";
    const abs = Math.abs(anchor);
    const h = Math.floor(abs / 3_600_000);
    const m = Math.floor((abs % 3_600_000) / 60_000);
    return `${sign}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
  };

  // A fixed clock: the anchor would otherwise change with the minute and
  // race the assertion (the pattern EditTaskModal's date test uses). The
  // instant is written WITHOUT a zone — the grid reads the viewer's
  // clock, so "it is 01:00 here" must be a local construction whatever
  // zone the suite runs in.
  const freezeAt = (localDateTime: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(localDateTime));
  };

  it("opens with now centred — the anchor is now minus half the visible span", async () => {
    freezeAt("2026-11-14 17:30");
    try {
      seedIntervals([entry("n1", PAST, PAST_END)]);
      renderSection();
      await screen.findByTestId("work-log-count"); // the entries gate: mounted with the count row

      expect(fcProps().scrollTime).toBe(centredAnchor(Date.now(), true));
      expect(fcProps().timeZone).toBe("local"); // the anchor is a local clock time
      expect(fcProps().locale).toBe(navigator.language); // chrome follows the browser
      expect(fcProps().nowIndicator).toBe(true);
      expect(fcProps().slotMinTime).toBe("-08:00:00");
      // The overnight runways: scrollTime can't scroll past slotMax nor
      // before slotMin, so the axis carries 8h on each side of midnight
      // for a now at either end to reach centre.
      expect(fcProps().slotMaxTime).toBe("32:00:00");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an unlogged task's anchor skips the count-row term", async () => {
    freezeAt("2026-11-14 17:30");
    try {
      seedIntervals([]);
      renderSection();
      await screen.findByTestId("fc-standin");
      expect(screen.queryByTestId("work-log-count")).not.toBeInTheDocument();

      expect(fcProps().scrollTime).toBe(centredAnchor(Date.now(), false));
    } finally {
      vi.useRealTimers();
    }
  });

  it("before half a span past midnight the anchor crosses midnight — the small hours centre too", async () => {
    freezeAt("2026-11-14 01:00");
    try {
      seedIntervals([entry("n1", PAST, PAST_END)]);
      renderSection();
      await screen.findByTestId("work-log-count");

      // Not clamped to 00:00: the anchor is a signed negative duration
      // (the previous evening) and matches the independent formula.
      expect(String(fcProps().scrollTime)).toMatch(/^-/);
      expect(fcProps().scrollTime).toBe(centredAnchor(Date.now(), true));
    } finally {
      vi.useRealTimers();
    }
  });

  it("the anchor never crosses the axis start — the floor is slotMinTime", async () => {
    // A viewport tall enough that half the span passes 8h: the clamp binds
    // and the anchor pins at the floor instead of asking FullCalendar to
    // scroll before the grid exists.
    freezeAt("2026-11-14 01:00");
    const original = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 1800 });
    try {
      seedIntervals([entry("n1", PAST, PAST_END)]);
      renderSection();
      await screen.findByTestId("work-log-count");

      expect(fcProps().scrollTime).toBe("-08:00:00");
    } finally {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: original });
      vi.useRealTimers();
    }
  });

  it("the calendar mounts only once entries load — the anchor lands on the final layout", async () => {
    renderSection();
    expect(screen.queryByTestId("fc-standin")).not.toBeInTheDocument();

    seedIntervals([]);
    await waitFor(() => expect(screen.getByTestId("fc-standin")).toBeInTheDocument());
  });
});
