import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs } from "@/test/dataset";
import { routes } from "@/routes";

// TaskActionsScope's reason to exist, pinned: both modals mount ONCE at
// the scope (inside AppShell, outliving every page), so an open edit
// modal survives a view change — the browser back/forward behavior, here a
// plain nav-link hop. If the host ever moves back into a page, the modal
// unmounts with it and this test fails.

it("an open edit modal survives a view change — the scope outlives every page", async () => {
  const user = userEvent.setup();
  stubBindings(datasetStubs);

  renderWithRouter(routes, ["/tree"]);
  await screen.findByText("Water the plants");

  // Open the deep-edit modal through the row's title seam.
  await user.click(screen.getAllByTestId("task-title")[0]!);
  await screen.findByTestId("edit-task-form");

  // Hop views: the tree unmounts, the modal must not.
  await user.click(screen.getByTestId("nav-kanban"));
  expect(screen.queryByTestId("task-title")).not.toBeInTheDocument();
  expect(screen.getByTestId("edit-task-form")).toBeInTheDocument();
  expect(screen.getByTestId("edit-title")).toHaveValue("Water the plants");

  // Closing still works from the new view — the host's onClose is the
  // scope's, not the departed page's.
  await user.click(screen.getByTestId("edit-cancel"));
  expect(screen.queryByTestId("edit-task-form")).not.toBeInTheDocument();
});
