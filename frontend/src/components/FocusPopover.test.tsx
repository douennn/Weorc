import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { FocusPopover } from "@/components/FocusPopover";
import type { Goal, TaskRecord } from "@/lib/types";

function record(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
    status_id: "todo",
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

const GOALS: Goal[] = [
  { id: "g1", name: "garden", color: "#00ff00" },
  { id: "g2", name: "health", color: "#3399ff" },
];

// A read can root anywhere, so every live task is on offer — path labels,
// like the move palette's.
const RECORDS: TaskRecord[] = [
  record({ id: "reno", title: "Reno" }),
  record({ id: "paint", title: "Paint", parent_id: "reno", breadcrumbs: ["Reno"] }),
  record({ id: "walls", title: "Walls", parent_id: "paint", breadcrumbs: ["Reno", "Paint"] }),
  record({ id: "garden", title: "Garden", position: "0000000020" }),
];

function renderPopover(props: Partial<ComponentProps<typeof FocusPopover>> = {}) {
  const onGoalChange = vi.fn();
  const onRootChange = vi.fn();
  render(
    <MantineProvider env="test">
      <FocusPopover
        records={RECORDS}
        goals={GOALS}
        rootId={null}
        goalId={null}
        onGoalChange={onGoalChange}
        onRootChange={onRootChange}
        {...props}
      />
    </MantineProvider>,
  );
  return { onGoalChange, onRootChange };
}

describe("FocusPopover", () => {
  it("stacks the goal section above the root section, Full tree first", async () => {
    const user = userEvent.setup();
    renderPopover();

    await user.click(screen.getByTestId("focus-open"));
    const dropdown = screen.getByTestId("focus-popover");

    // Both sections are present, and goal sits above root.
    const goalHeader = screen.getByTestId("focus-section-goal");
    const rootHeader = screen.getByTestId("focus-section-root");
    expect(goalHeader.compareDocumentPosition(rootHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Goal options come first, then Full tree, then the candidates in
    // record order.
    expect([...dropdown.querySelectorAll("button")].map((b) => b.dataset.testid)).toEqual([
      "focus-goal-all",
      "focus-goal-g1",
      "focus-goal-g2",
      "root-target-full",
      "root-target-reno",
      "root-target-paint",
      "root-target-walls",
      "root-target-garden",
    ]);
    // Breadcrumb labels carry the path, not just the bare title.
    expect(screen.getByTestId("root-target-paint")).toHaveTextContent("Reno › Paint");
  });

  it("a goal pick reports the goal and closes the dropdown", async () => {
    const user = userEvent.setup();
    const { onGoalChange } = renderPopover();

    await user.click(screen.getByTestId("focus-open"));
    await user.click(screen.getByTestId("focus-goal-g2"));
    expect(onGoalChange).toHaveBeenCalledWith("g2");
    expect(screen.queryByTestId("focus-popover")).not.toBeInTheDocument();

    // All goals is the same picker's null, not a separate control.
    await user.click(screen.getByTestId("focus-open"));
    await user.click(screen.getByTestId("focus-goal-all"));
    expect(onGoalChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByTestId("focus-popover")).not.toBeInTheDocument();
  });

  it("a task pick reports the root and closes the dropdown", async () => {
    const user = userEvent.setup();
    const { onRootChange } = renderPopover();

    await user.click(screen.getByTestId("focus-open"));
    await user.click(screen.getByTestId("root-target-reno"));
    expect(onRootChange).toHaveBeenCalledWith("reno");
    expect(screen.queryByTestId("focus-popover")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("focus-open"));
    await user.click(screen.getByTestId("root-target-full"));
    expect(onRootChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByTestId("focus-popover")).not.toBeInTheDocument();
  });

  it("search narrows on the path label; no matches says so", async () => {
    const user = userEvent.setup();
    renderPopover();

    await user.click(screen.getByTestId("focus-open"));
    await user.type(screen.getByTestId("root-search"), "walls");
    expect(screen.getByTestId("root-target-walls")).toBeInTheDocument();
    expect(screen.queryByTestId("root-target-reno")).not.toBeInTheDocument();
    // The full-world option is not a task — it stays on offer.
    expect(screen.getByTestId("root-target-full")).toBeInTheDocument();

    await user.clear(screen.getByTestId("root-search"));
    await user.type(screen.getByTestId("root-search"), "zz-nothing");
    expect(screen.getByText("No matches")).toBeInTheDocument();
  });

  it("the trigger wears the goal that is set, and nothing when all are", () => {
    const { rerender } = render(
      <MantineProvider env="test">
        <FocusPopover
          records={RECORDS}
          goals={GOALS}
          rootId={null}
          goalId="g1"
          onGoalChange={vi.fn()}
          onRootChange={vi.fn()}
        />
      </MantineProvider>,
    );
    expect(screen.getByTestId("focus-open")).toHaveTextContent("Focus… · garden");

    rerender(
      <MantineProvider env="test">
        <FocusPopover
          records={RECORDS}
          goals={GOALS}
          rootId="reno"
          goalId={null}
          onGoalChange={vi.fn()}
          onRootChange={vi.fn()}
        />
      </MantineProvider>,
    );
    expect(screen.getByTestId("focus-open")).toHaveTextContent("Focus…");
    expect(screen.getByTestId("focus-open")).not.toHaveTextContent("·");
  });
});
