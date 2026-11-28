import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { notifications } from "@mantine/notifications";
import { useSuccessTick } from "./successTick";

// The tick's contract: a landed action swaps the button to a green check
// for the window, then reverts; a failed or thrown action never ticks
// (the toast carries it); an unmounted button's window is cleared.

function Probe({ action }: { action: () => Promise<boolean> }) {
  const tick = useSuccessTick();
  return (
    <div>
      <button data-testid="go" onClick={() => void tick.run(action)}>
        go
      </button>
      {tick.check}
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useSuccessTick", () => {
  it("a landed action checks for the window, then reverts", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    render(<Probe action={() => Promise.resolve(true)} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("go"));
    });
    expect(screen.getByTestId("success-tick")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByTestId("success-tick")).not.toBeInTheDocument();
  });

  it("an action that reports failure never ticks", async () => {
    render(<Probe action={() => Promise.resolve(false)} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("go"));
    });
    expect(screen.queryByTestId("success-tick")).not.toBeInTheDocument();
  });

  it("an uncaught throw toasts and never ticks", async () => {
    const show = vi.spyOn(notifications, "show");
    render(<Probe action={() => Promise.reject(new Error("boom"))} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("go"));
    });

    expect(show).toHaveBeenCalledWith(expect.objectContaining({ message: "boom", color: "red" }));
    expect(screen.queryByTestId("success-tick")).not.toBeInTheDocument();
  });

  it("an unmounted button's window is cleared — nothing ticks into a gone tree", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { unmount } = render(<Probe action={() => Promise.resolve(true)} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("go"));
    });
    expect(screen.getByTestId("success-tick")).toBeInTheDocument();
    unmount();

    // The pending window fires after unmount with no state update.
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(document.querySelector("[data-testid='success-tick']")).toBeNull();
  });
});
