import { describe, expect, it } from "vitest";
import { DEFAULT_RANGE_DAYS, defaultRange, parseGoalParam, parseRangeParam } from "./performanceScope";
import { lastDays, toPickerValue } from "@/lib/performance";
import type { Goal } from "@/lib/types";

const GOALS: Goal[] = [
  { id: "g1", name: "garden", color: "#00ff00" },
  { id: "g2", name: "health", color: "#3399ff" },
];

describe("parseGoalParam", () => {
  it("absent or blank is the all-goals state, not a broken link", () => {
    expect(parseGoalParam(null, GOALS)).toEqual({ value: null, error: null });
    expect(parseGoalParam("", GOALS)).toEqual({ value: null, error: null });
  });

  it("a goal the catalog carries reads straight through", () => {
    expect(parseGoalParam("g2", GOALS)).toEqual({ value: "g2", error: null });
  });

  it("an id the catalog doesn't carry falls back to all goals and says why", () => {
    const parsed = parseGoalParam("gone", GOALS);
    expect(parsed.value).toBeNull();
    expect(parsed.error).toMatch(/goal/);
  });
});

describe("parseRangeParam", () => {
  it("no params is the default window", () => {
    const parsed = parseRangeParam(null, null);
    expect(parsed.error).toBeNull();
    expect(toPickerValue(parsed.value.start)).toBe(toPickerValue(defaultRange().start));
    expect(toPickerValue(parsed.value.end)).toBe(toPickerValue(defaultRange().end));
    expect(toPickerValue(parsed.value.end)).toBe(toPickerValue(lastDays(DEFAULT_RANGE_DAYS).end));
  });

  it("a well-formed window reads as the calendar days it names", () => {
    const parsed = parseRangeParam("2026-03-01", "2026-03-31");
    expect(parsed.error).toBeNull();
    expect(parsed.value.start).toEqual(new Date(2026, 2, 1));
    expect(parsed.value.end).toEqual(new Date(2026, 2, 31));
  });

  it("one half of the pair is unreadable", () => {
    const parsed = parseRangeParam("2026-03-01", null);
    expect(toPickerValue(parsed.value.start)).toBe(toPickerValue(defaultRange().start));
    expect(parsed.error).toMatch(/unreadable/);
  });

  it("a date that does not exist is unreadable", () => {
    const parsed = parseRangeParam("2026-02-30", "2026-03-05");
    expect(parsed.error).toMatch(/doesn't exist/);
    expect(toPickerValue(parsed.value.start)).toBe(toPickerValue(defaultRange().start));
  });

  it("a malformed stamp is unreadable", () => {
    expect(parseRangeParam("01/03/2026", "2026-03-05").error).toMatch(/unreadable/);
    expect(parseRangeParam("2026-3-1", "2026-03-05").error).toMatch(/unreadable/);
  });

  it("backwards dates fall back rather than reading an empty window", () => {
    const parsed = parseRangeParam("2026-03-31", "2026-03-01");
    expect(parsed.error).toMatch(/backwards/);
    expect(toPickerValue(parsed.value.end)).toBe(toPickerValue(defaultRange().end));
  });
});
