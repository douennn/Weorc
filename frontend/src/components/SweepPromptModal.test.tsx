import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { SweepPromptModal } from "@/components/SweepPromptModal";
import { TASK } from "@/test/dataset";

// The sweep-or-cancel prompt: exactly two
// buttons, closed on null, both paths call straight through — the adapter
// owns the semantics (sweep write vs dismiss), this is the surface.

function renderModal(props: Partial<ComponentProps<typeof SweepPromptModal>> = {}) {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  render(
    <MantineProvider env="test">
      <SweepPromptModal task={TASK} onCancel={onCancel} onConfirm={onConfirm} {...props} />
    </MantineProvider>,
  );
  return { onCancel, onConfirm };
}

describe("SweepPromptModal", () => {
  it("renders closed when there is no target", () => {
    renderModal({ task: null });
    expect(screen.queryByTestId("sweep-prompt")).not.toBeInTheDocument();
  });

  it("names the task and the two outcomes", () => {
    renderModal();
    const prompt = screen.getByTestId("sweep-prompt");
    expect(prompt).toHaveTextContent("Water the plants");
    expect(prompt).toHaveTextContent("sweeps the open children first");
    expect(screen.getByTestId("sweep-confirm")).toBeInTheDocument();
    expect(screen.getByTestId("sweep-cancel")).toBeInTheDocument();
  });

  it("confirm and cancel call straight through", async () => {
    const user = userEvent.setup();
    const { onCancel, onConfirm } = renderModal();

    await user.click(screen.getByTestId("sweep-confirm"));
    expect(onConfirm).toHaveBeenCalledOnce();

    await user.click(screen.getByTestId("sweep-cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
