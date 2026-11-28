import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs, goalsPageStubs } from "@/test/dataset";
import { routes } from "@/routes";

// Dataset loading (dataloading migration): the shared loader on the
// shell layout runs the shared bootstrap once (six bindings reads); each view page
// renders its slice (the goals page its cards, not the raw scaffold);
// failures throw out of the loader into the root error boundary (no
// loadError slice — that was the prototype's superseded pattern).


describe("dataset loader", () => {
  it("loads the dataset once and renders each page's slice raw", async () => {
    const { TaskService } = stubBindings({ ...datasetStubs });

    renderWithRouter(routes, ["/home"]);

    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
    // The row's title came from the one next-up load.
    expect(screen.getByTestId("next-up-row")).toHaveAttribute("data-title", "Water the plants");
    // One load of the shared endpoints — no per-view fetch.
    expect(TaskService.ListTasks).toHaveBeenCalledTimes(1);
    expect(TaskService.NextUp).toHaveBeenCalledTimes(1);
  });

  it("switches views without refetching the dataset", async () => {
    const user = userEvent.setup();
    const { TaskService } = stubBindings({ ...datasetStubs });

    renderWithRouter(routes, ["/home"]);
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();

    await user.click(screen.getByTestId("nav-tree"));

    expect(await screen.findByTestId("page-tree")).toBeInTheDocument();
    // The tree page renders the table over the same one load — its title
    // cell carries the record.
    expect(screen.getByText("Water the plants")).toBeInTheDocument();
    // The layout loader doesn't re-run on a same-params GET navigation
    // (data-mode default) — the tree shows the one load.
    expect(TaskService.ListTasks).toHaveBeenCalledTimes(1);
  });

  it("renders each view route's own slice", async () => {
    stubBindings({ ...goalsPageStubs });

    renderWithRouter(routes, ["/goals"]);

    expect(await screen.findByTestId("page-goals")).toBeInTheDocument();
    expect(screen.getByText("garden")).toBeInTheDocument();
  });

  it("throws a refused dataset read into the root error boundary", async () => {
    stubBindings({});

    renderWithRouter(routes, ["/home"]);

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Something went wrong.")).toBeInTheDocument();
    // The cause rides along: a desktop build has no server logs, so this
    // screen is the only place a refused bootstrap can be read.
    expect(screen.getByTestId("error-cause")).toHaveTextContent("no stub for ListTasks");
    expect(screen.queryByTestId("page-home")).not.toBeInTheDocument();
  });
});
