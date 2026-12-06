// PerformanceView rendering + interaction: the hero-led three-band layout —
// forecast stat, seven stat cards, state row, history grid — plus zoom, the
// in-picker presets, and charts that actually render under jsdom (the
// legend-aware rect stub + animation wait recipe).
import { MantineProvider } from "@mantine/core";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import dayjs from "dayjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PerformanceView } from "./PerformanceView";
import { lastDays, toPickerValue, type DateRange } from "@/lib/performance";
import { defaultRange } from "@/lib/performanceScope";
import type { PerformanceData } from "@/lib/usePerformanceData";
import type { Goal, TaskRecord } from "@/lib/types";

const GOALS: Goal[] = [
  { id: "g1", name: "Deep work", color: "teal" },
  { id: "g2", name: "Health", color: "green" },
];

// The Focus control's root candidates — a top-level task and its child.
const RECORDS: TaskRecord[] = [
  {
    id: "r1",
    title: "Reno",
    status_id: "todo",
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
  },
  {
    id: "r2",
    title: "Walls",
    parent_id: "r1",
    status_id: "todo",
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
    breadcrumbs: ["Reno"],
  },
];

function fixture(): PerformanceData {
  const monday = dayjs().startOf("day").subtract((dayjs().day() + 6) % 7, "day");
  const dayAt = (offset: number) => dayjs().startOf("day").add(offset, "day");
  const buckets = [0, 1, 2].map((i) => ({
    start: dayAt(i - 2),
    end: dayAt(i - 1),
    created: i,
    completed: i,
    remaining: 5 - i,
    scope: 6,
  }));
  const future = [{ start: dayAt(1), end: dayAt(2), created: 0, completed: 0, remaining: 0, scope: 0 }];
  return {
    granularity: "day",
    buckets,
    future,
    burnGranularity: "day",
    burnBuckets: buckets,
    burnFuture: future,
    dueGranularity: "day",
    duePlanned: [0, 1, 2].map((i) => ({ start: dayAt(i - 2), end: dayAt(i - 1), due: i, planned: 3 - i })),
    dueIn7: { count: 2, daysEquivalent: 3 },
    unscheduled: { undated: 5, unplanned: 4 },
    trend: { first: 0.4, second: 0.6 },
    plannedPastDue: 2,
    time: Array.from({ length: 7 }, (_, i) => ({
      start: monday.add(i, "day"),
      end: monday.add(i + 1, "day"),
      logged: i === 0 ? 2 : 0,
      planned: i === 2 ? 3 : 0,
    })),
    goalCounts: new Map([
      ["g1", 3],
      ["g2", 1],
    ]),
    stats: { openNow: 4, blocked: 1, overdue: 2, completed: 7, loggedHours: 2, plannedHours: 3, completeness: 60, stale: 2 },
    workload: [
      { statusId: "s-todo", name: "Todo", count: 3, points: 7 },
      { statusId: "s-doing", name: "Doing", count: 1, points: 3 },
    ],
    freshness: [1, 2, 1, 0],
    idle: [3, 1, 0, 0],
    forecast: { pace: 0.5, etaDays: 8, openPoints: 40 },
  };
}

function renderView(onRangeChange = vi.fn(), onGoalChange = vi.fn()) {
  const onRootChange = vi.fn();
  const onBurnScaleChange = vi.fn();
  const onDueScaleChange = vi.fn();
  render(
    <MantineProvider env="test">
      <PerformanceView
        data={fixture()}
        goals={GOALS}
        records={RECORDS}
        range={lastDays(30)}
        goalId={null}
        rootId={null}
        burnScale="day"
        onBurnScaleChange={onBurnScaleChange}
        dueScale="day"
        onDueScaleChange={onDueScaleChange}
        onRangeChange={onRangeChange}
        onGoalChange={onGoalChange}
        onRootChange={onRootChange}
      />
    </MantineProvider>,
  );
  return { onRangeChange, onGoalChange, onRootChange, onBurnScaleChange, onDueScaleChange };
}

// jsdom measures nothing: a blanket nonzero rect hands the legend the plot's
// full height and recharts subtracts it to a zero plot area — legend-ish
// elements get their real small height instead.
function stubChartRects() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const cls = typeof this.className === "string" ? this.className : "";
    const h = cls.includes("legend") ? 24 : 300;
    return { width: 800, height: h, top: 0, left: 0, right: 800, bottom: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PerformanceView", () => {
  it("shows every stat, state, and history surface with the stats-first order", () => {
    renderView();
    // Band order: stat cards lead, hero
    // follows — queried in document order, so this pins DOM order.
    const order = [...document.querySelectorAll('[data-testid^="stat-"]')].map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual([
      "stat-open-now",
      "stat-blocked",
      "stat-overdue",
      "stat-completed",
      "stat-logged",
      "stat-planned",
      "stat-completeness",
      "stat-stale",
      "stat-due7",
      "stat-undated",
      "stat-unplanned",
      "stat-pastdue",
      "stat-trend",
      "stat-eta",
    ]);
    // Hero
    expect(screen.getByTestId("stat-eta")).toHaveTextContent("~8 days");
    expect(screen.getByText(/40 points open at 0.5 points\/day/)).toBeInTheDocument();
    // Seven stat cards
    expect(screen.getByTestId("stat-open-now")).toHaveTextContent("4");
    expect(screen.getByTestId("stat-blocked")).toHaveTextContent("1");
    expect(screen.getByTestId("stat-overdue")).toHaveTextContent("2");
    expect(screen.getByTestId("stat-completed")).toHaveTextContent("7");
    expect(screen.getByTestId("stat-logged")).toHaveTextContent("2h");
    expect(screen.getByTestId("stat-planned")).toHaveTextContent("3h");
    expect(screen.getByTestId("stat-completeness")).toHaveTextContent("60%");
    expect(screen.getByTestId("stat-stale")).toHaveTextContent("2");
    // State row
    const workload = within(screen.getByTestId("workload-bar"));
    expect(workload.getByText("Todo — 3 · 7pt")).toBeInTheDocument();
    expect(workload.getByText("Doing — 1 · 3pt")).toBeInTheDocument();
    expect(screen.getByTestId("freshness-bars")).toBeInTheDocument();
    expect(screen.getByText("Due vs planned — points by period")).toBeInTheDocument();
    expect(screen.getByTestId("planning-band")).toBeInTheDocument();
    expect(screen.getByTestId("stat-due7")).toHaveTextContent("2");
    // The trend's read pins the direction convention: second half above
    // first → up (the fixture runs 0.4 → 0.6 pts/day).
    expect(screen.getByTestId("stat-trend")).toHaveTextContent("↑ 50%");
    expect(screen.getByText("0.4 → 0.6 pts/day")).toBeInTheDocument();
    // Toolbar: the range picker, and the one Focus control that holds
    // both selectors (its sections are pinned in FocusPopover.test).
    expect(screen.getByLabelText("Date range")).toBeInTheDocument();
    expect(screen.getByTestId("focus-open")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All goals" })).not.toBeInTheDocument();
    // Goal rows carry the fixture's counts.
    const rows = within(screen.getByTestId("goal-rows"));
    expect(rows.getByText("Deep work")).toBeInTheDocument();
    expect(rows.getByText("3")).toBeInTheDocument();
    // The spec's honesty label on overlapping per-goal sums.
    expect(rows.getByText(/Multi-tagged tasks count under each goal/)).toBeInTheDocument();
  });

  it("the freshness chart toggles between the since-created and since-touch readings", async () => {
    const user = userEvent.setup();
    renderView();
    // The default title counts from creation — the original freshness.
    expect(screen.getByText("Age of open work (days)")).toBeInTheDocument();

    await user.click(within(screen.getByTestId("freshness-axis")).getByText("Since touch"));

    // The title names what the buckets now count from, and the bars swap
    // to the touched-axis fixture (first bucket 3, not 1).
    expect(screen.getByText("Since last touch (days)")).toBeInTheDocument();
    expect(screen.getByTestId("freshness-bars")).toHaveTextContent("3");
  });

  it("the burndown's axis selector hands the picked granularity to the page", async () => {
    const user = userEvent.setup();
    const { onBurnScaleChange } = renderView();

    await user.click(within(screen.getByTestId("burndown-scale")).getByText("Months"));
    expect(onBurnScaleChange).toHaveBeenCalledWith("month");
  });

  it("the due/planned chart's axis selector hands the picked granularity to the page", async () => {
    const user = userEvent.setup();
    const { onDueScaleChange } = renderView();

    await user.click(within(screen.getByTestId("dueplanned-scale")).getByText("Months"));
    expect(onDueScaleChange).toHaveBeenCalledWith("month");
  });

  it("hands window, goal, and root changes to the page", async () => {
    const user = userEvent.setup();
    const { onRangeChange, onGoalChange, onRootChange } = renderView();

    // The presets live inside the picker, next to the calendar.
    await user.click(screen.getByLabelText("Date range"));
    await user.click(await screen.findByText("Last 90 days"));
    expect(onRangeChange).toHaveBeenCalledTimes(1);
    const picked = onRangeChange.mock.calls[0]![0] as DateRange;
    expect(picked.end.toDateString()).toBe(new Date().toDateString());
    expect(picked.start.toDateString()).toBe(dayjs().subtract(89, "day").toDate().toDateString());

    // Both selectors ride the one Focus control.
    await user.click(screen.getByTestId("focus-open"));
    await user.click(screen.getByTestId("focus-goal-g2"));
    expect(onGoalChange).toHaveBeenCalledWith("g2");

    await user.click(screen.getByTestId("focus-open"));
    await user.click(screen.getByTestId("root-target-r1"));
    expect(onRootChange).toHaveBeenCalledWith("r1");
  });

  it("lists periods first, then forward, then trailing presets", async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(screen.getByLabelText("Date range"));

    const labels = [...document.querySelectorAll("[data-preset]")].map((el) => el.textContent);
    expect(labels).toEqual([
      "This week",
      "This month",
      "This year",
      "Next week",
      "Next month",
      "Next 7 days",
      "Next 30 days",
      "Next 90 days",
      "Today → year end",
      "Last 7 days",
      "Last 30 days",
      "Last 90 days",
    ]);
  });

  it("carries no clear affordance while the window is the plain default", async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(screen.getByLabelText("Date range"));

    expect(screen.queryByLabelText("Clear date range")).not.toBeInTheDocument();
  });

  it("clears a custom window back through the plain default", async () => {
    const user = userEvent.setup();
    const onRangeChange = vi.fn();
    render(
      <MantineProvider env="test">
        <PerformanceView
          data={fixture()}
          goals={GOALS}
          records={RECORDS}
          range={lastDays(90)}
          goalId={null}
          rootId={null}
          burnScale="day"
          onBurnScaleChange={vi.fn()}
          dueScale="day"
          onDueScaleChange={vi.fn()}
          onRangeChange={onRangeChange}
          onGoalChange={vi.fn()}
          onRootChange={vi.fn()}
        />
      </MantineProvider>,
    );

    await user.click(screen.getByLabelText("Clear date range"));
    expect(onRangeChange).toHaveBeenCalledTimes(1);
    const cleared = onRangeChange.mock.calls[0]![0] as DateRange;
    const plain = defaultRange();
    expect(toPickerValue(cleared.start)).toBe(toPickerValue(plain.start));
    expect(toPickerValue(cleared.end)).toBe(toPickerValue(plain.end));
  });

  it("commits a custom range from the calendar — the first click arms, the second completes", async () => {
    // The picker opens on the window's start month, so pin the clock:
    // a 30-day window from 2026-10-15 opens on September 2026.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 15));
    try {
      const user = userEvent.setup();
      const { onRangeChange } = renderView();

      await user.click(screen.getByLabelText("Date range"));
      await user.click(await screen.findByRole("button", { name: "10 September 2026" }));
      // The first click only arms the pair — the committed window is untouched.
      expect(onRangeChange).not.toHaveBeenCalled();

      await user.click(await screen.findByRole("button", { name: "20 September 2026" }));
      expect(onRangeChange).toHaveBeenCalledTimes(1);
      const picked = onRangeChange.mock.calls[0]![0] as DateRange;
      expect(toPickerValue(picked.start)).toBe("2026-09-10");
      expect(toPickerValue(picked.end)).toBe("2026-09-20");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders assertable chart SVGs under jsdom", async () => {
    stubChartRects();
    renderView();
    await waitFor(() => expect(document.querySelectorAll("path.recharts-rectangle").length).toBeGreaterThan(0));
    await waitFor(() => expect(document.querySelectorAll("path.recharts-curve").length).toBeGreaterThan(0));
    // Four charts: volume, hero burn down, time, due vs planned.
    expect(document.querySelectorAll("svg.recharts-surface").length).toBe(4);
  });

  it("mounts the time chart with both series", async () => {
    // Tick TEXT is not assertable under jsdom — recharts' preserveEnd
    // filtering measures label widths, which jsdom fakes. The legend is the
    // reliable mount proof; the bucketed data itself is covered by the
    // timeBuckets unit tests. "planned" rides two legends now — the time
    // chart's and the due/planned chart's — so exactly two occurrences pin
    // both mounts.
    stubChartRects();
    renderView();
    expect(await screen.findByText("logged")).toBeInTheDocument();
    expect(screen.getAllByText("planned")).toHaveLength(2);
  });

  it("expands every chart from its title and back", async () => {
    // The uniform affordance: each chart's title is its expand trigger —
    // no one-off buttons, no dead titles.
    const user = userEvent.setup();
    renderView();

    for (const key of ["burndown", "dueplanned", "volume", "time", "goals", "workload", "freshness"] as const) {
      await user.click(screen.getByRole("button", { name: `expand-${key}` }));
      expect(screen.getByRole("button", { name: "Back to grid" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Back to grid" }));
      expect(screen.queryByRole("button", { name: "Back to grid" })).not.toBeInTheDocument();
    }

    // The panel carries the clicked chart's title.
    await user.click(screen.getByRole("button", { name: "expand-volume" }));
    expect(screen.getByText("Volume — created vs completed")).toBeInTheDocument();
  });

  it("labels weekly buckets with a hint", () => {
    const data = { ...fixture(), granularity: "week" as const, future: [] };
    render(
      <MantineProvider env="test">
        <PerformanceView
          data={data}
          goals={GOALS}
          records={RECORDS}
          range={lastDays(90)}
          goalId={null}
          rootId={null}
          burnScale="day"
          onBurnScaleChange={vi.fn()}
          dueScale="day"
          onDueScaleChange={vi.fn()}
          onRangeChange={vi.fn()}
          onGoalChange={vi.fn()}
          onRootChange={vi.fn()}
        />
      </MantineProvider>,
    );
    expect(screen.getByText(/Weekly buckets/)).toBeInTheDocument();
  });

  it("reads no ETA honestly at zero pace", () => {
    const data = { ...fixture(), forecast: { pace: 0, etaDays: null, openPoints: 40 } };
    render(
      <MantineProvider env="test">
        <PerformanceView
          data={data}
          goals={GOALS}
          records={RECORDS}
          range={lastDays(30)}
          goalId={null}
          rootId={null}
          burnScale="day"
          onBurnScaleChange={vi.fn()}
          dueScale="day"
          onDueScaleChange={vi.fn()}
          onRangeChange={vi.fn()}
          onGoalChange={vi.fn()}
          onRootChange={vi.fn()}
        />
      </MantineProvider>,
    );
    expect(screen.getByTestId("stat-eta")).toHaveTextContent("no ETA");
    expect(screen.getByText(/no completions in this window/)).toBeInTheDocument();
  });
});
