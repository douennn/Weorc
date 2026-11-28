import { describe, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { goalsPageStubs } from "@/test/dataset";
import { routes } from "@/routes";

// The goals page composes the list mode: page-owned header (create), the
// card view over store reads, and the write seam that keeps the modal open
// until a create actually lands.

describe("GoalsPage", () => {
  it("renders the list mode: header plus the store's goal cards", async () => {
    stubBindings({ ...goalsPageStubs });

    renderWithRouter(routes, ["/goals"]);

    expect(await screen.findByTestId("page-goals")).toBeInTheDocument();
    expect(screen.getByTestId("new-goal-button")).toBeInTheDocument();
    // Two cards (garden + health): the first carries the tagged fraction.
    expect(screen.getAllByTestId("goal-count")[0]).toHaveTextContent("1/3 done");
    // The list is review-only — no task rows anywhere on it.
    expect(screen.queryByText("Sow tomatoes")).not.toBeInTheDocument();
  });

  it("?goal= swaps in the per-goal view; back returns to the list", async () => {
    const user = userEvent.setup();
    stubBindings({ ...goalsPageStubs });

    renderWithRouter(routes, ["/goals?goal=g2"]);

    expect(await screen.findByTestId("goal-review")).toBeInTheDocument();
    expect(screen.getByTestId("goal-review-badge")).toHaveTextContent("health");
    expect(screen.getByText("Morning run")).toBeInTheDocument(); // g2's completed task
    expect(screen.queryByTestId("goals-view")).not.toBeInTheDocument();
    expect(screen.queryByTestId("new-goal-button")).not.toBeInTheDocument(); // management stays on the list
    // The sidebar switcher never carries the param — goals-page state only.
    expect(screen.getByTestId("nav-kanban")).toHaveAttribute("href", "/kanban");

    await user.click(screen.getByTestId("goal-review-back"));
    expect(await screen.findByTestId("goals-view")).toBeInTheDocument();
    expect(screen.queryByTestId("goal-review")).not.toBeInTheDocument();
  });

  it("an unresolvable goal id falls back to the list, silently", async () => {
    stubBindings({ ...goalsPageStubs });

    renderWithRouter(routes, ["/goals?goal=missing"]);

    expect(await screen.findByTestId("goals-view")).toBeInTheDocument();
    expect(screen.queryByTestId("goal-review")).not.toBeInTheDocument();
    expect(screen.getByTestId("new-goal-button")).toBeInTheDocument();
  });

  it("creates a goal through the header modal — it closes only on a landed write", async () => {
    const user = userEvent.setup();
    const { TaskService, GoalService } = stubBindings({
      ...goalsPageStubs,
      CreateGoal: () => ({ goal: { id: "g9", name: "Home", color: "#4caf50" } }),
    });

    renderWithRouter(routes, ["/goals"]);
    await screen.findByTestId("page-goals");

    await user.click(screen.getByTestId("new-goal-button"));
    await user.type(screen.getByTestId("goal-name-input"), "Home");
    await user.click(screen.getByTestId("goal-save"));

    expect(GoalService.CreateGoal).toHaveBeenCalledWith({
      name: "Home",
      color: "#4caf50",
    });
    // The landed write refreshed the goal world and released the modal.
    await waitFor(() => expect(screen.queryByTestId("goal-form")).not.toBeInTheDocument());
    expect(TaskService.ListTasks.mock.calls.length).toBeGreaterThan(1);
  });
});
