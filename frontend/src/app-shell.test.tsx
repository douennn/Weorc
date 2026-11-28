import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs } from "@/test/dataset";
import { routes } from "@/routes";
import { useConnection } from "@/lib/connection";

// The shell's Ctrl+Z handler is pinned through a mocked undo seam: the
// hotkey's contract is which target owns the key, not the stack itself
// (lib/undo has its own suite).
const { undoMock, redoMock } = vi.hoisted(() => ({ undoMock: vi.fn(), redoMock: vi.fn() }));
vi.mock("@/lib/undo", () => ({
  undo: undoMock,
  redo: redoMock,
  useUndo: () => ({ undo: undoMock, redo: redoMock, canUndo: false, canRedo: false }),
}));

// App shell: sidebar navigation, driven through the real route table.
// Only the bindings module is stubbed.
//
// Navigation is the left sidebar, not the old top switcher: the nav-* testids
// survive, so the churn here is the container assertion, not the flows.

function stubSignedIn() {
  stubBindings({ ...datasetStubs });
}

describe("chrome", () => {
  it("renders the sidebar and child route content", async () => {
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);

    expect(await screen.findByTestId("app-shell")).toBeInTheDocument();
    expect(await screen.findByTestId("app-navbar")).toBeInTheDocument();
    // The child page renders inside the shell's main region via <Outlet/>.
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();
    expect(screen.getByTestId("app-main").contains(screen.getByTestId("page-home"))).toBe(true);
  });

  it("pins Settings at the bottom of the sidebar", async () => {
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);

    const navbar = await screen.findByTestId("app-navbar");
    const settings = screen.getByTestId("nav-settings");
    // Settings is the navbar's last section; the views ride Mantine's grow
    // Section above it — that flex-grow is what pins settings to the bottom
    // (the owner block's removal left it hugging the view list).
    expect(settings.parentElement).toBe(navbar.lastElementChild);
    expect(navbar.querySelector("[data-grow]")).toContainElement(screen.getByTestId("nav-tree"));
  });

  // The header IS the inline capture bar —
  // always mounted, sticky at the top of every screen. Not a button, not a
  // modal — the "capture beats ceremony" lock.
  it("has the inline capture bar at the top of every screen", async () => {
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);

    const header = await screen.findByTestId("app-header");
    expect(header.contains(screen.getByTestId("quick-add-textarea"))).toBe(true);
    // The composer lives inside the main region (sticky), not the sidebar.
    expect(screen.getByTestId("app-main").contains(header)).toBe(true);
  });
});

describe("connection banner", () => {
  afterEach(() => {
    useConnection.setState({ lost: false });
  });

  it("stays hidden while the backend answers", async () => {
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);

    await screen.findByTestId("page-home");
    expect(screen.queryByTestId("connection-lost")).toBeNull();
  });

  it("renders in the sticky header while the connection is lost", async () => {
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("page-home");

    act(() => useConnection.setState({ lost: true }));

    const banner = await screen.findByTestId("connection-lost");
    // Inside the sticky capture bar, so the condition stays visible while
    // the page scrolls under it.
    expect(screen.getByTestId("app-header").contains(banner)).toBe(true);
    expect(screen.getByTestId("app-main").contains(banner)).toBe(true);
  });
});

describe("sidebar navigation", () => {
  it("navigates between the four views, keeping the chrome and swapping the page", async () => {
    const user = userEvent.setup();
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();

    await user.click(screen.getByTestId("nav-tree"));
    expect(await screen.findByTestId("page-tree")).toBeInTheDocument();
    expect(screen.getByTestId("app-shell")).toBeInTheDocument();

    await user.click(screen.getByTestId("nav-kanban"));
    expect(await screen.findByTestId("page-kanban")).toBeInTheDocument();

    await user.click(screen.getByTestId("nav-goals"));
    expect(await screen.findByTestId("page-goals")).toBeInTheDocument();
  });

  it("marks the active link for the current route", async () => {
    stubSignedIn();

    renderWithRouter(routes, ["/tree"]);

    const tree = await screen.findByTestId("nav-tree");
    expect(tree).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("nav-home")).not.toHaveAttribute("aria-current", "page");
  });

  it("pins ?root= across the view-switch links while rooted", async () => {
    stubSignedIn();

    renderWithRouter(routes, ["/tree?root=t1"]);

    // Every view link carries the param — even Home (which ignores it), so
    // a round trip through Home doesn't drop the rooted world.
    expect(await screen.findByTestId("nav-kanban")).toHaveAttribute("href", "/kanban?root=t1");
    expect(screen.getByTestId("nav-tree")).toHaveAttribute("href", "/tree?root=t1");
    expect(screen.getByTestId("nav-home")).toHaveAttribute("href", "/home?root=t1");
  });

  it("leaves the links plain when unrooted", async () => {
    stubSignedIn();

    renderWithRouter(routes, ["/tree"]);

    expect(await screen.findByTestId("nav-home")).toHaveAttribute("href", "/home");
    expect(screen.getByTestId("nav-kanban")).toHaveAttribute("href", "/kanban");
  });
});

describe("sidebar collapse", () => {
  // Collapsed state persists across visits:
  // one versioned localStorage key, hydrated at mount.

  // jsdom in this repo has no localStorage — stub a memory implementation so
  // hydration and save are exercised for real (same as lib/viewPrefs.test).
  function memoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      key: (i: number) => [...map.keys()][i] ?? null,
      removeItem: (k: string) => void map.delete(k),
      setItem: (k: string, v: string) => void map.set(k, v),
    };
  }

  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("collapses to an icon rail and expands again", async () => {
    const user = userEvent.setup();
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);

    const navbar = await screen.findByTestId("app-navbar");
    const toggle = screen.getByTestId("nav-collapse");
    expect(navbar).not.toHaveAttribute("data-collapsed");
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    await user.click(toggle);

    // The rail marks itself; labels hide via CSS (not asserted in jsdom), but
    // the links stay mounted so the accessible names survive.
    expect(screen.getByTestId("app-navbar")).toHaveAttribute("data-collapsed");
    expect(screen.getByTestId("nav-collapse")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("nav-tree")).toBeInTheDocument();

    await user.click(screen.getByTestId("nav-collapse"));

    expect(screen.getByTestId("app-navbar")).not.toHaveAttribute("data-collapsed");
    expect(screen.getByTestId("nav-collapse")).toHaveAttribute("aria-expanded", "true");

    // Round-trip: the toggled state was saved.
    expect(localStorage.getItem("weorc.nav.v1")).toBe("false");
  });

  it("persists a collapse to the versioned key", async () => {
    const user = userEvent.setup();
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);
    await user.click(await screen.findByTestId("nav-collapse"));

    expect(localStorage.getItem("weorc.nav.v1")).toBe("true");
  });

  it("hydrates collapsed from the stored state on mount", async () => {
    stubSignedIn();

    localStorage.setItem("weorc.nav.v1", "true");
    renderWithRouter(routes, ["/home"]);

    expect(await screen.findByTestId("app-navbar")).toHaveAttribute("data-collapsed");
    expect(screen.getByTestId("nav-collapse")).toHaveAttribute("aria-expanded", "false");
  });

  it("falls back to expanded on corrupt or absent stored state", async () => {
    stubSignedIn();

    localStorage.setItem("weorc.nav.v1", "not-a-boolean");
    renderWithRouter(routes, ["/home"]);
    expect(await screen.findByTestId("app-navbar")).not.toHaveAttribute("data-collapsed");

    localStorage.removeItem("weorc.nav.v1");
    renderWithRouter(routes, ["/home"]);
    expect(await screen.findByTestId("app-navbar")).not.toHaveAttribute("data-collapsed");
  });

  it("navigates between views while collapsed", async () => {
    const user = userEvent.setup();
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);
    expect(await screen.findByTestId("page-home")).toBeInTheDocument();

    await user.click(screen.getByTestId("nav-collapse"));
    await user.click(screen.getByTestId("nav-tree"));

    expect(await screen.findByTestId("page-tree")).toBeInTheDocument();
    expect(screen.getByTestId("app-shell")).toBeInTheDocument();
    expect(screen.getByTestId("nav-tree")).toHaveAttribute("aria-current", "page");
  });

  it("has a labelled toggle in both states", async () => {
    const user = userEvent.setup();
    stubSignedIn();

    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("page-home");

    // The toggle names itself for screen readers in both states.
    expect(screen.getByTestId("nav-collapse")).toHaveAttribute("aria-label", "Collapse navigation");

    await user.click(screen.getByTestId("nav-collapse"));

    expect(screen.getByTestId("nav-collapse")).toHaveAttribute("aria-label", "Expand navigation");
  });
});

describe("undo hotkey", () => {
  // The chrome-level Ctrl+Z owns the TASK stack only — a text field keeps
  // native text undo (the composer textarea and the edit modal's inputs
  // live under the always-mounted window listener).
  function ctrlZ(target: EventTarget, shift = false): KeyboardEvent {
    const ev = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      shiftKey: shift,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(ev);
    return ev;
  }

  it("leaves Ctrl+Z in a text field to native text undo", async () => {
    stubSignedIn();
    renderWithRouter(routes, ["/home"]);
    const textarea = await screen.findByTestId("quick-add-textarea");

    const ev = ctrlZ(textarea);

    // Not prevented → the browser's own undo proceeds; the task stack
    // is untouched.
    expect(ev.defaultPrevented).toBe(false);
    expect(undoMock).not.toHaveBeenCalled();
  });

  it("owns Ctrl+Z outside text fields — prevented and the task stack popped", async () => {
    stubSignedIn();
    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("app-shell");
    undoMock.mockClear();

    const ev = ctrlZ(document.body);

    expect(ev.defaultPrevented).toBe(true);
    expect(undoMock).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Shift+Z follows the same split — redo outside, native inside", async () => {
    stubSignedIn();
    renderWithRouter(routes, ["/home"]);
    await screen.findByTestId("app-shell");
    undoMock.mockClear();
    redoMock.mockClear();

    const outside = ctrlZ(document.body, true);
    expect(outside.defaultPrevented).toBe(true);
    expect(redoMock).toHaveBeenCalledTimes(1);
    expect(undoMock).not.toHaveBeenCalled();

    const textarea = await screen.findByTestId("quick-add-textarea");
    const inside = ctrlZ(textarea, true);
    expect(inside.defaultPrevented).toBe(false);
    expect(redoMock).toHaveBeenCalledTimes(1);
  });
});
