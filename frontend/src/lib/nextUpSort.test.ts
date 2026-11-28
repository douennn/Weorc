import { describe, expect, it } from "vitest";
import { NEXT_UP_SORTS, sortNextUp, type NextUpSort } from "@/lib/nextUpSort";
import { statusSortRank } from "@/lib/table";
import type { Status, TaskRecord } from "@/lib/types";

// The Next-up picker's comparator: ladder = untouched, the chosen key
// governs alone, unset values last in BOTH directions, ties keep the
// server's sequence (stability is what makes Ladder the fallback rung).

function task(overrides: Partial<TaskRecord> & { id: string }): TaskRecord {
  return {
    title: overrides.id,
    status_id: "s-todo",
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

const statuses: Status[] = [
  { id: "s-todo", name: "Todo", type: "open", rank: 0, blocking: false },
  { id: "s-doing", name: "Doing", type: "open", rank: 1, blocking: false },
  { id: "s-done", name: "Done", type: "done", rank: 2, blocking: true },
];
const rank = statusRankFor();

function statusRankFor() {
  return statusSortRank(statuses);
}

const ids = (rows: TaskRecord[]) => rows.map((r) => r.id);

describe("sortNextUp", () => {
  it("ladder (null) returns the server's order untouched — same array", () => {
    const ladder = [task({ id: "b" }), task({ id: "a" })];
    expect(sortNextUp(ladder, null, rank)).toBe(ladder);
  });

  it("due: earliest first, undated last; desc flips the dated order but never lifts the undated", () => {
    const rows = [task({ id: "undated" }), task({ id: "late", due_date: "2026-12-01" }), task({ id: "early", due_date: "2026-11-01" })];
    expect(ids(sortNextUp(rows, { key: "due", dir: "asc" }, rank))).toEqual(["early", "late", "undated"]);
    expect(ids(sortNextUp(rows, { key: "due", dir: "desc" }, rank))).toEqual(["late", "early", "undated"]);
  });

  it("priority: p1 first on asc, unset last in both directions", () => {
    const rows = [task({ id: "p2", priority: 2 }), task({ id: "none" }), task({ id: "p1", priority: 1 })];
    expect(ids(sortNextUp(rows, { key: "priority", dir: "asc" }, rank))).toEqual(["p1", "p2", "none"]);
    expect(ids(sortNextUp(rows, { key: "priority", dir: "desc" }, rank))).toEqual(["p2", "p1", "none"]);
  });

  it("size reads points_total (the ladder's size rung), unset last", () => {
    const rows = [task({ id: "xl", points_total: 8 }), task({ id: "bare" }), task({ id: "s", points_total: 2 })];
    expect(ids(sortNextUp(rows, { key: "size", dir: "asc" }, rank))).toEqual(["s", "xl", "bare"]);
  });

  it("status follows the catalog's rank order", () => {
    const rows = [task({ id: "done", status_id: "s-done" }), task({ id: "doing", status_id: "s-doing" })];
    expect(ids(sortNextUp(rows, { key: "status", dir: "asc" }, rank))).toEqual(["doing", "done"]);
  });

  it("title: case-insensitive A–Z, Z–A on desc", () => {
    const rows = [task({ id: "x", title: "beta" }), task({ id: "y", title: "Alpha" })];
    expect(ids(sortNextUp(rows, { key: "title", dir: "asc" }, rank))).toEqual(["y", "x"]);
    expect(ids(sortNextUp(rows, { key: "title", dir: "desc" }, rank))).toEqual(["x", "y"]);
  });

  it("equal keys keep the ladder's sequence — the sort is stable", () => {
    const rows = [task({ id: "ladder-first", priority: 1 }), task({ id: "ladder-second", priority: 1 })];
    expect(ids(sortNextUp(rows, { key: "priority", dir: "asc" }, rank))).toEqual(["ladder-first", "ladder-second"]);
  });

  it("every picker key ships with a canonical asc direction", () => {
    for (const s of NEXT_UP_SORTS) {
      expect(s.asc.length).toBeGreaterThan(0);
      expect(s.desc.length).toBeGreaterThan(0);
      expect(s.asc).not.toBe(s.desc);
    }
    const sort: NextUpSort = { key: "due", dir: "asc" };
    expect(sort.dir).toBe("asc");
  });
});
