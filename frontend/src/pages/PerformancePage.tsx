// The Performance page: store reads + scope state, rendering delegated to
// the view. Zero fetches — tasks, goals, intervals, and the catalog are
// all resident store slices (docs/weorc-ui.md §11, Data). The scope is the
// URL: `?root=`, `?goal=` and `?from=`/`?to=` are the state (shareable,
// back-safe, refresh-safe), the RootBar above carries exit/stepping/stale,
// and the toolbar's Focus control is the way in — charts have no rows for
// the per-row button tree and kanban root from.

import { PerformanceView } from "@/components/PerformanceView";
import { RootBar } from "@/components/RootBar";
import { useGoals, useTasks } from "@/lib/store";
import { useRootParam } from "@/lib/rootParam";
import { rootState } from "@/lib/views";
import { usePerformanceScope } from "@/lib/performanceScope";
import { usePerformanceData } from "@/lib/usePerformanceData";

export default function PerformancePage() {
  const records = useTasks();
  const goals = useGoals();
  const { goalId, setGoalId, range, setRange } = usePerformanceScope(goals);
  const [rootId, onRoot] = useRootParam();
  const { path, resolving } = rootState(records, rootId);
  // A root the load doesn't contain is not a root: full world + the
  // RootBar's stale notice, never reads that disagree with the URL.
  const effectiveRoot = resolving ? rootId : null;
  const data = usePerformanceData(range, goalId, effectiveRoot);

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
          onRangeChange={setRange}
          onGoalChange={setGoalId}
          onRootChange={onRoot}
        />
      </div>
    </div>
  );
}
