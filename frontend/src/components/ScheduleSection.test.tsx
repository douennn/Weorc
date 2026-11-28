import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import userEvent from "@testing-library/user-event";
import { ScheduleSection } from "@/components/ScheduleSection";
import { resetStore, useAppStore } from "@/lib/store";
import { stubBindings } from "@/test/bindingsStub";
import type { TaskRecord, WorkLogEntry } from "@/lib/types";

// Time-Blocking Schedule contract: the grid renders live tasks' intervals
// with task titles (joined client-side — no label column), FullCalendar's
// Draggable binds to the Next-up source, receives persist + re-key,
// drag/resize rewrite through revert-on-refusal, click → × deletes, Σ and
// the empty copy answer the visible window. Every write lands through the
// store's history-recording action. FullCalendar is mocked at the seam.

const { draggableMock } = vi.hoisted(() => ({ draggableMock: vi.fn() }));

vi.mock("@fullcalendar/react", () => ({
  default: (props: Record<string, unknown>) => {
    const events = (props.events ?? []) as { id: string; title: string; classNames?: string[] }[];
    (window as unknown as Record<string, unknown>).__schedProps = props;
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
            {e.classNames?.includes("sched-selected") ? renderContent(e.id) : e.title}
          </div>
        ))}
      </div>
    );
  },
}));

vi.mock("@fullcalendar/react/interaction", () => ({
  default: {},
  Draggable: class MockDraggable {
    constructor(el: unknown, opts: unknown) {
      draggableMock(el, opts);
    }
    destroy() {
      /* seam */
    }
  },
}));

const schedProps = () => (window as unknown as Record<string, Record<string, unknown>>).__schedProps!;

function record(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
    status_id: "s-todo",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    in_inbox: false,
    position: "0000000010",
    created_at: "2026-10-05T00:00:00.000Z",
    updated_at: "2026-10-05T00:00:00.000Z",
    ready_to_complete: false,
    is_display_done: false,
    held: false,
    blocked: false,
    blockers: false,
    breadcrumbs: [],
    ...overrides,
  };
}

const block = (taskID: string, start: string, end: string): WorkLogEntry => ({
  id: `b-${taskID}`,
  task_id: taskID,
  start_at: start,
  end_at: end,
  created_at: start,
  updated_at: start,
});

// Suppressed seed — loading is never undoable.
function seed(records: TaskRecord[], intervals: WorkLogEntry[]) {
  const temporal = useAppStore.temporal.getState();
  temporal.pause();
  useAppStore.setState({ tasks: records, intervals, bootstrapped: true });
  temporal.resume();
}

const slice = () => useAppStore.getState().intervals ?? [];

function renderSection(withSource = true) {
  return render(
    <MantineProvider env="test">
      {withSource && (
        <div data-schedule-source>
          <div data-testid="next-up-row" data-task-id="t1" data-title="Task one" />
        </div>
      )}
      <ScheduleSection />
    </MantineProvider>,
  );
}

beforeEach(() => {
  resetStore();
  draggableMock.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ScheduleSection", () => {
  it("binds FullCalendar's Draggable to the Next-up source with the row itemSelector", () => {
    seed([record({ id: "t1", title: "Task one" })], []);
    renderSection();

    expect(draggableMock).toHaveBeenCalledTimes(1);
    const [source, opts] = draggableMock.mock.calls[0]! as [HTMLElement, Record<string, unknown>];
    expect(source.matches("[data-schedule-source]")).toBe(true);
    expect(opts.itemSelector).toBe('[data-task-id]');
    const eventData = opts.eventData as (el: Element) => { id?: string; title?: string } | undefined;
    const row = source.querySelector('[data-task-id]')!;
    expect(eventData(row)).toEqual({ id: "t1", title: "Task one", duration: "00:30:00" });
  });

  it("renders live tasks' blocks with task titles; archived tasks' blocks never appear", () => {
    seed(
      [
        record({ id: "t1", title: "Task one" }),
        record({ id: "t2", title: "Gone task", archived: true }),
      ],
      [
        block("t1", "2026-10-15T09:00:00.000Z", "2026-10-15T10:00:00.000Z"),
        block("t2", "2026-10-15T11:00:00.000Z", "2026-10-15T12:00:00.000Z"),
      ],
    );
    renderSection(false);

    expect(screen.getByText("Task one")).toBeInTheDocument();
    expect(screen.queryByText("Gone task")).toBeNull(); // archived block never renders
    // The day's Σ footer over the full (not-yet-reported) window.
    expect(screen.getByTestId("schedule-total")).toHaveTextContent("Σ 1h scheduled");
  });

  it("no scheduled work shows no Σ footer", () => {
    seed([record({ id: "t1", title: "Task one" })], []);
    renderSection(false);

    expect(screen.queryByTestId("schedule-total")).toBeNull();
  });

  it("datesSet narrows the window: the Σ answers the visible day, week enables day headers", () => {
    seed([record({ id: "t1", title: "Task one" })], [block("t1", "2026-10-15T09:00:00.000Z", "2026-10-15T10:00:00.000Z")]);
    renderSection(false);

    expect(schedProps().dayHeaders).toBe(false);
    const datesSet = schedProps().datesSet as (i: unknown) => void;

    // A window that excludes the block: the Σ leaves.
    act(() => {
      datesSet({ start: new Date("2030-01-01T00:00:00Z"), end: new Date("2030-01-02T00:00:00Z"), view: { type: "timeGridDay" } });
    });
    expect(screen.queryByTestId("schedule-total")).toBeNull();

    // Week view re-enables the day-header row.
    act(() => {
      datesSet({ start: new Date("2030-01-01T00:00:00Z"), end: new Date("2030-01-08T00:00:00Z"), view: { type: "timeGridWeek" } });
    });
    expect(schedProps().dayHeaders).toBe(true);
  });

  it("a drop persists the block, lands it, and re-keys the event to the interval id", async () => {
    seed([record({ id: "t1", title: "Task one" })], []);
    stubBindings({
      CreateLogEntry: () => ({
        entry: block("t1", "2026-10-15T14:00:00.000Z", "2026-10-15T14:30:00.000Z"),
      }),
    });
    renderSection(false);

    const setProp = vi.fn();
    const revert = vi.fn();
    const receive = schedProps().eventReceive as (i: unknown) => void;
    await act(async () => {
      receive({
        event: {
          id: "t1",
          start: new Date("2026-10-15T14:00:00Z"),
          end: new Date("2026-10-15T14:30:00Z"),
          setProp,
        },
        revert,
      });
    });

    await waitFor(() => expect(slice().some((e) => e.id === "b-t1")).toBe(true));
    expect(setProp).toHaveBeenCalledWith("id", "b-t1");
    expect(revert).not.toHaveBeenCalled();
    // The landing is its own undo entry.
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);
  });

  it("a refused drop reverts and records nothing", async () => {
    seed([record({ id: "t1", title: "Task one" })], []);
    stubBindings({
      CreateLogEntry: {
        refusal: {
          code: "overlap",
          message: "the interval overlaps another entry on this task",
          field: "start_at",
        },
      },
    });
    renderSection(false);

    const revert = vi.fn();
    const show = vi.spyOn(notifications, "show");
    const receive = schedProps().eventReceive as (i: unknown) => void;
    await act(async () => {
      receive({
        event: { id: "t1", start: new Date("2026-10-15T14:00:00Z"), end: new Date("2026-10-15T14:30:00Z"), setProp: vi.fn() },
        revert,
      });
    });

    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("overlaps"), color: "red" }),
      ),
    );
    expect(revert).toHaveBeenCalledTimes(1);
    expect(slice()).toHaveLength(0);
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("a receive without an end falls back to the default block duration", async () => {
    // The live spike caught it: FullCalendar's external receive can carry a
    // null end even with defaultTimedEventDuration set (the drag-meta does
    // not inherit it) — the handler must still persist a full block.
    seed([record({ id: "t1", title: "Task one" })], []);
    stubBindings({
      CreateLogEntry: (_taskId: string, start: string, end: string) => ({
        entry: block("t1", start, end),
      }),
    });
    renderSection(false);

    const receive = schedProps().eventReceive as (i: unknown) => void;
    await act(async () => {
      receive({
        event: { id: "t1", start: new Date("2026-10-15T14:00:00Z"), end: null, setProp: vi.fn() },
        revert: vi.fn(),
      });
    });

    await waitFor(() => expect(slice()).toHaveLength(1));
    expect(slice()[0]!.start_at).toBe("2026-10-15T14:00:00.000Z");
    expect(slice()[0]!.end_at).toBe("2026-10-15T14:30:00.000Z");
  });

  it("shows the current-time indicator and opens 1h above now with the day fully scrollable", () => {
    seed([record({ id: "t1", title: "Task one" })], []);
    renderSection(false);

    // FullCalendar's own current-time line — it advances on the
    // calendar's clock, no re-render needed.
    expect(schedProps().nowIndicator).toBe(true);
    // The grid runs the viewer's clock — clock faces are local now.
    expect(schedProps().timeZone).toBe("local");
    // …and the grid's own chrome follows the browser's language, with
    // the matching locale data loaded (otherwise it falls back to en).
    expect(schedProps().locale).toBe(navigator.language);
    expect(schedProps().locales).toEqual([expect.objectContaining({ code: "en-gb" })]);

    // The full 00:00 day stays scrollable; day view runs 8h past midnight
    // so the now−1h scroll anchor always fits (no late-night clamp).
    const opened = new Date(Date.now() - 3600_000);
    const expected = `${String(opened.getHours()).padStart(2, "0")}:${String(opened.getMinutes()).padStart(2, "0")}:00`;
    expect(schedProps().scrollTime).toBe(expected);
    expect(schedProps().slotMinTime).toBe("00:00:00");
    expect(schedProps().slotMaxTime).toBe("32:00:00");
  });

  it("drag and resize ride one shared rewrite handler", () => {
    seed([record({ id: "t1", title: "Task one" })], []);
    renderSection(false);
    expect(schedProps().eventDrop).toBe(schedProps().eventResize);
  });

  it("an accepted rewrite lands the new span; a refused one reverts", async () => {
    seed([record({ id: "t1", title: "Task one" })], [block("t1", "2026-10-15T09:00:00.000Z", "2026-10-15T10:00:00.000Z")]);
    let refuse = false;
    stubBindings({
      UpdateLogEntry: (_taskId: string, _entryId: string, start: string) => {
        if (refuse) {
          return {
            refusal: {
              code: "overlap",
              message: "the interval overlaps another entry on this task",
              field: "start_at",
            },
          };
        }
        return { entry: block("t1", start, "2026-10-15T17:00:00.000Z") };
      },
    });
    renderSection(false);

    const drop = schedProps().eventDrop as (i: unknown) => Promise<void>;
    const revert = vi.fn();
    await act(async () => {
      await drop({ event: { id: "b-t1", start: new Date("2026-10-15T16:00:00Z"), end: new Date("2026-10-15T17:00:00Z") }, revert });
    });
    await waitFor(() => expect(slice()[0]?.start_at).toBe("2026-10-15T16:00:00.000Z"));
    expect(revert).not.toHaveBeenCalled();

    refuse = true;
    const show = vi.spyOn(notifications, "show");
    await act(async () => {
      await drop({ event: { id: "b-t1", start: new Date("2026-10-15T18:00:00Z"), end: new Date("2026-10-15T19:00:00Z") }, revert });
    });
    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("overlaps"), color: "red" }),
      ),
    );
    expect(revert).toHaveBeenCalledTimes(1);
    expect(slice()[0]?.start_at).toBe("2026-10-15T16:00:00.000Z"); // untouched
  });

  it("click selects a block; × deletes it through the store", async () => {
    const user = userEvent.setup();
    seed([record({ id: "t1", title: "Task one" })], [block("t1", "2026-10-15T09:00:00.000Z", "2026-10-15T10:00:00.000Z")]);
    const { TaskService } = stubBindings({ DeleteLogEntry: () => ({ deleted: true }) });
    renderSection(false);

    await user.click(screen.getByTestId("fc-event-b-t1"));
    await user.click(await screen.findByTestId("schedule-delete"));

    await waitFor(() => expect(slice()).toHaveLength(0));
    expect(TaskService.DeleteLogEntry).toHaveBeenCalled();
    expect(useAppStore.temporal.getState().pastStates).toHaveLength(1);
  });
});
