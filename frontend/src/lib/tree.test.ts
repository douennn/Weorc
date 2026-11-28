import { describe, expect, it } from "vitest";
import { buildTree } from "./tree";
import type { TaskRecord } from "@/lib/types";

function record(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
    parent_id: undefined,
    description: undefined,
    status_id: "s",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    size_id: undefined,
    size_name: undefined,
    points_total: undefined,
    start_date: undefined,
    due_date: undefined,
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

describe("buildTree", () => {
  it("nests children under their parents in position order", () => {
    const parent = record({ id: "p", title: "parent", position: "0000000010" });
    const first = record({ id: "c1", title: "child 1", parent_id: "p", position: "0000000020" });
    const second = record({ id: "c2", title: "child 2", parent_id: "p", position: "0000000010" });
    const other = record({ id: "o", title: "other root", position: "0000000030" });

    const tree = buildTree([parent, first, second, other]);

    expect(tree.map((n) => n.task.id)).toEqual(["p", "o"]);
    expect(tree[0]!.children.map((n) => n.task.id)).toEqual(["c2", "c1"]);
  });

  it("returns an empty tree for an empty list", () => {
    expect(buildTree([])).toEqual([]);
  });
});
