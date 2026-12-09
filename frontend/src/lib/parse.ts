import type { Goal, Size, Status } from "@/lib/types";
import { comingCalendarLocal, inTwoWeeksLocal, nextMonthLocal, nextWeekLocal, nextWeekdayLocal, todayLocal, tomorrowLocal } from "@/lib/day";

interface ParsedToken {
  type: "goal" | "priority" | "description" | "date" | "start" | "size" | "status";
  value: string;
  goalName?: string;
  /** Character range in the original text */
  start: number;
  end: number;
}

interface ParsedLine {
  title: string;
  tokens: ParsedToken[];
  priority: number | null;
  /** Goal names — the create contract's language (conservative recognition:
   * only exact existing names; sigils never auto-create). */
  goalNames: string[];
  /** The `//` suffix — the task's description column, called by its name. */
  description: string | null;
  dueDate: string | null;
  /** `~s`/`~m`/`~l`/`~xl` — the size NAME; the composer maps it to the
   * catalog id on the wire (same name-language seam as goals). */
  sizeName: string | null;
  /** `@name` — the live status NAME; the composer maps it to the id on
   * the wire (same name-language seam as sizes). */
  statusName: string | null;
  indentLevel: number;
  /** Which earlier line this one nests under (nearest shallower line), or
   * null for top level. Parse resolves structure; the composer threads the
   * server ids as responses arrive. */
  parentLineIndex: number | null;
}

/**
 * Parse a line of quick-add input into title + tokens.
 * Conservative recognition — only exact existing goal/size/status names,
 * p1-p4, //description, NL dates. Tokens claim character ranges
 * in extraction priority — description (the trailing // swallows the rest of
 * the line), start (the sigil claims before its inner date word can),
 * goal, priority, size, status, date — and any candidate overlapping a claimed range
 * is dropped, so the cleaned title can never be corrupted by two tokens
 * fighting over the same characters.
 */
export function parseLine(line: string, goals: Goal[], sizes: Size[] = [], statuses: Status[] = []): ParsedLine {
  // A trailing //description swallows everything after it — only text before
  // the sigil is scanned for other tokens.
  const descMatch = line.match(/\/\/(.+)$/);
  const descStart = descMatch ? descMatch.index! : line.length;
  const scanned = line.slice(0, descStart);

  const candidates: ParsedToken[] = [];

  // `>date` (retired start): the sigil must start a token and the text
  // right after it must open with a full NL date — ">soon" stays title.
  // The claim DROPS the token: the sigil only ever set the start date,
  // which retired with the column, so nothing is extracted — but the range
  // still goes, which keeps the date from falling through to the due rule
  // and keeps the sigil out of the title.
  for (const m of scanned.matchAll(/(^|\s)(>)([a-z\d])/gi)) {
    const sigilIndex = m.index! + m[1]!.length;
    const rest = scanned.slice(sigilIndex + 1);
    const first = findNLDates(rest)[0];
    if (first && first.index === 0) {
      candidates.push({
        type: "start",
        value: first.text,
        start: sigilIndex,
        end: sigilIndex + 1 + first.text.length,
      });
    }
  }

  for (const goal of goals) {
    const tag = `#${goal.name.toLowerCase().replace(/\s+/g, "-")}`;
    const idx = scanned.toLowerCase().indexOf(tag);
    if (idx !== -1) {
      const before = idx === 0 ? " " : scanned[idx - 1];
      const after = idx + tag.length >= scanned.length ? " " : scanned[idx + tag.length];
      if (/[\s]/.test(before) && /[\s]/.test(after)) {
        candidates.push({
          type: "goal",
          value: goal.name,
          goalName: goal.name,
          start: idx,
          end: idx + tag.length,
        });
      }
    }
  }

  // Extract p1-p4 priority — never after / : . (URL paths, file names), and
  // only when the digit ends a token.
  for (const m of scanned.matchAll(/(^|[^\w/:.])p([1-4])(?=$|[\s.,;:!?])/g)) {
    const start = m.index! + m[1]!.length;
    candidates.push({
      type: "priority",
      value: m[0].slice(m[1]!.length),
      start,
      end: start + 2,
    });
  }

  // ~size tokens — the catalog's names only (sigils never auto-create,
  // same rule as goals: an unknown ~x stays title text).
  for (const size of sizes) {
    const tag = `~${size.name.toLowerCase()}`;
    const idx = scanned.toLowerCase().indexOf(tag);
    if (idx !== -1) {
      const before = idx === 0 ? " " : scanned[idx - 1];
      const after = idx + tag.length >= scanned.length ? " " : scanned[idx + tag.length];
      if (/[\s]/.test(before) && /[\s]/.test(after)) {
        candidates.push({ type: "size", value: size.name, start: idx, end: idx + tag.length });
      }
    }
  }

  // `@status` — the live catalog's names only (never auto-create: an
  // unknown @word stays title, and "me@example.com" never claims — the @
  // must open the token and the name must end it, whitespace-bounded like
  // goals). Prefix overlaps ("Do" vs "Doing") resolve longest-first at
  // each position.
  const statusMatches: { idx: number; tag: string; name: string }[] = [];
  for (const status of statuses) {
    const tag = `@${status.name.toLowerCase()}`;
    const idx = scanned.toLowerCase().indexOf(tag);
    if (idx === -1) continue;
    const before = idx === 0 ? " " : scanned[idx - 1]!;
    const after = idx + tag.length >= scanned.length ? " " : scanned[idx + tag.length]!;
    if (/[\s]/.test(before) && /[\s]/.test(after)) {
      statusMatches.push({ idx, tag, name: status.name });
    }
  }
  statusMatches.sort((a, b) => a.idx - b.idx || b.tag.length - a.tag.length);
  const statusPositions = new Set<number>();
  for (const m of statusMatches) {
    if (statusPositions.has(m.idx)) continue;
    statusPositions.add(m.idx);
    candidates.push({ type: "status", value: m.name, start: m.idx, end: m.idx + m.tag.length });
  }

  // All NL date occurrences, positionally — the retired start sigil claims
  // its own copy; the first date left over becomes the due date.
  const dates = findNLDates(scanned);
  for (const d of dates) {
    candidates.push({ type: "date", value: d.text, start: d.index, end: d.index + d.text.length });
  }

  // Claim ranges in positional order; a candidate overlapping an already
  // claimed range is dropped. (Containment cases resolve by position: a
  // goal tag starts before any priority carved out of it, e.g. #p2-launch.)
  candidates.sort((a, b) => a.start - b.start || a.end - b.end);
  const claimed: ParsedToken[] = [];
  let claimedEnd = -1;
  for (const token of candidates) {
    if (token.start < claimedEnd) continue;
    claimed.push(token);
    claimedEnd = token.end;
  }
  if (descMatch) {
    claimed.push({
      type: "description",
      value: descMatch[1]!.trim(),
      start: descStart,
      end: line.length,
    });
  }

  let cleaned = line;
  for (let i = claimed.length - 1; i >= 0; i--) {
    const t = claimed[i]!;
    cleaned = cleaned.slice(0, t.start) + cleaned.slice(t.end);
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  const priorityToken = claimed.find((t) => t.type === "priority");
  const descToken = claimed.find((t) => t.type === "description");
  const dateToken = claimed.find((t) => t.type === "date");
  const sizeToken = claimed.find((t) => t.type === "size");
  const statusToken = claimed.find((t) => t.type === "status");
  const goalTokens = claimed.filter((t) => t.type === "goal");

  return {
    title: cleaned || line,
    // The retired `>date` claim sets nothing, so it never surfaces as a
    // token — it shaped the title only.
    tokens: claimed.filter((t) => t.type !== "start"),
    priority: priorityToken ? parseInt(priorityToken.value[1]) : null,
    goalNames: goalTokens.map((t) => t.goalName!).filter(Boolean),
    description: descToken?.value ?? null,
    dueDate: dateToken ? parseDateToISO(dateToken.value) : null,
    sizeName: sizeToken?.value ?? null,
    statusName: statusToken?.value ?? null,
    indentLevel: 0,
    parentLineIndex: null,
  };
}

interface NLDateResult {
  text: string;
  index: number;
}

/**
 * Every NL date in the text, in positional order — disjoint patterns (ISO,
 * month+day, word forms), merged and sorted; a month name alone is not a
 * date ("janitorial" must survive). The retired start sigil claims its own copy;
 * the first date left over becomes the due date.
 */
function findNLDates(text: string): NLDateResult[] {
  const lower = text.toLowerCase();
  const found: NLDateResult[] = [];

  for (const m of lower.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) {
    found.push({ text: m[0], index: m.index });
  }
  for (const m of lower.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/g)) {
    found.push({ text: m[0].trim(), index: m.index });
  }
  for (const re of [
    /\btomorrow\b/g,
    /\btoday\b/g,
    /\bnext week\b/g,
    /\bin two weeks\b/g,
    /\bnext month\b/g,
    /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g,
  ]) {
    for (const m of lower.matchAll(re)) {
      found.push({ text: m[0].trim(), index: m.index });
    }
  }

  // Earliest first; no character range claimed twice.
  found.sort((a, b) => a.index - b.index);
  const deduped: NLDateResult[] = [];
  let end = -1;
  for (const d of found) {
    if (d.index < end) continue;
    deduped.push(d);
    end = d.index + d.text.length;
  }
  return deduped;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function parseDateToISO(text: string): string | null {
  const lower = text.toLowerCase();

  // Month + day → the coming occurrence of that calendar date on the
  // viewer's calendar — capture and review read the same day.
  const monthDay = lower.match(/^([a-z]+)\s+(\d{1,2})$/);
  if (monthDay && MONTHS[monthDay[1]!.slice(0, 3)]) {
    return comingCalendarLocal(MONTHS[monthDay[1]!.slice(0, 3)]!, parseInt(monthDay[2]!, 10));
  }

  if (lower === "tomorrow") return tomorrowLocal();
  if (lower === "today") return todayLocal();
  if (lower === "next week") return nextWeekLocal();
  if (lower === "in two weeks") return inTwoWeeksLocal();
  if (lower === "next month") return nextMonthLocal();

  const days: Record<string, number> = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
    thursday: 4, friday: 5, saturday: 6,
  };
  if (lower in days) return nextWeekdayLocal(days[lower]!);

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;

  return null;
}

/**
 * Parse multi-line input. Lines starting with Tab are nested under the
 * nearest earlier line with a smaller indent — resolved here as a line
 * index, never as a server id.
 */
export function parseMultiLine(input: string, goals: Goal[], sizes: Size[] = [], statuses: Status[] = []): ParsedLine[] {
  const lines = input.split("\n");
  const parsed = lines.map((line) => {
    const indentLevel = line.match(/^\t+/)?.[0].length ?? 0;
    const stripped = line.replace(/^\t+/, "");
    const result = parseLine(stripped, goals, sizes, statuses);
    result.indentLevel = indentLevel;
    return result;
  });
  for (let i = 0; i < parsed.length; i++) {
    const indent = parsed[i]!.indentLevel;
    let parent: number | null = null;
    for (let j = i - 1; j >= 0; j--) {
      // Skip unsaveable lines (blank/tokens-only): nesting resolves across
      // the lines that will actually be created, so a blank line in a paste
      // never shifts a child onto the wrong parent.
      if (parsed[j]!.indentLevel < indent && parsed[j]!.title.trim() !== "") {
        parent = j;
        break;
      }
    }
    parsed[i]!.parentLineIndex = parent;
  }
  return parsed;
}
