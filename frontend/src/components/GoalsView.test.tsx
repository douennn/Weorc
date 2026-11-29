import { MantineProvider } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { GoalsView } from "./GoalsView";
import { ApiError } from "@/lib/api";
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

const health: Goal = { id: "g1", name: "Health", color: "#4caf50", notes: "old note" };
const work: Goal = { id: "g2", name: "Work", color: "#1c7ed6" };

// Task rows never render on the list — only the summary needs tagged
// records (the count and fraction).
const records: TaskRecord[] = [
  record({ id: "t1", title: "Run", goals: [health] }),
  record({
    id: "t2",
    title: "Swim",
    status_id: "done",
    status_name: "Done",
    status_display: "Done",
    status_type: "done",
    is_own_done: true,
    is_display_done: true,
    goals: [health, work],
  }),
  record({ id: "t3", title: "Untagged" }),
];

function renderGoals(
  goals: Goal[] = [health],
  goalActions = {
    create: vi.fn().mockResolvedValue(true),
    update: vi.fn().mockResolvedValue(true),
    remove: vi.fn().mockResolvedValue(true),
  },
  taskRecords: TaskRecord[] = records,
) {
  const onCreate = vi.fn();
  render(
    <MemoryRouter>
      <MantineProvider env="test">
        <GoalsView
          records={taskRecords}
          goals={goals}
          goalActions={goalActions}
          onCreate={onCreate}
        />
      </MantineProvider>
    </MemoryRouter>,
  );
  return { goalActions, onCreate };
}

describe("GoalsView", () => {
  it("renders the generated summary only — no task rows on this page", () => {
    renderGoals();
    expect(screen.getByTestId("goal-count")).toHaveTextContent("1/2 done");
    expect(screen.getByTestId("goal-progress")).toBeInTheDocument();
    // Review, not completion: tagged tasks are never listed here.
    expect(screen.queryByText("Run")).not.toBeInTheDocument();
    expect(screen.queryByText("Swim")).not.toBeInTheDocument();
    expect(screen.queryByTestId("goal-complete")).not.toBeInTheDocument();
  });

  it("the whole card opens the goal's review page — the ⋮ keeps its own target", () => {
    renderGoals();
    expect(screen.getByRole("link", { name: "Open Health review" })).toHaveAttribute("href", "/goals?goal=g1");
    expect(screen.getByTestId("goal-menu")).toBeInTheDocument();
  });

  it("the card's stat block carries the to-go count, the notes excerpt, and an overdue chip", () => {
    const overdue = record({ id: "t4", title: "Late", due_date: "2020-01-01", goals: [health] });
    renderGoals([health], undefined, [...records, overdue]);

    expect(screen.getByTestId("goal-count")).toHaveTextContent("1/3 done · 2 to go");
    expect(screen.getByTestId("goal-notes")).toHaveTextContent("old note");
    // The chip appears only when a tagged task is actually past due.
    expect(screen.getByTestId("goal-overdue")).toHaveTextContent("1 overdue");
  });

  it("no overdue chip when nothing tagged is past due", () => {
    renderGoals();
    expect(screen.queryByTestId("goal-overdue")).toBeNull();
  });

  it("the hero band aggregates goals and counts each task once", () => {
    renderGoals([health, work]);
    const hero = screen.getByTestId("goals-hero");
    expect(hero).toHaveTextContent("Goals2");
    // Distinct tasks: Swim carries both goals but is one task, and it is the
    // only done one — a per-goal sum would read 2/3.
    expect(hero).toHaveTextContent("Tasks done1/2");
    expect(hero).toHaveTextContent("In progress1");
    expect(hero).toHaveTextContent("Complete1");
  });

  it("edits through the card menu — the modal closes only when the write lands", async () => {
    const user = userEvent.setup();
    const { goalActions } = renderGoals();

    await user.click(screen.getByTestId("goal-menu"));
    await user.click(await screen.findByTestId("goal-edit"));
    expect(screen.getByTestId("goal-form")).toBeInTheDocument();

    const nameInput = screen.getByTestId("goal-name-input");
    await user.clear(nameInput);
    await user.type(nameInput, "Vitality");
    await user.click(screen.getByTestId("goal-save"));

    expect(goalActions.update).toHaveBeenCalledWith("g1", { name: "Vitality", color: "#4caf50" });
    // The modal unmounts on its close transition — poll, don't race it.
    await waitFor(() => expect(screen.queryByTestId("goal-form")).not.toBeInTheDocument());
  });

  it("deletes through a confirm gate — nothing written until confirmed", async () => {
    const user = userEvent.setup();
    const { goalActions } = renderGoals();

    await user.click(screen.getByTestId("goal-menu"));
    await user.click(await screen.findByTestId("goal-delete"));
    expect(screen.getByTestId("goal-delete-confirm")).toBeInTheDocument();
    expect(goalActions.remove).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("goal-delete-cancel"));
    // The gate unmounts on its close transition — poll, don't race it.
    await waitFor(() => expect(screen.queryByTestId("goal-delete-confirm")).not.toBeInTheDocument());
    expect(goalActions.remove).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("goal-menu"));
    await user.click(await screen.findByTestId("goal-delete"));
    await user.click(screen.getByTestId("goal-delete-confirm"));
    expect(goalActions.remove).toHaveBeenCalledWith("g1", "Health");
    await waitFor(() => expect(screen.queryByTestId("goal-delete-confirm")).not.toBeInTheDocument());
  });

  it("a refusal naming a field lands on the Name field — the modal stays open", async () => {
    const user = userEvent.setup();
    renderGoals([health], {
      create: vi.fn().mockResolvedValue(true),
      update: vi.fn().mockRejectedValue(new ApiError("validation", "name already exists", "name")),
      remove: vi.fn().mockResolvedValue(true),
    });
    const show = vi.spyOn(notifications, "show");

    await user.click(screen.getByTestId("goal-menu"));
    await user.click(await screen.findByTestId("goal-edit"));
    await user.click(screen.getByTestId("goal-save"));

    expect(await screen.findByText("name already exists")).toBeInTheDocument();
    expect(screen.getByTestId("goal-form")).toBeInTheDocument();
    // Routed, not toasted.
    expect(show).not.toHaveBeenCalled();
  });

  it("a failure without a field toasts — the modal stays open", async () => {
    const user = userEvent.setup();
    renderGoals([health], {
      create: vi.fn().mockResolvedValue(true),
      update: vi.fn().mockRejectedValue(new Error("bindings unavailable")),
      remove: vi.fn().mockResolvedValue(true),
    });
    const show = vi.spyOn(notifications, "show");

    await user.click(screen.getByTestId("goal-menu"));
    await user.click(await screen.findByTestId("goal-edit"));
    await user.click(screen.getByTestId("goal-save"));

    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(expect.objectContaining({ message: "bindings unavailable", color: "red" })),
    );
    expect(screen.getByTestId("goal-form")).toBeInTheDocument();
  });

  it("a pending save ignores a second submit — the Enter path included", async () => {
    const user = userEvent.setup();
    let release!: (ok: boolean) => void;
    const update = vi.fn().mockReturnValue(
      new Promise<boolean>((resolve) => {
        release = resolve;
      }),
    );
    renderGoals([health], {
      create: vi.fn().mockResolvedValue(true),
      update,
      remove: vi.fn().mockResolvedValue(true),
    });

    await user.click(screen.getByTestId("goal-menu"));
    await user.click(await screen.findByTestId("goal-edit"));

    await user.click(screen.getByTestId("goal-save"));
    expect(update).toHaveBeenCalledTimes(1);

    // The button is loading-disabled, but the form's Enter path re-fires
    // onSubmit — the guard holds the line to one write.
    fireEvent.submit(screen.getByTestId("goal-form"));
    expect(update).toHaveBeenCalledTimes(1);

    release(true);
    await waitFor(() => expect(screen.queryByTestId("goal-form")).not.toBeInTheDocument());
  });

  it("shows the empty state when there are no goals", () => {
    renderGoals([]);
    expect(screen.getByTestId("goals-empty")).toBeInTheDocument();
  });

  it("the first-run welcome's CTA fires the page's create seam", async () => {
    const user = userEvent.setup();
    const { onCreate } = renderGoals([]);

    const welcome = await screen.findByTestId("goals-empty");
    expect(welcome).toHaveTextContent("No goals yet");
    expect(welcome).toHaveTextContent("Create your first goal");

    await user.click(screen.getByTestId("first-run-add"));

    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});
