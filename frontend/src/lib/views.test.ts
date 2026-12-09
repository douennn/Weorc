import { describe, expect, it } from "vitest";
import type { Goal, Status, TaskRecord } from "@/lib/types";
import { buildTree } from "@/lib/tree";
import {
  childrenNodes,
  findNode,
  flattenLeaves,
  goalStats,
  goalReviewRows,
  groupByColumn,
  resolveKanbanDrop,
  rootState,
  boardColumns,
  statusColor,
  themeSwatches,
  worldNodes,
} from "./views";

function record(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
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
    ...overrides,
  };
}

describe("world shapes", () => {
  const reno = record({ id: "reno", title: "Reno", position: "0000000010" });
  const tiles = record({ id: "tiles", title: "Tiles", parent_id: "reno", position: "0000000010" });
  const grout = record({ id: "grout", title: "Grout", parent_id: "tiles", position: "0000000010" });
  const tree = buildTree([reno, tiles, grout]);

  it("findNode searches depth-first", () => {
    expect(findNode(tree, "grout")?.task.title).toBe("Grout");
    expect(findNode(tree, "missing")).toBeUndefined();
  });

  it("worldNodes keeps the root itself in the tree view", () => {
    expect(worldNodes(tree, "tiles").map((n) => n.task.id)).toEqual(["tiles"]);
    expect(worldNodes(tree, null).map((n) => n.task.id)).toEqual(["reno"]);
  });

  it("an unknown root falls back to the full tree", () => {
    expect(worldNodes(tree, "missing").map((n) => n.task.id)).toEqual(["reno"]);
  });
});

describe("rootState", () => {
  const reno = record({ id: "reno", title: "Reno", position: "0000000010" });
  const tiles = record({ id: "tiles", title: "Tiles", parent_id: "reno", position: "0000000010" });
  const grout = record({ id: "grout", title: "Grout", parent_id: "tiles", position: "0000000010" });
  const records = [reno, tiles, grout];

  it("unrooted: an empty path and no resolution", () => {
    expect(rootState(records, null)).toEqual({ path: [], resolving: false });
  });

  it("a resolvable root walks parent links, root-inclusive and top-level-first", () => {
    const { path, resolving } = rootState(records, "grout");
    expect(path.map((r) => r.id)).toEqual(["reno", "tiles", "grout"]);
    expect(resolving).toBe(true);
  });

  it("the root IS its own single crumb", () => {
    const { path, resolving } = rootState(records, "reno");
    expect(path.map((r) => r.id)).toEqual(["reno"]);
    expect(resolving).toBe(true);
  });

  it("an unknown root does not resolve — and never renders a half path", () => {
    expect(rootState(records, "missing")).toEqual({ path: [], resolving: false });
  });

  it("a stale deep link (archived subtree) does not resolve", () => {
    // grout is in the URL but no longer in the load — the archived case.
    expect(rootState([reno, tiles], "grout")).toEqual({ path: [], resolving: false });
  });

  it("a parent cycle terminates instead of looping forever", () => {
    // The guard exists for termination, not path minimality: a cyclic
    // lineage still renders (finitely) rather than hanging the tree walk.
    // Path order is top-level-first — the cycle's other member leads.
    const a = record({ id: "a", title: "A", parent_id: "b", position: "0000000010" });
    const b = record({ id: "b", title: "B", parent_id: "a", position: "0000000010" });
    const { path } = rootState([a, b], "a");
    expect(path.map((r) => r.id)).toEqual(["b", "a"]);
  });
});

const statuses: Status[] = [
  { id: "todo", name: "Todo", type: "open", rank: 1, blocking: false },
  { id: "doing", name: "Doing", type: "open", rank: 2, blocking: false },
  { id: "done", name: "Done", type: "done", rank: 3, blocking: false },
  { id: "hold", name: "On hold", type: "open", rank: 4, blocking: true },
];

describe("boardColumns", () => {
  it("every status owns a column, ranked", () => {
    expect(boardColumns(statuses).map((s) => s.id)).toEqual(["todo", "doing", "done", "hold"]);
  });
});

describe("kanban world shapes", () => {
  const reno = record({ id: "reno", title: "Reno", position: "0000000010" });
  const tiles = record({ id: "tiles", title: "Tiles", parent_id: "reno", position: "0000000010" });
  const grout = record({ id: "grout", title: "Grout", parent_id: "tiles", position: "0000000010" });
  const tree = buildTree([reno, tiles, grout]);

  it("childrenNodes is the kanban world — the root's children, never the root itself", () => {
    expect(childrenNodes(tree, "tiles").map((n) => n.task.id)).toEqual(["grout"]);
    expect(childrenNodes(tree, null).map((n) => n.task.id)).toEqual(["reno"]);
  });

  it("an unknown root falls back to the full tree", () => {
    // The page's effectiveRoot guards before this — the fallback keeps the
    // helper total for direct callers instead of returning an empty board.
    expect(childrenNodes(tree, "missing").map((n) => n.task.id)).toEqual(["reno"]);
  });
});

describe("flattenLeaves + groupByColumn", () => {
  const reno = record({ id: "reno", title: "Reno", position: "0000000010" });
  const tiles = record({ id: "tiles", title: "Tiles", parent_id: "reno", position: "0000000010" });
  const grout = record({
    id: "grout",
    title: "Grout",
    parent_id: "tiles",
    position: "0000000010",
    status_id: "doing",
    status_name: "Doing",
    status_display: "Doing",
    status_type: "open",
  });
  const sink = record({ id: "sink", title: "Sink", parent_id: "reno", position: "0000000020" });
  const tree = buildTree([reno, tiles, grout, sink]);

  it("collects leaves in tree order — parents are not cards", () => {
    expect(flattenLeaves(tree).map((n) => n.task.id)).toEqual(["grout", "sink"]);
  });

  it("buckets leaves by their own work status, preserving order", () => {
    const grouped = groupByColumn(flattenLeaves(tree), boardColumns(statuses));
    expect(grouped.get("todo")?.map((n) => n.task.id)).toEqual(["sink"]);
    expect(grouped.get("doing")?.map((n) => n.task.id)).toEqual(["grout"]);
    expect(grouped.get("done")?.map((n) => n.task.id)).toEqual([]);
  });
});

describe("goalStats", () => {
  it("fractions display-done tagged tasks (the server's fact) and buckets them by status", () => {
    const tagged = { id: "g1", name: "Health", color: "#4caf50" };
    const a = record({ id: "a", title: "a", goals: [tagged] });
    const b = record({
      id: "b",
      title: "b",
      status_id: "done",
      status_name: "Done",
      status_display: "Done",
      status_type: "done",
      is_display_done: true,
      goals: [tagged],
    });
    const c = record({ id: "c", title: "c" }); // untagged

    const stats = goalStats([a, b, c], "g1");
    expect(stats.total).toBe(2);
    expect(stats.done).toBe(1);
    expect(stats.tagged.map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("goalReviewRows", () => {
  const garden: Goal = { id: "g1", name: "Garden", color: "#0f0" };
  const doneOverrides = {
    status_id: "done",
    status_name: "Done",
    status_display: "Done",
    status_type: "done",
    is_own_done: true,
    is_display_done: true,
    completed_at: "2026-10-03T00:00:00Z",
  } as const;

  it("emits the chains that lead to completed members — context ancestors, pruned siblings", () => {
    const home = record({ id: "home", title: "Home", position: "a0" }); // untagged ancestor
    const plant = record({
      id: "plant",
      title: "Plant",
      parent_id: "home",
      position: "a0",
      goals: [garden],
      ...doneOverrides,
    });
    const openTagged = record({ id: "open", title: "Open", parent_id: "home", position: "a1", goals: [garden] });
    const decoy = record({ id: "decoy", title: "Decoy", position: "b0" }); // untagged completion — never shown
    const decoyDone = record({ id: "decoy-done", title: "Elsewhere", parent_id: "decoy", position: "a0", ...doneOverrides });

    const rows = goalReviewRows([home, plant, openTagged, decoy, decoyDone], "g1");
    expect(rows.map((r) => `${r.depth}:${r.member ? "*" : ""}${r.task.title}`)).toEqual([
      "0:Home",
      "1:*Plant",
    ]);
  });

  it("is empty when nothing for the goal has completed", () => {
    const tagged = record({ id: "t1", title: "Tagged but open", goals: [garden] });
    expect(goalReviewRows([tagged], "g1")).toEqual([]);
  });
});

describe("resolveKanbanDrop", () => {
  const columns = boardColumns(statuses);
  const todo = columns.find((c) => c.id === "todo")!;
  const doing = columns.find((c) => c.id === "doing")!;
  const done = columns.find((c) => c.id === "done")!;

  it("drag-to-Done IS completion — even for a display-done card (the act is idempotent server-side)", () => {
    const open = record({ id: "a", title: "a", status_id: "todo" });
    expect(resolveKanbanDrop(open, done)).toEqual({ kind: "complete" });

    // A display-done card whose OWN status is still open — a parent whose
    // children all finished: the pick routes, it does not vanish.
    const finishedParent = record({ id: "p", title: "p", status_id: "doing", is_display_done: true });
    expect(resolveKanbanDrop(finishedParent, done)).toEqual({ kind: "complete" });

    // The same column is still nothing — a card dropped onto its own status.
    const finished = record({
      id: "b",
      title: "b",
      status_id: "done",
      status_name: "Done",
      status_display: "Done",
      status_type: "done",
      is_display_done: true,
    });
    expect(resolveKanbanDrop(finished, done)).toEqual({ kind: "none" });
  });

  it("other columns move the card's status; the same column is nothing", () => {
    const open = record({ id: "a", title: "a", status_id: "todo" });
    expect(resolveKanbanDrop(open, doing)).toEqual({ kind: "move", statusID: "doing" });
    expect(resolveKanbanDrop(open, todo)).toEqual({ kind: "none" });
    expect(resolveKanbanDrop(open, undefined)).toEqual({ kind: "none" });
  });

  it("the cancelled column moves the card — only done completes", () => {
    const open = record({ id: "a", title: "a", status_id: "todo" });
    const cancelled: Status = { id: "cancel", name: "Cancelled", type: "cancelled", rank: 9, blocking: false };
    expect(resolveKanbanDrop(open, cancelled)).toEqual({ kind: "move", statusID: "cancel" });
  });
});

describe("statusColor", () => {
  it("reads the decided palette — done green, cancelled gray, blocking orange, open blue", () => {
    expect(statusColor({ id: "s", name: "S", type: "done", rank: 1, blocking: false })).toBe("#40c057");
    expect(statusColor({ id: "s", name: "S", type: "cancelled", rank: 1, blocking: false })).toBe("#868e96");
    expect(statusColor({ id: "s", name: "S", type: "open", rank: 1, blocking: true })).toBe("#fd7e14");
    expect(statusColor({ id: "s", name: "S", type: "open", rank: 1, blocking: false })).toBe("#228be6");
    expect(statusColor(undefined)).toBe("#868e96");
  });

  it("reads backlog as violet — and the hold cue keeps its meaning when derived", () => {
    expect(statusColor({ id: "s", name: "S", type: "backlog", rank: 1, blocking: false })).toBe("#7950f2");
    expect(statusColor({ id: "s", name: "S", type: "backlog", rank: 1, blocking: true })).toBe("#fd7e14");
  });

  it("a custom color wins everywhere — over every derived cue", () => {
    expect(statusColor({ id: "s", name: "S", type: "done", rank: 1, blocking: false, color: "#12ab34" })).toBe("#12ab34");
    expect(statusColor({ id: "s", name: "S", type: "open", rank: 1, blocking: true, color: "#12ab34" })).toBe("#12ab34");
    expect(statusColor({ id: "s", name: "S", type: "backlog", rank: 1, blocking: false, color: "#12ab34" })).toBe("#12ab34");
    // An empty color is the derived default (the wire's clear convention).
    expect(statusColor({ id: "s", name: "S", type: "open", rank: 1, blocking: false, color: "" })).toBe("#228be6");
  });
});

describe("themeSwatches", () => {
  it("takes the …-6 step of every scale, skipping scales short of ten", () => {
    const colors = {
      full: ["#0", "#1", "#2", "#3", "#4", "#5", "#f00", "#7", "#8", "#9"],
      short: ["a", "b"],
      nonString: ["#0", "#1", "#2", "#3", "#4", "#5", 6],
    };
    expect(themeSwatches(colors)).toEqual(["#f00"]);
  });
});
