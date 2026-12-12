// Contract tests for the Performance aggregation — frozen clock, instants
// built through local dayjs so assertions hold in any TZ.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import dayjs from "dayjs";
import {
  bucketLabel,
  burnDownData,
  dayRange,
  dueIn7,
  duePlannedBuckets,
  forecast,
  freshnessBuckets,
  fromPickerValue,
  futureBuckets,
  goalCounts,
  granularityFor,
  lastDays,
  nextDays,
  nextMonth,
  nextWeek,
  performanceStats,
  paceReference,
  paceTrend,
  plannedPastDue,
  projectionSeries,
  scopedEntries,
  taskBuckets,
  thisMonth,
  thisWeek,
  thisYear,
  timeBuckets,
  toPickerValue,
  toYearEnd,
  unscheduledLoad,
  workloadSegments,
} from "@/lib/performance";
import { resetLocale, useLocaleStore } from "@/lib/locale";
import type { Goal, Size, Status, TaskRecord, WorkLogEntry } from "@/lib/types";

// Wednesday 2026-11-11, 15:00 local — mid-week, mid-afternoon, so the
// now-split has both past and future to chew on.
const NOW = new Date(2026, 10, 11, 15, 0, 0);

const iso = (dayOffset: number, hour: number, minute = 0): string =>
  dayjs(NOW).startOf("day").add(dayOffset, "day").hour(hour).minute(minute).toISOString();

// The window a preselected range selects, under the frozen clock.
const win = (days: number) => dayRange(lastDays(days, NOW).start, lastDays(days, NOW).end);

const G1: Goal = { id: "g1", name: "Deep work", color: "teal" };
const G2: Goal = { id: "g2", name: "Health", color: "green" };

function task(over: Partial<TaskRecord>): TaskRecord {
  return {
    id: over.id ?? "t",
    title: "task",
    status_id: "s",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    position: "0.0",
    created_at: iso(0, 9),
    updated_at: iso(0, 9),
    ready_to_complete: false,
    is_display_done: false,
    held: false,
    blocked: false,
    blockers: false,
    in_inbox: false,
    breadcrumbs: [],
    ...over,
  };
}

let entrySeq = 0;
function entry(start: string, end: string, taskId = "t"): WorkLogEntry {
  entrySeq += 1;
  return { id: `e${entrySeq}`, task_id: taskId, start_at: start, end_at: end, created_at: start, updated_at: start };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("window and granularity", () => {
  it("is daily through 6 weeks, weekly beyond", () => {
    expect(granularityFor(7)).toBe("day");
    expect(granularityFor(42)).toBe("day");
    expect(granularityFor(43)).toBe("week");
    expect(granularityFor(90)).toBe("week");
  });

  it("preselected ranges bound the window as local calendar days ending today", () => {
    const { start, end } = lastDays(7, NOW);
    const { from, to } = dayRange(start, end);
    expect(from.isSame(dayjs(NOW).startOf("day").subtract(6, "day"))).toBe(true);
    expect(to.isSame(dayjs(NOW).startOf("day").add(1, "day"))).toBe(true);
    expect(to.diff(from, "day")).toBe(7);
  });

  it("calendar-period ranges span the whole period — first day to last", () => {
    // NOW is Wednesday 2026-11-11: mid-week, mid-month, mid-year — every period has a body on
    // BOTH sides of today, so the period presets pad the future (the projection tail and the planned series need it).
    // Week bounds follow the pref's first day — pinned on an en-GB (Monday) pref here;
    // the Sunday-start case is its own test below.
    try {
      useLocaleStore.setState({ locale: "en-GB" });
      expect(toPickerValue(thisWeek(NOW).start)).toBe("2026-11-09"); // Monday
      expect(toPickerValue(thisWeek(NOW).end)).toBe("2026-11-15"); // Sunday
    } finally {
      resetLocale();
    }
    expect(toPickerValue(thisMonth(NOW).start)).toBe("2026-11-01");
    expect(toPickerValue(thisMonth(NOW).end)).toBe("2026-11-30");
    expect(toPickerValue(thisYear(NOW).start)).toBe("2026-01-01");
    expect(toPickerValue(thisYear(NOW).end)).toBe("2026-12-31");
  });

  it("forward presets: next N days from today (today in), next week/month periods, today to year end", () => {
    const n7 = nextDays(7, NOW);
    expect(toPickerValue(n7.start)).toBe("2026-11-11"); // today
    expect(toPickerValue(n7.end)).toBe("2026-11-17"); // today + 6 — the span "Due next 7 days" counts
    expect(toPickerValue(nextDays(30, NOW).end)).toBe("2026-12-10");

    // NOW is Wednesday 2026-11-11: this week Nov 9–15 → next week Nov 16–22.
    try {
      useLocaleStore.setState({ locale: "en-GB" });
      expect(toPickerValue(nextWeek(NOW).start)).toBe("2026-11-16");
      expect(toPickerValue(nextWeek(NOW).end)).toBe("2026-11-22");
    } finally {
      resetLocale();
    }

    // The whole of December — the mirror of thisMonth.
    expect(toPickerValue(nextMonth(NOW).start)).toBe("2026-12-01");
    expect(toPickerValue(nextMonth(NOW).end)).toBe("2026-12-31");

    const ye = toYearEnd(NOW);
    expect(toPickerValue(ye.start)).toBe("2026-11-11");
    expect(toPickerValue(ye.end)).toBe("2026-12-31");
  });

  it("week bounds follow the locale pref's first day", () => {
    try {
      useLocaleStore.setState({ locale: "en-US" });
      expect(toPickerValue(thisWeek(NOW).start)).toBe("2026-11-08"); // Sunday
      expect(toPickerValue(thisWeek(NOW).end)).toBe("2026-11-14"); // Saturday
      expect(toPickerValue(nextWeek(NOW).start)).toBe("2026-11-15");
      expect(toPickerValue(nextWeek(NOW).end)).toBe("2026-11-21");
    } finally {
      resetLocale();
    }
  });

  it("a custom range is inclusive of its end day, and a reversed pick normalizes", () => {
    const single = dayRange(new Date(2026, 10, 5), new Date(2026, 10, 5));
    expect(single.from.isSame(dayjs(new Date(2026, 10, 5)).startOf("day"))).toBe(true);
    expect(single.to.diff(single.from, "day")).toBe(1);

    const reversed = dayRange(new Date(2026, 10, 10), new Date(2026, 10, 3));
    expect(reversed.from.isSame(dayjs(new Date(2026, 10, 3)).startOf("day"))).toBe(true);
    expect(reversed.to.isSame(dayjs(new Date(2026, 10, 11)).startOf("day"))).toBe(true);
  });

  it("round-trips picker values as local calendar days", () => {
    const day = new Date(2026, 0, 5); // local midnight
    expect(toPickerValue(day)).toBe("2026-01-05");
    expect(fromPickerValue("2026-01-05").getTime()).toBe(day.getTime());
  });
});

describe("bucketLabel", () => {
  it("follows the bucket: short date at day, ISO week number at week, short month at month", () => {
    expect(bucketLabel(dayjs(NOW), "day")).toBe("Nov 11");
    expect(bucketLabel(dayjs(NOW), "week")).toBe("W46");
    expect(bucketLabel(dayjs(NOW), "month")).toBe("Nov");
  });

  it("burnDownData labels its buckets by the chosen granularity", () => {
    const { from, to } = win(90); // opens 14 Aug, ends 12 Nov
    const monthly = burnDownData(taskBuckets([], from, to, null, "month"), [], 0, null, NOW, "month");
    expect(monthly[0]!.date).toBe("Aug"); // the first bucket is partial from the window's start
    expect(monthly.at(-1)!.date).toBe("Nov");
    const weekly = burnDownData(taskBuckets([], from, to, null, "week"), [], 0, null, NOW, "week");
    expect(weekly[0]!.date).toBe("W33");
  });
});

describe("taskBuckets", () => {
  const { from, to } = win(7);

  it("counts created and completed per bucket; a completion counts in its own bucket regardless of creation date", () => {
    const tasks = [
      task({ id: "a", created_at: iso(-5, 10), completed_at: iso(-1, 12) }),
      task({ id: "b", created_at: iso(0, 8) }),
    ];
    const buckets = taskBuckets(tasks, from, to, null);
    expect(buckets).toHaveLength(7);
    expect(buckets[1]!.created).toBe(1); // offset -5
    expect(buckets[1]!.completed).toBe(0);
    expect(buckets[5]!.completed).toBe(1); // completed at -1
    expect(buckets[6]!.created).toBe(1); // today
  });

  it("counts pre-window history into scope and remaining, but never into created", () => {
    const tasks = [task({ id: "old", created_at: iso(-40, 9) })];
    const [first, ...rest] = taskBuckets(tasks, from, to, null);
    expect(rest.some((b) => b.created > 0)).toBe(false);
    expect(first!.created).toBe(0);
    expect(first!.scope).toBe(1);
    expect(first!.remaining).toBe(1);
  });

  it("excludes archived tasks from every series", () => {
    const tasks = [
      task({ id: "ghost", created_at: iso(-1, 9), completed_at: iso(0, 9), archived: true }),
      task({ id: "live", created_at: iso(-1, 9) }),
    ];
    const buckets = taskBuckets(tasks, from, to, null);
    expect(buckets.reduce((n, b) => n + b.created, 0)).toBe(1);
    expect(buckets.reduce((n, b) => n + b.completed, 0)).toBe(0);
    expect(buckets.at(-1)!.remaining).toBe(1);
    expect(buckets.at(-1)!.scope).toBe(1);
  });

  it("splits done facts: remaining reads completed_at, open-now reads is_display_done", () => {
    const tasks = [
      // Display-done subtree parent with no timestamp of its own.
      task({ id: "rolled", created_at: iso(-3, 9), is_display_done: true }),
      // Timestamped completion the roll-up hasn't caught up with.
      task({ id: "stamped", created_at: iso(-3, 9), completed_at: iso(0, 10), is_display_done: false }),
    ];
    const buckets = taskBuckets(tasks, from, to, null);
    // Burn down counts by completed_at: rolled still open, stamped done.
    expect(buckets.at(-1)!.remaining).toBe(1);
    expect(buckets.at(-1)!.scope).toBe(2);

    const stats = performanceStats(tasks, from, to, NOW, null, timeBuckets([], from, to, NOW));
    // Open-now counts by is_display_done: the mirror image.
    expect(stats.openNow).toBe(1);
    expect(stats.completed).toBe(1);
  });

  it("an explicit monthly granularity steps by calendar month, whatever the window's auto rule says", () => {
    const { from, to } = win(90); // auto = weekly (90 > 42 days)
    expect(taskBuckets([], from, to, null)).toHaveLength(13);

    const tasks = [task({ id: "m", created_at: iso(-80, 9) })]; // 2026-08-23, the first month bucket
    const monthly = taskBuckets(tasks, from, to, null, "month");
    expect(monthly).toHaveLength(4); // 14 Aug → Sep → Oct → 12 Nov
    expect(monthly[0]!.created).toBe(1);
    expect(monthly.at(-1)!.start.format("YYYY-MM-DD")).toBe("2026-11-01");
    expect(monthly.at(-1)!.end.isSame(to)).toBe(true);
  });

  it("weekly windows bucket in 7-day chunks", () => {
    const bounds = win(90);
    const buckets = taskBuckets([task({ created_at: iso(-89, 9) })], bounds.from, bounds.to, null);
    expect(buckets).toHaveLength(13); // 90 = 12×7 + 6
    expect(buckets[0]!.created).toBe(1);
    expect(buckets[0]!.end.diff(buckets[0]!.start, "day")).toBe(7);
    expect(buckets.at(-1)!.end.isSame(bounds.to)).toBe(true);
    expect(buckets.at(-1)!.end.diff(buckets.at(-1)!.start, "day")).toBe(6);
  });

  it("scopes every series to the selected goal", () => {
    const tasks = [
      task({ id: "a", created_at: iso(-1, 9), goals: [G1] }),
      task({ id: "b", created_at: iso(-1, 9), goals: [G2] }),
      task({ id: "c", created_at: iso(-1, 9) }),
    ];
    const buckets = taskBuckets(tasks, from, to, G1.id);
    expect(buckets.reduce((n, b) => n + b.created, 0)).toBe(1);
    expect(buckets.at(-1)!.remaining).toBe(1);
  });
});

describe("timeBuckets", () => {
  // A two-sided window — 14 days either side of now — so the now-split
  // has both past and future buckets to chew on.
  const { from, to } = dayRange(dayjs(NOW).subtract(14, "day").toDate(), dayjs(NOW).add(14, "day").toDate());

  it("splits intervals across local midnights and past/future at now", () => {
    const entries = [
      entry(iso(-2, 10), iso(-2, 12)), // Monday, fully logged
      entry(iso(-1, 23), iso(0, 1, 30)), // Tue night → Wed morning
      entry(iso(0, 14), iso(1, 10)), // contains now (Wed 15:00) → Thursday
      entry(iso(-20, 10), iso(-20, 12)), // outside the window
    ];
    const time = timeBuckets(entries, from, to, NOW);
    expect(time).toHaveLength(29);
    const at = (offset: number) => time.find((b) => b.start.isSame(dayjs(NOW).startOf("day").add(offset, "day"), "day"))!;
    expect(at(-2)).toMatchObject({ logged: 2, planned: 0 });
    expect(at(-1)).toMatchObject({ logged: 1, planned: 0 });
    // Wed gets 1.5 h from the night interval + 1 h elapsed today, 9 h still ahead.
    expect(at(0)).toMatchObject({ logged: 2.5, planned: 9 });
    expect(at(1)).toMatchObject({ logged: 0, planned: 10 });
    // The out-of-window entry never lands in any bucket.
    expect(time.reduce((h, b) => h + b.logged, 0)).toBe(5.5);
  });

  it("buckets at the window's granularity — daily through six weeks, weekly beyond", () => {
    const daily = timeBuckets([], win(7).from, win(7).to, NOW);
    expect(daily).toHaveLength(7);
    expect(daily[0]!.start.isSame(win(7).from)).toBe(true);

    const weekly = timeBuckets([], win(90).from, win(90).to, NOW);
    expect(weekly).toHaveLength(13); // 90 = 12×7 + 6
    expect(weekly[0]!.start.isSame(win(90).from)).toBe(true);
    expect(weekly.at(-1)!.end.isSame(win(90).to)).toBe(true);
  });
});

describe("scopedEntries", () => {
  it("keeps entries of live goal-tagged tasks only", () => {
    const tasks = [
      task({ id: "t1", goals: [G1] }),
      task({ id: "t2", goals: [G2] }),
      task({ id: "t3", archived: true, goals: [G1] }),
    ];
    const entries = [entry(iso(0, 9), iso(0, 10), "t1"), entry(iso(0, 9), iso(0, 10), "t2"), entry(iso(0, 9), iso(0, 10), "t3")];
    expect(scopedEntries(entries, tasks, null)).toHaveLength(3);
    expect(scopedEntries(entries, tasks, G1.id).map((e) => e.task_id)).toEqual(["t1"]);
  });
});

describe("duePlannedBuckets", () => {
  const SIZES: Size[] = [{ id: "sz", name: "M", points: 5 }];

  it("due: own points per open task by due date — overdue inside the window counts, done/archived/before-window never", () => {
    const { from, to } = win(7); // Nov 5 → Nov 12 under the frozen clock
    const tasks = [
      task({ id: "late", due_date: "2026-11-06" }), // overdue, inside the window
      task({ id: "today", due_date: "2026-11-11", size_id: "sz" }), // due today, 5pt
      task({ id: "plain" }), // no due date
      task({ id: "done", due_date: "2026-11-10", is_display_done: true }),
      task({ id: "ghost", due_date: "2026-11-10", archived: true }),
      task({ id: "before", due_date: "2026-11-04" }), // before the window opens
    ];
    const buckets = duePlannedBuckets(tasks, [], SIZES, from, to, null, NOW);
    expect(buckets).toHaveLength(7);
    expect(buckets.map((b) => b.due)).toEqual([0, 1, 0, 0, 0, 0, 5]);
  });

  it("planned: future interval time only, split at now, one count per task per bucket across the days it touches", () => {
    const { from, to } = dayRange(dayjs(NOW).subtract(14, "day").toDate(), dayjs(NOW).add(14, "day").toDate());
    const entries = [
      entry(iso(-2, 10), iso(-2, 12), "p1"), // fully logged — never planned
      entry(iso(0, 14), iso(0, 16), "p1"), // spans now — its future half lands today
      entry(iso(0, 16), iso(0, 18), "p1"), // today again — same task, still one
      entry(iso(1, 9), iso(1, 11), "p1"), // tomorrow — counts there too
      entry(iso(1, 9), iso(1, 11), "done"), // future entry on a done task
    ];
    const tasks = [
      task({ id: "p1", size_id: "sz" }), // 5pt
      task({ id: "done", is_display_done: true, completed_at: iso(-1, 12) }),
    ];
    const buckets = duePlannedBuckets(tasks, entries, SIZES, from, to, null, NOW);
    expect(buckets[12]!.planned).toBe(0); // two days ago: logged, not planned
    expect(buckets[14]!.planned).toBe(5); // today — once, despite two entries
    expect(buckets[15]!.planned).toBe(5); // tomorrow — a second day, counted again
    expect(buckets.reduce((sum, b) => sum + b.planned, 0)).toBe(10); // the done task's entry never counts
  });

  it("own points on both sides: sized = points, unestimated = 1, goal scope applies", () => {
    const { from, to } = win(7);
    const tasks = [
      task({ id: "a", due_date: "2026-11-11", size_id: "sz", goals: [G1] }), // 5
      task({ id: "b", due_date: "2026-11-11" }), // unestimated → 1
      task({ id: "c", due_date: "2026-11-11", goals: [G2] }), // 1
    ];
    const entries = [entry(iso(0, 16), iso(0, 18), "a"), entry(iso(0, 16), iso(0, 18), "b")];
    const all = duePlannedBuckets(tasks, entries, SIZES, from, to, null, NOW);
    expect(all[6]!).toMatchObject({ due: 7, planned: 6 });
    const scoped = duePlannedBuckets(tasks, entries, SIZES, from, to, G1.id, NOW);
    expect(scoped[6]!).toMatchObject({ due: 5, planned: 5 });
  });

  it("granularity: the window's auto rule by default; a pinned scale buckets by week or calendar month", () => {
    const { from, to } = win(90); // auto = weekly (90 > 42 days)
    const tasks = [task({ id: "w", due_date: "2026-11-11" })];
    expect(duePlannedBuckets(tasks, [], SIZES, from, to, null, NOW)).toHaveLength(13);
    expect(duePlannedBuckets(tasks, [], SIZES, from, to, null, NOW, "week")).toHaveLength(13);
    const monthly = duePlannedBuckets(tasks, [], SIZES, from, to, null, NOW, "month");
    expect(monthly).toHaveLength(4);
    expect(monthly.at(-1)!.due).toBe(1);
    expect(duePlannedBuckets(tasks, [], SIZES, from, to, null, NOW, "day")).toHaveLength(90);
  });
});

describe("planning metrics", () => {
  const SIZES: Size[] = [{ id: "sz", name: "M", points: 5 }];
  const { from, to } = win(7); // Nov 5 → Nov 12 under the frozen clock

  it("paceReference: window pace × the bucket's own span, nulls at zero pace", () => {
    const daily = duePlannedBuckets([], [], SIZES, from, to, null, NOW);
    expect(paceReference(daily, 2)).toEqual([2, 2, 2, 2, 2, 2, 2]); // day buckets ×1

    const bounds = win(90);
    const weekly = duePlannedBuckets([], [], SIZES, bounds.from, bounds.to, null, NOW, "week");
    expect(paceReference(weekly, 2)[0]).toBe(14); // 7-day bucket

    const monthly = duePlannedBuckets([], [], SIZES, bounds.from, bounds.to, null, NOW, "month");
    expect(paceReference(monthly, 2)[0]).toBe(36); // first bucket: 14 Aug → 1 Sep = 18 days

    expect(paceReference(daily, 0)).toEqual([null, null, null, null, null, null, null]);
  });

  it("paceReference: a bucket spanning a DST transition counts calendar days, not raw hours", () => {
    // US spring-forward 2026-03-08: the week Mar 2–9 is 167 real hours — a raw ms÷864e5 diff
    // floors to 6 and halves the line for that bucket (calendar diff says 7); trivially true in UTC, failing in any DST timezone the moment the math regresses.
    const week = { start: dayjs(new Date(2026, 2, 2)), end: dayjs(new Date(2026, 2, 9)), due: 0, planned: 0 };
    expect(paceReference([week], 2)).toEqual([14]);
    const march = { start: dayjs(new Date(2026, 2, 1)), end: dayjs(new Date(2026, 3, 1)), due: 0, planned: 0 };
    expect(paceReference([march], 1)).toEqual([31]);
  });

  it("dueIn7: forward-only from today — points and days-equivalent, goal-scoped, zero pace honest", () => {
    const tasks = [
      task({ id: "today", due_date: "2026-11-11" }), // 1pt, in [today, +7)
      task({ id: "soon", due_date: "2026-11-17", size_id: "sz", goals: [G1] }), // day+6 — last included day, 5pt
      task({ id: "late", due_date: "2026-11-10" }), // overdue — the other stat's fact
      task({ id: "far", due_date: "2026-11-18" }), // day+7 — outside
      task({ id: "none" }), // no due date
    ];
    expect(dueIn7(tasks, SIZES, null, NOW, 2)).toEqual({ count: 2, daysEquivalent: 3 });
    expect(dueIn7(tasks, SIZES, G1.id, NOW, 2)).toEqual({ count: 1, daysEquivalent: 2.5 });
    expect(dueIn7(tasks, SIZES, null, NOW, 0)).toEqual({ count: 2, daysEquivalent: null });
  });

  it("unscheduledLoad: the two overlapping numbers as task counts — no due date, no future block", () => {
    const tasks = [
      task({ id: "neither" }), // counts in both
      task({ id: "dated-only", due_date: "2026-11-20" }),
      task({ id: "blocked-only", size_id: "sz" }), // future block below — planned
      task({ id: "spanner" }), // block spans now — has future time
      task({ id: "stamped", due_date: "2026-11-20" }), // only past blocks → unplanned
      task({ id: "gone", archived: true }), // excluded
    ];
    const entries = [
      entry(iso(1, 9), iso(1, 10), "blocked-only"), // future
      entry(iso(0, 10), iso(0, 16), "spanner"), // spans now (15:00) → future half
      entry(iso(-2, 9), iso(-2, 10), "stamped"), // past only
    ];
    expect(unscheduledLoad(tasks, entries, null, NOW)).toEqual({ undated: 3, unplanned: 3 }); // neither, blocked-only, spanner / neither, dated-only, stamped
  });

  it("paceTrend: days-split halves, cleared ÷ days per side, zero-day side null", () => {
    const tasks = [
      task({ id: "a", completed_at: iso(-6, 12), size_id: "sz" }), // Nov 5 → first half
      task({ id: "b", completed_at: iso(-5, 12) }), // Nov 6 → first
      task({ id: "c", completed_at: iso(-1, 12), size_id: "sz" }), // Nov 10 → second
      task({ id: "old", completed_at: iso(-40, 12) }), // outside the window
      task({ id: "ghost", completed_at: iso(-5, 12), archived: true }),
    ];
    // 7 days → first 3 (Nov 5–7), second 4 (Nov 8–11).
    expect(paceTrend(tasks, SIZES, null, from, to)).toEqual({ first: 2, second: 1.25 });
    const oneDay = dayRange(dayjs(NOW).startOf("day").toDate(), dayjs(NOW).startOf("day").toDate());
    expect(paceTrend([], SIZES, null, oneDay.from, oneDay.to)).toEqual({ first: null, second: 0 });
  });

  it("plannedPastDue: earliest future block's day after the due date — on-time and blockless-overdue never count", () => {
    const tasks = [
      task({ id: "late-plan", due_date: "2026-11-10" }), // block tomorrow → after due
      task({ id: "on-time", due_date: "2026-11-11" }), // block later today → same day, on time
      task({ id: "spanning", due_date: "2026-11-10" }), // spans now → remainder lands today, after due
      task({ id: "blockless", due_date: "2026-11-01" }), // overdue, no future block → other stat
      task({ id: "no-due" }), // future block, no due date
      task({ id: "done", due_date: "2026-11-10", is_display_done: true }), // not open
    ];
    const entries = [
      entry(iso(1, 9), iso(1, 10), "late-plan"),
      entry(iso(0, 16), iso(0, 18), "on-time"),
      entry(iso(0, 10), iso(0, 16), "spanning"), // contains now
      entry(iso(1, 9), iso(1, 10), "no-due"),
      entry(iso(1, 9), iso(1, 10), "done"),
    ];
    expect(plannedPastDue(tasks, entries, null, NOW)).toBe(2); // late-plan + spanning
  });
});

describe("goalCounts", () => {
  const { from, to } = win(30);

  it("counts a multi-tagged task under each goal; sums may exceed the total", () => {
    const tasks = [
      task({ id: "a", completed_at: iso(-1, 12), goals: [G1, G2] }),
      task({ id: "b", completed_at: iso(0, 12), goals: [G1] }),
      task({ id: "c", completed_at: iso(-40, 12), goals: [G1] }), // outside window
      task({ id: "d", completed_at: iso(-1, 12), archived: true, goals: [G1] }), // archived
    ];
    const counts = goalCounts(tasks, from, to, null);
    expect(counts.get(G1.id)).toBe(2);
    expect(counts.get(G2.id)).toBe(1);
    expect([...counts.values()].reduce((a, b) => a + b, 0)).toBeGreaterThan(
      tasks.filter((t) => !t.archived && t.completed_at && !dayjs(t.completed_at).isBefore(from) && dayjs(t.completed_at).isBefore(to)).length,
    );

    // The goal filter scopes the chart: only the selected goal's own
    // completions count, and it is the only key present.
    const scoped = goalCounts(tasks, from, to, G1.id);
    expect(scoped.get(G1.id)).toBe(2); // a + b (c outside, d archived)
    expect(scoped.has(G2.id)).toBe(false);
  });
});

describe("performanceStats", () => {
  const { from, to } = win(7);

  it("stale: open work untouched beyond 30 whole days — the chart's 31+ bars, focus-scoped like every sibling", () => {
    const tasks = [
      task({ id: "edge", updated_at: iso(-30, 9) }), // exactly 30 whole days — not stale
      task({ id: "stale", updated_at: iso(-31, 9) }),
      task({ id: "ancient", updated_at: iso(-120, 9) }),
      task({ id: "done", updated_at: iso(-90, 9), completed_at: iso(-90, 9), is_display_done: true }), // excluded
      task({ id: "ghost", updated_at: iso(-90, 9), archived: true }), // excluded
      task({ id: "mine", updated_at: iso(-90, 9), goals: [G1] }), // the only stale one under focus
    ];
    expect(performanceStats(tasks, from, to, NOW, null, timeBuckets([], from, to, NOW)).stale).toBe(3);
    expect(performanceStats(tasks, from, to, NOW, G1.id, timeBuckets([], from, to, NOW)).stale).toBe(1);
  });

  it("completeness: mean detail fill across live tasks — done counts, archived never, goal scope applies", () => {
    const tasks = [
      task({ id: "full", priority: 1, due_date: "2026-11-20", size_id: "sz", goals: [G1], description: "notes" }), // 5/5
      task({ id: "bare" }), // 0/5
      task({ id: "ghost", archived: true, description: "notes" }), // excluded
      task({ id: "done", is_display_done: true, completed_at: iso(-1, 12) }), // counts (done), 0/5
      task({ id: "blank", description: "   " }), // whitespace is not a description — 0/5
    ];
    // 5 of 20 fields filled → 25%.
    expect(performanceStats(tasks, from, to, NOW, null, timeBuckets([], from, to, NOW)).completeness).toBe(25);
    // The focus scopes it like every other stat: only G1's task remains.
    expect(performanceStats(tasks, from, to, NOW, G1.id, timeBuckets([], from, to, NOW)).completeness).toBe(100);
    // No tasks — a number, never NaN.
    expect(performanceStats([], from, to, NOW, null, timeBuckets([], from, to, NOW)).completeness).toBe(0);
  });

  it("counts open-now by is_display_done and completed by window", () => {
    const tasks = [
      task({ id: "open", created_at: iso(-2, 9) }),
      task({ id: "done", created_at: iso(-2, 9), completed_at: iso(0, 12), is_display_done: true }),
      task({ id: "old", created_at: iso(-30, 9), completed_at: iso(-10, 12), is_display_done: true }),
    ];
    const stats = performanceStats(tasks, from, to, NOW, null, timeBuckets([], from, to, NOW));
    expect(stats.openNow).toBe(1);
    expect(stats.completed).toBe(1);
  });

  it("hour totals follow the window and respect the goal filter", () => {
    const tasks = [
      task({ id: "t1", created_at: iso(-2, 9), goals: [G1] }),
      task({ id: "t2", created_at: iso(-2, 9), goals: [G2] }),
    ];
    const entries = [entry(iso(-2, 10), iso(-2, 12), "t1"), entry(iso(-1, 10), iso(-1, 11), "t2")];
    expect(performanceStats(tasks, from, to, NOW, null, timeBuckets(scopedEntries(entries, tasks, null), from, to, NOW))).toMatchObject({
      loggedHours: 3,
      plannedHours: 0,
    });
    expect(performanceStats(tasks, from, to, NOW, G1.id, timeBuckets(scopedEntries(entries, tasks, G1.id), from, to, NOW))).toMatchObject({
      loggedHours: 2,
      plannedHours: 0,
    });
    expect(performanceStats(tasks, from, to, NOW, G1.id, timeBuckets(scopedEntries(entries, tasks, G1.id), from, to, NOW)).openNow).toBe(1);
  });
});

describe("state, freshness, and forecast contracts", () => {
  const STATUSES: Status[] = [
    { id: "s-todo", name: "Todo", type: "open", rank: 1, blocking: false },
    { id: "s-doing", name: "Doing", type: "open", rank: 2, blocking: false },
  ];
  const SIZES: Size[] = [{ id: "sz", name: "M", points: 5 }];

  it("workload: own points (unestimated = 1), status-rank order, open only", () => {
    const tasks = [
      task({ id: "a", status_id: "s-todo", status_name: "Todo", size_id: "sz" }),
      task({ id: "b", status_id: "s-todo", status_name: "Todo" }), // unestimated → 1
      task({ id: "c", status_id: "s-doing", status_name: "Doing", size_id: "sz" }),
      task({ id: "d", status_id: "s-todo", status_name: "Todo", is_display_done: true }), // excluded
      task({ id: "e", status_id: "s-todo", status_name: "Todo", archived: true }), // excluded
      task({ id: "f", status_id: "s-todo", status_name: "Todo", size_id: "sz", goals: [G1] }), // goal-scoped below
    ];
    expect(workloadSegments(tasks, SIZES, STATUSES, null)).toEqual([
      { statusId: "s-todo", name: "Todo", count: 3, points: 11 },
      { statusId: "s-doing", name: "Doing", count: 1, points: 5 },
    ]);
    expect(workloadSegments(tasks, SIZES, STATUSES, G1.id)).toEqual([
      { statusId: "s-todo", name: "Todo", count: 1, points: 5 },
    ]);
  });

  it("freshness: half-open age buckets, open only", () => {
    const tasks = [
      task({ id: "n0", created_at: iso(0, 9) }), // age 0 → 0–7
      task({ id: "n7", created_at: iso(-7, 9) }), // age 7 → 0–7
      task({ id: "n8", created_at: iso(-8, 9) }), // age 8 → 8–30
      task({ id: "n30", created_at: iso(-30, 9) }),
      task({ id: "n31", created_at: iso(-31, 9) }), // → 31–90
      task({ id: "n90", created_at: iso(-90, 9) }),
      task({ id: "n91", created_at: iso(-91, 9) }), // → 90+
      task({ id: "done", created_at: iso(-5, 9), is_display_done: true }), // excluded
    ];
    expect(freshnessBuckets(tasks, null, NOW)).toEqual([2, 2, 2, 1]);
  });

  it("the touched axis buckets from updated_at — when anyone last did anything", () => {
    const tasks = [
      task({ id: "parked", created_at: iso(-200, 9), updated_at: iso(-1, 9) }), // touched yesterday → 0–7
      task({ id: "freshly-made", created_at: iso(-1, 9), updated_at: iso(-9, 9) }), // made recently, untouched → 8–30
      task({ id: "buried", created_at: iso(-1, 9), updated_at: iso(-91, 9) }), // → 90+
      task({ id: "done", updated_at: iso(-40, 9), is_display_done: true }), // excluded
    ];
    expect(freshnessBuckets(tasks, null, NOW, "touched")).toEqual([1, 1, 0, 1]);
    // The default stays the created axis — the chart's original reading
    // (parked arrived 200 days ago, the other two are a day old).
    expect(freshnessBuckets(tasks, null, NOW)).toEqual([2, 0, 0, 1]);
  });

  it("forecast: size-aware window pace in points, ETA from open points, null when nothing cleared", () => {
    const open = [
      task({ id: "o1", size_id: "sz" }), // 5pt
      task({ id: "o2" }), // unestimated → 1pt
      task({ id: "o3" }), // 1pt
    ]; // open load: 7 points
    const tasks = [
      ...open,
      task({ id: "big", size_id: "sz", completed_at: iso(-1, 12), is_display_done: true }), // 5pt, in window
      task({ id: "small", completed_at: iso(-10, 12), is_display_done: true }), // 1pt, in window
      task({ id: "old", size_id: "sz", completed_at: iso(-30, 12), is_display_done: true }), // outside window
    ]; // 6 points cleared in the window
    const f = forecast(tasks, SIZES, null, win(28).from, win(28).to);
    expect(f.pace).toBeCloseTo(6 / 28);
    expect(f.openPoints).toBe(7);
    expect(f.etaDays).toBe(33); // 7 points ÷ (6/28) per day = 32.67
    expect(forecast(open, SIZES, null, win(28).from, win(28).to)).toEqual({ pace: 0, etaDays: null, openPoints: 7 });
  });

  it("blocked and overdue count open work only", () => {
    const { from, to } = win(7);
    const tasks = [
      task({ id: "b1", blocked: true }),
      task({ id: "b2", blocked: true, due_date: "2000-01-01" }), // blocked AND overdue
      task({ id: "gone", due_date: "2000-01-01", is_display_done: true }), // neither
      task({ id: "ok", due_date: dayjs(NOW).add(1, "day").format("YYYY-MM-DD") }), // due ahead
    ];
    const s = performanceStats(tasks, from, to, NOW, null, timeBuckets([], from, to, NOW));
    expect(s.openNow).toBe(3);
    expect(s.blocked).toBe(2);
    expect(s.overdue).toBe(1);
  });

  it("projection: nulls before today, openNow at today, linear to zero at the ETA", () => {
    const { from, to } = win(7);
    const buckets = taskBuckets([task({ created_at: iso(-6, 9) })], from, to, null);
    const tomorrow = dayjs(NOW).startOf("day").add(1, "day");
    const future = [{ start: tomorrow, end: tomorrow.add(1, "day"), created: 0, completed: 0, remaining: 0, scope: 0 }];

    const proj = projectionSeries([...buckets, ...future], 6, 6, NOW); // 6-day ETA
    expect(proj.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(proj[6]).toBe(6); // today, elapsed 0
    expect(proj[7]).toBe(5); // tomorrow: 6·(1−1/6)
    expect(projectionSeries(future, 6, 0.5, NOW)).toEqual([0]); // past the ETA → zero
    expect(projectionSeries(future, 6, null, NOW)).toEqual([null]); // no ETA → omitted
  });

  it("burn down data: ideal lands on zero at the window's end, today carries real values, only the future nulls", () => {
    const { from, to } = win(7); // trailing window: the last bucket starts today
    const tasks = [task({ created_at: iso(-6, 9) }), task({ created_at: iso(-3, 9) })];
    const buckets = taskBuckets(tasks, from, to, null);
    expect(buckets).toHaveLength(7);
    const tail = futureBuckets(from, to, "day", 7, NOW);
    const data = burnDownData(buckets, tail, 2, 7, NOW, "day");

    const last = data[buckets.length - 1]!;
    expect(last.ideal).toBe(0); // the plan reaches zero at window end
    expect(last.remaining).not.toBeNull(); // today is a real value
    expect(last.scope).not.toBeNull();
    expect(last.projection).toBe(2); // history hands off to the forecast here

    const firstTail = data[buckets.length]!;
    expect(firstTail.remaining).toBeNull(); // strictly future: unknowable
    expect(firstTail.scope).toBeNull();
    expect(firstTail.ideal).toBeNull(); // the plan ended at the window
    expect(firstTail.projection).not.toBeNull();

    expect(data[0]!.ideal).toBeGreaterThan(0); // the line starts at the window's opening remaining
  });

  it("future buckets: sized to window span or the ETA, empty without an ETA or for a past window", () => {
    const { from, to } = win(7); // trailing window ends tomorrow
    expect(futureBuckets(from, to, "day", 10, NOW)).toHaveLength(7); // span caps before a 10-day ETA
    expect(futureBuckets(from, to, "day", 3, NOW)).toHaveLength(4); // zero at 3 days + 1
    expect(futureBuckets(from, to, "day", null, NOW)).toEqual([]); // no ETA → no tail
    const past = dayRange(new Date(2026, 9, 1), new Date(2026, 9, 10));
    expect(futureBuckets(past.from, past.to, "day", 10, NOW)).toEqual([]); // window ends before today
  });

  it("the month tail sizes buckets by calendar month", () => {
    const { from, to } = win(90);
    const tail = futureBuckets(from, to, "month", 40, NOW);
    expect(tail).toHaveLength(3); // 90-day span and 40-day ETA both land at 3 month steps
    expect(tail[1]!.start.diff(tail[0]!.start, "month")).toBe(1);
    expect(tail[1]!.end.isSame(tail[1]!.start.add(1, "month"))).toBe(true);
  });
});
