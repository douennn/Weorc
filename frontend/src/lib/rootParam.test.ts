import { describe, expect, it } from "vitest";
import type { TaskRecord } from "@/lib/types";
import { rootLocation, rootTarget } from "./rootParam";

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

const parent = record({ id: "p", title: "Reno" });
const child = record({ id: "c", title: "Tiles", parent_id: "p" });
const leaf = record({ id: "b", title: "Walk the dog" });
const records = [parent, child, leaf];

describe("rootTarget — where a view rooted at this task starts", () => {
  it("Tree roots at the task itself, leaf or not (the root row shows)", () => {
    expect(rootTarget("tree", parent, records)).toBe("p");
    expect(rootTarget("tree", child, records)).toBe("c");
    // A leaf is a visible root row in the tree — unlike the board.
    expect(rootTarget("tree", leaf, records)).toBe("b");
  });

  it("Kanban roots a parent at itself — its children are the cards", () => {
    expect(rootTarget("kanban", parent, records)).toBe("p");
  });

  it("Kanban roots a leaf at its parent — the root is never a card", () => {
    // A leaf root would render an empty board; the parent makes the leaf
    // itself a card (the board's re-root idiom, KanbanView's canReRoot).
    expect(rootTarget("kanban", child, records)).toBe("p");
  });

  it("Kanban roots a top-level leaf at the full world — no parent to take", () => {
    // null = no ?root= param: the leaf reads as a card among the other
    // top-level leaves instead of an empty board.
    expect(rootTarget("kanban", leaf, records)).toBeNull();
  });

  it("children read from the records the board draws from", () => {
    // The child archived away (live records only, archive cascades to the
    // subtree): the task now behaves as a leaf — exactly when a board
    // rooted at it would be empty.
    expect(rootTarget("kanban", parent, [parent, leaf])).toBeNull(); // parent has no parent → full world
    expect(rootTarget("kanban", child, [parent, child])).toBe("p"); // child's parent still live
  });
});

describe("rootLocation — a jump's URL", () => {
  it("builds the rooted path with the param encoded", () => {
    expect(rootLocation("tree", "p")).toBe("/tree?root=p");
    expect(rootLocation("kanban", "a b")).toBe("/kanban?root=a%20b");
  });

  it("null rootId is the full world — no param", () => {
    expect(rootLocation("tree", null)).toBe("/tree");
    expect(rootLocation("kanban", null)).toBe("/kanban");
  });
});
