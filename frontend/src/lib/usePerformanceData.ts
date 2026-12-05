// The Performance page's data seam: one memo over the store's slices —
// tasks, intervals, catalog — composed through the pure aggregation.
// No fetches: bootstrap loaded everything and reconcile keeps it current, so
// every series here is a live store read.

import { useMemo } from "react";
import { useIntervals, useStatuses, useSizes, useTasks } from "@/lib/store";
import { subtreeRecords } from "@/lib/views";
import {
  dayRange,
  forecast,
  freshnessBuckets,
  futureBuckets,
  goalCounts,
  granularityFor,
  performanceStats,
  scopedEntries,
  taskBuckets,
  timeBuckets,
  workloadSegments,
  type DateRange,
  type Forecast,
  type FreshnessBuckets,
  type Granularity,
  type PerformanceStats,
  type TaskBucket,
  type TimeBucket,
  type WorkloadSegment,
} from "@/lib/performance";

export interface PerformanceData {
  granularity: Granularity;
  buckets: TaskBucket[];
  /** Interval hours per window bucket, split at now — the time chart's series. */
  time: TimeBucket[];
  goalCounts: Map<string, number>;
  stats: PerformanceStats;
  workload: WorkloadSegment[];
  freshness: FreshnessBuckets;
  /** The same buckets on the `touched` axis (days since `updated_at`) — the
   *  freshness chart's toggle. */
  idle: FreshnessBuckets;
  forecast: Forecast;
  /** Synthetic future buckets for the burn down's projection tail. */
  future: TaskBucket[];
  /** The burn down's own series: same window, bucketed at the axis
   *  selector's granularity (`scale`, or the auto rule while null) —
   *  volume and time stay on the auto granularity. */
  burnGranularity: Granularity;
  burnBuckets: TaskBucket[];
  burnFuture: TaskBucket[];
}

export function usePerformanceData(
  range: DateRange,
  goalId: string | null,
  rootId: string | null,
  scale: Granularity | null = null,
): PerformanceData {
  const tasks = useTasks();
  const intervals = useIntervals();
  const sizes = useSizes();
  const statuses = useStatuses();

  return useMemo(() => {
    const now = new Date();
    const { from, to } = dayRange(range.start, range.end);
    const granularity = granularityFor(to.diff(from, "day"));
    const burnGranularity = scale ?? granularity;
    // The root narrows the task set every series reads; the goal filter
    // then composes inside each aggregation (root AND goal — the scope
    // rule), and the range stays the time window over both.
    const scoped = rootId ? subtreeRecords(tasks, rootId) : tasks;
    // One bucket pass feeds both the stats and the time chart.
    const time = timeBuckets(scopedEntries(intervals, scoped, goalId), from, to, now);
    const stats = performanceStats(scoped, from, to, now, goalId, time);
    const fc = forecast(scoped, sizes, goalId, from, to);
    return {
      granularity,
      buckets: taskBuckets(scoped, from, to, goalId),
      time,
      goalCounts: goalCounts(scoped, from, to, goalId),
      stats,
      workload: workloadSegments(scoped, sizes, statuses, goalId),
      freshness: freshnessBuckets(scoped, goalId, now),
      idle: freshnessBuckets(scoped, goalId, now, "touched"),
      forecast: fc,
      future: futureBuckets(from, to, granularity, fc.etaDays, now),
      burnGranularity,
      burnBuckets: taskBuckets(scoped, from, to, goalId, burnGranularity),
      burnFuture: futureBuckets(from, to, burnGranularity, fc.etaDays, now),
    };
  }, [tasks, intervals, sizes, statuses, range.start, range.end, goalId, rootId, scale]);
}
