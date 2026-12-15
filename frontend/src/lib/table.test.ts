import { describe, expect, it } from "vitest";
import type { ColumnId } from "./table";
import {
  activeColumns,
  colWidth,
  COLUMN_DEFS,
  compareTasks,
  contentFiltersActive,
  cycleSort,
  DEFAULT_COLUMN_PREFS,
  DEFAULT_FILTERS,
  flattenVisible,
  matchesQuery,
  minColumnWidth,
  MIN_TABLE_WIDTH,
  minTableWidth,
  planColumnWidths,
  sizeLetterFor,
  sizeSortRank,
  statusSortRank,
  taskPasses,
  TRAILING_FRAME,
  type FilterSet,
  type SortState,
} from "./table";
import { buildTree } from "./tree";
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";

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

const STATUSES: Status[] = [
  { id: "todo", name: "Todo", type: "open", rank: 1, blocking: false },
  { id: "doing", name: "Doing", type: "open", rank: 2, blocking: false },
  { id: "done", name: "Done", type: "done", rank: 3, blocking: false },
  { id: "hold", name: "On hold", type: "open", rank: 4, blocking: true },
];

const SIZES: Size[] = [
  { id: "sz-s", name: "S", points: 1 },
  { id: "sz-m", name: "M", points: 2 },
  { id: "sz-l", name: "L", points: 8 },
  { id: "sz-xl", name: "XL", points: 32 },
];

const GOAL_HOME: Goal = { id: "g-home", name: "Home", color: "#4caf50" };
const GOAL_WORK: Goal = { id: "g-work", name: "Work", color: "#0ea5e9" };

const STATUS_RANK = statusSortRank(STATUSES);
const SIZE_RANK = sizeSortRank(SIZES);
const TODAY = "2026-10-06";

function filters(overrides: Partial<FilterSet> = {}): FilterSet {
  return { ...DEFAULT_FILTERS, ...overrides };
}

function flatten(tasks: TaskRecord[], opts: Partial<Parameters<typeof flattenVisible>[1]> = {}) {
  return flattenVisible(buildTree(tasks), {
    collapse: new Set<string>(),
    query: "",
    filters: DEFAULT_FILTERS,
    sort: null,
    statusRank: STATUS_RANK,
    sizeRank: SIZE_RANK,
    today: TODAY,
    ...opts,
  });
}

const ids = (rows: { task: TaskRecord }[]) => rows.map((r) => r.task.id);

describe("flattenVisible — structure", () => {
  it("emits depth, hasChildren, and expanded for the default view", () => {
    const rows = flatten([
      record({ id: "p", title: "parent" }),
      record({ id: "c", title: "child", parent_id: "p", position: "0000000020" }),
    ]);
    expect(rows).toEqual([
      { task: expect.objectContaining({ id: "p" }), depth: 0, hasChildren: true, expanded: true },
      { task: expect.objectContaining({ id: "c" }), depth: 1, hasChildren: false, expanded: true },
    ]);
  });

  it("keeps tree position order when no sort is active", () => {
    const rows = flatten([
      record({ id: "b", title: "beta", position: "0000000020" }),
      record({ id: "a", title: "alpha", position: "0000000010" }),
    ]);
    expect(ids(rows)).toEqual(["a", "b"]);
  });

  it("hides the children of a collapsed parent and marks it collapsed", () => {
    const rows = flatten(
      [
        record({ id: "p", title: "parent" }),
        record({ id: "c", title: "child", parent_id: "p", position: "0000000020" }),
      ],
      { collapse: new Set(["p"]) },
    );
    expect(ids(rows)).toEqual(["p"]);
    expect(rows[0]!.expanded).toBe(false);
  });
});

describe("flattenVisible — search", () => {
  const tasks = [
    record({ id: "p", title: "Kitchen reno" }),
    record({ id: "match", title: "Pick tile samples", parent_id: "p", position: "0000000020" }),
    record({ id: "other", title: "Walk the dog", position: "0000000030" }),
  ];

  it("matches case-insensitively and hides non-matching siblings", () => {
    expect(ids(flatten(tasks, { query: "TILE" }))).toEqual(["p", "match"]);
  });

  it("force-expands a collapsed ancestor of a match", () => {
    const rows = flatten(tasks, { query: "tile", collapse: new Set(["p"]) });
    expect(ids(rows)).toEqual(["p", "match"]);
    expect(rows[0]!.expanded).toBe(true);
  });

  it("matches nothing → empty row set", () => {
    expect(flatten(tasks, { query: "zzz" })).toEqual([]);
  });

  it("matchesQuery: empty query matches everything", () => {
    expect(matchesQuery(record({ id: "x", title: "Anything" }), "  ")).toBe(true);
  });
});

describe("flattenVisible — filters", () => {
  const tasks = [
    record({ id: "root", title: "Project", status_id: "todo" }),
    record({ id: "doing-1", title: "Write spec", parent_id: "root", position: "0000000020", status_id: "doing" }),
    record({ id: "todo-1", title: "Buy milk", position: "0000000040", status_id: "todo", priority: 2 }),
    record({ id: "done-1", title: "Old chore", position: "0000000050", status_id: "done", is_display_done: true }),
  ];

  it("OR within a dimension; parents of matches stay as context", () => {
    const rows = flatten(tasks, { filters: filters({ statuses: ["doing"] }) });
    expect(ids(rows)).toEqual(["root", "doing-1"]);
  });

  it("AND across dimensions", () => {
    const rows = flatten(tasks, { filters: filters({ statuses: ["todo"], priority: [2] }) });
    expect(ids(rows)).toEqual(["todo-1"]);
  });

  it("goals filter by id", () => {
    const rows = flatten(
      [
        record({ id: "a", title: "Home task", goals: [GOAL_HOME] }),
        record({ id: "b", title: "Work task", position: "0000000020", goals: [GOAL_WORK] }),
      ],
      { filters: filters({ goals: ["g-work"] }) },
    );
    expect(ids(rows)).toEqual(["b"]);
  });

  it("size filter by id", () => {
    const rows = flatten(
      [
        record({ id: "a", title: "small", size_id: "sz-s", size_name: "S" }),
        record({ id: "b", title: "large", position: "0000000020", size_id: "sz-l", size_name: "L" }),
      ],
      { filters: filters({ size: ["sz-l"] }) },
    );
    expect(ids(rows)).toEqual(["b"]);
  });

  it("due windows: overdue / today / week / none against an injected today", () => {
    const tasks = [
      record({ id: "late", title: "late", due_date: "2026-10-05" }),
      record({ id: "now", title: "now", position: "0000000020", due_date: "2026-10-06" }),
      record({ id: "soon", title: "soon", position: "0000000030", due_date: "2026-10-12" }),
      record({ id: "far", title: "far", position: "0000000040", due_date: "2026-10-20" }),
      record({ id: "none", title: "none", position: "0000000050" }),
    ];
    expect(ids(flatten(tasks, { filters: filters({ dueWindow: "overdue" }) }))).toEqual(["late"]);
    expect(ids(flatten(tasks, { filters: filters({ dueWindow: "today" }) }))).toEqual(["now"]);
    expect(ids(flatten(tasks, { filters: filters({ dueWindow: "week" }) }))).toEqual(["now", "soon"]);
    expect(ids(flatten(tasks, { filters: filters({ dueWindow: "none" }) }))).toEqual(["none"]);
  });

  it("inboxOnly narrows to the derived untriaged fact", () => {
    const tasks = [
      record({ id: "in", title: "in", in_inbox: true }),
      record({ id: "out", title: "out", position: "0000000020" }),
    ];
    expect(ids(flatten(tasks, { filters: filters({ inboxOnly: true }) }))).toEqual(["in"]);
  });

  it("progressWindow narrows parents by the computed fact; leaves never match", () => {
    const tasks = [
      record({ id: "fresh", title: "fresh", done_count: 0, total_count: 3 }),
      record({ id: "mid", title: "mid", position: "0000000020", done_count: 1, total_count: 3 }),
      record({ id: "full", title: "full", position: "0000000030", done_count: 3, total_count: 3 }),
      record({ id: "leaf", title: "leaf", position: "0000000040" }),
    ];
    expect(ids(flatten(tasks, { filters: filters({ progressWindow: "untouched" }) }))).toEqual(["fresh"]);
    expect(ids(flatten(tasks, { filters: filters({ progressWindow: "started" }) }))).toEqual(["mid"]);
    expect(ids(flatten(tasks, { filters: filters({ progressWindow: "complete" }) }))).toEqual(["full"]);
  });

  it("spanWindow reads span_end; no-span matches leaves and undated parents", () => {
    const tasks = [
      record({ id: "old", title: "old", span_end: "2026-10-01" }),
      record({ id: "now", title: "now", position: "0000000020", span_end: TODAY }),
      record({ id: "soon", title: "soon", position: "0000000030", span_end: "2026-10-10" }),
      record({ id: "leaf", title: "leaf", position: "0000000040" }),
    ];
    expect(ids(flatten(tasks, { filters: filters({ spanWindow: "overdue" }) }))).toEqual(["old"]);
    expect(ids(flatten(tasks, { filters: filters({ spanWindow: "today" }) }))).toEqual(["now"]);
    expect(ids(flatten(tasks, { filters: filters({ spanWindow: "week" }) }))).toEqual(["now", "soon"]);
    expect(ids(flatten(tasks, { filters: filters({ spanWindow: "none" }) }))).toEqual(["leaf"]);
  });

  it("showCompleted=false hides a done leaf but keeps a done parent of an open child", () => {
    const rows = flatten(
      [
        record({ id: "done-p", title: "done parent", status_id: "done", status_type: "done", is_own_done: true, is_display_done: true }),
        record({ id: "open-c", title: "open child", parent_id: "done-p", position: "0000000020" }),
        record({ id: "done-leaf", title: "done leaf", position: "0000000030", status_id: "done", status_type: "done", is_own_done: true, is_display_done: true }),
      ],
      { filters: filters({ showCompleted: false }) },
    );
    expect(ids(rows)).toEqual(["done-p", "open-c"]);
  });

  it("showCompleted reads the own status — a display-done parent of done children stays", () => {
    const rows = flatten(
      [
        record({ id: "p", title: "ready parent", ready_to_complete: true, is_display_done: true, status_display: "Done" }),
        record({
          id: "c",
          title: "done child",
          parent_id: "p",
          position: "0000000020",
          status_id: "done",
          status_type: "done",
          is_own_done: true,
          is_display_done: true,
        }),
      ],
      { filters: filters({ showCompleted: false }) },
    );
    expect(ids(rows)).toEqual(["p"]);
  });

  it("showCompleted is a persisted preference: collapse still applies with it off", () => {
    const rows = flatten(
      [
        record({ id: "p", title: "parent" }),
        record({ id: "c", title: "child", parent_id: "p", position: "0000000020" }),
      ],
      { filters: filters({ showCompleted: false }), collapse: new Set(["p"]) },
    );
    expect(ids(rows)).toEqual(["p"]);
    expect(rows[0]!.expanded).toBe(false);
  });

  it("content filters force-expand; showCompleted alone does not", () => {
    expect(contentFiltersActive(filters())).toBe(false);
    expect(contentFiltersActive(filters({ showCompleted: false }))).toBe(false);
    expect(contentFiltersActive(filters({ statuses: ["todo"] }))).toBe(true);
    expect(contentFiltersActive(filters({ dueWindow: "today" }))).toBe(true);
  });

  it("taskPasses: empty filters pass everything", () => {
    expect(taskPasses(record({ id: "x", title: "x" }), DEFAULT_FILTERS, TODAY)).toBe(true);
  });
});

describe("compareTasks / flatten sort", () => {
  const sort = (key: SortState["key"], dir: SortState["dir"] = "asc"): SortState => ({ key, dir });

  it("nulls sort last in both directions", () => {
    const withP = record({ id: "a", title: "a", priority: 3 });
    const without = record({ id: "b", title: "b" });
    expect(compareTasks(withP, without, sort("priority"), STATUS_RANK, SIZE_RANK)).toBeLessThan(0);
    expect(compareTasks(without, withP, sort("priority"), STATUS_RANK, SIZE_RANK)).toBeGreaterThan(0);
    expect(compareTasks(without, withP, sort("priority", "desc"), STATUS_RANK, SIZE_RANK)).toBeGreaterThan(0);
  });

  it("priority asc puts p1 first", () => {
    const p2 = record({ id: "a", title: "a", priority: 2 });
    const p1 = record({ id: "b", title: "b", priority: 1 });
    expect(compareTasks(p2, p1, sort("priority"), STATUS_RANK, SIZE_RANK)).toBeGreaterThan(0);
  });

  it("status sorts by rank", () => {
    const hold = record({ id: "a", title: "a", status_id: "hold" });
    const todo = record({ id: "b", title: "b", status_id: "todo" });
    expect(compareTasks(todo, hold, sort("status"), STATUS_RANK, SIZE_RANK)).toBeLessThan(0);
  });

  it("size sorts by effort hours (S < M < L < XL)", () => {
    const xl = record({ id: "a", title: "a", size_id: "sz-xl" });
    const s = record({ id: "b", title: "b", size_id: "sz-s" });
    expect(compareTasks(xl, s, sort("size"), STATUS_RANK, SIZE_RANK)).toBeGreaterThan(0);
  });

  it("title sorts case-insensitively; ties fall back to position", () => {
    const b = record({ id: "a", title: "Beta", position: "0000000010" });
    const a = record({ id: "b", title: "alpha", position: "0000000020" });
    expect(compareTasks(b, a, sort("title"), STATUS_RANK, SIZE_RANK)).toBeGreaterThan(0);
  });

  it("sorts each sibling group independently", () => {
    const rows = flatten(
      [
        record({ id: "pz", title: "zeta parent", position: "0000000010" }),
        record({ id: "pa", title: "alpha parent", position: "0000000020" }),
        record({ id: "z1", title: "zulu", parent_id: "pz", position: "0000000010" }),
        record({ id: "a1", title: "alpha", parent_id: "pz", position: "0000000020" }),
      ],
      { sort: sort("title") },
    );
    expect(ids(rows)).toEqual(["pa", "pz", "a1", "z1"]);
  });

  it("sizeLetterFor buckets a point sum to the nearest letter, ties up, clamped", () => {
    const catalog: Size[] = [
      { id: "s", name: "S", points: 2 },
      { id: "m", name: "M", points: 3 },
      { id: "l", name: "L", points: 5 },
      { id: "xl", name: "XL", points: 8 },
    ];
    expect(sizeLetterFor(2, catalog)).toBe("S"); // exact
    expect(sizeLetterFor(4, catalog)).toBe("L"); // tie between M(3) and L(5) rounds up
    expect(sizeLetterFor(1, catalog)).toBe("S"); // clamps low
    expect(sizeLetterFor(100, catalog)).toBe("XL"); // clamps high
    expect(sizeLetterFor(5, [])).toBeNull(); // no catalog, no invented letter

    // The micro-slot: with XS=1 in the catalog a one-point sum lands XS (the default catalog's
    // fifth size; the sum is never 0 — an unsized subtree reads NULL, not zero).
    const withXS = [{ id: "xs", name: "XS", points: 1 }, ...catalog];
    expect(sizeLetterFor(1, withXS)).toBe("XS");
    expect(sizeLetterFor(2, withXS)).toBe("S");
  });

  it("cycleSort walks unsorted → asc → desc → unsorted, resetting on key change", () => {
    expect(cycleSort(null, "title")).toEqual({ key: "title", dir: "asc" });
    expect(cycleSort({ key: "title", dir: "asc" }, "title")).toEqual({ key: "title", dir: "desc" });
    expect(cycleSort({ key: "title", dir: "desc" }, "title")).toBeNull();
    expect(cycleSort({ key: "title", dir: "desc" }, "due")).toEqual({ key: "due", dir: "asc" });
  });
});

describe("column config", () => {
  it("defaults to the eight columns in canonical order", () => {
    expect(activeColumns(DEFAULT_COLUMN_PREFS).map((c) => c.id)).toEqual([
      "title",
      "status",
      "priority",
      "size",
      "due",
      "progress",
      "span",
      "goals",
    ]);
  });

  it("toggled extras join in canonical position, not at the end", () => {
    const cols = activeColumns({ ...DEFAULT_COLUMN_PREFS, completed: true, progress: false, span: false });
    expect(cols.map((c) => c.id)).toEqual(["title", "status", "priority", "size", "due", "goals", "completed"]);
  });

  it("sortable mapping: declared keys only; goals is not sortable", () => {
    const byId = new Map(activeColumns(DEFAULT_COLUMN_PREFS).map((c) => [c.id, c]));
    expect(byId.get("title")?.sortable).toBe("title");
    expect(byId.get("status")?.sortable).toBe("status");
    expect(byId.get("priority")?.sortable).toBe("priority");
    expect(byId.get("size")?.sortable).toBe("size");
    expect(byId.get("due")?.sortable).toBe("due");
    expect(byId.get("progress")?.sortable).toBe("progress");
    expect(byId.get("span")?.sortable).toBe("span");
    expect(byId.get("goals")?.sortable).toBeNull();
  });

  it("defaults keep showCompleted on", () => {
    expect(DEFAULT_FILTERS.showCompleted).toBe(true);
  });
});

describe("flattenVisible — combined", () => {
  it("query + content filter + sort stack: only matches under the filter, sorted, force-expanded", () => {
    const rows = flatten(
      [
        record({ id: "p", title: "Alpha project", position: "0000000010", status_id: "todo" }),
        record({ id: "z", title: "Zulu child", parent_id: "p", position: "0000000020", status_id: "doing" }),
        record({ id: "a", title: "Alpha child", parent_id: "p", position: "0000000030", status_id: "doing" }),
        record({ id: "other", title: "Beta thing", position: "0000000040", status_id: "doing" }),
      ],
      { query: "alpha", filters: filters({ statuses: ["doing"] }), sort: { key: "title", dir: "asc" } },
    );
    // "Alpha project" is todo → filtered out, but its doing child matches and
    // keeps the parent as context; "Beta thing" misses the query.
    expect(rows.map((r) => r.task.id)).toEqual(["p", "a"]);
    expect(rows[0]!.expanded).toBe(true); // force-expanded by the filter
  });

  it("progress sort orders by fraction done with leaves last", () => {
    const quarter = record({ id: "q", title: "q", done_count: 1, total_count: 4 });
    const half = record({ id: "h", title: "h", done_count: 1, total_count: 2 });
    const leaf = record({ id: "l", title: "l" });
    expect(compareTasks(quarter, half, { key: "progress", dir: "asc" }, STATUS_RANK, SIZE_RANK)).toBeLessThan(0); // 0.25 before 0.5
    expect(compareTasks(leaf, half, { key: "progress", dir: "asc" }, STATUS_RANK, SIZE_RANK)).toBeGreaterThan(0);
    // Desc inverts; the leaf still trails.
    expect(compareTasks(leaf, half, { key: "progress", dir: "desc" }, STATUS_RANK, SIZE_RANK)).toBeGreaterThan(0);
  });

  it("span sort orders by the span's end with absent spans last", () => {
    const early = record({ id: "e", title: "e", span_end: "2026-10-01" });
    const late = record({ id: "l", title: "l", span_end: "2026-11-01" });
    const none = record({ id: "n", title: "n" });
    expect(compareTasks(early, late, { key: "span", dir: "asc" }, STATUS_RANK, SIZE_RANK)).toBeLessThan(0);
    expect(compareTasks(none, early, { key: "span", dir: "asc" }, STATUS_RANK, SIZE_RANK)).toBeGreaterThan(0);
  });
});

describe("flattenVisible — pinned creates", () => {
  const tasks = [
    record({ id: "p", title: "Kitchen reno", position: "0000000010" }),
    record({ id: "fresh", title: "Grout colour", parent_id: "p", position: "0000000020" }),
    record({ id: "other", title: "Walk the dog", position: "0000000030" }),
  ];

  it("a pinned row survives a query that hides it, with its ancestors as context", () => {
    const rows = flatten(tasks, { query: "tile", pinned: new Set(["fresh"]) });
    expect(ids(rows)).toEqual(["p", "fresh"]);
    // Only the pinned row wears the flag — the ancestor is context, not a pin.
    expect(rows.map((r) => r.pinned)).toEqual([undefined, true]);
  });

  it("a row the predicate already passes never wears the pin flag", () => {
    const rows = flatten(tasks, { query: "grout", pinned: new Set(["fresh"]) });
    expect(ids(rows)).toEqual(["p", "fresh"]);
    expect(rows[0]!.pinned).toBeUndefined();
    expect(rows[1]!.pinned).toBeUndefined();
  });

  it("a pinned row survives a content filter", () => {
    const rows = flatten(tasks, { filters: filters({ statuses: ["doing"] }), pinned: new Set(["fresh"]) });
    expect(ids(rows)).toEqual(["p", "fresh"]);
  });

  it("rows nobody pinned still obey the predicate", () => {
    expect(ids(flatten(tasks, { query: "tile" }))).toEqual([]);
    expect(ids(flatten(tasks, { query: "tile", pinned: new Set(["fresh"]) }))).not.toContain("other");
  });
});

describe("column widths (resize math)", () => {
  const statusDef = COLUMN_DEFS.find((c) => c.id === "status")!;
  const titleDef = COLUMN_DEFS.find((c) => c.id === "title")!;

  it("colWidth: the user's width wins; fixed defaults pass through; flex stays undefined", () => {
    expect(colWidth(statusDef, {})).toBe(132);
    expect(colWidth(titleDef, {})).toBeUndefined();
    expect(colWidth(statusDef, { status: 200 })).toBe(200);
    // A resized flex column becomes fixed.
    expect(colWidth(titleDef, { title: 420 })).toBe(420);
  });

  it("minTableWidth: frames + effective widths, flex at its estimate, floor MIN_TABLE_WIDTH", () => {
    const columns = [titleDef, statusDef];
    // Both frames, at the real defaults: the leading column's 158px and the shared
    // TRAILING_FRAME; restating either here is how a test starts describing a different table.
    const frames = 158 + TRAILING_FRAME;
    // title flexes (260 estimate), status fixed: 260 + 132 + frames, under
    // the scroll floor.
    expect(minTableWidth(columns, {})).toBe(MIN_TABLE_WIDTH);
    // A wide resize pushes past the floor: 900 + 132 + frames.
    expect(minTableWidth(columns, { title: 900 })).toBe(900 + 132 + frames);
  });

  it("minColumnWidth: the title floor is wider than every other column's", () => {
    expect(minColumnWidth("title")).toBeGreaterThan(minColumnWidth("status"));
    expect(minColumnWidth("status")).toBeGreaterThan(0);
  });

  // planColumnWidths is the resize-neighbour fix: the browser gives any surplus between the
  // table width and the colgroup sum to every column, so the widths must sum EXACTLY; fixed columns hold and flex ones split the remainder — a drag on one column can't move another.
  describe("planColumnWidths — the sum always equals the table width", () => {
    const priorityDef = COLUMN_DEFS.find((c) => c.id === "priority")!;
    const goalsDef = COLUMN_DEFS.find((c) => c.id === "goals")!;
    const LEADING = 96;
    const sum = (plan: Map<ColumnId, number>) => [...plan.values()].reduce((s, w) => s + w, 0);
    const flexShare = (plan: Map<ColumnId, number>, id: ColumnId) => plan.get(id)!;
    const fixedShare = (plan: Map<ColumnId, number>, id: ColumnId) => plan.get(id)!;

    it("fixed columns hold; flex columns absorb the remainder, rounding to an exact sum", () => {
      const columns = [titleDef, statusDef, priorityDef, goalsDef];
      // tableWidth is the WHOLE table — frames included, the way the component builds it —
      // while planColumnWidths returns only the field columns, so it sums to tableWidth minus the frames.
      const FRAMES = 96 + TRAILING_FRAME;
      const tableWidth = FRAMES + 132 + 92 + 260 + 160;
      const plan = planColumnWidths(columns, {}, tableWidth, LEADING);

      // Fixed columns are untouched.
      expect(fixedShare(plan, "status")).toBe(132);
      expect(fixedShare(plan, "priority")).toBe(92);
      // The flex columns sit exactly at their minimums — zero slack.
      expect(flexShare(plan, "title")).toBe(260);
      expect(flexShare(plan, "goals")).toBe(160);
      expect(sum(plan)).toBe(tableWidth - FRAMES);
    });

    it("a user resize on one column moves ONLY that column — neighbours hold", () => {
      const columns = [titleDef, statusDef, priorityDef, goalsDef];
      // Room above the minimums so the flex columns have something to give.
      const tableWidth = 1200;
      const before = planColumnWidths(columns, {}, tableWidth, LEADING);
      const after = planColumnWidths(columns, { status: 300 }, tableWidth, LEADING);

      expect(after.get("status")).toBe(300);
      // The fixed neighbour is byte-identical.
      expect(after.get("priority")).toBe(before.get("priority"));
      // Flex columns give up exactly the 168px the drag took, and the sum
      // stays exact so no slack reaches any neighbour.
      expect(sum(after)).toBe(sum(before));
      expect(flexShare(after, "title") + flexShare(after, "goals")).toBe(
        flexShare(before, "title") + flexShare(before, "goals") - 168,
      );
    });

    it("a measured cell box (padding included) replaces the declared width", () => {
      const columns = [titleDef, statusDef, goalsDef];
      const measured = new Map<ColumnId, number>([["status", 156]]); // 132 + 24 padding
      const tableWidth = 1000;
      const plan = planColumnWidths(columns, {}, tableWidth, LEADING, measured);

      // The measured box wins over the declared 132.
      expect(plan.get("status")).toBe(156);
      expect(sum(plan)).toBe(tableWidth - (LEADING + TRAILING_FRAME));
    });

    it("rounding the last flex column keeps the sum exact", () => {
      const columns = [titleDef, statusDef, goalsDef];
      // An odd remainder that can't divide evenly between two flex columns
      // — the last one absorbs the rounding so nothing is lost.
      for (const tableWidth of [997, 1001, 1003, 1011]) {
        const plan = planColumnWidths(columns, {}, tableWidth, LEADING);
        expect(sum(plan)).toBe(tableWidth - (LEADING + TRAILING_FRAME));
      }
    });
  });
});
