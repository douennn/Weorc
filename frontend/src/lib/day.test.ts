import { describe, expect, it } from "vitest";
import { browserLocale, comingCalendarUTC, dueMeta, localDateLabel, localHM, localShortDate, nextWeekUTC, nextWeekdayUTC, todayUTC, tomorrowUTC } from "./day";

// The app's calendar day is UTC for date-only semantics — capture and
// review must agree. Clock-face helpers render the viewer's timezone;
// these tests pin the UTC convention independently: expectations are
// computed from the same UTC arithmetic, not from the module's own helpers.

describe("todayUTC / tomorrowUTC / nextWeekUTC", () => {
  it("tomorrow is exactly one UTC day after today", () => {
    const [y, m, d] = todayUTC().split("-").map(Number);
    const expected = new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10);
    expect(tomorrowUTC()).toBe(expected);
  });

  it("next week is exactly seven UTC days after today", () => {
    const [y, m, d] = todayUTC().split("-").map(Number);
    const expected = new Date(Date.UTC(y!, m! - 1, d! + 7)).toISOString().slice(0, 10);
    expect(nextWeekUTC()).toBe(expected);
  });

  it("the UTC day never drifts across a local evening (the west-of-UTC regression)", () => {
    // todayUTC is derived from the UTC instant directly — the formatted day
    // must equal the UTC components of now, never a local-midnight round trip.
    const now = new Date();
    const expected = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
    expect(todayUTC()).toBe(expected);
  });
});

describe("nextWeekdayUTC", () => {
  it("lands on the requested weekday, strictly in the future", () => {
    const now = new Date();
    const target = (now.getUTCDay() + 3) % 7;
    const [y, m, d] = nextWeekdayUTC(target).split("-").map(Number);
    const result = new Date(Date.UTC(y!, m! - 1, d!));
    expect(result.getUTCDay()).toBe(target);
    expect(result.getTime()).toBeGreaterThan(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
  });

  it("a weekday matching today lands a week out, not today", () => {
    const now = new Date();
    const [y, m, d] = nextWeekdayUTC(now.getUTCDay()).split("-").map(Number);
    const result = new Date(Date.UTC(y!, m! - 1, d!));
    const todayKey = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    expect(result.getTime()).toBe(todayKey + 7 * 86400000);
  });
});

describe("comingCalendarUTC", () => {
  it("keeps this year's date when it has not passed", () => {
    const now = new Date();
    // January 1 of the current year is past only if today is later in the year —
    // Dec 31 edge aside, Jan 1 has usually passed; use next year's New Year as
    // the guaranteed-future probe instead: Dec 31.
    const result = comingCalendarUTC(12, 31);
    const [y, , d] = result.split("-").map(Number);
    if (now.getUTCMonth() === 11 && now.getUTCDate() === 31) {
      expect(result).toBe(`${now.getUTCFullYear()}-12-31`); // today IS the date → next year? coming = not past → today counts
    } else if (Date.UTC(now.getUTCFullYear(), 11, 31) >= Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) {
      expect(result).toBe(`${now.getUTCFullYear()}-12-31`);
    } else {
      expect(result).toBe(`${now.getUTCFullYear() + 1}-12-31`);
    }
    expect(d).toBe(31);
    expect(y).toBeGreaterThanOrEqual(now.getUTCFullYear());
  });

  it("rolls to next year once this year's date has passed", () => {
    const now = new Date();
    // January 1: passed for every day of the year except Jan 1 itself.
    const result = comingCalendarUTC(1, 1);
    if (now.getUTCMonth() === 0 && now.getUTCDate() === 1) {
      expect(result).toBe(`${now.getUTCFullYear()}-01-01`); // today counts as coming
    } else {
      expect(result).toBe(`${now.getUTCFullYear() + 1}-01-01`);
    }
  });
});

// The wire-date display trio moved here with the calendar-day subject
// (table.ts kept only table math). Assertions unchanged.
describe("dueMeta", () => {
  const TODAY = "2026-10-06";

  it("is null without a date", () => {
    expect(dueMeta(undefined, TODAY)).toBeNull();
  });

  it("classifies overdue / today / future against the injected today", () => {
    expect(dueMeta("2026-10-05", TODAY)).toMatchObject({ overdue: true, today: false });
    expect(dueMeta("2026-10-06", TODAY)).toMatchObject({ overdue: false, today: true });
    expect(dueMeta("2026-10-12", TODAY)).toMatchObject({ overdue: false, today: false });
  });

  it("formats the label on the UTC calendar", () => {
    expect(dueMeta("2026-10-12", TODAY)?.label).toBe(new Date(Date.UTC(2026, 9, 12)).toLocaleDateString(browserLocale(), { month: "short", day: "numeric", timeZone: "UTC" }));
  });
});

describe("browserLocale", () => {
  it("date text follows the browser's language, not the OS locale env", () => {
    // Intl's `undefined` default resolves from the OS locale env (LANG),
    // which can disagree with the language chosen in the browser — the
    // display side must read the browser's preference.
    const nav = window.navigator as unknown as { language?: string };
    const original = Object.getOwnPropertyDescriptor(nav, "language");
    Object.defineProperty(nav, "language", { configurable: true, get: () => "en-GB" });
    try {
      expect(localDateLabel("2026-12-25")).toBe("25/12/2026");
      expect(dueMeta("2026-12-25", "2026-01-01")?.label).toBe("25 Dec");
      expect(localShortDate(new Date(2026, 11, 25))).toBe("25 Dec");
    } finally {
      if (original) Object.defineProperty(nav, "language", original);
      else delete nav.language;
    }
  });
});

describe("localHM", () => {
  it("renders a wire instant on the viewer's clock, not UTC's", () => {
    const instant = "2026-06-15T14:37:00.000Z";
    const d = new Date(instant);
    const expected = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    expect(localHM(instant)).toBe(expected);
  });
});
