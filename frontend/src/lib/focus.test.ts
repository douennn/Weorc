import { describe, expect, it, vi } from "vitest";
import { addFormCollapse } from "./focus";

describe("addFormCollapse", () => {
  it("Escape always collapses — every other key leaves the form open", () => {
    const close = vi.fn();
    const handlers = addFormCollapse("", close);
    handlers.onKeyDown({ key: "Enter" });
    expect(close).not.toHaveBeenCalled();
    handlers.onKeyDown({ key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a blur collapses only an empty draft — a half-typed title survives", () => {
    const close = vi.fn();
    addFormCollapse("half a title", close).onBlur();
    expect(close).not.toHaveBeenCalled();
    // Whitespace-only is empty — the draft collapses back to the "+".
    addFormCollapse("   ", close).onBlur();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
