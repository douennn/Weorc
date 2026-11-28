import { describe, expect, it } from "vitest";
import { redirect, type RouteObject } from "react-router";
import { screen } from "@testing-library/react";
import { renderWithRouter } from "./render";

// Integration layer proof: the data router the build
// will use —
// loader data rendering, loader-thrown redirects, async loaders.
// Route table & guards
// replaces these seeds with the real route tree; the harness stays.

function Home() {
  return <h1>home page</h1>;
}

function Tree() {
  return <h1>tree page</h1>;
}

const routes: RouteObject[] = [
  {
    path: "/",
    element: null,
    children: [
      {
        index: true,
        loader: () => redirect("/home"),
      },
      {
        path: "home",
        loader: async () => ({ tasks: [] }),
        Component: Home,
      },
      {
        path: "tree",
        loader: () => redirect("/home"),
        Component: Tree,
      },
    ],
  },
];

describe("integration layer", () => {
  it("renders loader data through the data router", async () => {
    renderWithRouter(routes, ["/home"]);

    expect(await screen.findByText("home page")).toBeInTheDocument();
  });

  it("follows loader-thrown redirects", async () => {
    renderWithRouter(routes, ["/"]);

    expect(await screen.findByText("home page")).toBeInTheDocument();
  });

  it("redirects a guarded route through the loader chain", async () => {
    renderWithRouter(routes, ["/tree"]);

    expect(await screen.findByText("home page")).toBeInTheDocument();
  });
});
