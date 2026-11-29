import { describe, expect, it, vi } from "vitest";
import { stubBindings } from "./bindingsStub";
import type {
  CreateTaskRequest,
  TaskRecord,
} from "../../bindings/github.com/douennn/weorc/internal/models";
import {
  TaskService,
  CatalogService,
  GoalService,
  SystemService,
} from "../../bindings/github.com/douennn/weorc/internal/services";

// Typed against the generated TaskRecord: tsc guards the fixture's shape, so
// it cannot drift from what the bindings actually return.
const TASK: TaskRecord = {
  id: "01JQ1",
  parent_id: "",
  title: "task",
  status_id: "01JQ1",
  status_name: "Todo",
  status_display: "Todo",
  status_type: "open",
  is_own_done: false,
  position: "a0",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ready_to_complete: false,
  is_display_done: false,
  held: false,
  blocked: false,
  blockers: false,
  in_inbox: false,
  breadcrumbs: [],
};

describe("bindingsStub", () => {
  it("rejects an unstubbed method loudly, naming it", async () => {
    stubBindings({});
    await expect(TaskService.ListTasks()).rejects.toThrow(/no stub for ListTasks/);
  });

  it("answers with a value: the call resolves to it", async () => {
    stubBindings({ ListTasks: [TASK] });
    await expect(TaskService.ListTasks()).resolves.toEqual([TASK]);
  });

  it("answers with a function: called with the method's arguments", async () => {
    const answer = vi.fn(() => ({ task: TASK, refusal: null }));
    const req: CreateTaskRequest = {
      title: "new",
      description: "",
      parent_id: "",
      before_id: "",
      status_id: "",
      priority: null,
      size_id: "",
      due_date: "",
      goals: [],
    };
    stubBindings({ CreateTask: answer });
    await expect(TaskService.CreateTask(req)).resolves.toEqual({
      task: TASK,
      refusal: null,
    });
    expect(answer).toHaveBeenCalledWith(req);
  });

  it("delivers a refusal as a value, never a rejection", async () => {
    stubBindings({
      CreateTask: { task: TASK, refusal: { code: "validation", message: "name required" } },
    });
    const req: CreateTaskRequest = {
      title: "",
      description: "",
      parent_id: "",
      before_id: "",
      status_id: "",
      priority: null,
      size_id: "",
      due_date: "",
      goals: [],
    };
    const result = await TaskService.CreateTask(req);
    expect(result.refusal).toEqual({ code: "validation", message: "name required" });
  });

  it("rejects on a {reject: message} answer — the infrastructure path", async () => {
    stubBindings({ ListStatuses: { reject: "database is locked" } });
    await expect(CatalogService.ListStatuses()).rejects.toThrow("database is locked");
  });

  it("re-stubbing replaces every answer and the call history", async () => {
    stubBindings({ ListGoals: [] });
    await GoalService.ListGoals();
    expect(GoalService.ListGoals).toHaveBeenCalledTimes(1);
    stubBindings({});
    expect(GoalService.ListGoals).toHaveBeenCalledTimes(0);
    await expect(GoalService.ListGoals()).rejects.toThrow(/no stub for ListGoals/);
  });

  it("mirrors the generated module's method surface exactly", async () => {
    const actual = await vi.importActual<
      typeof import("../../bindings/github.com/douennn/weorc/internal/services")
    >("../../bindings/github.com/douennn/weorc/internal/services");
    const names = (namespace: object) => Object.keys(namespace).sort();
    expect(names(TaskService)).toEqual(names(actual.TaskService));
    expect(names(CatalogService)).toEqual(names(actual.CatalogService));
    expect(names(GoalService)).toEqual(names(actual.GoalService));
    expect(names(SystemService)).toEqual(names(actual.SystemService));
  });
});
