import { afterAll, describe, expect, it, vi } from "vitest";

// The non-UTC lane (audit map ticket 02). The suite normally runs on a UTC
// machine, where the viewer's local day and the UTC day read the same string
// and no assertion can tell the two rules apart — so this file runs in a
// fixed non-UTC zone instead. TZ is set before anything imports day.ts:
// vi.hoisted executes before the module graph is evaluated, which is when
// Node fixes Date's local rules.

vi.hoisted(() => {
  process.env.TZ = "Europe/Berlin";
});

import { dueMeta, todayLocal, tomorrowLocal } from "./day";
import { parseLine } from "./parse";

const ORIGINAL_TZ = process.env.TZ;

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

// 23:30 UTC on 10 Jan is already 00:30 on 11 Jan in Berlin — the instant the
// old UTC rule and the local rule cannot both get right.
const INSTANT = "2026-01-10T23:30:00.000Z";

describe("the viewer's day in a non-UTC zone", () => {
  it("reads the local date, not the UTC one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(INSTANT));
    try {
      // The guard: if TZ did not take effect, both strings match and this
      // file would be proving nothing — fail loudly instead.
      expect(new Date().toISOString().slice(0, 10)).toBe("2026-01-10");
      expect(todayLocal()).toBe("2026-01-11");
      expect(tomorrowLocal()).toBe("2026-01-12");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a task due today is not overdue, and due yesterday is", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(INSTANT));
    try {
      const today = todayLocal();
      expect(dueMeta(today, today)).toMatchObject({ overdue: false, today: true });
      expect(dueMeta("2026-01-10", today)).toMatchObject({ overdue: true, today: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("capture's `tomorrow` resolves to the viewer's tomorrow", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(INSTANT));
    try {
      // The ticket's east-of-UTC case: after local midnight, `tomorrow` must
      // not land on the day the user is currently in.
      expect(parseLine("Call plumber tomorrow", []).dueDate).toBe("2026-01-12");
      expect(parseLine("Call plumber today", []).dueDate).toBe("2026-01-11");
    } finally {
      vi.useRealTimers();
    }
  });
});
