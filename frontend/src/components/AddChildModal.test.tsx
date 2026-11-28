import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { AddChildModal, type AddChildModalProps } from "@/components/AddChildModal";
import { TASK } from "@/test/dataset";

// AddChildModal's own surface: naming, disabled-while-empty, trimmed submit, retry
// keeps the value, cancel closes. The create flow through the real action
// route lives in tree-table.test.tsx's task-modals describe.

function renderModal(
  onSave = vi.fn().mockResolvedValue(true),
  onClose = vi.fn(),
  props: Partial<AddChildModalProps> = {},
) {
  render(
    <MantineProvider env="test">
      <AddChildModal task={TASK} adding={false} onSave={onSave} onClose={onClose} {...props} />
    </MantineProvider>,
  );
  return { onSave, onClose };
}

describe("AddChildModal", () => {
  it("names the parent in the title and carries only the key hints", () => {
    renderModal();
    expect(screen.getByText(`Add child to ${TASK.title}`)).toBeInTheDocument();
    expect(screen.getByTestId("add-child-form")).toHaveTextContent("Enter saves; Esc cancels.");
  });

  it("keeps the confirm disabled while the title is empty", async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal();

    expect(screen.getByTestId("add-child-confirm")).toBeDisabled();
    await user.type(screen.getByTestId("add-child-title-input"), "   ");
    expect(screen.getByTestId("add-child-confirm")).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("submits the trimmed title and clears on success", async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal();

    await user.type(screen.getByTestId("add-child-title-input"), "  Spaced child  ");
    await user.click(screen.getByTestId("add-child-confirm"));

    expect(onSave).toHaveBeenCalledWith("Spaced child");
    await waitForValue("");
  });

  it("keeps the typed value when the save fails", async () => {
    const user = userEvent.setup();
    const { onSave } = renderModal(vi.fn().mockResolvedValue(false));

    await user.type(screen.getByTestId("add-child-title-input"), "Doomed child");
    await user.click(screen.getByTestId("add-child-confirm"));

    await waitForValue("Doomed child");
    expect(onSave).toHaveBeenCalledWith("Doomed child");
  });

  it("Cancel closes without saving", async () => {
    const user = userEvent.setup();
    const { onSave, onClose } = renderModal();

    await user.type(screen.getByTestId("add-child-title-input"), "Never sent");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("focuses the title input when the modal opens", async () => {
    renderModal();
    const input = screen.getByTestId("add-child-title-input");
    // Mantine's trap moves focus to [data-autofocus] after mount — the
    // reason the attribute exists instead of React's autoFocus.
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("re-takes focus from the row menu's late focus return", async () => {
    renderModal();
    const input = screen.getByTestId("add-child-title-input");

    // The menu restores focus to its trigger 10ms after it closes — after
    // the autofocus pass. Simulate that steal; the modal must win.
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    trigger.remove();
  });

  it("the second button saves through its own handler and clears on success", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(true);
    const onSaveAndEdit = vi.fn().mockResolvedValue(true);
    renderModal(onSave, vi.fn(), { onSaveAndEdit });

    await user.type(screen.getByTestId("add-child-title-input"), "  With details  ");
    await user.click(screen.getByTestId("add-child-edit"));

    expect(onSaveAndEdit).toHaveBeenCalledWith("With details");
    expect(onSave).not.toHaveBeenCalled();
    await waitForValue("");
  });

  it("keeps the edit button disabled while the title is empty", () => {
    renderModal(undefined, undefined, { onSave: vi.fn(), onSaveAndEdit: vi.fn() });

    expect(screen.getByTestId("add-child-edit")).toBeDisabled();
    expect(screen.getByTestId("add-child-confirm")).toBeDisabled();
  });

  it("stays out of the way when the flow doesn't opt in", () => {
    renderModal();
    expect(screen.queryByTestId("add-child-edit")).not.toBeInTheDocument();
  });
});

async function waitForValue(value: string) {
  const input = screen.getByTestId("add-child-title-input") as HTMLInputElement;
  await vi.waitFor(() => expect(input.value).toBe(value));
}
