// Shared dataset stubs for tests that reach the chrome layout: the layout's
// dataset loader calls all six dataset reads, and the bindings stub rejects
// on any unstubbed method (fail loudly, never silently answer).
// Values are the bindings' own results — the raw arrays and StatusLists —
// since the api client wraps them into the page shapes.
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";

export const TASK: TaskRecord = {
  id: "t1",
  title: "Water the plants",
  status_id: "s-todo",
  status_name: "Todo",
  status_display: "Todo",
  status_type: "open",
  is_own_done: false,
  in_inbox: false,
  position: "a0",
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  ready_to_complete: false,
  is_display_done: false,
  held: false,
  blocked: false,
  blockers: false,
  breadcrumbs: [],
};

export const GOAL: Goal = { id: "g1", name: "garden", color: "#00ff00" };

// The goal catalog the shared stubs serve: the minimal tag, plus one
// carrying review notes so note-bearing shapes exist in page tests.
export const GOALS: Goal[] = [
  GOAL,
  { id: "g2", name: "health", color: "#3399ff", notes: "On track — the morning routine held all week." },
];

export const STATUS: Status = {
  id: "s-todo",
  name: "Todo",
  type: "open",
  rank: 1,
  blocking: false,
};

export const SIZE: Size = { id: "sz-s", name: "S", points: 2 };

// Spread into a stubBindings map: stubBindings({ ...datasetStubs, ListTasks: ... }).
export const datasetStubs = {
  ListTasks: [TASK],
  NextUp: [TASK],
  ListGoals: GOALS,
  ListStatuses: { statuses: [STATUS], archived: [] },
  ListLogEntriesInRange: [],
  ListSizes: [SIZE],
};

// Board-shaped dataset: what route-level kanban tests need — three
// statuses (todo/doing/done), a 2-level tree whose cards are its leaves,
// and a display-done leaf. Spread the same way as datasetStubs. Component
// tests needing richer shapes (deeper paths, multi-chip ancestry, hold
// columns and labels) build local records instead — the shared fixture
// serves the page, not every case.
export const BOARD_STATUSES: Status[] = [
  { id: "s-todo", name: "Todo", type: "open", rank: 1, blocking: false },
  { id: "s-doing", name: "Doing", type: "open", rank: 2, blocking: false },
  { id: "s-done", name: "Done", type: "done", rank: 3, blocking: false },
];

// Shared record factory for the fixtures below: the common TaskRecord
// projections with per-fixture overrides.
function fixtureRecord(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
    status_id: "s-todo",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    in_inbox: false,
    position: "a0",
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-01T00:00:00Z",
    ready_to_complete: false,
    is_display_done: false,
    held: false,
    blocked: false,
    blockers: false,
    breadcrumbs: [],
    ...overrides,
  };
}

export const BOARD_TASKS: TaskRecord[] = [
  fixtureRecord({ id: "b-root", title: "Kitchen reno", position: "a0" }),
  fixtureRecord({ id: "b-tiles", title: "Pick tiles", parent_id: "b-root", position: "a0", status_id: "s-doing", status_name: "Doing", status_display: "Doing", status_type: "open" }),
  fixtureRecord({
    id: "b-grout",
    title: "Order grout",
    parent_id: "b-root",
    position: "a1",
    status_id: "s-done",
    status_name: "Done",
    status_display: "Done",
    status_type: "done",
    is_own_done: true,
    is_display_done: true,
  }),
  fixtureRecord({ id: "b-sink", title: "Fit sink", parent_id: "b-root", position: "a2" }),
];

export const boardStubs = {
  ListTasks: BOARD_TASKS,
  NextUp: BOARD_TASKS.filter((t) => !t.is_display_done),
  ListGoals: [],
  ListStatuses: { statuses: BOARD_STATUSES, archived: [] },
  ListLogEntriesInRange: [],
  ListSizes: [SIZE],
};

// Goals-page dataset: tagged records across the three statuses — both
// goals tagged, one display-done — so the cards' count and fraction render
// and the review view has a completed set (the notes-bearing goal feeds its
// review input). Hierarchy: gp-compost and gp-prune hang under gp-sow, so
// the g1 review shows gp-sow as a context row — openable, non-done, with
// an open child (the deep-edit done-save's open_children fixture).
// Component tests needing other shapes build
// local records instead — the shared fixture serves the pages, not every
// case.
const GOALS_PAGE_TASKS: TaskRecord[] = [
  fixtureRecord({ id: "gp-sow", title: "Sow tomatoes", goals: [GOAL] }),
  fixtureRecord({
    id: "gp-compost",
    title: "Turn compost",
    parent_id: "gp-sow",
    status_id: "s-doing",
    status_name: "Doing",
    status_display: "Doing",
    status_type: "open",
    goals: [GOAL],
  }),
  fixtureRecord({
    id: "gp-prune",
    title: "Prune roses",
    parent_id: "gp-sow",
    status_id: "s-done",
    status_name: "Done",
    status_display: "Done",
    status_type: "done",
    is_own_done: true,
    is_display_done: true,
    goals: [GOAL],
  }),
  fixtureRecord({
    id: "gp-run",
    title: "Morning run",
    status_id: "s-done",
    status_name: "Done",
    status_display: "Done",
    status_type: "done",
    is_own_done: true,
    is_display_done: true,
    goals: [GOALS[1]],
  }),
];

export const goalsPageStubs = {
  ListTasks: GOALS_PAGE_TASKS,
  NextUp: GOALS_PAGE_TASKS.filter((t) => !t.is_display_done),
  ListGoals: GOALS,
  // The same trio the board fixture uses — the page groups by any status.
  ListStatuses: { statuses: BOARD_STATUSES, archived: [] },
  ListLogEntriesInRange: [],
  ListSizes: [SIZE],
};

// Home-page dataset: the ladder set first, in server order (overdue →
// priority → points — the page renders the order as given, so fixtures
// encode it), then bare captures that reach Unsorted, then a triaged
// top-level that never does. Dates: a fixed past day for always-overdue,
// a computed day for always-future.
const inTwoDays = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);

export const HOME_TASKS: TaskRecord[] = [
  fixtureRecord({ id: "h-overdue", title: "Pay the invoice", due_date: "2020-01-01", priority: 2, position: "a0" }),
  fixtureRecord({ id: "h-dentist", title: "Call the dentist", priority: 1, due_date: inTwoDays, position: "a1" }),
  fixtureRecord({ id: "h-parent", title: "Renovate kitchen", points_total: 5, position: "a2" }),
  fixtureRecord({ id: "h-child", title: "Pick tiles", parent_id: "h-parent", position: "a0" }),
];

const LADDER_IDS = new Set(["h-overdue", "h-dentist", "h-parent"]);
const HOME_LADDER: TaskRecord[] = HOME_TASKS.filter((t) => LADDER_IDS.has(t.id));

// The size catalog for the ≈L bucket display (points 2/3/5 — the parent's
// 5 lands on L).
const HOME_SIZES: Size[] = [
  { id: "sz-s", name: "S", points: 2 },
  { id: "sz-m", name: "M", points: 3 },
  { id: "sz-l", name: "L", points: 5 },
];

export const homeStubs = {
  ListTasks: HOME_TASKS,
  NextUp: HOME_LADDER,
  ListGoals: [],
  ListStatuses: { statuses: [STATUS], archived: [] },
  ListLogEntriesInRange: [],
  ListSizes: HOME_SIZES,
};

// Empty-account variant: the bare Home — sections only, no hint card.
export const emptyHomeStubs = {
  ListTasks: [],
  NextUp: [],
  ListGoals: [],
  ListStatuses: { statuses: [STATUS], archived: [] },
  ListLogEntriesInRange: [],
  ListSizes: HOME_SIZES,
};
