// The Performance page's state band: the points-weighted workload bar and
// the freshness age buckets. Pure presentational — the contracts live in
// lib/performance.ts. Segment colors follow the accent gate: no blue
// outside the whitelisted semantic sites.

import { Text } from "@mantine/core";
import { FRESHNESS_LABELS, type FreshnessBuckets, type WorkloadSegment } from "@/lib/performance";

const SEGMENT_COLORS = [
  "var(--mantine-color-teal-filled)",
  "var(--mantine-color-orange-filled)",
  "var(--mantine-color-cyan-filled)",
  "var(--mantine-color-gray-filled)",
  "var(--mantine-color-violet-filled)",
  "var(--mantine-color-pink-filled)",
];

export function WorkloadBar({ segments, h = 22 }: { segments: WorkloadSegment[]; h?: number }) {
  if (segments.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        No open work.
      </Text>
    );
  }
  const total = segments.reduce((n, s) => n + s.points, 0) || 1;
  return (
    <div data-testid="workload-bar">
      <div style={{ display: "flex", height: h, borderRadius: 4, overflow: "hidden" }}>
        {segments.map((s, i) => (
          <div
            key={s.statusId}
            title={`${s.name}: ${s.count} tasks, ${s.points} pt`}
            style={{ width: `${(s.points / total) * 100}%`, background: SEGMENT_COLORS[i % SEGMENT_COLORS.length] }}
          />
        ))}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 8 }}>
        {segments.map((s, i) => (
          <span key={s.statusId} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <span style={{ width: 9, height: 9, borderRadius: 999, background: SEGMENT_COLORS[i % SEGMENT_COLORS.length] }} />
            {s.name} — {s.count} · {s.points}pt
          </span>
        ))}
      </div>
    </div>
  );
}

export function FreshnessBars({ buckets }: { buckets: FreshnessBuckets }) {
  const max = Math.max(1, ...buckets);
  return (
    <div data-testid="freshness-bars" style={{ display: "flex", gap: 14, alignItems: "flex-end", height: 96, paddingTop: 8 }}>
      {buckets.map((count, i) => (
        <div
          key={FRESHNESS_LABELS[i]}
          style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 6, height: "100%", justifyContent: "flex-end" }}
        >
          <Text size="xs" fw={600}>
            {count}
          </Text>
          <div
            style={{
              width: "100%",
              height: `${(count / max) * 70}%`,
              minHeight: count > 0 ? 4 : 0,
              background: i >= 2 ? "var(--mantine-color-orange-filled)" : "var(--mantine-color-teal-filled)",
              borderRadius: 3,
            }}
          />
          <Text size="xs" c="dimmed">
            {FRESHNESS_LABELS[i]}
          </Text>
        </div>
      ))}
    </div>
  );
}
