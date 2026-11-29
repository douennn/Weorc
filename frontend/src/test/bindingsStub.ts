import { vi } from "vitest";

// The api client's callee is now the generated bindings module — this stub
// replaces that module wholesale, so tests keep running the real api client
// over an injected seam (the seam moved from global fetch down one layer: the
// module the client imports).
//
// An answer in the map is one of:
// - a value: returned as the call's result. A refusal rides here as a value,
//   because that is how the bindings contract delivers it — inside the
//   result, never as a rejection;
// - a function: called with the method's arguments, its return is the value;
// - {reject: message}: the call rejects with Error(message) — the
//   infrastructure path (a Go error rejects the bindings promise).
//
// Unstubbed methods reject: a test that reaches an unstubbed call fails
// loudly instead of silently seeing undefined.

const bindings = vi.hoisted(() => {
  const state: { answers: Record<string, unknown> } = { answers: {} };

  const answerFor = (name: string, args: unknown[]): unknown => {
    if (!Object.hasOwn(state.answers, name)) {
      throw new Error(`bindingsStub: no stub for ${name}`);
    }
    const entry = state.answers[name];
    const value =
      typeof entry === "function" ? (entry as (...a: unknown[]) => unknown)(...args) : entry;
    if (value !== null && typeof value === "object" && "reject" in value) {
      throw new Error(String((value as { reject: unknown }).reject));
    }
    return value;
  };

  const build = (names: string[]) =>
    Object.fromEntries(
      names.map((name) => [name, vi.fn(async (...args: unknown[]) => answerFor(name, args))]),
    );

  return {
    state,
    task: build([
      "ListTasks",
      "NextUp",
      "CreateTask",
      "PatchTask",
      "MoveTask",
      "DuplicateTask",
      "CompleteTask",
      "ListNotes",
      "CreateNote",
      "UpdateNote",
      "DeleteNote",
      "ListLogEntriesInRange",
      "CreateLogEntry",
      "UpdateLogEntry",
      "DeleteLogEntry",
    ]),
    catalog: build([
      "ListStatuses",
      "ListSizes",
      "CreateStatus",
      "UpdateStatus",
      "ArchiveStatus",
      "RestoreStatus",
      "ReorderStatuses",
    ]),
    goal: build(["ListGoals", "CreateGoal", "UpdateGoal", "DeleteGoal", "UnarchiveGoal"]),
    system: build(["Version", "AutoUpdateEnabled", "SetAutoUpdate"]),
  };
});

vi.mock("../../bindings/github.com/douennn/weorc/internal/services", () => ({
  TaskService: bindings.task,
  CatalogService: bindings.catalog,
  GoalService: bindings.goal,
  SystemService: bindings.system,
}));

export type MethodMocks = Record<string, ReturnType<typeof vi.fn>>;

// stubBindings replaces every answer and starts the call history fresh: a
// re-stub is a new world, so assertions never see a previous stub's calls.
export function stubBindings(answers: Record<string, unknown>): {
  TaskService: MethodMocks;
  CatalogService: MethodMocks;
  GoalService: MethodMocks;
  SystemService: MethodMocks;
} {
  for (const key of Object.keys(bindings.state.answers)) delete bindings.state.answers[key];
  Object.assign(bindings.state.answers, answers);
  for (const namespace of [bindings.task, bindings.catalog, bindings.goal, bindings.system]) {
    for (const mock of Object.values(namespace)) mock.mockClear();
  }
  return {
    TaskService: bindings.task as MethodMocks,
    CatalogService: bindings.catalog as MethodMocks,
    GoalService: bindings.goal as MethodMocks,
    SystemService: bindings.system as MethodMocks,
  };
}

// resetBindings drops every answer: after it, any call is an unstubbed
// failure again. setup.ts runs it between files so no answer survives into
// the next test.
export function resetBindings(): void {
  stubBindings({});
}
