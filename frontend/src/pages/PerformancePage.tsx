// The Performance page: store reads + scope state, rendering delegated to
// the view. Zero fetches — tasks, goals, intervals, and the catalog are
// all resident store slices. The scope is the
// URL: `?root=`, `?goal=` and `?from=`/`?to=` are the state (shareable,
// back-safe, refresh-safe), the RootBar above carries exit/stepping/stale,
// and the toolbar's Focus control is the way in — charts have no rows for
// the per-row button tree and kanban root from.

import { useState } from "react";
import { PerformanceView } from "@/components/PerformanceView";
import { RootBar } from "@/components/RootBar";
import { useGoals, useTasks } from "@/lib/store";
import { useRootParam } from "@/lib/rootParam";
import { rootState } from "@/lib/views";
import { usePerformanceScope } from "@/lib/performanceScope";
import { usePerformanceData } from "@/lib/usePerformanceData";
import type { Granularity } from "@/lib/performance";

export default function PerformancePage() {
  const records = useTasks();
  const goals = useGoals();
  const { goalId, setGoalId, range, setRange } = usePerformanceScope(goals);
  const [rootId, onRoot] = useRootParam();
  const { path, resolving } = rootState(records, rootId);
  // A root the load doesn't contain is not a root: full world + the
  // RootBar's stale notice, never reads that disagree with the URL.
  const effectiveRoot = resolving ? rootId : null;
  // The burn down's bucket axis: null = the auto rule (day ≤ 6 weeks,
  // week beyond); a pick pins it for the session. The window itself stays
  // the range picker's — this only buckets inside it.
  const [burnScale, setBurnScale] = useState<Granularity | null>(null);
  // The due/planned chart's bucket axis: same auto rule, separate pick —
  // each selector owns the chart it sits on.
  const [dueScale, setDueScale] = useState<Granularity | null>(null);
  const data = usePerformanceData(range, goalId, effectiveRoot, burnScale, dueScale);

  return (
    <div className="fill-column">
      <RootBar
        rootId={rootId}
        path={path}
        resolving={resolving}
        onRoot={onRoot}
        onDismissStale={() => onRoot(null)}
      />
      <div className="fill-scroll">
        <PerformanceView
          data={data}
          goals={goals}
          records={records}
          range={range}
          goalId={goalId}
          rootId={effectiveRoot}
          burnScale={data.burnGranularity}
          onBurnScaleChange={setBurnScale}
          onRangeChange={setRange}
          onGoalChange={setGoalId}
          onRootChange={onRoot}
          dueScale={data.dueGranularity}
          onDueScaleChange={setDueScale}
        />
      </div>
    </div>
  );
}
