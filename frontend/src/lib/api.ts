// Local-first data layer for the SPA: every function calls the generated
// Wails bindings — the services registered from bound.go. A refusal rides
// inside the result and is thrown here as ApiError carrying the Go
// Refusal's own fields, so every caller reads a write failure the same
// way; an infrastructure failure rejects with the Go error's message,
// which is what a transport failure has always surfaced as.
//
// Result shapes match what the bindings return: writes land their payload
// bare — a MutationResponse, Status, Goal, WorkNote, WorkLogEntry — while
// the {deleted} / {archived} / {statuses} answers stay as they were.
import {
  TaskService,
  CatalogService,
  GoalService,
  SystemService,
} from "../../bindings/github.com/douennn/weorc/internal/services";
import type { Refusal } from "../../bindings/github.com/douennn/weorc/internal/services";
import type {
  CreateGoalRequest,
  CreateStatusRequest,
  CreateTaskRequest,
  Goal,
  MoveTaskRequest,
  MutationResponse,
  Size,
  Status,
  TaskRecord,
  UpdateGoalRequest,
  UpdateStatusRequest,
  UpdateTaskRequest,
  WorkLogEntry,
  WorkNote,
} from "./types";

export class ApiError extends Error {
  readonly code: string;
  readonly field?: string;

  constructor(code: string, message: string, field?: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.field = field;
  }
}

// wire asserts a value crossing the bindings seam: the generated models and
// this app's types describe the same wire shapes. Casts appear only where
// the compiler proves the shapes differ (a Go pointer field adds | null to
// its JSON type; a string union widens to string), so every other crossing
// stays compiler-checked.
function wire<T>(value: unknown): T {
  return value as T;
}

// unwrap awaits a write's result and throws its refusal as the ApiError the
// rest of the app reads — the code, message and field the Go struct carries,
// no translation layer between them. Every write funnels through here, so a
// wrapper cannot forget the check; an infrastructure failure rejects with the
// Go error's message untouched.
async function unwrap<T extends { refusal?: Refusal | null }>(result: Promise<T>): Promise<T> {
  const res = await result;
  if (res.refusal) throw new ApiError(res.refusal.code, res.refusal.message, res.refusal.field);
  return res;
}

// ------------------------------------------------------------------ reads

export async function listTasks(): Promise<{ tasks: TaskRecord[] }> {
  return { tasks: wire(await TaskService.ListTasks()) };
}

export async function nextUp(): Promise<{ tasks: TaskRecord[] }> {
  return { tasks: wire(await TaskService.NextUp()) };
}

export async function listGoals(): Promise<{ goals: Goal[] }> {
  return { goals: await GoalService.ListGoals() };
}

export async function listStatuses(): Promise<{ statuses: Status[]; archived: Status[] }> {
  return wire(await CatalogService.ListStatuses());
}

export async function listSizes(): Promise<{ sizes: Size[] }> {
  return { sizes: await CatalogService.ListSizes() };
}

export async function listLogRange(
  from = "",
  to = "",
): Promise<{ entries: WorkLogEntry[] }> {
  return { entries: await TaskService.ListLogEntriesInRange(from, to) };
}

// ----------------------------------------------------------------- writes

export async function createTask(req: CreateTaskRequest): Promise<MutationResponse> {
  const res = await unwrap(TaskService.CreateTask(wire(req)));
  return wire(res.task);
}

export async function updateTask(id: string, req: UpdateTaskRequest): Promise<MutationResponse> {
  const res = await unwrap(TaskService.PatchTask(id, wire(req)));
  return wire(res.task);
}

export async function moveTask(id: string, req: MoveTaskRequest): Promise<MutationResponse> {
  const res = await unwrap(TaskService.MoveTask(id, wire(req)));
  return wire(res.task);
}

export async function duplicateTask(id: string, cascade: boolean): Promise<MutationResponse> {
  const res = await unwrap(TaskService.DuplicateTask(id, { cascade }));
  return wire(res.task);
}

export async function completeTask(id: string, sweep: boolean, statusID?: string): Promise<MutationResponse> {
  const res = await unwrap(TaskService.CompleteTask(id, { sweep, status_id: statusID ?? "" }));
  return wire(res.task);
}

// ---- notes

export async function listWorkNotes(taskId: string): Promise<{ notes: WorkNote[] }> {
  return { notes: await TaskService.ListNotes(taskId) };
}

export async function createWorkNote(taskId: string, body: string): Promise<WorkNote> {
  const res = await unwrap(TaskService.CreateNote(taskId, body));
  return res.note;
}

export async function updateWorkNote(
  taskId: string,
  noteId: string,
  body: string,
): Promise<WorkNote> {
  const res = await unwrap(TaskService.UpdateNote(taskId, noteId, body));
  return res.note;
}

export async function deleteWorkNote(taskId: string, noteId: string): Promise<{ deleted: boolean }> {
  const res = await unwrap(TaskService.DeleteNote(taskId, noteId));
  return { deleted: res.deleted };
}

// ---- log entries

export async function createWorkLog(
  taskId: string,
  start: string,
  end: string,
): Promise<WorkLogEntry> {
  const res = await unwrap(TaskService.CreateLogEntry(taskId, start, end));
  return res.entry;
}

export async function updateWorkLog(
  taskId: string,
  entryId: string,
  start: string,
  end: string,
): Promise<WorkLogEntry> {
  const res = await unwrap(TaskService.UpdateLogEntry(taskId, entryId, start, end));
  return res.entry;
}

export async function deleteWorkLog(
  taskId: string,
  entryId: string,
): Promise<{ deleted: boolean }> {
  const res = await unwrap(TaskService.DeleteLogEntry(taskId, entryId));
  return { deleted: res.deleted };
}

// ---- statuses

export async function createStatus(req: CreateStatusRequest): Promise<Status> {
  const res = await unwrap(CatalogService.CreateStatus(wire(req)));
  return wire(res.status);
}

export async function updateStatus(id: string, req: UpdateStatusRequest): Promise<Status> {
  const res = await unwrap(CatalogService.UpdateStatus(id, wire(req)));
  return wire(res.status);
}

export async function archiveStatus(id: string, reassignTo: string): Promise<{ archived: boolean }> {
  const res = await unwrap(CatalogService.ArchiveStatus(id, reassignTo));
  return { archived: res.archived };
}

export async function restoreStatus(id: string): Promise<Status> {
  const res = await unwrap(CatalogService.RestoreStatus(id));
  return wire(res.status);
}

export async function reorderStatuses(order: string[]): Promise<{ statuses: Status[] }> {
  const res = await unwrap(CatalogService.ReorderStatuses(order));
  return { statuses: wire(res.statuses) };
}

// ---- goals

export async function createGoal(req: CreateGoalRequest): Promise<Goal> {
  const res = await unwrap(GoalService.CreateGoal(wire(req)));
  return res.goal;
}

export async function updateGoal(id: string, req: UpdateGoalRequest): Promise<Goal> {
  const res = await unwrap(GoalService.UpdateGoal(id, wire(req)));
  return res.goal;
}

export async function deleteGoal(id: string): Promise<{ deleted: boolean }> {
  const res = await unwrap(GoalService.DeleteGoal(id));
  return { deleted: res.deleted };
}

export async function unarchiveGoal(id: string): Promise<Goal> {
  const res = await unwrap(GoalService.UnarchiveGoal(id));
  return res.goal;
}

// ------------------------------------------------------------- app facts

// appVersion: the running build's semver — the Settings row's version
// line. System-level rather than domain data, but the bindings seam is
// the only path from Go to the SPA.
export async function appVersion(): Promise<string> {
  return SystemService.Version();
}
