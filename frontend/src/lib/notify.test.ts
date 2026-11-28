import { describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";
import { notifications } from "@mantine/notifications";
import { errorMessage, showErrorToast, showUndoToast } from "./notify";

// The one toast seam (capture contract): the thrown error's message is
// what the user sees; anything unrecognized falls back to a generic line.
// Previously every test reaching this mocked it — this pins the real body.

function spyShow() {
  return vi.spyOn(notifications, "show").mockImplementation(() => "notif-id");
}

describe("showErrorToast", () => {
  it("surfaces an Error's message", () => {
    const show = spyShow();

    showErrorToast(new Error("boom"));

    expect(show).toHaveBeenCalledWith(expect.objectContaining({ message: "boom", color: "red" }));
    show.mockRestore();
  });

  it("surfaces the ApiError-shaped message (the envelope's message)", () => {
    const show = spyShow();

    showErrorToast({ message: "title is required" });

    expect(show).toHaveBeenCalledWith(expect.objectContaining({ message: "title is required" }));
    show.mockRestore();
  });

  it("falls back to a generic line for anything unrecognized", () => {
    const show = spyShow();

    showErrorToast("weird");
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ message: "Something went wrong" }));

    showErrorToast(null);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ message: "Something went wrong" }));
    show.mockRestore();
  });
});

describe("errorMessage", () => {
  it("reads an Error's or an object's message", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage({ message: "title is required" })).toBe("title is required");
  });

  it("falls back for anything without a usable message", () => {
    expect(errorMessage("weird")).toBe("Something went wrong");
    expect(errorMessage(null)).toBe("Something went wrong");
    expect(errorMessage({ message: undefined })).toBe("Something went wrong");
    expect(errorMessage({ message: "" })).toBe("Something went wrong");
  });
});

describe("showUndoToast", () => {
  it("shows a bounded green toast whose message carries the Undo button", () => {
    const show = spyShow();
    const onUndo = vi.fn();

    showUndoToast('Deleted "garden"', onUndo);

    // autoClose bounds the restore window — past it there is no undo.
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ color: "green", autoClose: 8000 }));
    const options = show.mock.calls[0]![0] as { message: unknown };
    expect(isValidElement(options.message)).toBe(true);
    show.mockRestore();
  });
});
