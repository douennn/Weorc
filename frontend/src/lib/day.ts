// The app's calendar day — UTC for date-only semantics, local for clock
// faces. The server ladder agrees on UTC; capture resolves its
// natural-language dates on the same clock so "tomorrow" means the same
// calendar day in capture and in review. Clock faces (grid anchors,
// scheduled chips, block times) render in the viewer's timezone, and
// displayed date text follows the browser's language.

/** The browser's own language preference. Intl's `undefined` default
 *  resolves from the OS locale env (LANG), which can disagree with the
 *  language chosen in the browser — date text follows the browser. */
export function browserLocale(): string | undefined {
  return navigator.language || undefined;
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** A wire date (YYYY-MM-DD, or an instant's date part) into its numeric
 *  parts. Parsing lives here so every reader of a wire date reads it the
 *  same way; callers keep their own guards and defaults. */
function dateParts(value: string): [number, number, number] {
  const [y, m, d] = value.split("T")[0].split("-").map(Number);
  return [y, m, d];
}

/** Add days to a YYYY-MM-DD string — UTC calendar arithmetic on the same
 *  clock the rest of this module runs on. */
export function shiftISO(day: string, days: number): string {
  const [y, m, d] = dateParts(day);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return iso(dt);
}

// todayUTC: the current UTC calendar day.
export function todayUTC(): string {
  return iso(new Date());
}

// tomorrowUTC: the UTC day after today.
export function tomorrowUTC(): string {
  const now = new Date();
  return iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)));
}

// nextWeekUTC: seven UTC days from today.
export function nextWeekUTC(): string {
  const now = new Date();
  return iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 7)));
}

// nextWeekdayUTC: the next occurrence of a weekday (0=Sun..6=Sat), strictly
// in the future (a match today lands a week out).
export function nextWeekdayUTC(target: number): string {
  const now = new Date();
  const diff = (target - now.getUTCDay() + 7) % 7 || 7;
  return iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diff)));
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

// comingCalendarUTC: the coming occurrence of a month-day calendar date
// (month 1-12) — this year's if not yet past, next year's otherwise.
export function comingCalendarUTC(month: number, day: number): string {
  const now = new Date();
  const todayKey = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let candidate = Date.UTC(now.getUTCFullYear(), month - 1, day);
  if (candidate < todayKey) {
    candidate = Date.UTC(now.getUTCFullYear() + 1, month - 1, day);
  }
  return iso(new Date(candidate));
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

// --- due display -----------------------------------------------------------

export interface DueMeta {
  label: string;
  overdue: boolean;
  today: boolean;
}

/** Display facts for a date against the injected today (YYYY-MM-DD).
 * Comparison is pure ISO-string ordering; the label formats on the UTC
 * calendar, matching the wire's UTC day. */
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
