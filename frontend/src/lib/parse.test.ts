import { describe, expect, it } from "vitest";
import { parseLine, parseMultiLine } from "./parse";
import { todayLocal, tomorrowLocal, inTwoWeeksLocal, nextMonthLocal } from "./day";
import type { Goal, Size, Status } from "@/lib/types";

const goals: Goal[] = [
  { id: "g1", name: "Home", color: "#4caf50" },
  { id: "g2", name: "Errands", color: "#2196f3" },
];

const sizes: Size[] = [
  { id: "sz-xs", name: "XS", points: 0 },
  { id: "sz-s", name: "S", points: 1 },
  { id: "sz-m", name: "M", points: 2 },
  { id: "sz-l", name: "L", points: 8 },
  { id: "sz-xl", name: "XL", points: 32 },
];

describe("parseLine", () => {
  it("recognizes existing goal names only and strips the tag", () => {
    const parsed = parseLine("Wash dishes #Home", goals);
    expect(parsed.title).toBe("Wash dishes");
    // The parsed line speaks the create contract's language: names, not ids.
    expect(parsed.goalNames).toEqual(["Home"]);
    expect(parsed.tokens.find((t) => t.type === "goal")?.value).toBe("Home");
  });

  it("keeps unknown-goal sigils as plain title text (never auto-created)", () => {
    const parsed = parseLine("Wash dishes #UnknownGoal", goals);
    expect(parsed.title).toContain("#UnknownGoal");
    expect(parsed.goalNames).toEqual([]);
  });

  it("recognizes bare priority tokens p1-p4", () => {
    const parsed = parseLine("Fix sink p1", goals);
    expect(parsed.title).toBe("Fix sink");
    expect(parsed.priority).toBe(1);
  });

  it("extracts //text into the description field — the model's language", () => {
    const parsed = parseLine("Call plumber //cheap rates only", goals);
    expect(parsed.title).toBe("Call plumber");
    expect(parsed.description).toBe("cheap rates only");
    expect(parsed.tokens.find((t) => t.type === "description")?.value).toBe("cheap rates only");
  });

  it("parses natural language dates conservatively into an ISO due date", () => {
    const parsed = parseLine("Call plumber tomorrow //before work", goals);
    const due = parsed.dueDate;
    expect(due).not.toBeNull();
    expect(due).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(parsed.title).toBe("Call plumber");
    expect(parsed.description).toBe("before work");
  });

  it("parses the picker's longer phrases — in two weeks, next month", () => {
    // The due presets and capture share one vocabulary: the phrases are
    // claimed out of the title exactly like "tomorrow".
    const twoWeeks = parseLine("Ship it in two weeks", goals);
    expect(twoWeeks.dueDate).toBe(inTwoWeeksLocal());
    expect(twoWeeks.title).toBe("Ship it");

    const nextMonth = parseLine("Renew permit next month", goals);
    expect(nextMonth.dueDate).toBe(nextMonthLocal());
    expect(nextMonth.title).toBe("Renew permit");
  });

  it("parses an ISO date mid-line — a trailing token must not pad it away", () => {
    const parsed = parseLine("File taxes 2026-10-01 p2", goals);
    expect(parsed.dueDate).toBe("2026-10-01");
    expect(parsed.priority).toBe(2);
    expect(parsed.title).toBe("File taxes");

    const end = parseLine("File taxes 2026-10-01", goals);
    expect(end.dueDate).toBe("2026-10-01");
  });

  it("respects token boundaries — p1 inside a.word is not a priority", () => {
    const parsed = parseLine("Fix the p123 lock", goals);
    expect(parsed.priority).toBeNull();
    expect(parsed.title).toContain("p123");
  });

  it("month names require a day — janitorial survives intact", () => {
    const parsed = parseLine("Janitorial service quote", goals);
    expect(parsed.title).toBe("Janitorial service quote");
    expect(parsed.dueDate).toBeNull();
  });

  it("parses 'jan 15' into the coming January 15", () => {
    const parsed = parseLine("Call accountant jan 15", goals);
    const today = new Date();
    const year =
      today.getMonth() > 0 || (today.getMonth() === 0 && today.getDate() > 15)
        ? today.getFullYear() + 1
        : today.getFullYear();
    expect(parsed.dueDate).toBe(`${year}-01-15`);
    expect(parsed.title).toBe("Call accountant");
  });

  it("p1-p4 never matches inside a URL path", () => {
    const url = parseLine("See example.com/p2 details", goals);
    expect(url.priority).toBeNull();
    expect(url.title).toContain("example.com/p2");

    const bare = parseLine("Report p2 by friday", goals);
    expect(bare.priority).toBe(2);
    expect(bare.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("a goal tag claims its range before the priority regex can carve into it", () => {
    const launch: Goal[] = [{ id: "g3", name: "p2-launch", color: "" }];
    const parsed = parseLine("Refactor #p2-launch now", launch);
    expect(parsed.goalNames).toEqual(["p2-launch"]);
    expect(parsed.priority).toBeNull();
    expect(parsed.title).toBe("Refactor now");
  });

  it("a trailing description swallows the rest of the line", () => {
    const parsed = parseLine("Call plumber //see p2 tomorrow #Home", goals);
    expect(parsed.title).toBe("Call plumber");
    expect(parsed.description).toBe("see p2 tomorrow #Home");
    expect(parsed.priority).toBeNull();
    expect(parsed.dueDate).toBeNull();
    expect(parsed.goalNames).toEqual([]);
  });

  it("! is not a sigil — its inner date falls to the due date", () => {
    // Pins were cut; "!today" is now a bare date word.
    const parsed = parseLine("Standup notes !today", goals);
    expect(parsed.dueDate).toBe(todayLocal());
    expect(parsed.title).toContain("!");
  });

  it(">date claims its date and sets nothing; a bare date stays the due date", () => {
    // The `>date` sigil retired with the start date: it still claims its
    // date (so the date cannot become due) but extracts nothing.
    const parsed = parseLine("Deck >monday tomorrow", goals);
    expect(parsed.dueDate).toBe(tomorrowLocal());
    expect(parsed.tokens.some((t) => t.type === "start")).toBe(false);
    expect(parsed.title).toBe("Deck");
  });

  it("!soon stays title text — no sigil claims it", () => {
    const parsed = parseLine("Vague !soon idea", goals);
    expect(parsed.dueDate).toBeNull();
    expect(parsed.title).toContain("!soon");
  });

  it("~size matches catalog names only, case-insensitively", () => {
    const parsed = parseLine("Deck redesign ~xl", goals, sizes);
    expect(parsed.sizeName).toBe("XL");
    expect(parsed.title).toBe("Deck redesign");

    // The fifth default resolves like every other catalog letter.
    const micro = parseLine("Reply to email ~xs", goals, sizes);
    expect(micro.sizeName).toBe("XS");
    expect(micro.title).toBe("Reply to email");
  });

  it("an unknown ~sigil stays title text (never auto-created)", () => {
    const parsed = parseLine("Wire ~xxl shelf", goals, sizes);
    expect(parsed.sizeName).toBeNull();
    expect(parsed.title).toContain("~xxl");
  });

  it("the whole grammar on one line — every field lands", () => {
    const parsed = parseLine("Reno #Home p1 ~l >2026-11-01 //tiles budget", goals, sizes);
    expect(parsed.title).toBe("Reno");
    expect(parsed.goalNames).toEqual(["Home"]);
    expect(parsed.priority).toBe(1);
    expect(parsed.sizeName).toBe("L");
    // The `>date` claim takes the date out of play — it sets no due either.
    expect(parsed.dueDate).toBeNull();
    expect(parsed.description).toBe("tiles budget");
  });

  it("removes every recognized token from the title while preserving order", () => {
    const parsed = parseLine("Kitchen p2 #Home tomorrow", goals);
    expect(parsed.title).toBe("Kitchen");
    expect(parsed.priority).toBe(2);
    expect(parsed.goalNames).toEqual(["Home"]);
    expect(parsed.dueDate).not.toBeNull();
  });
});

describe("parseMultiLine", () => {
  it("keeps heading tabs as the indent level, never a token", () => {
    const [top, nested] = parseMultiLine("Project p1\n\tChild step", goals);
    expect(top!.indentLevel).toBe(0);
    expect(nested!.indentLevel).toBe(1);
    expect(top!.priority).toBe(1);
    expect(nested!.title).toBe("Child step");
  });

  it("resolves nesting as parent line indices — chains and siblings", () => {
    const lines = parseMultiLine("A\n\tB\n\tC\nD", goals);
    expect(lines.map((l) => l.parentLineIndex)).toEqual([null, 0, 0, null]);
  });

  it("a deeper indent still nests under the nearest shallower line", () => {
    const lines = parseMultiLine("A\n\t\tB\nC", goals);
    expect(lines.map((l) => l.parentLineIndex)).toEqual([null, 0, null]);
  });

  it("dedent resumes as a sibling — under the nearest shallower line", () => {
    const lines = parseMultiLine("A\n\tB\n\t\tC\n\tD", goals);
    // D (indent 1) is B's sibling: C is deeper, so D nests under A.
    expect(lines.map((l) => l.parentLineIndex)).toEqual([null, 0, 1, 0]);
  });
});

describe("parseLine @status", () => {
  const statuses: Status[] = [
    { id: "st-backlog", name: "Backlog", type: "backlog", rank: 1, blocking: false },
    { id: "st-todo", name: "Todo", type: "open", rank: 2, blocking: false },
    { id: "st-hold", name: "On hold", type: "open", rank: 3, blocking: true },
    { id: "st-done", name: "Done", type: "done", rank: 4, blocking: false },
  ];

  it("recognizes an existing status name only and strips the sigil", () => {
    const parsed = parseLine("Review @On hold p2", goals, sizes, statuses);
    expect(parsed.title).toBe("Review");
    // The parsed line speaks names — the composer maps to the id on the wire.
    expect(parsed.statusName).toBe("On hold");
    expect(parsed.priority).toBe(2);
    expect(parsed.tokens.find((t) => t.type === "status")?.value).toBe("On hold");
  });

  it("keeps unknown @words as plain title text (never auto-created)", () => {
    const parsed = parseLine("Ping @manager about it", goals, sizes, statuses);
    expect(parsed.statusName).toBeNull();
    expect(parsed.title).toContain("@manager");
  });

  it("stays whitespace-bounded — the name must open and end the token", () => {
    // An @ glued to a word before it never claims (the email case), and a
    // name followed by punctuation stays title text — the goal contract's
    // boundary rule, same conservatism.
    const glued = parseLine("x@Done now", goals, sizes, statuses);
    expect(glued.statusName).toBeNull();
    expect(glued.title).toContain("@Done");
    const punct = parseLine("Wrap @Done. now", goals, sizes, statuses);
    expect(punct.statusName).toBeNull();
    expect(punct.title).toContain("@Done.");
  });

  it("claims the longest status name at a position", () => {
    const withPrefix: Status[] = [
      ...statuses,
      { id: "st-do", name: "Do", type: "open", rank: 5, blocking: false },
      { id: "st-doit", name: "Do It", type: "open", rank: 6, blocking: false },
    ];
    const parsed = parseLine("Start @Do It now", goals, sizes, withPrefix);
    expect(parsed.statusName).toBe("Do It");
    expect(parsed.title).toBe("Start now");
  });

  it("threads statuses through parseMultiLine", () => {
    const lines = parseMultiLine("A @Todo\n\tB @Done", goals, sizes, statuses);
    expect(lines.map((l) => l.statusName)).toEqual(["Todo", "Done"]);
  });
});
