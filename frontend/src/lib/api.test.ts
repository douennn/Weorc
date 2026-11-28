import { describe, expect, it } from "vitest";
import { stubBindings } from "@/test/bindingsStub";
import { createGoal, deleteGoal, unarchiveGoal, updateGoal } from "./api";

// Unit layer: the goal-write shapes. The bindings are stubbed; the real
// api client's unwrap (and refusal classification) run. Goal writes answer
// with bare bodies (Goal / {deleted}), not the task mutation envelope —
// the bindings method/args contract is pinned here.

describe("goal writes", () => {
  it("createGoal calls CreateGoal with the request and returns the bare Goal", async () => {
    const { GoalService } = stubBindings({
      CreateGoal: { goal: { id: "g9", name: "focus", color: "#ff0000" } },
    });

    const result = await createGoal({ name: "focus", color: "#ff0000" });

    expect(result).toEqual({ id: "g9", name: "focus", color: "#ff0000" });
    expect(GoalService.CreateGoal).toHaveBeenCalledWith({ name: "focus", color: "#ff0000" });
  });

  it("updateGoal sends only the present fields", async () => {
    const { GoalService } = stubBindings({
      UpdateGoal: {
        goal: { id: "g9", name: "focus", color: "#ff0000", notes: "Shipped the first block." },
      },
    });

    const result = await updateGoal("g9", { notes: "Shipped the first block." });

    expect(result.notes).toBe("Shipped the first block.");
    expect(GoalService.UpdateGoal).toHaveBeenCalledWith("g9", {
      notes: "Shipped the first block.",
    });
  });

  it("deleteGoal calls DeleteGoal and reads {deleted}", async () => {
    const { GoalService } = stubBindings({ DeleteGoal: { deleted: true } });

    await expect(deleteGoal("g9")).resolves.toEqual({ deleted: true });
    expect(GoalService.DeleteGoal).toHaveBeenCalledWith("g9");
  });

  it("unarchiveGoal calls UnarchiveGoal and reads the restored Goal", async () => {
    const { GoalService } = stubBindings({
      UnarchiveGoal: { goal: { id: "g9", name: "focus", color: "#ff0000" } },
    });

    const result = await unarchiveGoal("g9");

    expect(result).toEqual({ id: "g9", name: "focus", color: "#ff0000" });
    expect(GoalService.UnarchiveGoal).toHaveBeenCalledWith("g9");
  });
});
