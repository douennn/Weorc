// Performance integration over the real route table: the shell layout
// bootstraps the store from the stubbed bindings, the page renders from
// those slices with no calls of its own, and the scope (goal, window,
// root) is the URL.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs, boardStubs } from "@/test/dataset";
import { routes } from "@/routes";

// A param the view cannot honor must say so — the toast seam is the one
// thing outside the route's own rendering, so it is spied here.
const { showErrorToastMock } = vi.hoisted(() => ({ showErrorToastMock: vi.fn() }));
vi.mock("@/lib/notify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notify")>();
  return { ...actual, showErrorToast: showErrorToastMock };
});

beforeEach(() => {
  stubBindings({ ...datasetStubs });
  showErrorToastMock.mockReset();
});

describe("performance route", () => {
  it("renders the page from the bootstrapped store", async () => {
    renderWithRouter(routes, ["/performance"]);

    expect(await screen.findByTestId("page-performance")).toBeInTheDocument();
    // The shared dataset's single task is open and uncompleted.
    expect(screen.getByTestId("stat-open-now")).toHaveTextContent("1");
    expect(screen.getByTestId("stat-completed")).toHaveTextContent("0");
    expect(screen.getByTestId("stat-logged")).toHaveTextContent("0h");
    // The single task carries none of the five detail fields.
    expect(screen.getByTestId("stat-completeness")).toHaveTextContent("0%");
    // Seeded untouched 2026-10-01 — past the 30-day edge for any clock now.
    expect(screen.getByTestId("stat-stale")).toHaveTextContent("1");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("focus-open"));
    expect(screen.getByTestId("focus-goal-g1")).toBeInTheDocument();
    expect(screen.getByTestId("focus-goal-g2")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByLabelText("Date range")).toBeInTheDocument();
    expect(screen.getByTestId("stat-eta")).toBeInTheDocument();
    expect(screen.getByTestId("stat-blocked")).toBeInTheDocument();
    expect(screen.getByTestId("stat-overdue")).toBeInTheDocument();
    expect(screen.getByTestId("workload-bar")).toBeInTheDocument();
    expect(screen.getByTestId("freshness-bars")).toBeInTheDocument();
    // The by-goal honesty label rides on every render of the rows.
    expect(screen.getByText(/Multi-tagged tasks count under each goal/)).toBeInTheDocument();
    expect(screen.getByTestId("nav-performance")).toBeInTheDocument();
  });

  it("switches the window through an in-picker preset — 90 days flips to weekly buckets, no refetch", async () => {
    const mocks = stubBindings({ ...datasetStubs });
    const namespaces = [mocks.TaskService, mocks.CatalogService, mocks.GoalService];
    const totalCalls = () =>
      namespaces.reduce(
        (n, ns) => n + Object.values(ns).reduce((m, fn) => m + fn.mock.calls.length, 0),
        0,
      );
    const user = userEvent.setup();
    renderWithRouter(routes, ["/performance"]);
    await screen.findByTestId("page-performance");

    const callsBefore = totalCalls();
    await user.click(screen.getByLabelText("Date range"));
    await user.click(await screen.findByText("Last 90 days"));

    expect(await screen.findByText(/Weekly buckets/)).toBeInTheDocument();
    expect(totalCalls()).toBe(callsBefore);
  });

  it("filters by goal client-side and carries the pick in the URL", async () => {
    const user = userEvent.setup();
    const { router } = renderWithRouter(routes, ["/performance"]);
    await screen.findByTestId("page-performance");

    await user.click(screen.getByTestId("focus-open"));
    await user.click(screen.getByTestId("focus-goal-g1"));
    // The pick travels through the URL, so the recomputed read follows it
    // asynchronously. The single task carries no goal — open now drops to
    // zero under the filter.
    await waitFor(() => expect(screen.getByTestId("stat-open-now")).toHaveTextContent("0"));
    await waitFor(() => expect(router.state.location.search).toContain("goal=g1"));
    // The trigger wears the goal it is filtering by.
    expect(screen.getByTestId("focus-open")).toHaveTextContent("garden");
  });

  it("reads the goal from the URL on load", async () => {
    renderWithRouter(routes, ["/performance?goal=g1"]);
    await screen.findByTestId("page-performance");

    expect(screen.getByTestId("stat-open-now")).toHaveTextContent("0");
    expect(screen.getByTestId("focus-open")).toHaveTextContent("garden");
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("a goal the load doesn't carry falls back to all goals with a toast", async () => {
    renderWithRouter(routes, ["/performance?goal=gone"]);
    await screen.findByTestId("page-performance");

    // The task is untagged, so the full world reads its one open task.
    expect(screen.getByTestId("stat-open-now")).toHaveTextContent("1");
    expect(screen.getByTestId("focus-open")).not.toHaveTextContent("·");
    await waitFor(() =>
      expect(showErrorToastMock).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("goal") }),
      ),
    );
  });

  it("roots through ?root= — the read scopes to the subtree and the RootBar names the path", async () => {
    stubBindings({ ...boardStubs });
    renderWithRouter(routes, ["/performance?root=b-tiles"]);
    await screen.findByTestId("page-performance");

    // Only the rooted leaf's subtree counts — the board's other open work
    // (root and sibling) is out of the read.
    expect(screen.getByTestId("stat-open-now")).toHaveTextContent("1");
    // The RootBar resolves the path to the root — its crumbs are the way back.
    expect(await screen.findByText("Pick tiles")).toBeInTheDocument();
  });

  it("the window rides the URL — a preset writes it, the default clears it", async () => {
    const user = userEvent.setup();
    const { router } = renderWithRouter(routes, ["/performance"]);
    await screen.findByTestId("page-performance");

    await user.click(screen.getByLabelText("Date range"));
    await user.click(await screen.findByText("Last 90 days"));
    await waitFor(() =>
      expect(router.state.location.search).toMatch(/\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/),
    );

    // The plain window has no params — an empty URL always means the default.
    await user.click(screen.getByLabelText("Date range"));
    await user.click(await screen.findByText("Last 30 days"));
    await waitFor(() => expect(router.state.location.search).toBe(""));

    // The clear affordance rides a non-default window only, and it falls
    // back to the plain window — params and all.
    await user.click(screen.getByLabelText("Date range"));
    await user.click(await screen.findByText("Last 90 days"));
    await waitFor(() => expect(router.state.location.search).toMatch(/\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/));
    // findBy: the URL commits before React paints the new range (and its
    // clear affordance) into the picker.
    await user.click(await screen.findByLabelText("Clear date range"));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("a window in the URL restores on load", async () => {
    renderWithRouter(routes, ["/performance?from=2020-01-01&to=2020-12-31"]);

    // A year-long window is past the six-week line — weekly buckets, not
    // the plain 30-day default.
    expect(await screen.findByText(/Weekly buckets/)).toBeInTheDocument();
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("an unreadable window falls back to the default with a toast", async () => {
    renderWithRouter(routes, ["/performance?from=banana&to=2020-12-31"]);
    await screen.findByTestId("page-performance");

    expect(screen.queryByText(/Weekly buckets/)).not.toBeInTheDocument();
    await waitFor(() =>
      expect(showErrorToastMock).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("date range") }),
      ),
    );
  });

  it("roots from the toolbar Focus control — the URL, the scope, and the trail agree", async () => {
    const user = userEvent.setup();
    stubBindings({ ...boardStubs });
    const { router } = renderWithRouter(routes, ["/performance"]);
    await screen.findByTestId("page-performance");

    // Unrooted: the board's three open tasks.
    expect(screen.getByTestId("stat-open-now")).toHaveTextContent("3");

    // Charts carry no rows, so the way in is the toolbar's Focus control.
    await user.click(screen.getByTestId("focus-open"));
    await user.click(await screen.findByTestId("root-target-b-tiles"));

    await waitFor(() => expect(router.state.location.search).toBe("?root=b-tiles"));
    expect(screen.queryByTestId("focus-popover")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("stat-open-now")).toHaveTextContent("1"));
    expect(await screen.findByText("Pick tiles")).toBeInTheDocument();
  });

  it("a stale root falls back to the full world with the RootBar's notice", async () => {
    const user = userEvent.setup();
    stubBindings({ ...boardStubs });
    renderWithRouter(routes, ["/performance?root=gone"]);
    await screen.findByTestId("page-performance");

    expect(await screen.findByTestId("root-stale")).toBeInTheDocument();
    // Full world: the board's three open tasks.
    expect(screen.getByTestId("stat-open-now")).toHaveTextContent("3");

    // Dismissing is also the way back: the stale param leaves the URL
    // (async router navigation), and the bar stops warning once it does.
    await user.click(screen.getByTestId("root-stale-dismiss"));
    await waitFor(() => expect(screen.queryByTestId("root-stale")).not.toBeInTheDocument());
    expect(screen.getByTestId("stat-open-now")).toHaveTextContent("3");
  });
});
