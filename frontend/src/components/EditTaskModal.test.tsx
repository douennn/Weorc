import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { EditTaskModal } from "@/components/EditTaskModal";
import { ApiError } from "@/lib/api";
import { localDateLabel } from "@/lib/day";
import { BOARD_STATUSES, GOAL, SIZE, STATUS, TASK } from "@/test/dataset";
import type { EditTaskValues, Status, TaskRecord } from "@/lib/types";

// EditTaskModal's own surface: value binding, unchanged-submit contract, save flow, inline
// validation, status selector, and the live-record rebind; the deep-edit flow through the real action route lives in tree-table.test.tsx's task-modals describe.

function tagged(): TaskRecord {
  return { ...TASK, priority: 2, size_id: SIZE.id, goals: [GOAL] };
}

function renderModal(
  task: TaskRecord,
  onSave = vi.fn().mockResolvedValue(undefined),
  onClose = vi.fn(),
  statuses: Status[] = [STATUS],
  onJump = vi.fn(),
  parent?: TaskRecord | null,
) {
  const view = render(
    <MantineProvider env="test">
      <EditTaskModal task={task} parent={parent} statuses={statuses} goals={[GOAL]} sizes={[SIZE]} onSave={onSave} onClose={onClose} onJump={onJump} onArchive={vi.fn()} />
    </MantineProvider>,
  );
  return { onSave, onClose, onJump, ...view };
}

describe("EditTaskModal", () => {
  it("binds the task's current values: title in, size label on the field", () => {
    renderModal(tagged());

    expect(screen.getByTestId("edit-title")).toHaveValue(TASK.title);
    // The size Select shows the catalog label — letters only, no numbers.
    expect(screen.getByTestId("edit-size")).toHaveValue(SIZE.name);
  });

  it("an unchanged submit still sends the current goals and size", async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal(tagged());

    await user.click(screen.getByTestId("edit-save"));

    expect(onSave).toHaveBeenCalled();
    const values = onSave.mock.calls[0]![0] as EditTaskValues;
    expect(values.title).toBe(TASK.title);
    expect(values.goals).toEqual([GOAL.id]);
    expect(values.size_id).toBe(SIZE.id);
    expect(values.priority).toBe("2");
  });

  it("edits flow through onSave", async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal(tagged());

    await user.clear(screen.getByTestId("edit-title"));
    await user.type(screen.getByTestId("edit-title"), "Renamed task");
    await user.click(screen.getByTestId("edit-save"));

    const values = onSave.mock.calls[0]![0] as EditTaskValues;
    expect(values.title).toBe("Renamed task");
  });

  it("refuses an empty title with an inline error", async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal(tagged());

    await user.clear(screen.getByTestId("edit-title"));
    await user.tab(); // on-blur validation
    expect(await screen.findByText("Title is required")).toBeInTheDocument();

    // The submit is refused client-side — nothing reached the write seam.
    await user.click(screen.getByTestId("edit-save"));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("a refusal naming a field from the save lands on its field — the modal stays open", async () => {
    const user = userEvent.setup();
    const onSave = vi
      .fn()
      .mockRejectedValue(new ApiError("validation", "priority must be 1..4", "priority"));
    const { onClose } = renderModal(tagged(), onSave);
    const show = vi.spyOn(notifications, "show");

    await user.click(screen.getByTestId("edit-save"));

    expect(await screen.findByText("priority must be 1..4")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // Routed, not toasted.
    expect(show).not.toHaveBeenCalled();
  });

  it("a save failure without a field toasts — the modal stays open", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockRejectedValue(new Error("bindings unavailable"));
    const { onClose } = renderModal(tagged(), onSave);
    const show = vi.spyOn(notifications, "show");

    await user.click(screen.getByTestId("edit-save"));

    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(expect.objectContaining({ message: "bindings unavailable", color: "red" })),
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("the title is focused on open — the row-title click lands here", async () => {
    renderModal(tagged());

    // react-focus-lock applies data-autofocus in an effect, not at mount.
    await waitFor(() => expect(screen.getByTestId("edit-title")).toHaveFocus());
  });

  it("a picked due date reaches onSave as a YYYY-MM-DD string", async () => {
    // The picker opens at the current month, so the day under test only exists on screen while
    // "today" sits in that month — freeze the clock or the assertion rots with the calendar.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 1));
    try {
      const user = userEvent.setup();
      const { onSave } = renderModal(tagged());

      // The date field is a Mantine DatePickerInput, bound by a manual onChange (not
      // form.getInputProps) — this pins that the picked Date is written back to form state and rides the submit contract.
      await user.click(screen.getByTestId("edit-due"));
      await user.click(await screen.findByRole("button", { name: /22 October 2026/ }));
      await user.click(screen.getByTestId("edit-save"));

      const values = onSave.mock.calls[0]![0] as EditTaskValues;
      expect(values.due_date).toBe("2026-10-22");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the due picker's presets set the capture grammar's phrases and close", async () => {
    // The clock is pinned so "Tomorrow" is an exact day; the preset values
    // are the same local-day strings parse.ts resolves from typed capture.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 1));
    try {
      const user = userEvent.setup();
      const { onSave } = renderModal(tagged());

      await user.click(screen.getByTestId("edit-due"));
      // All three capture phrases, as one-tap presets.
      for (const label of ["Today", "Tomorrow", "Next week", "In two weeks", "Next month"]) {
        expect(await screen.findByRole("button", { name: label })).toBeInTheDocument();
      }

      // One tap sets the date and closes the picker — Mantine's own
      // preset behaviour, no second confirmation.
      await user.click(await screen.findByRole("button", { name: "Tomorrow" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "1 October 2026" })).toBeNull());

      await user.click(screen.getByTestId("edit-save"));
      const values = onSave.mock.calls[0]![0] as EditTaskValues;
      expect(values.due_date).toBe("2026-10-02");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the approved D layout: the description is a real textarea and the journal lives in the modal", () => {
    renderModal(tagged());

    // A big writing surface, not a one-line input.
    expect(screen.getByTestId("edit-description").tagName).toBe("TEXTAREA");
    // Work Notes ride inside the modal (draft composer included).
    expect(screen.getByTestId("work-notes")).toBeInTheDocument();
    expect(screen.getByTestId("work-note-draft")).toBeInTheDocument();
    // The metadata band's small fields are all present.
    for (const id of ["edit-priority", "edit-due", "edit-goals", "edit-size", "edit-status"]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
  });

  it("the trail names the ancestors above the task — inert, the task is the bold last crumb", () => {
    renderModal({ ...TASK, breadcrumbs: ["Kitchen reno", "Paint walls"] });

    const trail = screen.getByTestId("edit-breadcrumbs");
    expect(trail).toHaveTextContent("Kitchen reno");
    expect(trail).toHaveTextContent("Paint walls");
    expect(trail).toHaveTextContent(TASK.title);
    // Context, not navigation: an anchor or button would turn the trail into a control.
    expect(trail.querySelector("a")).toBeNull();
    expect(trail.querySelector("button")).toBeNull();
  });

  it("a root task shows no trail — there are no ancestors to name", () => {
    renderModal({ ...TASK, breadcrumbs: [] });

    expect(screen.queryByTestId("edit-breadcrumbs")).not.toBeInTheDocument();
  });

  it("the due date sits with Size, above the description — the form stays one screen", () => {
    renderModal(tagged());

    const due = screen.getByTestId("edit-due");
    const size = screen.getByTestId("edit-size");
    const description = screen.getByTestId("edit-description");

    // Same sub-column as Size…
    expect(due.closest("[class*='Grid-col']")).toBe(size.closest("[class*='Grid-col']"));
    // …and above the description, so the column carries no full-width Due row of its own.
    expect(description.compareDocumentPosition(due) & Node.DOCUMENT_POSITION_PRECEDING).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );
  });

  it("the status selector binds the current pick and lists every status", async () => {
    const user = userEvent.setup();
    renderModal(tagged(), undefined, undefined, BOARD_STATUSES);

    // The input shows the catalog label for the task's current status.
    expect(screen.getByTestId("edit-status")).toHaveValue("Todo");

    await user.click(screen.getByTestId("edit-status"));
    for (const s of BOARD_STATUSES) {
      expect(await screen.findByTestId(`edit-status-option-${s.id}`)).toBeInTheDocument();
    }
  });

  it("a picked status reaches onSave as the pick", async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal(tagged(), undefined, undefined, BOARD_STATUSES);

    await user.click(screen.getByTestId("edit-status"));
    await user.click(await screen.findByTestId("edit-status-option-s-doing"));
    await user.click(screen.getByTestId("edit-save"));

    expect(onSave).toHaveBeenCalled();
    const values = onSave.mock.calls[0]![0] as EditTaskValues;
    expect(values.status_id).toBe("s-doing");
  });

  it("the trigger dot follows every pick without saving", async () => {
    const user = userEvent.setup();
    renderModal(tagged(), undefined, undefined, BOARD_STATUSES);

    // The dot is the Select's left section — beside the input.
    const dot = () =>
      screen.getByTestId("edit-status").closest(".mantine-Input-wrapper")!.querySelector(".status-dot")!;

    // The task opens Todo (open work → blue)…
    expect(dot().getAttribute("style")).toContain("rgb(34, 139, 230)");

    await user.click(screen.getByTestId("edit-status"));
    await user.click(await screen.findByTestId("edit-status-option-s-done"));
    // …a pick flips it (done → green)…
    expect(dot().getAttribute("style")).toContain("rgb(64, 192, 87)");

    // …and the NEXT pick flips it again. The second pick must be a THIRD status, not a return
    // to the original: picking back to Todo flips the field's dirty flag again, re-renders the modal, and masks the stale dot this pins.
    await user.click(screen.getByTestId("edit-status"));
    await user.click(await screen.findByTestId("edit-status-option-s-doing"));
    expect(dot().getAttribute("style")).toContain("rgb(34, 139, 230)");
  });

  it("the X discards — onSave is never called", async () => {
    const user = userEvent.setup();
    const { onSave, onClose } = renderModal(tagged());

    await user.click(screen.getByTestId("edit-close"));

    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("Save writes and stays open — the close flag rides false", async () => {
    const user = userEvent.setup();
    const { onSave, onClose } = renderModal(tagged());

    await user.click(screen.getByTestId("edit-save"));

    expect(onSave).toHaveBeenCalledWith(expect.anything(), false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Save & close writes with the close flag — the host is what closes", async () => {
    const user = userEvent.setup();
    const { onSave, onClose } = renderModal(tagged());

    await user.click(screen.getByTestId("edit-save-close"));

    expect(onSave).toHaveBeenCalledWith(expect.anything(), true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Save & close validates like Save — an empty title never reaches the write seam", async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal(tagged());

    await user.clear(screen.getByTestId("edit-title"));
    await user.click(screen.getByTestId("edit-save-close"));

    expect(await screen.findByText("Title is required")).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("Save IS the form's submit button — the association Enter's implicit submission needs", () => {
    // jsdom has no implicit submission (user-event dispatches no submit on Enter), so this
    // pins the contract and tree.spec.ts presses Enter in a real browser.
    renderModal(tagged());

    const save = screen.getByTestId("edit-save");
    expect(save).toHaveAttribute("type", "submit");
    expect(save).toHaveAttribute("form", "edit-task-form");
    expect(screen.getByTestId("edit-task-form")).toBeInTheDocument();
  });

  it("only the button that started the save wears the spinner", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    renderModal(tagged(), onSave);

    await user.click(screen.getByTestId("edit-save-close"));

    // The clicked one spins…
    expect(screen.getByTestId("edit-save-close")).toHaveAttribute("data-loading");
    // …the other is merely inert — no spinner of its own.
    expect(screen.getByTestId("edit-save")).not.toHaveAttribute("data-loading");
    expect(screen.getByTestId("edit-save")).toBeDisabled();

    release();
    await waitFor(() => expect(screen.getByTestId("edit-save-close")).toBeEnabled());
    expect(screen.getByTestId("edit-save")).toBeEnabled();
  });

  it("Save disables while the save is in flight", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    renderModal(tagged(), onSave);

    await user.click(screen.getByTestId("edit-save"));
    expect(onSave).toHaveBeenCalled();
    expect(screen.getByTestId("edit-save")).toBeDisabled();

    release();
    await waitFor(() => expect(screen.getByTestId("edit-save")).toBeEnabled());
  });

  it("a live change mid-save rebinds the moved field only — the captured edit survives the flight", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const view = (t: TaskRecord) => (
      <MantineProvider env="test">
        <EditTaskModal task={t} statuses={[STATUS]} goals={[GOAL]} sizes={[SIZE]} onSave={onSave} onClose={vi.fn()} onJump={vi.fn()} onArchive={vi.fn()} />
      </MantineProvider>
    );
    const { rerender } = render(view(tagged()));

    // A captured edit: the title a failed save's retry must keep.
    await user.clear(screen.getByTestId("edit-title"));
    await user.type(screen.getByTestId("edit-title"), "Captured title");
    // Save in flight (the busy window)…
    await user.click(screen.getByTestId("edit-save"));
    expect(screen.getByTestId("edit-save")).toBeDisabled();

    // …a live write lands mid-flight (the undo-under-save seam: priority
    // moves under the open modal)…
    rerender(view({ ...tagged(), priority: 4 }));

    // …the moved field follows live immediately…
    expect(screen.getByTestId("edit-priority")).toHaveValue("p4");
    // …and the captured edit is untouched: the retry re-sends it instead of
    // the pre-move value, and the moved field never reverts to it.
    expect(screen.getByTestId("edit-title")).toHaveValue("Captured title");

    release();
    await waitFor(() => expect(screen.getByTestId("edit-save")).toBeEnabled());
    expect(screen.getByTestId("edit-priority")).toHaveValue("p4");
    expect(screen.getByTestId("edit-title")).toHaveValue("Captured title");
  });

  it("the status placeholder is the task's own status name — it carries the name the catalog can't", () => {
    // Unmatched bound id: the Select's input renders empty, so the
    // placeholder is what names the current status — the one case it shows.
    renderModal(tagged(), undefined, undefined, []);
    expect(screen.getByTestId("edit-status")).toHaveAttribute("placeholder", TASK.status_name);
  });

  it("a live-record change rebinds the form — the status pick tracks it", () => {
    // The undo-under-modal seam: initialFromTask + the prevForm effect must
    // cover the new field, or Save would write the pre-change pick back.
    const { rerender } = renderModal(tagged());
    expect(screen.getByTestId("edit-status")).toHaveValue("Todo");

    const moved: TaskRecord = {
      ...tagged(),
      status_id: "s-doing",
      status_name: "Doing",
      status_display: "Doing",
      status_type: "open",
    };
    rerender(
      <MantineProvider env="test">
        <EditTaskModal task={moved} statuses={BOARD_STATUSES} goals={[GOAL]} sizes={[SIZE]} onSave={vi.fn()} onClose={vi.fn()} onJump={vi.fn()} onArchive={vi.fn()} />
      </MantineProvider>,
    );

    expect(screen.getByTestId("edit-status")).toHaveValue("Doing");
  });

  it("a clean form jumps without asking — onJump fires with the view", async () => {
    const user = userEvent.setup();
    const { onJump, onClose } = renderModal(tagged());

    await user.click(screen.getByTestId("edit-root-tree"));

    // The modal leaves (close first — same-route navigation keeps the page
    // mounted) and hands the view to the host, which resolves the target.
    expect(onJump).toHaveBeenCalledWith("tree");
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByTestId("edit-root-ask")).not.toBeInTheDocument();
  });

  it("a dirty form asks first — cancel keeps the modal and the edits", async () => {
    const user = userEvent.setup();
    const { onJump, onClose } = renderModal(tagged());
    await user.clear(screen.getByTestId("edit-title"));
    await user.type(screen.getByTestId("edit-title"), "Renamed in flight");

    await user.click(screen.getByTestId("edit-root-kanban"));

    // The ask opens over the modal; nothing has left yet.
    expect(await screen.findByTestId("edit-root-ask")).toBeInTheDocument();
    expect(onJump).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("edit-root-ask-cancel"));
    await waitFor(() => expect(screen.queryByTestId("edit-root-ask")).not.toBeInTheDocument());
    expect(screen.getByTestId("edit-task-form")).toBeInTheDocument();
    expect(screen.getByTestId("edit-title")).toHaveValue("Renamed in flight");
    expect(onJump).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("confirming the ask discards the edits and jumps", async () => {
    const user = userEvent.setup();
    const { onJump, onClose } = renderModal(tagged());
    await user.clear(screen.getByTestId("edit-title"));
    await user.type(screen.getByTestId("edit-title"), "Renamed in flight");

    await user.click(screen.getByTestId("edit-root-kanban"));
    await user.click(await screen.findByTestId("edit-root-ask-confirm"));

    expect(onJump).toHaveBeenCalledWith("kanban");
    expect(onClose).toHaveBeenCalled();
  });

  it("Escape cancels the ask only — the modal and the edits stay", async () => {
    const user = userEvent.setup();
    const { onJump, onClose } = renderModal(tagged());
    await user.clear(screen.getByTestId("edit-title"));
    await user.type(screen.getByTestId("edit-title"), "Renamed in flight");
    await user.click(screen.getByTestId("edit-root-tree"));
    await screen.findByTestId("edit-root-ask");

    // Both modals register a window-capture Escape listener; the modal's is
    // gated while the ask is stacked, so one Escape peels one layer.
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByTestId("edit-root-ask")).not.toBeInTheDocument());
    expect(screen.getByTestId("edit-task-form")).toBeInTheDocument();
    expect(screen.getByTestId("edit-title")).toHaveValue("Renamed in flight");
    expect(onJump).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a rebind after undo never reads dirty — the jump goes through", async () => {
    const user = userEvent.setup();
    const { onJump, rerender } = renderModal(tagged());

    // The undo-rebind seam: setValues resets the form to the LIVE record under the open modal;
    // Mantine's isDirty would false-positive (its snapshot is only taken at initialize/resetDirty — the rebind never resets it), so the dirty check compares against the live task instead.
    const moved: TaskRecord = {
      ...tagged(),
      title: "Renamed by undo",
      status_id: "s-doing",
      status_name: "Doing",
      status_display: "Doing",
      status_type: "open",
    };
    rerender(
      <MantineProvider env="test">
        <EditTaskModal task={moved} statuses={BOARD_STATUSES} goals={[GOAL]} sizes={[SIZE]} onSave={vi.fn()} onClose={vi.fn()} onJump={onJump} onArchive={vi.fn()} />
      </MantineProvider>,
    );

    await user.click(screen.getByTestId("edit-root-tree"));

    expect(screen.queryByTestId("edit-root-ask")).not.toBeInTheDocument();
    expect(onJump).toHaveBeenCalledWith("tree");
  });

  describe("parent suggestion bands", () => {
    const PARENT: TaskRecord = { ...TASK, id: "p-root", title: "Parent task", priority: 1, due_date: "2026-10-20" };
    // The button shows the parent's value with no prefix (the down arrow
    // carries the provenance), so the due assertions bind the rendered label.
    const PARENT_DUE_LABEL = localDateLabel(PARENT.due_date) ?? "";

    it("offers the parent's priority when it differs — copy fills the field, Save writes it, the offer clears", async () => {
      const user = userEvent.setup();
      const { onSave } = renderModal(tagged(), undefined, undefined, [STATUS], vi.fn(), PARENT);

      // Child p2 under a p1 parent: the band names the parent's value.
      expect(screen.getByTestId("edit-priority-suggestion")).toHaveTextContent("p1");
      expect(screen.getByTestId("edit-priority")).toHaveValue("p2");

      await user.click(screen.getByTestId("edit-priority-copy"));
      // The copy fills the FIELD (save-gated like every other field)…
      expect(screen.getByTestId("edit-priority")).toHaveValue("p1");
      // …and the offer clears itself: the form now matches the parent.
      expect(screen.queryByTestId("edit-priority-suggestion")).not.toBeInTheDocument();

      await user.click(screen.getByTestId("edit-save"));
      const values = onSave.mock.calls[0]![0] as EditTaskValues;
      expect(values.priority).toBe("1");
    });

    it("the offer tracks the FORM: a manual pick matching the parent silences it", async () => {
      const user = userEvent.setup();
      renderModal(tagged(), undefined, undefined, [STATUS], vi.fn(), PARENT);

      // Let the modal's late-refocus pass land first: it re-focuses the title 30ms after mount,
      // and a click beating that timer gets its Select blurred shut (onBlur closes the dropdown).
      await waitFor(() => expect(screen.getByTestId("edit-title")).toHaveFocus());

      expect(screen.getByTestId("edit-priority-suggestion")).toBeInTheDocument();
      await user.click(screen.getByTestId("edit-priority"));
      await user.click(await screen.findByRole("option", { name: "p1" }));
      expect(screen.queryByTestId("edit-priority-suggestion")).not.toBeInTheDocument();
    });

    it("silent when the values agree, when the parent carries no priority, and for a root task", () => {
      const agreed: TaskRecord = { ...tagged(), priority: 1 };
      const { rerender } = renderModal(agreed, undefined, undefined, [STATUS], vi.fn(), PARENT);
      expect(screen.queryByTestId("edit-priority-suggestion")).not.toBeInTheDocument();

      const uncutParent: TaskRecord = { ...PARENT, priority: undefined };
      rerender(
        <MantineProvider env="test">
          <EditTaskModal task={tagged()} parent={uncutParent} statuses={[STATUS]} goals={[GOAL]} sizes={[SIZE]} onSave={vi.fn()} onClose={vi.fn()} onJump={vi.fn()} onArchive={vi.fn()} />
        </MantineProvider>,
      );
      expect(screen.queryByTestId("edit-priority-suggestion")).not.toBeInTheDocument();

      rerender(
        <MantineProvider env="test">
          <EditTaskModal task={tagged()} statuses={[STATUS]} goals={[GOAL]} sizes={[SIZE]} onSave={vi.fn()} onClose={vi.fn()} onJump={vi.fn()} onArchive={vi.fn()} />
        </MantineProvider>,
      );
      expect(screen.queryByTestId("edit-priority-suggestion")).not.toBeInTheDocument();
    });

    it("offers the parent's due date when the child's differs — copy fills and saves", async () => {
      const user = userEvent.setup();
      const { onSave } = renderModal(tagged(), undefined, undefined, [STATUS], vi.fn(), PARENT);

      // tagged() carries no due date — the parent's date is offered, and an
      // undated child never warns (there is no date to be after anything).
      expect(screen.getByTestId("edit-due-suggestion")).toHaveTextContent(PARENT_DUE_LABEL);
      expect(screen.queryByTestId("edit-due-warning")).not.toBeInTheDocument();
      await user.click(screen.getByTestId("edit-due-copy"));
      expect(screen.queryByTestId("edit-due-suggestion")).not.toBeInTheDocument();

      await user.click(screen.getByTestId("edit-save"));
      const values = onSave.mock.calls[0]![0] as EditTaskValues;
      expect(values.due_date).toBe("2026-10-20");
    });

    it("the due offer is silent when the dates agree", () => {
      const child: TaskRecord = { ...tagged(), due_date: "2026-10-20" };
      renderModal(child, undefined, undefined, [STATUS], vi.fn(), PARENT);
      expect(screen.queryByTestId("edit-due-suggestion")).not.toBeInTheDocument();
    });

    it("a child due after its parent is annotated — Copy repairs the violation", async () => {
      const user = userEvent.setup();
      const { onSave } = renderModal(
        { ...tagged(), due_date: "2026-10-25" },
        undefined,
        undefined,
        [STATUS],
        vi.fn(),
        PARENT,
      );

      // Warn, not refuse: the line under the field names the violation…
      expect(screen.getByTestId("edit-due-warning")).toHaveTextContent("child is due after");
      expect(screen.getByTestId("edit-due-suggestion")).toHaveTextContent(PARENT_DUE_LABEL);

      // …and the copy repairs it — equal dates clear the offer and the warning.
      await user.click(screen.getByTestId("edit-due-copy"));
      expect(screen.queryByTestId("edit-due-suggestion")).not.toBeInTheDocument();
      expect(screen.queryByTestId("edit-due-warning")).not.toBeInTheDocument();

      // Save never refuses on the warning alone.
      await user.click(screen.getByTestId("edit-save"));
      const values = onSave.mock.calls[0]![0] as EditTaskValues;
      expect(values.due_date).toBe("2026-10-20");
    });

    it("a child due earlier than its parent is a plain offer — no warning", () => {
      const child: TaskRecord = { ...tagged(), due_date: "2026-10-15" };
      renderModal(child, undefined, undefined, [STATUS], vi.fn(), PARENT);
      expect(screen.getByTestId("edit-due-suggestion")).toHaveTextContent(PARENT_DUE_LABEL);
      expect(screen.queryByTestId("edit-due-warning")).not.toBeInTheDocument();
    });

    it("offers the parent's goals when the tag sets differ — copy replaces the child's tags", async () => {
      const user = userEvent.setup();
      const goalParent: TaskRecord = { ...PARENT, goals: [GOAL] };
      const { onSave } = renderModal({ ...TASK }, undefined, undefined, [STATUS], vi.fn(), goalParent);

      expect(screen.getByTestId("edit-goals-suggestion")).toHaveTextContent("garden");

      await user.click(screen.getByTestId("edit-goals-copy"));
      // The copy REPLACES the set — the offer clears once the tags match.
      expect(screen.queryByTestId("edit-goals-suggestion")).not.toBeInTheDocument();

      await user.click(screen.getByTestId("edit-save"));
      const values = onSave.mock.calls[0]![0] as EditTaskValues;
      expect(values.goals).toEqual([GOAL.id]);
    });

    it("an identical tag set silences the goals offer", () => {
      const goalParent: TaskRecord = { ...PARENT, goals: [GOAL] };
      renderModal(tagged(), undefined, undefined, [STATUS], vi.fn(), goalParent);
      expect(screen.queryByTestId("edit-goals-suggestion")).not.toBeInTheDocument();
    });

    it("re-parenting re-aims the offers — the bands are derived at read", () => {
      const OTHER: TaskRecord = { ...PARENT, id: "p-other", priority: 3, due_date: "2026-11-01" };
      const view = (p: TaskRecord | null | undefined) => (
        <MantineProvider env="test">
          <EditTaskModal task={tagged()} parent={p} statuses={[STATUS]} goals={[GOAL]} sizes={[SIZE]} onSave={vi.fn()} onClose={vi.fn()} onJump={vi.fn()} onArchive={vi.fn()} />
        </MantineProvider>
      );
      const { rerender } = render(view(PARENT));
      expect(screen.getByTestId("edit-priority-suggestion")).toHaveTextContent("p1");

      rerender(view(OTHER));
      expect(screen.getByTestId("edit-priority-suggestion")).toHaveTextContent("p3");
      expect(screen.getByTestId("edit-due-suggestion")).toHaveTextContent(localDateLabel(OTHER.due_date) ?? "");
    });
  });
});
