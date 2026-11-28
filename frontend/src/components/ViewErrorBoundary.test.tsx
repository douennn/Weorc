import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import type { RouteObject } from "react-router";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs } from "@/test/dataset";
import { routes } from "@/routes";
import ViewErrorBoundary from "@/components/ViewErrorBoundary";

// The view-level boundary's contract: the fallback renders WHERE THE VIEW
// WOULD BE — the shell (sidebar, capture bar, nav) must survive, because
// that chrome is the recovery. Distinguished from the root boundary on
// purpose: this screen says the VIEW failed (no "Something went wrong.",
// no Try-again link — navigation is the retry), and a route response
// shows its status rather than the root's 404 copy.

// One route's Component swapped for a thrower, everything else — the real
// RootLayout, AppShell, loader, sibling views — untouched.
function withView(rs: RouteObject[], id: string, Component: ComponentType): RouteObject[] {
  return rs.map((r) =>
    r.id === id
      ? { ...r, Component }
      : r.children
        ? { ...r, children: withView(r.children, id, Component) }
        : r,
  );
}

const Explode: ComponentType = () => {
  throw new Error("view exploded");
};

it("a throwing view leaves the shell standing — fallback in place, navigation recovers", async () => {
  const user = userEvent.setup();
  stubBindings(datasetStubs);

  renderWithRouter(withView(routes, "tree", Explode), ["/tree"]);

  // The boundary renders in the view's slot with the view's own copy…
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByText("This view couldn't load.")).toBeInTheDocument();
  expect(screen.getByTestId("error-cause")).toHaveTextContent("view exploded");
  // …the dev stack rides here for the same reason it rides at the root.
  expect(screen.getByTestId("error-stack")).toHaveTextContent("view exploded");

  // …and the shell survives: sidebar, capture bar, every nav link. This is
  // the component's whole reason to exist — the root boundary would have
  // replaced all of it.
  expect(screen.getByTestId("app-shell")).toBeInTheDocument();
  expect(screen.getByTestId("quick-add-textarea")).toBeInTheDocument();
  expect(screen.getByTestId("nav-home")).toBeInTheDocument();
  expect(screen.getByTestId("nav-tree")).toBeInTheDocument();

  // Not the root's screen, and no Try-again link: navigation is the retry.
  expect(screen.queryByText("Something went wrong.")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Try again" })).not.toBeInTheDocument();

  // Recovery = the surviving nav: hop to a good view, the alert leaves.
  await user.click(screen.getByTestId("nav-home"));
  expect(await screen.findByTestId("home-view")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("a route response shows its status as the cause — the root's 404 copy stays root's", async () => {
  stubBindings(datasetStubs);

  // The proven shape (RootErrorBoundary.test's): a loader-only child
  // under a boundary-carrying parent. Views have no loaders today — this
  // pins the defensive Response branch of the cause logic, not a live
  // path; the shell-survives claim is the first test's (a component
  // throw, which is what view boundaries actually catch).
  const tree: RouteObject[] = [
    {
      path: "/",
      ErrorBoundary: ViewErrorBoundary,
      children: [
        {
          path: "boom",
          loader: () => {
            throw new Response("nope", { status: 404 });
          },
        },
      ],
    },
  ];
  renderWithRouter(tree, ["/boom"]);

  expect(await screen.findByText("This view couldn't load.")).toBeInTheDocument();
  expect(screen.getByTestId("error-cause")).toHaveTextContent("Error 404");
  expect(screen.queryByText("Page not found.")).not.toBeInTheDocument();
  // The distinguishing set: no root-style retry here either.
  expect(screen.queryByRole("link", { name: "Try again" })).not.toBeInTheDocument();
});
