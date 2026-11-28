import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import type { TaskRecord } from "@/lib/types";
import {
  classifyCompletionError,
  deriveMoveOptions,
  resolveIndent,
  resolveOutdent,
  resolveTreeDrop,
} from "./actions";

function makeRecord(over: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "01T1",
    title: "Task",
    status_id: "01JT1",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    in_inbox: false,
    position: "0000000010",
    created_at: "2026-10-04T10:00:00Z",
    updated_at: "2026-10-04T10:00:00Z",
    ready_to_complete: false,
    is_display_done: false,
    held: false,
    blocked: false,
    blockers: false,
    breadcrumbs: [],
    ...over,
  };
}

const TOP_LEVEL_DROP = "top-level-drop";

describe("classifyCompletionError", () => {
  it("routes the open_children conflict to the sweep prompt", () => {
    const err = new ApiError("open_children", "subtree still has open work");
    expect(classifyCompletionError(err)).toBe("open_children");
  });

  it("routes everything else to the toast path", () => {
    expect(classifyCompletionError(new ApiError("validation", "bad"))).toBe("error");
    expect(classifyCompletionError(new Error("network"))).toBe("error");
    expect(classifyCompletionError(undefined)).toBe("error");
  });
});

describe("resolveIndent / resolveOutdent", () => {
  const rootA = makeRecord({ id: "A", position: "0000000010" });
  const rootB = makeRecord({ id: "B", position: "0000000020" });
  const childB1 = makeRecord({ id: "B1", parent_id: "B", position: "0000000010" });
  const records = [rootA, rootB, childB1];

  it("indent nests under the previous sibling", () => {
    expect(resolveIndent(makeRecord({ id: "B", position: "0000000020" }), records)).toEqual({
      parent_id: "A",
    });
  });

  it("indent of the first sibling resolves to nothing", () => {
    expect(resolveIndent(rootA, records)).toBeNull();
  });

  it("outdent lifts to the grandparent, top level at the root", () => {
    expect(resolveOutdent(childB1, records)).toEqual({ parent_id: null });
    const grand = makeRecord({ id: "G", position: "0000000005" });
    const mid = makeRecord({ id: "M", parent_id: "G", position: "0000000010" });
    const leaf = makeRecord({ id: "L", parent_id: "M", position: "0000000010" });
    expect(resolveOutdent(leaf, [grand, mid, leaf])).toEqual({ parent_id: "G" });
  });

  it("outdent of a root resolves to nothing", () => {
    expect(resolveOutdent(rootA, records)).toBeNull();
  });
});

describe("resolveTreeDrop", () => {
  const root = makeRecord({ id: "R", position: "0000000010" });
  const child = makeRecord({ id: "C", parent_id: "R", position: "0000000010" });
  const grand = makeRecord({ id: "G", parent_id: "C", position: "0000000010" });
  const other = makeRecord({ id: "O", position: "0000000020" });
  const records = [root, child, grand, other];

  it("a drop on a sibling means move under it", () => {
    expect(resolveTreeDrop("C", "O", records, TOP_LEVEL_DROP)).toEqual({ parent_id: "O" });
  });

  it("the top-level strip outents to root — and is nothing for a root", () => {
    expect(resolveTreeDrop("C", TOP_LEVEL_DROP, records, TOP_LEVEL_DROP)).toEqual({ parent_id: null });
    expect(resolveTreeDrop("R", TOP_LEVEL_DROP, records, TOP_LEVEL_DROP)).toBeNull();
  });

  it("drops on self, on own descendants, or with nothing under resolve to nothing", () => {
    expect(resolveTreeDrop("C", "C", records, TOP_LEVEL_DROP)).toBeNull();
    expect(resolveTreeDrop("C", "G", records, TOP_LEVEL_DROP)).toBeNull(); // cycle guard
    expect(resolveTreeDrop("C", null, records, TOP_LEVEL_DROP)).toBeNull();
  });
});

describe("deriveMoveOptions", () => {
  const root = makeRecord({ id: "R", title: "Reno", position: "0000000010", breadcrumbs: [] });
  const child = makeRecord({
    id: "C",
    title: "Paint",
    parent_id: "R",
    position: "0000000010",
    breadcrumbs: ["Reno"],
  });
  const grand = makeRecord({
    id: "G",
    title: "Walls",
    parent_id: "C",
    position: "0000000010",
    breadcrumbs: ["Reno", "Paint"],
  });
  const other = makeRecord({
    id: "O",
    title: "Garden",
    position: "0000000020",
    breadcrumbs: [],
  });
  const records = [root, child, grand, other];

  it("blocks the dragged task's whole subtree and leads with top level", () => {
    const options = deriveMoveOptions(makeRecord({ id: "C", parent_id: "R" }), records);
    expect(options[0]).toEqual({ value: "", label: "Top level" });
    const values = options.map((o) => o.value);
    expect(values).not.toContain("C"); // never under itself
    expect(values).not.toContain("G"); // never under its own subtree
    expect(values).toContain("R");
    expect(values).toContain("O");
  });

  it("labels carry the breadcrumb path", () => {
    const options = deriveMoveOptions(makeRecord({ id: "C", parent_id: "R" }), records);
    expect(options.find((o) => o.value === "O")?.label).toBe("Garden");
  });
});
