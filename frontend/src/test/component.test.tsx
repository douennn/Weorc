import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useNavigate, useLocation } from "react-router";

// Component layer proof: plain component rendering + interaction inside a
// router context, no loaders involved. Components that consume loader data
// go through renderWithRouter (integration layer) instead.

function NavProbe() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <div>
      <span data-testid="path">{location.pathname}</span>
      <button type="button" onClick={() => navigate("/tree")}>
        go tree
      </button>
    </div>
  );
}

describe("component layer", () => {
  it("renders and handles interaction in a router context", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <Routes>
          <Route path="/" element={<NavProbe />} />
          <Route path="/home" element={<NavProbe />} />
          <Route path="/tree" element={<NavProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("path")).toHaveTextContent("/home");

    await user.click(screen.getByRole("button", { name: "go tree" }));

    expect(screen.getByTestId("path")).toHaveTextContent("/tree");
  });
});
