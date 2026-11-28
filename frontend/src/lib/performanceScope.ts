// The Performance page's scope in the URL: `?goal=` and `?from=`/`?to=`
// carry the contract `?root=` already has — the address IS the state, so a
// scoped window is shareable, back-button-safe and refresh-safe, and every
// change is a history entry.
//
// Both params are omitted at what a plain /performance shows, so an empty
// URL stays empty and a param's presence always means "not the default".
// A param the view cannot honor — a goal the load doesn't carry, dates
// that are not dates — falls back to the plain value and says so through
// the toast pattern, once per distinct value: the address bar and the
// charts never disagree silently.

import { useCallback, useEffect, useRef } from "react";
import { useSearchParams } from "react-router";
import { showErrorToast } from "@/lib/notify";
import { fromPickerValue, lastDays, toPickerValue, type DateRange } from "@/lib/performance";
import type { Goal } from "@/lib/types";

/** The window a plain /performance shows. */
export const DEFAULT_RANGE_DAYS = 30;

export function defaultRange(): DateRange {
  return lastDays(DEFAULT_RANGE_DAYS);
}

/** One param's truth: its value, and the message to surface when the URL
 *  named something the view cannot honor (null = the param reads fine). */
export interface ParamResult<T> {
  value: T;
  error: string | null;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const RANGE_HINT = `showing the last ${DEFAULT_RANGE_DAYS} days`;

export function parseGoalParam(raw: string | null, goals: Goal[]): ParamResult<string | null> {
  // Absent or blank is the "all goals" state itself, not a broken link.
  if (!raw) return { value: null, error: null };
  if (goals.some((g) => g.id === raw)) return { value: raw, error: null };
  return { value: null, error: "This link names a goal the view doesn't have — showing all goals." };
}

export function parseRangeParam(from: string | null, to: string | null): ParamResult<DateRange> {
  const fallback = defaultRange();
  if (!from && !to) return { value: fallback, error: null };
  if (!from || !to || !ISO_DAY.test(from) || !ISO_DAY.test(to)) {
    return { value: fallback, error: `This link's date range is unreadable — ${RANGE_HINT}.` };
  }
  const start = fromPickerValue(from);
  const end = fromPickerValue(to);
  // Round-trip through the hand parse: it rolls impossible days over
  // (2026-02-30 → March 2), so a re-format that differs names a day that
  // does not exist.
  if (toPickerValue(start) !== from || toPickerValue(end) !== to) {
    return { value: fallback, error: `This link's date range names a day that doesn't exist — ${RANGE_HINT}.` };
  }
  if (start.getTime() > end.getTime()) {
    return { value: fallback, error: `This link's dates run backwards — ${RANGE_HINT}.` };
  }
  return { value: { start, end }, error: null };
}

export interface PerformanceScope {
  goalId: string | null;
  setGoalId: (id: string | null) => void;
  range: DateRange;
  setRange: (range: DateRange) => void;
}

export function usePerformanceScope(goals: Goal[]): PerformanceScope {
  const [searchParams, setSearchParams] = useSearchParams();

  const goal = parseGoalParam(searchParams.get("goal"), goals);
  const range = parseRangeParam(searchParams.get("from"), searchParams.get("to"));
  // The key is the URL's own spelling: coming back to a link that reads
  // badly warns again, a re-render over the same link does not.
  useParamError(goal.error, `goal=${searchParams.get("goal") ?? ""}`);
  useParamError(range.error, `from=${searchParams.get("from") ?? ""}&to=${searchParams.get("to") ?? ""}`);

  const setGoalId = useCallback(
    (id: string | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (id === null) next.delete("goal");
          else next.set("goal", id);
          return next;
        },
        { preventScrollReset: true },
      );
    },
    [setSearchParams],
  );

  const setRange = useCallback(
    (value: DateRange) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const start = toPickerValue(value.start);
          const end = toPickerValue(value.end);
          const plain = defaultRange();
          if (start === toPickerValue(plain.start) && end === toPickerValue(plain.end)) {
            next.delete("from");
            next.delete("to");
          } else {
            next.set("from", start);
            next.set("to", end);
          }
          return next;
        },
        { preventScrollReset: true },
      );
    },
    [setSearchParams],
  );

  return { goalId: goal.value, setGoalId, range: range.value, setRange };
}

function useParamError(error: string | null, key: string): void {
  const warned = useRef<string | null>(null);
  useEffect(() => {
    if (error === null || warned.current === key) return;
    warned.current = key;
    showErrorToast({ message: error });
  }, [error, key]);
}
