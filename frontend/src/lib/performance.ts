// Performance-page aggregation: pure functions over the store's slices.
// Every number the page shows derives here — no fetches, no store reads
// (the hook composes these), so the contracts are unit-testable against a
// frozen clock.
//
// Contracts:
// - Buckets are local days; instants are UTC, the day is the user's day.
// - Daily granularity up to a 6-week window, weekly beyond.
// - Time-series count `completed_at` (the only timestamped done fact);
//   the open-now snapshot uses `is_display_done` — a deliberate split.
// - Archived tasks are excluded everywhere (archived is soft-delete).

import dayjs, { type Dayjs } from "dayjs";
import { localShortDate } from "@/lib/day";
// The id→points and id→rank maps are the same lookup the tree's sorting
// builds — one rule, one construction.
import { sizeSortRank, statusSortRank } from "@/lib/table";
import type { Size, Status, TaskRecord, WorkLogEntry } from "@/lib/types";

export const WINDOW_PRESETS = [7, 30, 90] as const;

/** Inclusive calendar days picked on the page → the half-open window. */
export interface DateRange {
  start: Date;
  end: Date;
}

// Daily bars stay readable to ~6 weeks; past that the same window switches
// to weekly buckets rather than rendering 90 unreadable columns.
const WEEKLY_ABOVE_DAYS = 42;

export type Granularity = "day" | "week" | "month";

export interface TaskBucket {
  start: Dayjs; // local, inclusive
  end: Dayjs; // local, exclusive
  created: number;
  completed: number;
  remaining: number; // open at bucket end
  scope: number; // ever created by bucket end (all history)
}

export interface TimeBucket {
  start: Dayjs; // local midnight of the bucket's first day, inclusive
  end: Dayjs; // exclusive
  logged: number; // interval hours before now
  planned: number; // interval hours after now
}

export interface PerformanceStats {
  openNow: number;
  blocked: number;
  overdue: number;
  completed: number; // in window
  loggedHours: number; // window sum — pairs with the time chart
  plannedHours: number;
  completeness: number; // mean detail fill across live tasks (%)
  stale: number; // open tasks untouched beyond STALE_AFTER_DAYS
}

/** Open work: live (not archived) and not display-done — the shared
 *  predicate behind every snapshot metric. */
function isOpen(task: TaskRecord): boolean {
  return !task.archived && !task.is_display_done;
}

export interface WorkloadSegment {
  statusId: string;
  name: string;
  count: number;
  points: number;
}

export type FreshnessBuckets = [number, number, number, number]; // 0–7 / 8–30 / 31–90 / 90+

export interface Forecast {
  /** Own size points completed per day over the selected window
   *  (unestimated tasks count as 1 point — the workload-bar convention). */
  pace: number;
  /** Whole days to clear the open backlog's points at `pace`; null when
   *  nothing completed in the window. */
  etaDays: number | null;
  /** Own size points across the open backlog — the load being divided. */
  openPoints: number;
}

const MS_PER_DAY = 86_400_000;

const MS_PER_HOUR = 3_600_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function granularityFor(days: number): Granularity {
  return days > WEEKLY_ABOVE_DAYS ? "week" : "day";
}

/** A preselected range: the last `days` local calendar days ending today. */
export function lastDays(days: number, now: Date = new Date()): DateRange {
  const end = dayjs(now).startOf("day");
  return { start: end.subtract(days - 1, "day").toDate(), end: end.toDate() };
}

// The calendar-period preselected ranges span the WHOLE period — open at
// the period's first local day, end at its last. The window is not
// history-to-now: the burn down's projection tail (futureBuckets) and the
// Time chart's planned series are future-facing, and the tail only arms
// when a window reaches past today — clamping the period to today hid
// both. The trailing-N presets still end today: trailing IS today.

/** This week opens Monday — the week's first day, not dayjs's Sunday
 *  default — and runs through Sunday. */
export function thisWeek(now: Date = new Date()): DateRange {
  const today = dayjs(now).startOf("day");
  const start = today.subtract((today.day() + 6) % 7, "day");
  return { start: start.toDate(), end: start.add(6, "day").toDate() };
}

export function thisMonth(now: Date = new Date()): DateRange {
  const today = dayjs(now).startOf("day");
  return { start: today.startOf("month").toDate(), end: today.startOf("month").add(1, "month").subtract(1, "day").toDate() };
}

export function thisYear(now: Date = new Date()): DateRange {
  const today = dayjs(now).startOf("day");
  return { start: today.startOf("year").toDate(), end: today.startOf("year").add(1, "year").subtract(1, "day").toDate() };
}

/** Inclusive picked days → the half-open [from, to) window; the end day
 *  itself counts, and a reversed pick is taken as-is rather than empty. */
export function dayRange(start: Date, end: Date): { from: Dayjs; to: Dayjs } {
  const a = dayjs(start).startOf("day");
  const b = dayjs(end).startOf("day");
  const from = a.isAfter(b) ? b : a;
  const to = (a.isAfter(b) ? a : b).add(1, "day");
  return { from, to };
}

/** Local calendar day as the date picker's `YYYY-MM-DD` value (Mantine 8
 *  speaks date strings, not Dates). */
export function toPickerValue(d: Date): string {
  return dayjs(d).format("YYYY-MM-DD");
}

/** The picker's `YYYY-MM-DD` value back to a local calendar day (parts
 *  parsed by hand — date-only ISO strings parse as UTC in some engines). */
export function fromPickerValue(v: string): Date {
  const [y, m, d] = v.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function hasGoal(task: TaskRecord, goalId: string | null): boolean {
  if (goalId === null) return true;
  return task.goals?.some((g) => g.id === goalId) ?? false;
}

function liveTasks(tasks: TaskRecord[], goalId: string | null): TaskRecord[] {
  return tasks.filter((t) => !t.archived && hasGoal(t, goalId));
}

function openTasks(tasks: TaskRecord[], goalId: string | null): TaskRecord[] {
  return tasks.filter((t) => isOpen(t) && hasGoal(t, goalId));
}

/** Consecutive bucket bounds over the window at the given granularity
 *  (default: the auto rule — daily through six weeks, weekly beyond).
 *  Monthly buckets step by calendar month. */
function bucketBounds(from: Dayjs, to: Dayjs, granularity: Granularity = granularityFor(to.diff(from, "day"))): { start: Dayjs; end: Dayjs }[] {
  const bounds: { start: Dayjs; end: Dayjs }[] = [];
  if (granularity === "month") {
    // Calendar months: the first bucket runs from the window's start to
    // the next month boundary, the rest align to real months.
    for (let start = from; start.isBefore(to); ) {
      const monthEnd = start.startOf("month").add(1, "month");
      const end = monthEnd.isAfter(to) ? to : monthEnd;
      bounds.push({ start, end });
      start = end;
    }
    return bounds;
  }
  const next = (s: Dayjs): Dayjs => (granularity === "day" ? s.add(1, "day") : s.add(7, "day"));
  for (let start = from; start.isBefore(to); start = next(start)) {
    const end = next(start).isAfter(to) ? to : next(start);
    bounds.push({ start, end });
  }
  return bounds;
}

/** Volume + burn-down series over the window, scoped to live goal-tagged tasks. */
export function taskBuckets(
  tasks: TaskRecord[],
  from: Dayjs,
  to: Dayjs,
  goalId: string | null,
  granularity: Granularity = granularityFor(to.diff(from, "day")),
): TaskBucket[] {
  const scoped = liveTasks(tasks, goalId);
  return bucketBounds(from, to, granularity).map(({ start, end }) => {
    const endMs = end.valueOf();
    let created = 0;
    let completed = 0;
    let remaining = 0;
    let scope = 0;
    for (const task of scoped) {
      const createdMs = dayjs(task.created_at).valueOf();
      const completedMs = task.completed_at ? dayjs(task.completed_at).valueOf() : null;
      if (createdMs < endMs) scope += 1;
      if (createdMs >= start.valueOf() && createdMs < endMs) created += 1;
      if (completedMs !== null && completedMs >= start.valueOf() && completedMs < endMs) completed += 1;
      if (createdMs < endMs && (completedMs === null || completedMs >= endMs)) remaining += 1;
    }
    return { start, end, created, completed, remaining, scope };
  });
}

/** Interval hours per window bucket, at the window's own granularity: each
 *  entry clipped to the window and to its bucket, then split at `now` —
 *  hours before now are logged, hours after are planned. A trailing window
 *  therefore carries planned hours only where future time actually sits
 *  (today's remainder); only a forward-reaching pick shows more. */
export function timeBuckets(entries: WorkLogEntry[], from: Dayjs, to: Dayjs, now: Date): TimeBucket[] {
  const nowMs = now.getTime();
  const buckets: TimeBucket[] = bucketBounds(from, to).map(({ start, end }) => ({ start, end, logged: 0, planned: 0 }));
  const windowStart = from.valueOf();
  const windowEnd = to.valueOf();

  for (const entry of entries) {
    const start = Math.max(dayjs(entry.start_at).valueOf(), windowStart);
    const end = Math.min(dayjs(entry.end_at).valueOf(), windowEnd);
    if (end <= start) continue;
    for (const bucket of buckets) {
      const bucketStart = bucket.start.valueOf();
      const bucketEnd = bucket.end.valueOf();
      const clipStart = Math.max(start, bucketStart);
      const clipEnd = Math.min(end, bucketEnd);
      if (clipEnd <= clipStart) continue;
      bucket.logged += Math.max(0, Math.min(clipEnd, nowMs) - clipStart) / MS_PER_HOUR;
      bucket.planned += Math.max(0, clipEnd - Math.max(clipStart, nowMs)) / MS_PER_HOUR;
    }
  }

  for (const bucket of buckets) {
    bucket.logged = round2(bucket.logged);
    bucket.planned = round2(bucket.planned);
  }
  return buckets;
}

/** Entries belonging to live tasks that carry the goal (or all entries
 *  under no filter). */
export function scopedEntries(entries: WorkLogEntry[], tasks: TaskRecord[], goalId: string | null): WorkLogEntry[] {
  if (goalId === null) return entries;
  const ids = new Set(liveTasks(tasks, goalId).map((t) => t.id));
  return entries.filter((e) => ids.has(e.task_id));
}

/** Completed-in-window counts per goal id. A multi-tagged task counts under
 *  each goal, so the sums can exceed the window's completed total. With a
 *  goal selected the scope narrows: only that goal's completions count, and
 *  it is the only key present (the rows render the others at zero — the
 *  filter scopes every row). */
export function goalCounts(tasks: TaskRecord[], from: Dayjs, to: Dayjs, goalId: string | null): Map<string, number> {
  const counts = new Map<string, number>();
  const fromMs = from.valueOf();
  const toMs = to.valueOf();
  for (const task of tasks) {
    if (task.archived || !task.completed_at) continue;
    if (!hasGoal(task, goalId)) continue;
    const doneMs = dayjs(task.completed_at).valueOf();
    if (doneMs < fromMs || doneMs >= toMs) continue;
    for (const goal of task.goals ?? []) {
      if (goalId !== null && goal.id !== goalId) continue;
      counts.set(goal.id, (counts.get(goal.id) ?? 0) + 1);
    }
  }
  return counts;
}

/** A task's own size weight — unestimated counts as 1 (Linear's default),
 *  never `points_total`, the descendant roll-up. */
function ownPoints(task: TaskRecord, pointsOf: Map<string, number>): number {
  return task.size_id ? (pointsOf.get(task.size_id) ?? 1) : 1;
}

/** Open work grouped by status name in rank order, weighted by own size
 *  points (unestimated = 1). NOT `points_total` — that is the descendant
 *  roll-up; summing it across tasks double-counts subtrees. */
export function workloadSegments(tasks: TaskRecord[], sizes: Size[], statuses: Status[], goalId: string | null): WorkloadSegment[] {
  const pointsOf = sizeSortRank(sizes);
  const rankOf = statusSortRank(statuses);
  const byStatus = new Map<string, WorkloadSegment>();
  for (const task of openTasks(tasks, goalId)) {
    const seg = byStatus.get(task.status_id) ?? { statusId: task.status_id, name: task.status_name, count: 0, points: 0 };
    seg.count += 1;
    seg.points += ownPoints(task, pointsOf);
    byStatus.set(task.status_id, seg);
  }
  return [...byStatus.values()].sort((a, b) => (rankOf.get(a.statusId) ?? 99) - (rankOf.get(b.statusId) ?? 99));
}

/** Whole local days since the task row was last touched (`updated_at` —
 *  the bump-on-write column: edits, moves, completes, sweeps. Work Notes
 *  and the Work Log write their own tables, so journaling alone does not
 *  count as a touch — that gap is accepted). */
function touchAge(task: TaskRecord, todayStart: Dayjs): number {
  return todayStart.diff(dayjs(task.updated_at).startOf("day"), "day");
}

/** Untouched open work counts as stale past this many days — deliberately
 *  the freshness bucket edge: ages are whole local days, so `> 30` counts
 *  exactly the ages the chart's 31–90 and 90+ bars hold, and the stat can
 *  never disagree with the chart next to it. */
export const STALE_AFTER_DAYS = 30;

export type FreshnessAxis = "created" | "touched";

/** Freshness bucket edges — exclusive upper bounds in days — and their
 *  display labels: one home so the chart can never drift from the math. */
const FRESHNESS_EDGES = [8, 31, 91] as const;
export const FRESHNESS_LABELS = ["0–7", "8–30", "31–90", "90+"] as const;

/** Open tasks bucketed by whole local days on the chosen axis — `created`
 *  (when the work arrived) or `touched` (when anyone last did anything to
 *  it, `updated_at`) — half-open [0,8) / [8,31) / [31,91) / 91+ — labels
 *  "0–7 / 8–30 / 31–90 / 90+". */
export function freshnessBuckets(
  tasks: TaskRecord[],
  goalId: string | null,
  now: Date,
  axis: FreshnessAxis = "created",
): FreshnessBuckets {
  const buckets: FreshnessBuckets = [0, 0, 0, 0];
  const todayStart = dayjs(now).startOf("day");
  for (const task of openTasks(tasks, goalId)) {
    const anchor = axis === "touched" ? task.updated_at : task.created_at;
    const age = todayStart.diff(dayjs(anchor).startOf("day"), "day");
    const idx = FRESHNESS_EDGES.findIndex((edge) => age < edge);
    buckets[idx === -1 ? FRESHNESS_LABELS.length - 1 : idx] += 1;
  }
  return buckets;
}

/** Pace from the selected window's own completions (goal-scoped,
 *  archived out): points cleared per day of the window, so an XL task
 *  counts as its weight — the window is both the lens and the rate. */
export function forecast(tasks: TaskRecord[], sizes: Size[], goalId: string | null, from: Dayjs, to: Dayjs): Forecast {
  const pointsOf = sizeSortRank(sizes);
  const fromMs = from.valueOf();
  const toMs = to.valueOf();
  const spanDays = Math.max(1, to.diff(from, "day"));
  const cleared = tasks
    .filter((t) => !t.archived && hasGoal(t, goalId) && t.completed_at && dayjs(t.completed_at).valueOf() >= fromMs && dayjs(t.completed_at).valueOf() < toMs)
    .reduce((sum, t) => sum + ownPoints(t, pointsOf), 0);
  const pace = cleared / spanDays;
  const openPoints = openTasks(tasks, goalId).reduce((sum, t) => sum + ownPoints(t, pointsOf), 0);
  return { pace, etaDays: pace > 0 ? Math.round(openPoints / pace) : null, openPoints };
}

/** The burn down's fourth series: (today, openNow) declining linearly to
 *  zero at the points-based ETA, null before today; all-null when there is
 *  no ETA (line omitted). The y-axis stays task counts — the line's job is
 *  the timing, and the timing agrees with the hero stat. */
export function projectionSeries(buckets: TaskBucket[], openNow: number, etaDays: number | null, now: Date): (number | null)[] {
  const todayStart = dayjs(now).startOf("day").valueOf();
  return buckets.map((b) => {
    const elapsed = (b.start.valueOf() - todayStart) / MS_PER_DAY;
    return etaDays !== null && etaDays > 0 && elapsed >= 0 ? Math.max(0, Math.round(openNow * (1 - elapsed / etaDays))) : null;
  });
}

/** Forward tail for the burn down: synthetic future buckets at the chosen
 *  granularity so the projection has right-edge space (history left,
 *  forecast right). Sized to the window's span, shortened to where the
 *  projection reaches zero; empty when there is no ETA or when the window
 *  ends before today (no future to project into). */
export function futureBuckets(
  from: Dayjs,
  to: Dayjs,
  granularity: Granularity,
  etaDays: number | null,
  now: Date,
): TaskBucket[] {
  if (etaDays === null || etaDays <= 0) return [];
  // `to` is a day boundary: the window must reach past the start of today
  // (i.e. end on or after tomorrow) or there is no future in view at all.
  if (!to.isAfter(dayjs(now).startOf("day"))) return [];

  // A month bucket averages 30.44 days — the projection zeroes by its own
  // date math regardless, so the average only sizes the tail.
  const stepDays = granularity === "week" ? 7 : granularity === "month" ? 30.44 : 1;
  const spanSteps = Math.max(1, Math.ceil(to.diff(from, "day") / stepDays));
  const zeroSteps = Math.ceil(etaDays / stepDays) + 1;
  const steps = Math.min(spanSteps, zeroSteps);

  const out: TaskBucket[] = [];
  for (let i = 0; i < steps; i++) {
    const start = granularity === "month" ? to.add(i, "month") : to.add(i * stepDays, "day");
    const end = granularity === "month" ? start.add(1, "month") : start.add(stepDays, "day");
    out.push({ start, end, created: 0, completed: 0, remaining: 0, scope: 0 });
  }
  return out;
}

/** The burn down's chart data: history + forward tail. Buckets up to and
 *  including today carry real values — no future completions exist yet, so
 *  today's remaining/scope ARE the as-of-now facts. The ideal plan line
 *  runs the whole window and lands on zero at its end; only strictly-future
 *  buckets (and the synthetic tail) null remaining/scope — there the
 *  projection runs alone. */
export function burnDownData(
  buckets: TaskBucket[],
  future: TaskBucket[],
  openNow: number,
  etaDays: number | null,
  now: Date,
): Record<string, unknown>[] {
  const combined = [...buckets, ...future];
  const projection = projectionSeries(combined, openNow, etaDays, now);
  const todayStart = dayjs(now).startOf("day").valueOf();
  const startRemaining = buckets[0]?.remaining ?? 0;
  const last = Math.max(1, buckets.length - 1);
  return combined.map((b, i) => {
    const inTail = i >= buckets.length;
    const strictlyFuture = b.start.valueOf() > todayStart;
    return {
      date: localShortDate(b.start.toDate()),
      remaining: inTail || strictlyFuture ? null : b.remaining,
      scope: inTail || strictlyFuture ? null : b.scope,
      ideal: inTail ? null : Math.round(startRemaining * (1 - i / last)),
      projection: projection[i],
    };
  });
}

export const etaLabel = (etaDays: number | null): string => (etaDays === null ? "no ETA" : `~${etaDays} days`);

/** The detail fields a task can carry beyond its title and status — the
 *  completeness axis the measure reads (5 fields). */
export const COMPLETENESS_FIELDS = ["priority", "due", "size", "goals", "description"] as const;

/** How many of the completeness fields the task carries (0..5). A blank
 *  description is not a description — whitespace never counts. */
export function filledDetailCount(task: TaskRecord): number {
  let filled = 0;
  if (task.priority !== undefined && task.priority !== null) filled += 1;
  if (task.due_date) filled += 1;
  if (task.size_id) filled += 1;
  if (task.goals?.length) filled += 1;
  if (task.description?.trim()) filled += 1;
  return filled;
}

/** Mean detail fill across the given tasks as a rounded percent. Done and
 *  open both count — the measure describes how well the work is specified,
 *  not how much is left; archived never counts (soft-delete). An empty set
 *  reads 0 rather than NaN. */
export function averageCompleteness(tasks: TaskRecord[]): number {
  const live = tasks.filter((t) => !t.archived);
  if (live.length === 0) return 0;
  const filled = live.reduce((sum, t) => sum + filledDetailCount(t), 0);
  return Math.round((filled / (live.length * COMPLETENESS_FIELDS.length)) * 100);
}

/** Headline numbers. `loggedHours`/`plannedHours` sum the time buckets —
 *  the window's own split at now, the same rows the time chart draws. The
 *  caller computes those buckets once and passes them in. */
export function performanceStats(
  tasks: TaskRecord[],
  from: Dayjs,
  to: Dayjs,
  now: Date,
  goalId: string | null,
  time: TimeBucket[],
): PerformanceStats {
  const scoped = liveTasks(tasks, goalId);
  const open = openTasks(tasks, goalId);
  const fromMs = from.valueOf();
  const toMs = to.valueOf();
  const todayStart = dayjs(now).startOf("day");
  const todayStr = todayStart.format("YYYY-MM-DD");

  let completed = 0;
  for (const task of scoped) {
    if (!task.completed_at) continue;
    const doneMs = dayjs(task.completed_at).valueOf();
    if (doneMs >= fromMs && doneMs < toMs) completed += 1;
  }

  return {
    openNow: open.length,
    blocked: open.filter((t) => t.blocked).length,
    overdue: open.filter((t) => t.due_date != null && t.due_date < todayStr).length,
    completed,
    loggedHours: round2(time.reduce((sum, b) => sum + b.logged, 0)),
    plannedHours: round2(time.reduce((sum, b) => sum + b.planned, 0)),
    // Snapshot of the scoped records as they stand now — completeness has
    // no window; the range never enters it.
    completeness: averageCompleteness(scoped),
    stale: open.filter((t) => touchAge(t, todayStart) > STALE_AFTER_DAYS).length,
  };
}
