import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { DEFAULT_FILTERS, DEFAULT_COLUMN_PREFS } from "./table";
import {
  DEFAULT_VIEW_PREFS,
  loadViewPrefs,
  resetViewPrefs,
  sanitizeViewPrefs,
  saveViewPrefs,
  useViewPrefs,
  VIEW_PREFS_KEY,
} from "./viewPrefs";

// jsdom in this repo has no localStorage — stub a memory implementation so
// load/save are exercised for real.
function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("viewPrefs persistence", () => {
  it("returns defaults when nothing is stored", () => {
    expect(loadViewPrefs()).toEqual(DEFAULT_VIEW_PREFS);
  });

  it("round-trips a saved prefs object", () => {
    const prefs = {
      filters: { ...DEFAULT_FILTERS, statuses: ["s1"], priority: [1, 2], dueWindow: "week" as const, showCompleted: false },
      columns: { ...DEFAULT_COLUMN_PREFS, completed: true },
      widths: { status: 180, title: 420 },
    };
    saveViewPrefs(prefs);
    expect(loadViewPrefs()).toEqual(prefs);
    expect(localStorage.getItem(VIEW_PREFS_KEY)).not.toBeNull();
  });

  it("falls back to defaults on corrupt JSON", () => {
    localStorage.setItem(VIEW_PREFS_KEY, "{not json");
    expect(loadViewPrefs()).toEqual(DEFAULT_VIEW_PREFS);
  });

  it("sanitizes ill-typed fields individually, keeping the good ones", () => {
    const raw = {
      filters: { statuses: "nope", priority: [1, "x"], dueWindow: "someday", inboxOnly: "yes", showCompleted: false, goals: ["g1"] },
      // `pinned` is a retired column — its stale stored pref sanitizes away.
      columns: { start: "yes", completed: true },
      // Widths: unknown columns and non-numbers drop; out-of-range clamps.
      widths: { status: 180, "not-a-column": 99, due: "wide", priority: 12, pinned: 100 },
    };
    expect(sanitizeViewPrefs(raw)).toEqual({
      filters: { ...DEFAULT_FILTERS, goals: ["g1"], showCompleted: false },
      columns: { ...DEFAULT_COLUMN_PREFS, completed: true },
      widths: { status: 180, priority: 40 },
    });
  });

  it("unknown shapes sanitize to full defaults", () => {
    expect(sanitizeViewPrefs("junk")).toEqual(DEFAULT_VIEW_PREFS);
    expect(sanitizeViewPrefs(null)).toEqual(DEFAULT_VIEW_PREFS);
  });
});

describe("useViewPrefs — one home", () => {
  it("two callers read the same values, and one caller's write reaches both", () => {
    resetViewPrefs();
    const first = renderHook(() => useViewPrefs());
    const second = renderHook(() => useViewPrefs());

    expect(second.result.current.prefs).toEqual(first.result.current.prefs);

    act(() => first.result.current.setColumns({ ...DEFAULT_COLUMN_PREFS, title: false }));

    // The second caller sees the write. Two components used to hold
    // independent snapshots that silently diverged and overwrote each
    // other's key on their first write — the failure this store exists to
    // prevent, pinned here because it is invisible until a second view
    // wants persisted filters.
    expect(first.result.current.prefs.columns.title).toBe(false);
    expect(second.result.current.prefs.columns.title).toBe(false);
    // ...and storage carries it for the next mount.
    expect(loadViewPrefs().columns.title).toBe(false);
  });
});
