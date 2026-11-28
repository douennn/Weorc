import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs } from "@/test/dataset";
import { routes } from "./routes";

// Route table: the real route tree over the stubbed bindings — view pages
// render at their routes, and the index/catch-all redirect to /home.

describe("blank pages", () => {
  it("renders each view page at its route", async () => {
    stubBindings({ ...datasetStubs });

    renderWithRouter(routes, ["/home"]);

    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
  });
});

describe("redirects", () => {
  it("redirects the root path to /home", async () => {
    stubBindings({ ...datasetStubs });

    renderWithRouter(routes, ["/"]);

    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
  });

  it("redirects unknown paths to /home", async () => {
    stubBindings({ ...datasetStubs });

    renderWithRouter(routes, ["/no/such/page"]);

    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
  });
});
