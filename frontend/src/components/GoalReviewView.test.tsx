import { MantineProvider } from "@mantine/core";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { GoalReviewView } from "./GoalReviewView";
import type { Goal, Status, TaskRecord } from "@/lib/types";
import { plainDate } from "@/lib/day";

function record(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
    status_id: "done",
    status_name: "Done",
    status_display: "Done",
    status_type: "done",
    is_own_done: true,
    in_inbox: false,
    position: "0000000010",
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-02T00:00:00.000Z",
    ready_to_complete: false,
    is_display_done: true,
    held: false,
    blocked: false,
    blockers: false,
    breadcrumbs: [],
    ...overrides,
  };
}

const health: Goal = { id: "g1", name: "Health", color: "#4caf50", notes: "old note" };
const work: Goal = { id: "g2", name: "Work", color: "#1c7ed6" };

// The catalog the modal's status selector binds — one entry matching the
// fixtures' status_id so the Select finds its value.
const STATUSES: Status[] = [{ id: "done", name: "Done", type: "done", rank: 3, blocking: false }];

const records: TaskRecord[] = [
  record({ id: "t1", title: "Run", completed_at: "2026-10-02T00:00:00Z", goals: [health] }),
  record({ id: "t2", title: "Swim later", is_display_done: false, is_own_done: false, status_id: "todo", status_name: "Todo", status_display: "Todo", status_type: "open", goals: [health] }),
  record({ id: "t3", title: "Done elsewhere" }), // done, untagged
];

function renderReview(goal: Goal = health, onUpdate = vi.fn().mockResolvedValue(true), recs: TaskRecord[] = records) {
  const onBack = vi.fn();
  const onSaveEdit = vi.fn().mockResolvedValue(true);
  const onNavigate = vi.fn();
  render(
    <MantineProvider env="test">
      <GoalReviewView
        goal={goal}
        records={recs}
        goals={[]}
        sizes={[]}
        statuses={STATUSES}
        onUpdate={onUpdate}
        onSaveEdit={onSaveEdit}
        onArchive={vi.fn()}
        onNavigate={onNavigate}
        onBack={onBack}
      />
    </MantineProvider>,
  );
  return { onBack, onUpdate, onSaveEdit, onNavigate };
}

describe("GoalReviewView", () => {
  it("shows the goal and its completed tasks with dates — only the display-done tagged set", () => {
    renderReview();
    expect(screen.getByTestId("goal-review-badge")).toHaveTextContent("Health");
    const rows = screen.getAllByTestId("goal-completed-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("Run");
    expect(rows[0]).toHaveTextContent(plainDate("2026-10-02T00:00:00Z") ?? "");
    expect(screen.queryByText("Swim later")).not.toBeInTheDocument();
    expect(screen.queryByText("Done elsewhere")).not.toBeInTheDocument();
  });

  it("shows the empty state when nothing for the goal is completed", () => {
    const untagged: Goal = { id: "g9", name: "Empty", color: "#000" };
    renderReview(untagged, vi.fn());
    expect(screen.getByTestId("goal-completed-empty")).toBeInTheDocument();
  });

  it("lays the completed set out as its hierarchy — ancestors ride as indented context", () => {
    const home = record({
      id: "home",
      title: "Home",
      is_display_done: false,
      is_own_done: false,
      status_id: "todo",
      status_name: "Todo",
      status_display: "Todo",
      status_type: "open",
    }); // untagged ancestor
    const planted = record({ id: "planted", title: "Planted beds", parent_id: "home", goals: [health] });

    renderReview(health, vi.fn(), [home, planted]);

    const context = screen.getByTestId("goal-context-row");
    expect(context).toHaveTextContent("Home");
    expect(context).toHaveStyle("padding-left: 0px"); // the top-level ancestor

    const member = screen.getByTestId("goal-completed-row");
    expect(member).toHaveTextContent("Planted beds");
    expect(member).toHaveStyle("padding-left: 16px"); // one level under its ancestor
  });

  it("collapses the completed list so the review can own the screen", async () => {
    const user = userEvent.setup();
    renderReview();

    const toggle = screen.getByTestId("goal-completed-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByTestId("goal-completed-row")[0]).toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // aria-controls must resolve even while collapsed: the target stays
    // mounted, hidden — rows go invisible, not away.
    expect(document.getElementById("goal-completed-list")).not.toBeNull();
    expect(screen.getAllByTestId("goal-completed-row")[0]).not.toBeVisible();
    // The review survives the collapse — it is the page's point.
    expect(screen.getByTestId("goal-notes")).toBeVisible();

    await user.click(toggle);
    expect(screen.getAllByTestId("goal-completed-row")[0]).toBeVisible();
  });

  it("the notes draft never carries across goals — keyed per goal", async () => {
    const user = userEvent.setup();
    const noop = vi.fn().mockResolvedValue(true);
    const view = (goal: Goal) => (
      <MantineProvider env="test">
        <GoalReviewView goal={goal} records={records} goals={[]} sizes={[]} statuses={STATUSES} onUpdate={noop} onSaveEdit={noop} onNavigate={vi.fn()} onBack={vi.fn()} onArchive={vi.fn()} />
      </MantineProvider>
    );
    const { rerender } = render(view(health));

    await user.type(screen.getByTestId("goal-notes-input"), " draft");
    expect(screen.getByTestId("goal-notes-input")).toHaveValue("old note draft");

    rerender(view(work));
    // Work carries no notes: the keyed remount drops the other goal's draft
    // instead of letting it ride into this review.
    expect(screen.getByTestId("goal-notes-input")).toHaveValue("");
  });

  it("every row's title opens the deep-edit modal — a modal, never a route", async () => {
    const user = userEvent.setup();
    renderReview();

    await user.click(screen.getByTestId("goal-task-open-t1"));
    expect(await screen.findByTestId("edit-task-form")).toBeInTheDocument();
    // A plain open + close writes nothing.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("edit-task-form")).not.toBeInTheDocument());
  });

  it("back hands off to the caller", async () => {
    const user = userEvent.setup();
    const { onBack } = renderReview();
    await user.click(screen.getByTestId("goal-review-back"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("notes are dirty-tracked with an explicit save", async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderReview();

    expect(screen.getByTestId("goal-notes-input")).toHaveValue("old note");
    expect(screen.getByTestId("goal-notes-save")).toBeDisabled();

    await user.type(screen.getByTestId("goal-notes-input"), " updated");
    expect(screen.getByTestId("goal-notes-save")).toBeEnabled();

    await user.click(screen.getByTestId("goal-notes-save"));
    expect(onUpdate).toHaveBeenCalledWith("g1", { notes: "old note updated" });
    // The landed save ticks on the button.
    expect(await screen.findByTestId("success-tick")).toBeInTheDocument();
  });
});
