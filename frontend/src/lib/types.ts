// Read-side API types — the shapes the
// bindings return, plus the write-side
// contract the capture path carries.

// TaskRecord mirrors the Go repository's JSON shape: a flat task row plus
// its server-computed display values (roll-ups computed on read, never
// stored).
export interface TaskRecord {
  id: string;
  parent_id?: string;
  title: string;
  description?: string;
  status_id: string;
  status_name: string;
  status_display: string;
  // The own-status facts, projected by the backend so readers consume them
  // off the record — never a second statuses query (the "ladder consumes
  // facts" doctrine). status_type is the own status's lifecycle axis
  // (open|done|cancelled); is_own_done is the own status's done fact —
  // distinct from is_display_done below, which rolls up the subtree.
  status_type: StatusType | null;
  is_own_done: boolean;
  priority?: number;
  size_id?: string;
  size_name?: string;
  points_total?: number;
  // Progress by count (done/total descendants; both absent on leaves) and
  // the descendant date span — computed on read, display-only: the ladder
  // and filters read a task's own dates and status, never these.
  done_count?: number;
  total_count?: number;
  span_start?: string;
  span_end?: string;
  due_date?: string;
  position: string;
  created_at: string;
  updated_at: string;
  ready_to_complete: boolean;
  // Server-computed facts: display-done resolves through the same branches
  // as status_display (terminal = done OR cancelled); held = own status is
  // blocking (the ladder's own-hold exclusion); blocked = any ancestor's
  // status is blocking; blockers = a held descendant sits somewhere below;
  // completed_at stamps the done transition. in_inbox is the derived triage
  // fact: an untriaged capture is a live, unfinished
  // top-level task with nothing set.
  is_display_done: boolean;
  held: boolean;
  blocked: boolean;
  blockers: boolean;
  in_inbox: boolean;
  completed_at?: string;
  goals?: Goal[];
  breadcrumbs: string[];
  archived?: boolean;
}

// Goal (tag, not container) as the goal service returns it, carried on
// task records. Notes holds the manual review text from the goal page.
export interface Goal {
  id: string;
  name: string;
  color: string;
  notes?: string;
}

// Goal write contracts, verified against the Go models (models/goals.go):
// create sends name + optional color; PATCH carries only the fields present —
// notes is the goal page's review text.
export interface CreateGoalRequest {
  name: string;
  color?: string;
}

export interface UpdateGoalRequest {
  name?: string;
  color?: string;
  notes?: string;
}

// WorkNote: one entry in a task's Work Notes journal — inert text with
// creation and last-edit times (equal until an edit). Notes never ride the
// mutation envelope or touch undo; they mutate no task field.
export interface WorkNote {
  id: string;
  task_id: string;
  body: string;
  created_at: string;
  updated_at: string;
}

// WorkLogEntry: one interval of a task's time — planned up front or
// recorded after the fact (planned = logged). Absolute UTC instants;
// duration derives from the pair and is never stored. NO timer ever, and
// no per-entry note — the log is pure time (calendar = when); the Work
// Notes journal owns prose. Entries never ride the mutation envelope;
// they ride the store's interval slice, undoable with it.
export interface WorkLogEntry {
  id: string;
  task_id: string;
  start_at: string;
  end_at: string;
  created_at: string;
  updated_at: string;
}

// StatusType: the lifecycle axis of a status — the semantic column the
// rules read. Open covers everything that may still happen (not started
// and in progress alike); done and cancelled are the two terminal values.
// Values are shared by design (the column is an axis, not an enum over
// rows); names and ranks are cosmetic.
export type StatusType = "backlog" | "open" | "done" | "cancelled";

// Status: one row of the statuses table — every status is own-able (a task
// can sit on it, the board draws it as a column). `blocking` is the flag
// that marks the held types: a task on a blocking status is held.
export interface Status {
  id: string;
  name: string;
  type: StatusType;
  rank: number;
  blocking: boolean;
  /** Presentation-only (rules never read it): the hover note on the dot. */
  description?: string;
  /** Presentation-only: a custom hex color; absent/empty = the derived
   *  type palette (statusColor). */
  color?: string;
}

// Status write contracts, verified against the Go models
// (models/catalog.go): create carries the form fields; PATCH is
// partial — only the present fields change. blocking on a terminal
// status is refused server-side; the form never offers it.
export interface CreateStatusRequest {
  name: string;
  type: StatusType;
  blocking: boolean;
  description?: string;
  color?: string;
}

export interface UpdateStatusRequest {
  name?: string;
  type?: StatusType;
  blocking?: boolean;
  description?: string;
  color?: string;
}

// Size: t-shirt label + the point mapping (unitless; letters in the UI).
export interface Size {
  id: string;
  name: string;
  points: number;
}

// MutationResponse is the uniform envelope every write returns: the task
// plus the recomputed records of every neighborhood the write touched
// (ancestors), plus any sweep-completed records. `swept` is always present.
// `created` carries every row a duplicate created (the root included — it
// is also `task`) and is absent on every other write. Capture returns it
// whole: task.id threads parent lines, and ancestors/swept stay available
// for undo's retrofit.
export interface MutationResponse {
  task: TaskRecord;
  ancestors: TaskRecord[];
  swept: TaskRecord[];
  created?: TaskRecord[];
}

// MoveTaskRequest — the move contract's language: reparent (null = top
// level) and/or reposition among siblings (the backend's ordering token).
export interface MoveTaskRequest {
  parent_id?: string | null;
  position?: string;
}

// UpdateTaskRequest — the PATCH contract (verified
// against the Go handler's UpdateTaskRequest): a partial update; only the
// present fields change. "" clears the nullable columns (size, dates) —
// the wire signal for NULL. clear_priority is the priority's own clear
// (mutually exclusive with priority server-side). goals is a full tag
// replacement by NAME; [] clears every tag. The archive flag rides
// alone except for its own dissolve companion (dissolve narrows an
// archive to the node; the server refuses it without archived: true and
// alongside any other field).
export type UpdateTaskRequest = Partial<{
  title: string;
  description: string;
  status_id: string;
  /** The snapshot's own completion instant — "" clears. The replay sends it
   *  so restoring a state never re-stamps the time: the server stamps only
   *  on a crossing into done. */
  completed_at: string;
  priority: number;
  clear_priority: boolean;
  size_id: string;
  due_date: string;
  archived: boolean;
  dissolve: boolean;
  goals: string[];
}>;

// EditTaskValues: the deep-edit form contract — the modal collects these;
// the task-actions adapter translates them to the write contract (goals by
// id → names; size null → "").
export interface EditTaskValues {
  title: string;
  description: string;
  priority: string | null;
  due_date: string;
  /** Selected goal ids (mapped to names by the caller before PATCHing). */
  goals: string[];
  /** Size id, or null when cleared (the caller sends "" → NULL server-side). */
  size_id: string | null;
  /** The picked status id. The adapter strips it when it must not ride:
   *  unchanged (an unchanged done status would re-stamp completed_at) or
   *  after a done pick's completion (which applied the status itself). */
  status_id: string;
}

// CreateTaskRequest — the create contract's language,
// extended with the gap-column
// tokens: goals and size by NAME (conservative recognition, never
// auto-create), dates YYYY-MM-DD. status_id is optional — the capture
// composer omits it (capture lands in the default todo state); the board's
// per-column "+" is its one sender.
export interface CreateTaskRequest {
  title: string;
  parent_id?: string;
  /** Insert before this sibling — the parent is implied by it (mutually
   *  exclusive with parent_id); the position is the server's midpoint key. */
  before_id?: string;
  description?: string;
  priority?: number;
  size_id?: string;
  due_date?: string;
  goals?: string[];
  /** Work state to create in; absent = the server's capture default. */
  status_id?: string;
}
