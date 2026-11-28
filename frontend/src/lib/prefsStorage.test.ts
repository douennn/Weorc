import { afterEach, describe, expect, it, vi } from "vitest";
import { safeStorage } from "@/lib/prefsStorage";

// safeStorage exists for one reason: degrading to session-only state
// instead of crashing when localStorage is missing (bare test envs) or
// refuses access (private-mode quota/SecurityError). The happy path runs
// under every viewPrefs test; these pin the degrade contract itself.

describe("safeStorage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns localStorage when the browser has it", () => {
    expect(safeStorage()).toBe(localStorage);
  });

  it("returns null when localStorage does not exist", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(safeStorage()).toBeNull();
  });

  it("returns null when touching localStorage throws", () => {
    // Private-mode / SecurityError shape: the getter itself blows up.
    // Restored inline — unstubAllGlobals only undoes stubGlobal, not a
    // defineProperty, and a poisoned getter would outlive this test.
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        get() {
          throw new Error("SecurityError: the access is denied");
        },
      });
      expect(safeStorage()).toBeNull();
    } finally {
      if (original) Object.defineProperty(globalThis, "localStorage", original);
    }
  });
});
