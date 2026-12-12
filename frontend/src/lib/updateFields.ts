// The wire field tables, encoded ONCE: the PATCH contract's field set lives here and every
// encoder reads it — the write-back table, the deep-edit translation, the drift detector: a field added in one place breaks tsc in the others rather than silently drifting. "" clears the nullable columns; clear_priority is mutually exclusive with priority; goals is full replacement by NAME ([] clears); archived rides alone with dissolve.
import type { EditTaskValues, TaskRecord, UpdateTaskRequest } from "./types";

// EditTaskValues → UpdateTaskRequest: the deep-edit contract speaks ids and nulls; the wire
// speaks names and "". status_id rides by default — saveEdit deletes it when the status must not write (unchanged, or a done pick already applied by its completion), because "changed" is measured against the live task this module never sees; a non-numeric priority the form let through leaves priority untouched.
export function editValuesToUpdateRequest(
  values: EditTaskValues,
  goalName: (id: string) => string | undefined,
): UpdateTaskRequest {
  const body: UpdateTaskRequest = {
    title: values.title,
    description: values.description,
    due_date: values.due_date,
    size_id: values.size_id ?? "",
    status_id: values.status_id,
    goals: values.goals.map(goalName).filter((n): n is string => Boolean(n)),
  };
  if (values.priority !== null && values.priority !== "") {
    const parsed = Number(values.priority);
    if (Number.isFinite(parsed)) body.priority = parsed;
  } else {
    body.clear_priority = true;
  }
  return body;
}

// Request ← record: the eager write-back's full-field table (undo replay). Absent priority
// sends the explicit clear — a replayed write must not resurrect a priority the snapshot never had; completed_at rides the snapshot's own instant ("" clears), so a restore never re-stamps the time.
export function recordToUpdateRequest(r: TaskRecord): UpdateTaskRequest {
  return {
    title: r.title,
    description: r.description ?? "",
    status_id: r.status_id,
    completed_at: r.completed_at ?? "",
    ...(r.priority !== undefined ? { priority: r.priority } : { clear_priority: true }),
    size_id: r.size_id ?? "",
    due_date: r.due_date ?? "",
    goals: (r.goals ?? []).map((g) => g.name),
  };
}

const goalNames = (r: TaskRecord) => (r.goals ?? []).map((g) => g.name).sort().join("\u0000");

// The same field set, normalized on BOTH sides and compared pairwise — the drift detector's
// table is this one table; placement (parent_id/position) is deliberately absent: it rides MoveTask, never the PATCH.
function normalizedPairs(a: TaskRecord, b: TaskRecord): Array<[unknown, unknown]> {
  return [
    [a.title, b.title],
    [a.description ?? "", b.description ?? ""],
    [a.status_id, b.status_id],
    [a.completed_at ?? "", b.completed_at ?? ""],
    [a.priority ?? null, b.priority ?? null],
    [a.size_id ?? "", b.size_id ?? ""],
    [a.due_date ?? "", b.due_date ?? ""],
    [goalNames(a), goalNames(b)],
  ];
}

export function differs(live: TaskRecord, wanted: TaskRecord): boolean {
  return normalizedPairs(live, wanted).some(([x, y]) => x !== y);
}

// The move half of the table: placement drift (parent and/or position)
// never rides the PATCH — it resolves to a move request.
export function placementDrift(
  live: TaskRecord,
  wanted: TaskRecord,
): { parent_id: string | null; position: string } | null {
  return (live.parent_id ?? null) !== (wanted.parent_id ?? null) || live.position !== wanted.position
    ? { parent_id: wanted.parent_id ?? null, position: wanted.position }
    : null;
}
