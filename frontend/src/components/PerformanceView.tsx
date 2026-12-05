// The Performance page's rendering surface — pure props, store reads live
// in the page. Three bands: stat cards lead, the hero (clears-in +
// projected burn down) follows, then the state row (workload +
// freshness) above the history grid. Click-to-zoom promotes any chart to a
// full-width panel.

import { useState, type CSSProperties, type ReactNode } from "react";
import { Button, Group, Paper, SegmentedControl, SimpleGrid, Text, UnstyledButton } from "@mantine/core";
import { DatePickerInput } from "@mantine/dates";
import { BarChart, LineChart } from "@mantine/charts";
// The chart stylesheet rides this module, not the entry: nothing on the
// startup path can render a chart, so the entry should not parse rules for
// one. Vite loads it with the Performance route's chunk.
import "@mantine/charts/styles.css";
import type { Goal, TaskRecord } from "@/lib/types";
import type { PerformanceData } from "@/lib/usePerformanceData";
import { localDateLabel, localShortDate } from "@/lib/day";
import {
  burnDownData,
  etaLabel,
  fromPickerValue,
  lastDays,
  thisMonth,
  thisWeek,
  thisYear,
  toPickerValue,
  WINDOW_PRESETS,
  type DateRange,
  type FreshnessAxis,
  type Granularity,
  type TaskBucket,
  type TimeBucket,
} from "@/lib/performance";
import { FreshnessBars, WorkloadBar } from "@/components/PerformanceStateCharts";
import { FocusPopover } from "@/components/FocusPopover";
import { defaultRange } from "@/lib/performanceScope";

type ChartKey = "burndown" | "volume" | "time" | "goals" | "workload" | "freshness";

const TITLES: Record<ChartKey, string> = {
  burndown: "Burn down — remaining, scope, pace projection",
  volume: "Volume — created vs completed",
  time: "Time — logged vs planned",
  goals: "Where it went — by goal",
  workload: "Workload — open by status (points)",
  freshness: "Age of open work (days)",
};

/** The freshness chart's title per axis — the toggle changes what "age"
 *  counts from: when the work arrived vs when anyone last touched it. */
const FRESH_TITLES: Record<FreshnessAxis, string> = {
  created: "Age of open work (days)",
  touched: "Since last touch (days)",
};

const label = (b: TaskBucket) => localShortDate(b.start.toDate());

function VolumeChart({ buckets, h }: { buckets: TaskBucket[]; h: number }) {
  return (
    <BarChart
      h={h}
      data={buckets.map((b) => ({ date: label(b), created: b.created, completed: b.completed }))}
      dataKey="date"
      series={[
        { name: "created", color: "gray" },
        { name: "completed", color: "teal" },
      ]}
      withLegend
    />
  );
}

function BurnDownChart({ data, etaDays, h }: { data: Record<string, unknown>[]; etaDays: number | null; h: number }) {
  return (
    <LineChart
      h={h}
      data={data}
      dataKey="date"
      series={[
        { name: "remaining", color: "teal" },
        { name: "scope", color: "gray" },
        { name: "ideal", color: "gray", strokeDasharray: "4 4" },
        ...(etaDays !== null ? [{ name: "projection", color: "teal", strokeDasharray: "7 5" }] : []),
      ]}
      withDots={false}
      withLegend
    />
  );
}

function TimeChart({ time, h }: { time: TimeBucket[]; h: number }) {
  return (
    <BarChart
      h={h}
      type="stacked"
      data={time.map((b) => ({ date: localShortDate(b.start.toDate()), logged: b.logged, planned: b.planned }))}
      dataKey="date"
      series={[
        { name: "logged", color: "teal" },
        { name: "planned", color: "teal.3" },
      ]}
      valueFormatter={(v) => `${v}h`}
      withLegend
    />
  );
}

function GoalRows({ counts, goals }: { counts: Map<string, number>; goals: Goal[] }) {
  if (goals.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        No goals yet.
      </Text>
    );
  }
  const max = Math.max(1, ...goals.map((g) => counts.get(g.id) ?? 0));
  return (
    <div data-testid="goal-rows" style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 6 }}>
      {goals.map((g) => {
        const count = counts.get(g.id) ?? 0;
        return (
          <div key={g.id} style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Text size="sm" style={{ width: 110 }}>
              {g.name}
            </Text>
            <div style={{ position: "relative", flex: 1, height: 8, background: "var(--mantine-color-gray-2)", borderRadius: 4 }}>
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: `${(count / max) * 100}%`,
                  height: "100%",
                  borderRadius: 4,
                  background: g.color,
                }}
              />
            </div>
            <Text size="sm" fw={600} style={{ width: 28, textAlign: "right" }}>
              {count}
            </Text>
          </div>
        );
      })}
      {/* The honesty label the spec requires: per-goal sums can overlap. */}
      <Text size="xs" c="dimmed">
        Multi-tagged tasks count under each goal — sums can exceed the completed total.
      </Text>
    </div>
  );
}

function StatBlock({ label: name, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <Paper withBorder p="sm" radius="md">
      <Text size="xs" c="dimmed">
        {name}
      </Text>
      <Text fw={700} size="xl" data-testid={testId}>
        {value}
      </Text>
    </Paper>
  );
}

function ChartCard({ title, expandLabel, onExpand, children, style }: { title: string; expandLabel: string; onExpand: () => void; children: ReactNode; style?: CSSProperties }) {
  return (
    <Paper withBorder p="sm" radius="md" style={style}>
      <ChartTitle title={title} expandLabel={expandLabel} onExpand={onExpand} />
      {children}
    </Paper>
  );
}

/** The one expand affordance: clicking a chart's title promotes it. Every
 *  chart carries this — titles are the uniform trigger, not card bodies or
 *  one-off buttons. */
function ChartTitle({ title, expandLabel, onExpand }: { title: string; expandLabel: string; onExpand: () => void }) {
  return (
    <UnstyledButton
      aria-label={expandLabel}
      onClick={onExpand}
      style={{ display: "block", textAlign: "left", padding: 0, marginBottom: 6, cursor: "pointer" }}
    >
      <Text size="sm" fw={600}>
        {title}
      </Text>
    </UnstyledButton>
  );
}

export interface PerformanceViewProps {
  data: PerformanceData;
  goals: Goal[];
  /** Every live task — the Focus control's root candidates. */
  records: TaskRecord[];
  range: DateRange;
  goalId: string | null;
  rootId: string | null;
  /** The burn down's bucket axis (the selector's shown value — the auto
   *  rule's granularity until overridden). */
  burnScale: Granularity;
  onBurnScaleChange: (granularity: Granularity) => void;
  onRangeChange: (range: DateRange) => void;
  onGoalChange: (goalId: string | null) => void;
  onRootChange: (rootId: string | null) => void;
}

export function PerformanceView({
  data,
  goals,
  records,
  range,
  goalId,
  rootId,
  burnScale,
  onBurnScaleChange,
  onRangeChange,
  onGoalChange,
  onRootChange,
}: PerformanceViewProps) {
  const [zoom, setZoom] = useState<ChartKey | null>(null);
  // The freshness chart's axis — session state like every other transient
  // control on the page: the buckets are computed for both axes already.
  const [freshAxis, setFreshAxis] = useState<FreshnessAxis>("created");
  const { buckets, time, goalCounts, stats, workload, freshness, idle, forecast, granularity, burnBuckets, burnFuture } = data;
  const freshTitle = FRESH_TITLES[freshAxis];
  const freshBuckets = freshAxis === "created" ? freshness : idle;
  const hours = (n: number) => `${n}h`;
  const burnData = burnDownData(burnBuckets, burnFuture, stats.openNow, forecast.etaDays, new Date());

  /** Heights the drawn (SVG) charts; the row/list panels size themselves. */
  const chart = (key: ChartKey, drawnHeight: number): ReactNode => {
    switch (key) {
      case "burndown":
        return (
          <>
            {/* The burndown's own bucket axis: the range picker keeps
                owning the window; this picks how the projection buckets
                inside it (auto rule until touched — session state). */}
            <Group justify="flex-end" mb={4}>
              <SegmentedControl
                size="xs"
                value={burnScale}
                onChange={(v) => onBurnScaleChange(v as Granularity)}
                data={[
                  { value: "day", label: "Days" },
                  { value: "week", label: "Weeks" },
                  { value: "month", label: "Months" },
                ]}
                data-testid="burndown-scale"
              />
            </Group>
            <BurnDownChart data={burnData} etaDays={forecast.etaDays} h={drawnHeight} />
          </>
        );
      case "volume":
        return <VolumeChart buckets={buckets} h={drawnHeight} />;
      case "time":
        return <TimeChart time={time} h={drawnHeight} />;
      case "goals":
        return <GoalRows counts={goalCounts} goals={goals} />;
      case "workload":
        return <WorkloadBar segments={workload} h={36} />;
      case "freshness":
        return (
          <>
            <SegmentedControl
              size="xs"
              value={freshAxis}
              onChange={(v) => setFreshAxis(v as FreshnessAxis)}
              data={[
                { value: "created", label: "Since created" },
                { value: "touched", label: "Since touch" },
              ]}
              data-testid="freshness-axis"
              mb={8}
            />
            <FreshnessBars buckets={freshBuckets} />
          </>
        );
    }
  };

  return (
    <div data-testid="page-performance" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <PerformanceToolbar
        range={range}
        goalId={goalId}
        rootId={rootId}
        goals={goals}
        records={records}
        onRangeChange={onRangeChange}
        onGoalChange={onGoalChange}
        onRootChange={onRootChange}
      />

      {/* Stat cards stay put through zoom; the bands below swap. */}
      <SimpleGrid cols={{ base: 2, sm: 3, lg: 8 }} spacing="sm">
        <StatBlock label="Open now" value={String(stats.openNow)} testId="stat-open-now" />
        <StatBlock label="Blocked" value={String(stats.blocked)} testId="stat-blocked" />
        <StatBlock label="Overdue" value={String(stats.overdue)} testId="stat-overdue" />
        <StatBlock label="Completed" value={String(stats.completed)} testId="stat-completed" />
        <StatBlock label="Logged" value={hours(stats.loggedHours)} testId="stat-logged" />
        <StatBlock label="Planned" value={hours(stats.plannedHours)} testId="stat-planned" />
        <StatBlock label="Completeness" value={`${stats.completeness}%`} testId="stat-completeness" />
        <StatBlock label="Stale >30d" value={String(stats.stale)} testId="stat-stale" />
      </SimpleGrid>

      {zoom ? (
        <Paper withBorder p="sm" radius="md">
          <Group justify="space-between" mb="xs">
            <Text size="sm" fw={600}>
              {zoom === "freshness" ? freshTitle : TITLES[zoom]}
            </Text>
            <Button size="compact-xs" variant="light" onClick={() => setZoom(null)}>
              Back to grid
            </Button>
          </Group>
          {chart(zoom, 340)}
        </Paper>
      ) : (
        <>
          {/* Hero — the forecast, under the numbers it projects from. */}
          <Group align="stretch" gap="sm" wrap="wrap">
            <Paper withBorder p="md" radius="md" style={{ width: 240, display: "flex", flexDirection: "column", justifyContent: "center" }}>
              <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
                Backlog clears in
              </Text>
              <Text fw={800} size="xl" style={{ fontSize: 34 }} data-testid="stat-eta">
                {etaLabel(forecast.etaDays)}
              </Text>
              <Text size="xs" c="dimmed">
                {forecast.etaDays === null
                  ? "no completions in this window"
                  : `${forecast.openPoints} points open at ${Math.round(forecast.pace * 10) / 10} points/day — over the window`}
              </Text>
            </Paper>
            <ChartCard
              title={TITLES.burndown}
              expandLabel="expand-burndown"
              onExpand={() => setZoom("burndown")}
              style={{ flex: 1, minWidth: 340 }}
            >
              {chart("burndown", 220)}
            </ChartCard>
          </Group>

          {/* State band — snapshots of now. */}
          <Group align="stretch" gap="sm" wrap="wrap">
            <ChartCard title={TITLES.workload} expandLabel="expand-workload" onExpand={() => setZoom("workload")} style={{ flex: 1, minWidth: 260 }}>
              <WorkloadBar segments={workload} />
            </ChartCard>
            <ChartCard title={freshTitle} expandLabel="expand-freshness" onExpand={() => setZoom("freshness")} style={{ flex: 1, minWidth: 260 }}>
              {chart("freshness", 0)}
            </ChartCard>
          </Group>

          {/* History band — the burn down lives in the hero above. */}
          <SimpleGrid cols={{ base: 1, md: 3 }} spacing="sm">
            <ChartCard title={TITLES.volume} expandLabel="expand-volume" onExpand={() => setZoom("volume")}>
              {chart("volume", 170)}
            </ChartCard>
            <ChartCard title={TITLES.time} expandLabel="expand-time" onExpand={() => setZoom("time")}>
              {chart("time", 170)}
            </ChartCard>
            <ChartCard title={TITLES.goals} expandLabel="expand-goals" onExpand={() => setZoom("goals")}>
              {chart("goals", 170)}
            </ChartCard>
          </SimpleGrid>
        </>
      )}

      {granularity === "week" && (
        <Text size="xs" c="dimmed">
          Weekly buckets — the window is longer than six weeks.
        </Text>
      )}
    </div>
  );
}

interface ToolbarProps {
  range: DateRange;
  goalId: string | null;
  rootId: string | null;
  goals: Goal[];
  records: TaskRecord[];
  onRangeChange: (range: DateRange) => void;
  onGoalChange: (goalId: string | null) => void;
  onRootChange: (rootId: string | null) => void;
}

function PerformanceToolbar({ range, goalId, rootId, goals, records, onRangeChange, onGoalChange, onRootChange }: ToolbarProps) {
  // Preselected ranges, rendered inside the picker next to the calendar:
  // the calendar periods answer "since the period opened", the trailing-N
  // presets answer "recently" — periods first.
  const presets = [
    { label: "This week", ...thisWeek() },
    { label: "This month", ...thisMonth() },
    { label: "This year", ...thisYear() },
    ...WINDOW_PRESETS.map((days) => ({ label: `Last ${days} days`, ...lastDays(days) })),
  ].map(({ label, start, end }) => ({
    value: [toPickerValue(start), toPickerValue(end)] as [string, string],
    label,
  }));

  // The calendar's first click arms a range, the second completes it, and
  // Mantine only completes a pick whose first half is already in `value`.
  // The half-picked pair lives here until it is whole; the URL (the
  // committed range, the charts' window) only ever carries whole ranges.
  // An abandoned pick — the dropdown closes before the second click — is
  // dropped, so the input never shows a window the URL doesn't have.
  const [picked, setPicked] = useState<[string | null, string | null] | null>(null);

  // There is no window-less state — an empty URL IS the plain default —
  // so clearing falls back to that, and the × only rides a window that
  // isn't already plain (never a dead affordance).
  const plain = defaultRange();
  const isPlain = toPickerValue(range.start) === toPickerValue(plain.start) && toPickerValue(range.end) === toPickerValue(plain.end);

  return (
    <Group justify="space-between" align="flex-end">
      <Text fw={700} size="lg">
        Performance
      </Text>
      <Group gap="xs">
        {/* The way IN: the RootBar above can only exit and step, and the
            charts carry no rows for the per-row root button tree and kanban
            use. Goals ride the same control — one surface answers "what am
            I looking at?", and the goal's name wears on the trigger while
            one is set. */}
        <FocusPopover
          records={records}
          goals={goals}
          rootId={rootId}
          goalId={goalId}
          onGoalChange={onGoalChange}
          onRootChange={onRootChange}
        />
        <DatePickerInput
          type="range"
          size="xs"
          aria-label="Date range"
          // Locale display via the formatter — a fixed dayjs pattern
          // cannot follow the browser's date order (the cells' pattern).
          valueFormatter={({ date, labelSeparator }) =>
            Array.isArray(date)
              ? date
                  .map((d) =>
                    typeof d === "string"
                      ? localDateLabel(d, { month: "short", day: "numeric" }) ?? ""
                      : d
                        ? localShortDate(d)
                        : "",
                  )
                  .join(` ${labelSeparator} `)
              : ""}
          allowSingleDateInRange
          presets={presets}
          value={picked ?? [toPickerValue(range.start), toPickerValue(range.end)]}
          onChange={(value) => {
            if (value?.[0] && value?.[1]) {
              setPicked(null);
              onRangeChange({ start: fromPickerValue(value[0]), end: fromPickerValue(value[1]) });
            } else if (value?.[0] || value?.[1]) {
              setPicked(value);
            } else {
              // [null, null] arrives from the × and from the dropdown
              // closing mid-range alike: a pick in flight only drops
              // itself (closing the dropdown must not rewrite the
              // window), the × falls back to the plain one.
              const canceling = picked !== null;
              setPicked(null);
              if (!canceling && !isPlain) onRangeChange(plain);
            }
          }}
          onDropdownClose={() => setPicked(null)}
          clearable={!isPlain}
          clearButtonProps={{ "aria-label": "Clear date range" }}
          style={{ width: 190 }}
        />
      </Group>
    </Group>
  );
}
