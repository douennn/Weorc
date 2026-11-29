import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HomeView } from "./HomeView";
import type { Size, Status, TaskRecord, WorkLogEntry } from "@/lib/types";
import { browserLocale, dueMeta, todayLocal } from "@/lib/day";

function record(overrides: Partial<TaskRecord> & { id: string; title: string }): TaskRecord {
  return {
    status_id: "s-todo",
    status_name: "Todo",
    status_display: "Todo",
    status_type: "open",
    is_own_done: false,
    in_inbox: false,
    position: "0000000010",
    created_at: "2026-10-05T00:00:00.000Z",
    updated_at: "2026-10-05T00:00:00.000Z",
    ready_to_complete: false,
    is_display_done: false,
    held: false,
    blocked: false,
    blockers: false,
    breadcrumbs: [],
    ...overrides,
  };
}

const sizes: Size[] = [
  { id: "sz-s", name: "S", points: 2 },
  { id: "sz-m", name: "M", points: 3 },
  { id: "sz-l", name: "L", points: 5 },
];

const statuses: Status[] = [
  { id: "s-todo", name: "Todo", type: "open", rank: 0, blocking: false },
  { id: "s-doing", name: "Doing", type: "open", rank: 1, blocking: false },
];

const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const inThreeDays = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);

function renderHome(overrides: Partial<Parameters<typeof HomeView>[0]> = {}) {
  const actions = {
    onOpenEdit: vi.fn(),
  };
  render(
    <MantineProvider env="test">
      <HomeView
        nextUp={[]}
        sizes={sizes}
        statuses={statuses}
        intervals={[]}
        actions={actions}
        {...overrides}
      />
    </MantineProvider>,
  );
  return { actions };
}

describe("HomeView", () => {
  it("rows render in the ladder order as given while no picker sort is active", () => {
    renderHome({
      nextUp: [
        record({ id: "t-later", title: "Later rung" }),
        record({ id: "t-earlier", title: "Earlier rung" }),
      ],
    });
    const rows = screen.getAllByTestId("next-up-row");
    expect(rows.map((r) => r.getAttribute("data-title"))).toEqual(["Later rung", "Earlier rung"]);
  });

  it("the row carries the priority and overdue badges", () => {
    renderHome({
      nextUp: [record({ id: "t1", title: "Overdue thing", due_date: yesterday, priority: 2 })],
    });
    const row = screen.getByTestId("next-up-row");
    expect(row).toHaveAttribute("data-title", "Overdue thing");
    expect(within(row).getByTestId("next-up-priority")).toHaveTextContent("p2");
    const overdue = within(row).getByTestId("next-up-overdue");
    const meta = dueMeta(yesterday, todayLocal());
    expect(overdue).toHaveTextContent(meta!.label);
  });

  it("a future due date wears the plain due badge, not the overdue one", () => {
    renderHome({ nextUp: [record({ id: "t2", title: "Upcoming thing", due_date: inThreeDays })] });
    const row = screen.getByTestId("next-up-row");
    expect(within(row).queryByTestId("next-up-overdue")).toBeNull();
    expect(within(row).getByTestId("next-up-due")).toBeInTheDocument();
  });

  it("size points bucket to a letter — numbers never surface", () => {
    renderHome({ nextUp: [record({ id: "t3", title: "Chunky parent", points_total: 5 })] });
    expect(screen.getByTestId("next-up-size")).toHaveTextContent("≈L");
    expect(screen.getByTestId("next-up-size")).not.toHaveTextContent("5");
  });

  it("the title carries the tree view's underline and opens the deep-edit modal", async () => {
    const user = userEvent.setup();
    const { actions } = renderHome({ nextUp: [record({ id: "t5", title: "Editable thing" })] });
    const title = screen.getByTestId("next-up-title");
    // The underline says the title is a button — the tree row's convention.
    expect(title).toHaveStyle({ textDecoration: "underline", textUnderlineOffset: "3px" });
    // ...and now it literally is one: element and semantics match the promise.
    expect(title.tagName).toBe("BUTTON");
    await user.click(title);
    expect(actions.onOpenEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "t5" }));
  });

  it("an empty ladder says so", () => {
    renderHome();
    expect(screen.getByTestId("next-up-empty")).toHaveTextContent("Nothing ready — everything else is done or on hold.");
  });

  it("a first-run account gets the welcome instead of 'Nothing ready'", async () => {
    renderHome({ firstRun: true });

    expect(await screen.findByTestId("first-run")).toHaveTextContent("No tasks yet");
    expect(screen.queryByTestId("next-up-empty")).toBeNull();
  });
});

const block = (taskID: string, start: string, end: string): WorkLogEntry => ({
  id: `b-${taskID}-${start}`,
  task_id: taskID,
  start_at: start,
  end_at: end,
  created_at: start,
  updated_at: start,
});

describe("HomeView — scheduled chip", () => {
  const todayRange = () => {
    // The viewer's local today, midnight to 23:59: the chip reads local
    // days and local clock faces, so the block is built on the same clock.
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setHours(23, 59, 0, 0);
    return block("t-today", start.toISOString(), end.toISOString());
  };

  it("today's block chips as a bare time range", () => {
    renderHome({
      nextUp: [record({ id: "t-today", title: "Scheduled today" })],
      intervals: [todayRange()],
    });
    expect(screen.getByTestId("next-up-scheduled")).toHaveTextContent("00:00–23:59");
    expect(screen.getByTestId("next-up-scheduled")).not.toHaveTextContent("+");
  });

  it("another day's block names the weekday, and further blocks count", () => {
    renderHome({
      nextUp: [record({ id: "t-away", title: "Scheduled away" })],
      intervals: [
        block("t-away", "2027-03-05T14:00:00.000Z", "2027-03-05T15:00:00.000Z"),
        block("t-away", "2027-03-06T09:00:00.000Z", "2027-03-06T10:00:00.000Z"),
      ],
    });
    const chip = screen.getByTestId("next-up-scheduled");
    // The chip renders the viewer's clock and calendar day — mirrored
    // here so a drift back to UTC fails, not ships.
    const start = new Date("2027-03-05T14:00:00.000Z");
    const end = new Date("2027-03-05T15:00:00.000Z");
    const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const weekday = start.toLocaleDateString(browserLocale(), { weekday: "short" });
    expect(chip.textContent).toBe(`${weekday} ${hm(start)}–${hm(end)} (+1)`);
  });

  it("no chip when the task has no upcoming block", () => {
    renderHome({
      nextUp: [record({ id: "t-bare", title: "Unscheduled" })],
      intervals: [block("t-other", "2027-03-05T14:00:00.000Z", "2027-03-05T15:00:00.000Z")],
    });
    expect(screen.queryByTestId("next-up-scheduled")).toBeNull();
  });

  it("styles flip only on a future placement — past blocks leave the card bright", () => {
    renderHome({
      nextUp: [
        record({ id: "t-future", title: "Placed ahead" }),
        record({ id: "t-past", title: "Placed back then" }),
        record({ id: "t-open", title: "Still open" }),
      ],
      intervals: [
        block("t-future", "2027-03-05T14:00:00.000Z", "2027-03-05T15:00:00.000Z"),
        block("t-past", "2020-03-05T14:00:00.000Z", "2020-03-05T15:00:00.000Z"),
      ],
    });
    const future = document.querySelector('[data-testid="next-up-row"][data-title="Placed ahead"]') as HTMLElement;
    const past = document.querySelector('[data-testid="next-up-row"][data-title="Placed back then"]') as HTMLElement;
    const open = document.querySelector('[data-testid="next-up-row"][data-title="Still open"]') as HTMLElement;

    expect(future.style.opacity).toBe("0.45");
    // Tighter padding than a bright card (Mantine renders spacing as calc).
    expect(future.style.padding).not.toBe(open.style.padding);
    // Past placement and no placement stay bright and tall.
    expect(past.style.opacity).toBe("");
    expect(past.style.padding).toBe(open.style.padding);
    expect(open.style.opacity).toBe("");
  });
});

describe("HomeView — sort picker", () => {
  // The ladder arrives in a deliberately unalphabetical order so a client
  // re-sort is distinguishable from the server's sequence.
  const ladderTitles = ["Gamma", "Alpha", "Beta"];
  const ladderRows = () =>
    ladderTitles.map((title, i) => record({ id: `t-${title}`, title, position: `00000000${i}` }));
  const rowTitles = () =>
    screen.getAllByTestId("next-up-row").map((r) => r.getAttribute("data-title"));

  async function openPicker(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByTestId("next-up-sort"));
  }

  it("defaults to the ladder: the button says so and the rows stay as given", () => {
    renderHome({ nextUp: ladderRows() });
    expect(screen.getByTestId("next-up-sort")).toHaveAttribute("aria-label", "Sort next-up: ladder order");
    expect(rowTitles()).toEqual(ladderTitles);
  });

  it("picking a key re-sorts the rows, checkmarks it, and the button names the direction", async () => {
    const user = userEvent.setup();
    renderHome({ nextUp: ladderRows() });

    await openPicker(user);
    await user.click(screen.getByTestId("next-up-sort-title"));

    expect(rowTitles()).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(screen.getByTestId("next-up-sort")).toHaveAttribute("aria-label", "Sort next-up: Title — A–Z");
    await openPicker(user);
    const active = screen.getByTestId("next-up-sort-title");
    expect(active).toHaveAttribute("data-dir", "asc");
    // The active row shows its direction words and the flip glyph.
    expect(active).toHaveTextContent("A–Z");
    expect(active).toHaveAttribute("title", "Click to flip direction");
  });

  it("re-picking the active key flips the direction", async () => {
    const user = userEvent.setup();
    renderHome({ nextUp: ladderRows() });

    await openPicker(user);
    await user.click(screen.getByTestId("next-up-sort-title"));
    await openPicker(user);
    await user.click(screen.getByTestId("next-up-sort-title"));

    expect(rowTitles()).toEqual(["Gamma", "Beta", "Alpha"]);
    expect(screen.getByTestId("next-up-sort")).toHaveAttribute("aria-label", "Sort next-up: Title — Z–A");
  });

  it("picking Ladder restores the server's order — the menu item is the reset", async () => {
    const user = userEvent.setup();
    renderHome({ nextUp: ladderRows() });

    await openPicker(user);
    await user.click(screen.getByTestId("next-up-sort-title"));
    expect(rowTitles()).not.toEqual(ladderTitles);

    await openPicker(user);
    await user.click(screen.getByTestId("next-up-sort-ladder"));

    expect(rowTitles()).toEqual(ladderTitles);
    expect(screen.getByTestId("next-up-sort")).toHaveAttribute("aria-label", "Sort next-up: ladder order");
  });

  it("a freshly picked key opens at its canonical direction — a reversed direction never carries over", async () => {
    const user = userEvent.setup();
    renderHome({ nextUp: ladderRows() });

    await openPicker(user);
    await user.click(screen.getByTestId("next-up-sort-title"));
    await openPicker(user);
    await user.click(screen.getByTestId("next-up-sort-title")); // Title now reversed

    await openPicker(user);
    await user.click(screen.getByTestId("next-up-sort-due"));
    await openPicker(user);

    expect(screen.getByTestId("next-up-sort-due")).toHaveAttribute("data-dir", "asc");
    expect(screen.getByTestId("next-up-sort-title")).toHaveAttribute("data-dir", "asc");
  });
});

describe("HomeView — schedule slot & drag guard", () => {
  it("the schedule section renders below Next-up's column", () => {
    renderHome({ schedule: <div data-testid="fake-schedule" /> });
    const nextUp = screen.getByTestId("next-up-heading");
    const schedule = screen.getByTestId("schedule-section");
    expect(nextUp.compareDocumentPosition(schedule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a plain click reaches the title seam", async () => {
    const user = userEvent.setup();
    const { actions } = renderHome({ nextUp: [record({ id: "t1", title: "Click me" })] });
    await user.click(screen.getByTestId("next-up-title"));
    expect(actions.onOpenEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }));
  });

  it("a click after real pointer travel is swallowed — the drag's trailing click never lands", () => {
    const { actions } = renderHome({ nextUp: [record({ id: "t1", title: "Dragged me" })] });
    const source = document.querySelector("[data-schedule-source]")!;

    // FullCalendar's external drag: press on the row, travel past the 8px
    // gate, release — a click still fires on the row afterwards.
    fireEvent.pointerDown(source, { clientX: 0, clientY: 0, buttons: 1 });
    fireEvent.pointerMove(source, { clientX: 30, clientY: 4, buttons: 1 });
    fireEvent.pointerUp(source, { clientX: 30, clientY: 4, buttons: 0 });
    fireEvent.click(screen.getByTestId("next-up-title"));

    expect(actions.onOpenEdit).not.toHaveBeenCalled();
  });
});
