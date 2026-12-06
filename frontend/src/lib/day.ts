// The app's calendar day is the VIEWER'S local day — the unit every day
// comparison reads: overdue, due today, capture's "tomorrow", the ladder's
// first rung. Timestamps stay UTC on the wire, and a stored date renders as
// stored (localDateLabel's UTC pin), so only "what day is it now" is local.
// The server ladder reads the same local day off the same machine.
// Clock faces (grid anchors, scheduled chips, block times) render in the
// viewer's timezone, and displayed date text follows the browser's language.

/** The browser's own language preference. Intl's `undefined` default
 *  resolves from the OS locale env (LANG), which can disagree with the
 *  language chosen in the browser — date text follows the browser. */
export function browserLocale(): string | undefined {
  return navigator.language || undefined;
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** The viewer's calendar day for a local Date (YYYY-MM-DD). Local
 *  components on purpose — toISOString() would render the UTC day. */
function isoLocal(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** A wire date (YYYY-MM-DD, or an instant's date part) into its numeric
 *  parts. Parsing lives here so every reader of a wire date reads it the
 *  same way; callers keep their own guards and defaults. */
function dateParts(value: string): [number, number, number] {
  const [y, m, d] = value.split("T")[0].split("-").map(Number);
  return [y, m, d];
}

/** Add days to a YYYY-MM-DD string — pure calendar arithmetic on the
 *  stored day. No clock reads here: the day after a due date is the same
 *  in every timezone, which is why this one keeps UTC math. */
export function shiftISO(day: string, days: number): string {
  const [y, m, d] = dateParts(day);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return iso(dt);
}

export function todayLocal(): string {
  return isoLocal(new Date());
}

export function tomorrowLocal(): string {
  const now = new Date();
  return isoLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

export function nextWeekLocal(): string {
  const now = new Date();
  return isoLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
}

export function inTwoWeeksLocal(): string {
  const now = new Date();
  return isoLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 14));
}

// nextMonthLocal: the same calendar day one month ahead, clamped to that
// month's length (Jan 31 → Feb 28/29 — a real date, never an overflow
// into the month after).
export function nextMonthLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1; // month index may pass12 — Date rolls the year
  const lastOfTarget = new Date(y, m + 1, 0).getDate();
  return isoLocal(new Date(y, m, Math.min(now.getDate(), lastOfTarget)));
}

// nextWeekdayLocal: the next occurrence of a weekday (0=Sun..6=Sat) on the
// viewer's calendar, strictly in the future (a match today lands a week out).
export function nextWeekdayLocal(target: number): string {
  const now = new Date();
  const diff = (target - now.getDay() + 7) % 7 || 7;
  return isoLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff));
}

// duePresets: the due-date pickers' quick set — the capture grammar's own
// relative phrases (parse.ts resolves "today", "tomorrow", "next week"
// through these same helpers), so a tap and a typed capture speak one
// vocabulary. Strings, not Dates: both fields bind YYYY-MM-DD and
// Mantine's preset values are DateStringValue.
export function duePresets(): { value: string; label: string }[] {
  return [
    { value: todayLocal(), label: "Today" },
    { value: tomorrowLocal(), label: "Tomorrow" },
    { value: nextWeekLocal(), label: "Next week" },
    { value: inTwoWeeksLocal(), label: "In two weeks" },
    { value: nextMonthLocal(), label: "Next month" },
  ];
}

// --- instant display ------------------------------------------------------

/** A wire instant as HH:MM in the viewer's timezone — the clock face for
 *  scheduled blocks. */
export function localHM(instant: string): string {
  const d = new Date(instant);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A millisecond span as "1h 30m" / "45m" / "1h". */
export function fmtDuration(ms: number): string {
  const min = Math.round(ms / 60000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

// comingCalendarLocal: the coming occurrence of a month-day calendar date
// (month 1-12) on the viewer's calendar — this year's if not yet past,
// next year's otherwise.
export function comingCalendarLocal(month: number, day: number): string {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  let candidate = new Date(now.getFullYear(), month - 1, day).getTime();
  if (candidate < today) {
    candidate = new Date(now.getFullYear() + 1, month - 1, day).getTime();
  }
  return isoLocal(new Date(candidate));
}

// --- date display ----------------------------------------------------------

/** Format a wire date (YYYY-MM-DD or full ISO) in the browser's locale.
 * The wire is a UTC calendar day: the parts are re-assembled as a UTC date
 * and formatted in that zone, so the day number never shifts with the
 * viewer's timezone. */
export function localDateLabel(
  iso: string | undefined | null,
  options?: Intl.DateTimeFormatOptions,
): string | null {
  if (!iso) return null;
  const [y, m, d] = dateParts(iso);
  if (!y || !m || !d) return null;
  return new Intl.DateTimeFormat(browserLocale(), { timeZone: "UTC", ...options }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** Date-only display for the wire formats — locale month/day order, no
 * year (the span/completed columns trade on column width). */
export function plainDate(iso: string | undefined): string | null {
  return localDateLabel(iso, { month: "numeric", day: "numeric" });
}

/** An instant's calendar day in short local form ("25 Nov" / "Nov 25") —
 *  the viewer's order on the day they see. No UTC pin: a bucket edge at
 *  local midnight is their day, not the UTC one. */
export function localShortDate(instant: Date): string {
  return new Intl.DateTimeFormat(browserLocale(), { month: "short", day: "numeric" }).format(instant);
}

/** An instant's short month name ("Dec"), in the browser's language —
 *  the month-granular axis label. Same no-pin rule as localShortDate. */
export function localMonthLabel(instant: Date): string {
  return new Intl.DateTimeFormat(browserLocale(), { month: "short" }).format(instant);
}

// --- due display -----------------------------------------------------------

export interface DueMeta {
  label: string;
  overdue: boolean;
  today: boolean;
}

/** Display facts for a date against the injected today (YYYY-MM-DD).
 * Comparison is pure ISO-string ordering — both sides are calendar days,
 * so the caller's clock (the viewer's local day) decides; the label
 * formats on the UTC calendar, matching the wire's stored day. */
export function dueMeta(date: string | undefined, today: string): DueMeta | null {
  if (!date) return null;
  const [y, m, d] = dateParts(date);
  const label = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1)).toLocaleDateString(browserLocale(), {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return { label, overdue: date < today, today: date === today };
}
