import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { RootBar } from "@/components/RootBar";
import type { TaskRecord } from "@/lib/types";

// RootBar is the view's root state and the way out of each. Its rooted
// branch is the ancestor trail: the flat bar
// it replaced could only name the current root, so stepping up a deep
// subtree meant exiting it entirely. These pin all three states.

function record(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
    status_id: "s-todo",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    in_inbox: false,
    position: "0000000010",
    created_at: "2026-10-05T00:00:00.000Z",
    updated_at: "2026-10-05T00:00:00.000Z",
    ready_to_complete: false,
    is_display_done: false,
    held: false,
    blocked: false,
    blockers: false,
    breadcrumbs: [],
    ...overrides,
  };
}

const path = [
  record({ id: "reno", title: "Kitchen reno" }),
  record({ id: "p", title: "Pick tile samples", parent_id: "reno" }),
];

const renderBar = (props: Partial<React.ComponentProps<typeof RootBar>> = {}) =>
  render(
    <MantineProvider env="test">
      <RootBar rootId={null} path={[]} resolving onRoot={() => {}} {...props} />
    </MantineProvider>,
  );

describe("RootBar", () => {
  it("unrooted: the trail shows Home alone — the same shape as rooted", async () => {
    const user = userEvent.setup();
    const onRoot = vi.fn();
    renderBar({ onRoot });

    // No ancestors above the full tree, so Home is the whole trail. It is
    // not inert: it is what unroots the view, so it stays clickable even
    // when there is nothing to clear.
    expect(screen.getByTestId("breadcrumb-nav")).toBeInTheDocument();
    expect(screen.getByTestId("breadcrumb-home")).toBeInTheDocument();
    expect(screen.queryByTestId("breadcrumb-root")).toBeNull();

    // Shares the rooted component, so rooting shifts nothing on the page.
    await user.click(screen.getByTestId("breadcrumb-home"));
    expect(onRoot).toHaveBeenCalledWith(null);
  });

  it("rooted: the trail names every ancestor and re-roots at any of them", async () => {
    const user = userEvent.setup();
    const onRoot = vi.fn();
    renderBar({ rootId: "p", path, onRoot });

    // The current root is present, and inert — it is where we already are.
    expect(screen.getByTestId("breadcrumb-root")).toHaveTextContent("Pick tile samples");
    expect(screen.queryByTestId("breadcrumb-p")).toBeNull();

    // Home clears the root entirely.
    await user.click(screen.getByTestId("breadcrumb-home"));
    expect(onRoot).toHaveBeenCalledWith(null);

    // An ancestor crumb steps up ONE level — not all the way out. This is
    // what the flat bar could not do, and the reason the trail came back.
    await user.click(screen.getByTestId("breadcrumb-reno"));
    expect(onRoot).toHaveBeenCalledWith("reno");
  });

  it("stale root: says the task is gone, and the dismissal is the way back", async () => {
    const user = userEvent.setup();
    const onRoot = vi.fn();
    const onDismiss = vi.fn();
    // The URL names "p" but the load does not contain it (archived/stale).
    renderBar({ rootId: "p", path: [], resolving: false, onRoot, onDismissStale: onDismiss });

    expect(screen.getByTestId("root-stale").textContent).toContain("no longer available");
    // Fallback is stated, not silent — the address bar must not lie alone.
    expect(screen.getByTestId("root-stale").textContent).toContain("full tree");

    await user.click(screen.getByTestId("root-stale-dismiss"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("a stale root never renders a half breadcrumb trail", () => {
    renderBar({ rootId: "p", path: [], resolving: false });

    expect(screen.queryByTestId("breadcrumb-nav")).toBeNull();
  });
});
