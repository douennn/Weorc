import { describe, expect, it } from "vitest";
import { browserLocale, comingCalendarLocal, dueMeta, localDateLabel, localHM, localShortDate, nextWeekLocal, nextWeekdayLocal, todayLocal, tomorrowLocal } from "./day";

// The app's calendar day is the VIEWER'S local day — capture and review must
// agree on it. Clock-face helpers render the viewer's timezone; these tests
// pin the local convention independently: expectations are computed from the
// same local arithmetic, not from the module's own helpers. The cases only a
// NON-UTC machine can tell apart live in day.tz.test.ts — on a UTC box (this
// one, CI) local and UTC read the same day, so nothing here would notice a
// clock swap.

const pad = (n: number) => String(n).padStart(2, "0");
const localISO = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

describe("todayLocal / tomorrowLocal / nextWeekLocal", () => {
  it("tomorrow is exactly one calendar day after today", () => {
    const [y, m, d] = todayLocal().split("-").map(Number);
    expect(tomorrowLocal()).toBe(localISO(new Date(y!, m! - 1, d! + 1)));
  });

  it("next week is exactly seven calendar days after today", () => {
    const [y, m, d] = todayLocal().split("-").map(Number);
    expect(nextWeekLocal()).toBe(localISO(new Date(y!, m! - 1, d! + 7)));
  });

  it("today is read from the LOCAL components of now, not the UTC ones", () => {
    const now = new Date();
    const expected = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    expect(todayLocal()).toBe(expected);
  });
});

describe("nextWeekdayLocal", () => {
  it("lands on the requested weekday, strictly in the future", () => {
    const now = new Date();
    const target = (now.getDay() + 3) % 7;
    const [y, m, d] = nextWeekdayLocal(target).split("-").map(Number);
    const result = new Date(y!, m! - 1, d!);
    expect(result.getDay()).toBe(target);
    expect(result.getTime()).toBeGreaterThan(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime());
  });

  it("a weekday matching today lands a week out, not today", () => {
    const now = new Date();
    const [y, m, d] = nextWeekdayLocal(now.getDay()).split("-").map(Number);
    const result = new Date(y!, m! - 1, d!);
    const weekLater = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
    expect(result.getTime()).toBe(weekLater.getTime());
  });
});

describe("comingCalendarLocal", () => {
  it("keeps this year's date when it has not passed", () => {
    const now = new Date();
    // Dec 31 is the guaranteed probe: it is "coming" for every day of the
    // year except Dec 31 itself, which still reads as coming (not past).
    const result = comingCalendarLocal(12, 31);
    const [y, , d] = result.split("-").map(Number);
    const endOfYear = new Date(now.getFullYear(), 11, 31).getTime();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    expect(result).toBe(`${endOfYear >= today ? now.getFullYear() : now.getFullYear() + 1}-12-31`);
    expect(d).toBe(31);
    expect(y).toBeGreaterThanOrEqual(now.getFullYear());
  });

  it("rolls to next year once this year's date has passed", () => {
    const now = new Date();
    // January 1: passed for every day of the year except Jan 1 itself.
    const result = comingCalendarLocal(1, 1);
    const isJan1 = now.getMonth() === 0 && now.getDate() === 1;
    expect(result).toBe(`${isJan1 ? now.getFullYear() : now.getFullYear() + 1}-01-01`);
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
