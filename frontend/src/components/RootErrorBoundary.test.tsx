import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import RootErrorBoundary from "@/components/RootErrorBoundary";
import type { RouteObject } from "react-router";

// The boundary's own branches, driven through the render seam with a
// purpose-built route tree (hand-rolled routers are banned — this goes
// through renderWithRouter like every other test). The dataset-loader
// refusal path — the boundary's main job — is already pinned by
// data-loading.test.tsx; this file covers what nothing else touches:
// route responses, thrown non-Errors, the dev-only stack, and the
// Try again link.

function boundaryRoutes(...boom: RouteObject[]): RouteObject[] {
  return [
    {
      path: "/",
      ErrorBoundary: RootErrorBoundary,
      children: [
        { index: true, Component: () => <div data-testid="home-ok" /> },
        ...boom,
      ],
    },
  ];
}

const thrower =
  (value: unknown): RouteObject["loader"] =>
  () => {
    throw value;
  };

it("a thrown Error renders the heading, the cause, and the dev stack", async () => {
  renderWithRouter(boundaryRoutes({ path: "boom", loader: thrower(new Error("kernel exploded")) }), ["/boom"]);

  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByText("Something went wrong.")).toBeInTheDocument();
  expect(screen.getByTestId("error-cause")).toHaveTextContent("kernel exploded");
  // The stack is dev-only — vitest runs the DEV build of the module.
  expect(screen.getByTestId("error-stack")).toHaveTextContent("kernel exploded");
  // The route's own UI never renders under the boundary.
  expect(screen.queryByTestId("home-ok")).not.toBeInTheDocument();
});

it("a thrown non-Error rides along as its string form, with no stack", async () => {
  renderWithRouter(boundaryRoutes({ path: "boom", loader: thrower("plain string failure") }), ["/boom"]);

  expect(await screen.findByTestId("error-cause")).toHaveTextContent("plain string failure");
  expect(screen.queryByTestId("error-stack")).not.toBeInTheDocument();
});

it("a null throw shows the heading with no cause at all", async () => {
  renderWithRouter(boundaryRoutes({ path: "boom", loader: thrower(null) }), ["/boom"]);

  expect(await screen.findByText("Something went wrong.")).toBeInTheDocument();
  expect(screen.queryByTestId("error-cause")).not.toBeInTheDocument();
  expect(screen.queryByTestId("error-stack")).not.toBeInTheDocument();
});

it("a 404 route response keeps its heading alone — no cause, no stack", async () => {
  renderWithRouter(
    boundaryRoutes({ path: "gone", loader: thrower(new Response("nope", { status: 404 })) }),
    ["/gone"],
  );

  expect(await screen.findByText("Page not found.")).toBeInTheDocument();
  expect(screen.queryByTestId("error-cause")).not.toBeInTheDocument();
  expect(screen.queryByTestId("error-stack")).not.toBeInTheDocument();
});

it("a non-404 route response names the status", async () => {
  renderWithRouter(
    boundaryRoutes({ path: "kaput", loader: thrower(new Response("bad", { status: 500 })) }),
    ["/kaput"],
  );

  expect(await screen.findByText("Error 500.")).toBeInTheDocument();
  expect(screen.queryByTestId("error-cause")).not.toBeInTheDocument();
});

it("Try again navigates home and the boundary leaves", async () => {
  const user = userEvent.setup();
  renderWithRouter(boundaryRoutes({ path: "boom", loader: thrower(new Error("boom")) }), ["/boom"]);

  await screen.findByRole("alert");
  await user.click(screen.getByRole("link", { name: "Try again" }));

  expect(await screen.findByTestId("home-ok")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByTestId("error-cause")).not.toBeInTheDocument();
});
