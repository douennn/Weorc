// The Performance data seam's scope contract: `?root=` narrows the task
// set every series reads, the goal filter composes inside it (root AND
// goal — the scope rule), and neither touches the time window. The
// four-task fixture makes each step observable in stats.openNow:
// 4 (world) → 3 (root) → 2 (goal) → 1 (both).
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { lastDays } from "@/lib/performance";
import { resetStore, useAppStore } from "@/lib/store";
import { usePerformanceData } from "@/lib/usePerformanceData";
import type { Goal, TaskRecord } from "@/lib/types";

const G1: Goal = { id: "g1", name: "Deep work", color: "teal" };

function task(over: Partial<TaskRecord> & { id: string }): TaskRecord {
  return {
    title: over.id,
    status_id: "s-todo",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    position: "0.0",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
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

// World: P roots A (goal-tagged) and B; C is top-level with the goal.
// Every task open, so openNow is a pure count of whatever scope applies.
const TASKS: TaskRecord[] = [
  task({ id: "p" }),
  task({ id: "a", parent_id: "p", goals: [G1] }),
  task({ id: "b", parent_id: "p" }),
  task({ id: "c", goals: [G1] }),
];

beforeEach(() => {
  resetStore();
  const temporal = useAppStore.temporal.getState();
  temporal.pause();
  useAppStore.setState({ tasks: TASKS, goals: [G1], intervals: [], bootstrapped: true });
  temporal.resume();
});

describe("usePerformanceData — root × goal scope", () => {
  const render = (goalId: string | null, rootId: string | null) =>
    renderHook(
      ({ goalId, rootId }: { goalId: string | null; rootId: string | null }) =>
        usePerformanceData(lastDays(30), goalId, rootId),
      { initialProps: { goalId, rootId } },
    );

  it("the full world counts every open task", () => {
    const { result } = render(null, null);
    expect(result.current.stats.openNow).toBe(4);
    // No fixture task carries a due date or an interval — the new
    // planning metrics read the same scoped set as openNow.
    expect(result.current.unscheduled).toEqual({ undated: 4, unplanned: 4 });
    expect(result.current.dueIn7.count).toBe(0);
    expect(result.current.plannedPastDue).toBe(0);
  });

  it("the root scopes to the rooted subtree", () => {
    const { result } = render(null, "p");
    // p, a, b — the top-level c is out.
    expect(result.current.stats.openNow).toBe(3);
  });

  it("the goal filter scopes on its own", () => {
    const { result } = render("g1", null);
    // a, c — the untagged p and b are out.
    expect(result.current.stats.openNow).toBe(2);
  });

  it("root AND goal compose to the intersection", () => {
    const { result } = render("g1", "p");
    // a only: inside the subtree AND tagged.
    expect(result.current.stats.openNow).toBe(1);
    expect(result.current.unscheduled.undated).toBe(1);
  });
});
