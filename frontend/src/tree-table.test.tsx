import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { GOAL, SIZE, STATUS } from "@/test/dataset";
import { routes } from "@/routes";
import { localDateLabel, nextWeekLocal } from "@/lib/day";
import { TRAILING_FRAME } from "@/lib/table";
import type { Goal, Size, Status, TaskRecord } from "@/lib/types";

// The tree table through the REAL route table and real store bootstrap;
// only the bindings module is stubbed.

// The adapter surfaces failures through the toast policy — mock it so
// refusal paths assert the message without Mantine's notification store.
const { showErrorToastMock } = vi.hoisted(() => ({ showErrorToastMock: vi.fn() }));
vi.mock("@/lib/notify", () => ({ showErrorToast: showErrorToastMock }));

// jsdom in this repo has real localStorage — viewPrefs written by one test would leak into
// the next: clear it between tests (the one test that needs persistence stubs its own).
beforeEach(() => {
  localStorage.clear();
});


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

const STATUSES: Status[] = [STATUS, { id: "s-done", name: "Done", type: "done", rank: 2, blocking: false }];
const SIZES: Size[] = [SIZE, { id: "sz-m", name: "M", points: 3 }];
const GOALS: Goal[] = [GOAL, { id: "g2", name: "Errands", color: "#0ea5e9" }];

// The tree's world: a parent with a matching child, a done leaf, a bystander.
const RECORDS: TaskRecord[] = [
  record({ id: "p", title: "Kitchen reno", position: "0000000010", points_total: 3, done_count: 1, total_count: 2, span_start: "2026-10-01", span_end: "2026-10-20" }),
  record({ id: "c", title: "Pick tile samples", parent_id: "p", position: "0000000020", goals: [GOAL] }),
  record({
    id: "d",
    title: "Old chore",
    position: "0000000030",
    status_id: "s-done",
    status_name: "Done",
    status_display: "Done",
    status_type: "done",
    is_own_done: true,
    is_display_done: true,
  }),
  record({ id: "b", title: "Walk the dog", position: "0000000040", priority: 3, size_id: "sz-m", size_name: "M", due_date: "2999-10-10" }),
];

function treeStubs(tasks: TaskRecord[] = RECORDS) {
  return {
    ListTasks: tasks,
    NextUp: [],
    ListLogEntriesInRange: [],
    ListGoals: GOALS,
    ListStatuses: { statuses: STATUSES, archived: [] },
    ListSizes: SIZES,
  };
}

function titles(): string[] {
  return screen.getAllByTestId("task-title").map((el) => el.textContent ?? "");
}

// Stateful stub: writes mutate the same list the reads serve, so the store's background
// reconcile converges instead of reverting the row; "a" joins as "c"'s previous sibling (position sorts it first) so the indent gesture has a target; `refuseFirst` answers the first write with the uniform refusal.
function stubWorld(opts: { refuseFirst?: { code: string; message: string }; records?: TaskRecord[] } = {}) {
  const records: TaskRecord[] = opts.records ?? [
    RECORDS[0]!,
    record({ id: "a", title: "Order cabinet hardware", parent_id: "p", position: "0000000005" }),
    ...RECORDS.slice(1),
  ];
  const wire: Array<{ method: string; id?: string; body: Record<string, unknown> }> = [];
  let refused = 0;
  const mutation = (task: TaskRecord) => ({ task, ancestors: [], swept: [] });

  // One seam for every write: log it, then the refusal lifecycle.
  const beginWrite = (method: string, body: Record<string, unknown>, id?: string) => {
    wire.push({ method, id, body });
    if (opts.refuseFirst && refused < 1) {
      refused++;
      return { refusal: opts.refuseFirst };
    }
    return null;
  };

  // The update family's merge: the wire's fields land on the record (the
  // server's fact); the archive fact drops it from the live list.
  const applyMerge = (id: string, body: Record<string, unknown>) => {
    const index = records.findIndex((r) => r.id === id);
    if (index < 0) return { refusal: { code: "not_found", message: "no such task" } };
    if (body.archived === true) {
      // The server's fact: an archived subtree leaves the live list —
      // the refetch is what removes the row.
      const [gone] = records.splice(index, 1);
      return { task: mutation({ ...gone!, archived: true }) };
    }
    const merged: TaskRecord = { ...records[index]!, ...body };
    // The wire speaks goal NAMES; the record shape carries goal objects (the server's
    // computed read shape) — resolve on the way in, or every reader of task.goals sees strings.
    if (Array.isArray(body.goals)) {
      const byName = new Map(GOALS.map((g) => [g.name, g]));
      merged.goals = (body.goals as string[])
        .map((name) => byName.get(name))
        .filter((g): g is Goal => Boolean(g));
    }
    records[index] = merged;
    return { task: mutation(merged) };
  };

  // Completion answers as the server does: an empty status_id means the default done status,
  // and ready goes with it — a finished row is never ready.
  const completeMerge = (id: string, body: Record<string, unknown>) => {
    const wanted = typeof body.status_id === "string" && body.status_id !== "" ? body.status_id : undefined;
    const status = STATUSES.find((s) => s.id === wanted) ?? STATUSES.find((s) => s.type === "done");
    if (!status) return { refusal: { code: "not_found", message: "no such status" } };
    const terminal = status.type === "done" || status.type === "cancelled";
    return applyMerge(id, {
      ...body,
      status_id: status.id,
      status_name: status.name,
      status_display: status.name,
      status_type: status.type,
      is_own_done: status.type === "done",
      is_display_done: terminal,
      ready_to_complete: false,
      completed_at: terminal ? "2026-10-05T00:00:00.000Z" : null,
    });
  };

  // CreateTask — the add-child modal's path.
  const createTask = (body: Record<string, unknown>) => {
    const id = `n-${records.length}`;
    const created = record({
      id,
      title: String(body.title ?? ""),
      parent_id: typeof body.parent_id === "string" ? body.parent_id : undefined,
      position: "0000000099",
    });
    records.push(created);
    return { task: mutation(created) };
  };

  // The copy contract: the envelope carries `created`, which the store
  // upserts (the row lands without a refetch).
  const duplicate = (id: string) => {
    const source = records.find((r) => r.id === id);
    if (!source) return { refusal: { code: "not_found", message: "no such task" } };
    const copy = record({
      id: `dup-${records.length}`,
      title: source.title,
      parent_id: source.parent_id,
      position: "0000000099",
    });
    records.push(copy);
    return { task: { task: copy, ancestors: [], swept: [], created: [copy] } };
  };

  stubBindings({
    ...treeStubs(),
    // Copy on read: the store must never hold the backend's live array — a later write
    // replaces an element in place, which would mutate store state with no setState and no history entry (the undo snapshot silently rewrites itself).
    ListTasks: () => [...records],
    CreateTask: (body: Record<string, unknown>) => beginWrite("CreateTask", body) ?? createTask(body),
    DuplicateTask: (id: string, body: Record<string, unknown>) =>
      beginWrite("DuplicateTask", body, id) ?? duplicate(id),
    PatchTask: (id: string, body: Record<string, unknown>) =>
      beginWrite("PatchTask", body, id) ?? applyMerge(id, body),
    MoveTask: (id: string, body: Record<string, unknown>) =>
      beginWrite("MoveTask", body, id) ?? applyMerge(id, body),
    CompleteTask: (id: string, body: Record<string, unknown>) => beginWrite("CompleteTask", body, id) ?? completeMerge(id, body),
  });
  return { records, wire };
}

describe("TreeTable — rows, search & filters", () => {
  it("renders every row of the world", async () => {
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);

    expect(await screen.findByText("Kitchen reno")).toBeInTheDocument();
    expect(titles()).toEqual(["Kitchen reno", "Pick tile samples", "Old chore", "Walk the dog"]);
  });

  it("search narrows to matches with ancestor context and highlights them", async () => {
    const user = userEvent.setup();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await user.type(await screen.findByTestId("tree-search"), "tile");

    expect(titles()).toEqual(["Kitchen reno", "Pick tile samples"]);
    expect(document.querySelector("mark")).not.toBeNull();
  });

  it("shows the no-matches row when the query hits nothing — header survives", async () => {
    const user = userEvent.setup();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await user.type(await screen.findByTestId("tree-search"), "zz-nothing");

    expect(screen.getByTestId("tree-no-matches")).toBeInTheDocument();
    expect(screen.queryAllByTestId("task-title")).toHaveLength(0);
    // Sort and filters stay reachable to loosen the query.
    expect(screen.getByTestId("sort-title")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter Status")).toBeInTheDocument();
    expect(screen.getByTestId("header-collapse-all")).toBeInTheDocument();
  });

  it("an empty account gets the first-run welcome instead of a bare grid", async () => {
    const user = userEvent.setup();
    stubBindings(treeStubs([]));

    renderWithRouter(routes, ["/tree"]);

    const welcome = await screen.findByTestId("first-run");
    expect(welcome).toHaveTextContent("No tasks yet");
    expect(screen.queryByTestId("tree-no-matches")).toBeNull();
    expect(screen.queryAllByTestId("task-title")).toHaveLength(0);
    // The header and its controls survive — the welcome is a table row.
    expect(screen.getByTestId("sort-title")).toBeInTheDocument();
    expect(screen.getByTestId("header-collapse-all")).toBeInTheDocument();

    // The CTA focuses the capture bar — the chrome owns the composer on
    // every route.
    await user.click(screen.getByTestId("first-run-add"));
    expect(document.activeElement).toBe(screen.getByTestId("quick-add-textarea"));

    // The hover insert band stays hidden — the welcome owns the space
    // (an empty account has no seams to offer).
    fireEvent.mouseMove(window, { clientX: 0, clientY: 0 });
    expect(screen.queryByTestId("insert-band")).toBeNull();
  });

  it("show-completed off hides done leaves; restoring the switch brings them back", async () => {
    const user = userEvent.setup();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Old chore");

    await user.click(screen.getByTestId("filter-show-completed"));
    expect(titles()).toEqual(["Kitchen reno", "Pick tile samples", "Walk the dog"]);

    await user.click(screen.getByTestId("filter-show-completed"));
    expect(titles()).toContain("Old chore");
  });

  it("a parent whose subtree is all done stays an open row — ready badge, not the done state", async () => {
    const user = userEvent.setup();
    stubBindings(
      treeStubs([
        record({
          id: "p",
          title: "Kitchen reno",
          position: "0000000010",
          // The server's roll-up: the subtree reads done while the parent's
          // own status is still open.
          status_display: "Done",
          ready_to_complete: true,
          is_display_done: true,
          done_count: 1,
          total_count: 1,
        }),
        record({
          id: "c",
          title: "Pick tile samples",
          parent_id: "p",
          position: "0000000020",
          status_id: "s-done",
          status_name: "Done",
          status_display: "Done",
          status_type: "done",
          is_own_done: true,
          is_display_done: true,
        }),
        record({ id: "b", title: "Walk the dog", position: "0000000040" }),
      ]),
    );

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    const parentRow = screen.getByText("Kitchen reno").closest("[data-testid='task-row']");
    // No dim, no strike, no done mark — the roll-up is display-only.
    expect(parentRow).not.toHaveAttribute("data-done");
    // The tint spans the row, rail included — the CSS mirrors it onto the
    // sticky trailing cell off this attribute.
    expect(parentRow).toHaveAttribute("data-ready", "true");
    // The collective fact lands as the ready badge; the status cell keeps
    // the parent's own status instead of the roll-up's Done.
    expect(screen.getByTestId("ready-chip")).toBeInTheDocument();
    expect(screen.getByTestId("task-status-p")).toHaveTextContent("Todo");

    // Show-completed off: the child hides, the parent stays.
    await user.click(screen.getByTestId("filter-show-completed"));
    expect(titles()).toEqual(["Kitchen reno", "Walk the dog"]);
  });

  it("clicking the ready badge completes the task", async () => {
    const world = stubWorld({
      records: [
        record({ id: "p", title: "Kitchen reno", position: "0000000010", ready_to_complete: true }),
        record({ id: "c", title: "Pick tile samples", parent_id: "p", position: "0000000020" }),
        record({ id: "b", title: "Walk the dog", position: "0000000040" }),
      ],
    });

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    expect(screen.getByTestId("ready-chip")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("ready-chip"));

    // The badge rides the status cell's completion seam — one write, undo entry and all.
    await waitFor(() =>
      expect(world.wire.filter((w) => w.method === "CompleteTask" && w.id === "p")).toHaveLength(1),
    );
    // The badge's disappearance IS the confirmation the click worked.
    await waitFor(() => expect(screen.queryByTestId("ready-chip")).not.toBeInTheDocument());
    expect(showErrorToastMock).not.toHaveBeenCalled();
  });

  it("inbox filter narrows to the derived untriaged fact", async () => {
    const user = userEvent.setup();
    stubBindings(
      treeStubs([
        record({ id: "i", title: "Loose capture", in_inbox: true }),
        record({ id: "n", title: "Structured", position: "0000000020" }),
      ]),
    );

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Loose capture");

    // The inbox filter rides the always-visible title header.
    await user.click(screen.getByLabelText("Filter Inbox"));
    await waitFor(() => expect(screen.getByTestId("filter-inbox-only")).toBeInTheDocument());
    await user.click(screen.getByTestId("filter-inbox-only"));
    expect(titles()).toEqual(["Loose capture"]);
  });

  it("collapse hides a subtree; expanding brings it back", async () => {
    const user = userEvent.setup();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await user.click(screen.getByRole("button", { name: "Collapse Kitchen reno" }));
    expect(titles()).toEqual(["Kitchen reno", "Old chore", "Walk the dog"]);

    await user.click(screen.getByRole("button", { name: "Expand Kitchen reno" }));
    expect(titles()).toContain("Pick tile samples");
  });

  it("collapse all hides every subtree; expand all restores them", async () => {
    const user = userEvent.setup();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await user.click(screen.getByTestId("header-collapse-all"));
    expect(titles()).toEqual(["Kitchen reno", "Old chore", "Walk the dog"]);

    await user.click(screen.getByTestId("header-expand-all"));
    expect(titles()).toContain("Pick tile samples");
  });

  it("Ctrl+F focuses the search box", async () => {
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    const input = await screen.findByTestId("tree-search");

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(input);
  });
});

describe("TreeTable — sorting & columns", () => {
  it("header cycles sort asc → desc → clear (tree position is the default)", async () => {
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    expect(titles()).toEqual(["Kitchen reno", "Pick tile samples", "Old chore", "Walk the dog"]);

    // Asc: roots by title — same as position order for this fixture.
    fireEvent.click(screen.getByTestId("sort-title"));
    expect(titles()).toEqual(["Kitchen reno", "Pick tile samples", "Old chore", "Walk the dog"]);

    // Desc: reversed roots; Kitchen's child stays with its parent.
    fireEvent.click(screen.getByTestId("sort-title"));
    expect(titles()).toEqual(["Walk the dog", "Old chore", "Kitchen reno", "Pick tile samples"]);

    // Clear returns to tree position.
    fireEvent.click(screen.getByTestId("sort-clear-title"));
    expect(titles()).toEqual(["Kitchen reno", "Pick tile samples", "Old chore", "Walk the dog"]);
  });

  it("the columns menu toggles the completed extra column", async () => {
    const user = userEvent.setup();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    expect(screen.queryByRole("columnheader", { name: /completed/i })).not.toBeInTheDocument();

    await user.click(screen.getByTestId("columns-menu"));
    await waitFor(() => expect(screen.getByTestId("column-row-completed")).toBeInTheDocument());
    await user.click(screen.getByTestId("column-row-completed"));

    await waitFor(() => expect(screen.getByRole("columnheader", { name: /completed/i })).toBeInTheDocument());
  });

  it("the columns menu toggles a default-on column off and back on", async () => {
    const user = userEvent.setup();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    expect(screen.getByRole("columnheader", { name: /status/i })).toBeInTheDocument();

    // Every field column is togglable now — including the fixed defaults.
    await user.click(screen.getByTestId("columns-menu"));
    await waitFor(() => expect(screen.getByTestId("column-row-status")).toBeInTheDocument());
    await user.click(screen.getByTestId("column-row-status"));
    await waitFor(() => expect(screen.queryByRole("columnheader", { name: /status/i })).not.toBeInTheDocument());

    // The column item leaves the menu open (closeMenuOnClick={false}), so
    // the target click below closes it — it takes a second click to reopen.
    await user.click(screen.getByTestId("columns-menu"));
    await user.click(screen.getByTestId("columns-menu"));
    await waitFor(() => expect(screen.getByTestId("column-row-status")).toBeInTheDocument());
    await user.click(screen.getByTestId("column-row-status"));
    await waitFor(() => expect(screen.getByRole("columnheader", { name: /status/i })).toBeInTheDocument());
  });

  it("column toggles persist across a remount (viewPrefs storage)", async () => {
    const user = userEvent.setup();
    const map = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    });
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    await user.click(screen.getByTestId("columns-menu"));
    await waitFor(() => expect(screen.getByTestId("column-row-completed")).toBeInTheDocument());
    await user.click(screen.getByTestId("column-row-completed"));
    expect(screen.getByRole("columnheader", { name: /completed/i })).toBeInTheDocument();

    // A fresh mount (page revisit) reads the persisted pref.
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    expect(screen.getByRole("columnheader", { name: /completed/i })).toBeInTheDocument();
  });
});

// Stateful world for the write-flow suites: the write stub mutates the same list the GET
// serves, so the store's background reconcile converges instead of reverting the row.
describe("TreeTable — title & row menu", () => {
  it("clicking the title opens the edit modal with the task carried — no write until Save", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    const title = screen.getAllByTestId("task-title")[0]!;
    // A real button — the element and its semantics match the underline.
    expect(title.tagName).toBe("BUTTON");
    await userEvent.click(title);
    expect(await screen.findByTestId("edit-task-form")).toBeInTheDocument();
    expect(screen.getByTestId("edit-title")).toHaveValue("Kitchen reno");
    // Opening the modal is not a write.
    expect(world.wire).toHaveLength(0);
  });

  it("Enter on the focused row opens the edit modal too", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    const row = screen.getAllByTestId("task-row")[0]!;
    // Mirror the browser: the row must be focusable for its keydown to land with
    // target === currentTarget — fireEvent without focus used to mask the missing tabindex.
    row.focus();
    expect(row).toHaveFocus();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(await screen.findByTestId("edit-task-form")).toBeInTheDocument();
  });

  it("the row menu ships only handlers that are real", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.click(screen.getByTestId("row-menu-p"));

    // The no-dead-items principle, pinned: every item in the open menu has a
    // handler.
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((el) => el.textContent)).toEqual([
      "Edit details…",
      "Move to…",
      "Add child…",
      "Indent",
      "Outdent",
      "Duplicate",
      "Duplicate subtree",
      "Archive",
      "Archive subtree",
    ]);
  });

  it("a leaf's menu drops the cascade variants — no duplicate actions", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // "b" (Walk the dog) is childless: single Archive and Duplicate are
    // the whole set — the subtree variants would be the same act.
    await userEvent.click(screen.getByTestId("row-menu-b"));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((el) => el.textContent)).toEqual([
      "Edit details…",
      "Move to…",
      "Add child…",
      "Indent",
      "Outdent",
      "Duplicate",
      "Archive",
    ]);
    expect(screen.queryByTestId("menu-archive-subtree-b")).not.toBeInTheDocument();
    expect(screen.queryByTestId("menu-duplicate-subtree-b")).not.toBeInTheDocument();
  });

  it("the root button sits beside the menu on a parent, and is absent on a leaf", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // "p" has the child "c", so it offers the gesture — as a button next
    // to the ⋮, not as a seventh menu item.
    expect(screen.getByTestId("row-root-p")).toBeInTheDocument();
    expect(screen.queryByTestId("row-root-c")).toBeNull();
  });

  it("Indent/Outdent disable exactly when the pure core resolves nothing", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // Per row: close any open menu first (a trigger click while a menu is open is its
    // outside-close, not an open), then read the items at the moment they exist (exit-animate).
    const items = () => screen.queryAllByRole("menuitem");
    const menuFor = async (rowId: string) => {
      if (items().length > 0) {
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(items()).toHaveLength(0));
      }
      await userEvent.click(screen.getByTestId(`row-menu-${rowId}`));
      return screen.findAllByRole("menuitem");
    };
    const named = (menu: HTMLElement[], text: string) => menu.find((el) => el.textContent === text);

    // "p" — the FIRST root: no previous sibling at its level, and a root
    // has nothing to outdent to.
    let menu = await menuFor("p");
    expect(named(menu, "Indent")).toBeDisabled();
    expect(named(menu, "Outdent")).toBeDisabled();

    // "a" — first child: no previous sibling → Indent disabled; it has a
    // parent → Outdent enabled.
    menu = await menuFor("a");
    expect(named(menu, "Indent")).toBeDisabled();
    expect(named(menu, "Outdent")).not.toBeDisabled();

    // "c" — second child: both resolve.
    menu = await menuFor("c");
    expect(named(menu, "Indent")).not.toBeDisabled();
    expect(named(menu, "Outdent")).not.toBeDisabled();

    // "d" — the SECOND root: Indent resolves (nests under the previous root "p" — the pure
    // core is per-sibling, not per-depth); a root still has nothing to outdent to.
    menu = await menuFor("d");
    expect(named(menu, "Indent")).not.toBeDisabled();
    expect(named(menu, "Outdent")).toBeDisabled();
  });

  it("archive removes the subtree from the tree via the refetch", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    expect(screen.getAllByTestId("task-row")).toHaveLength(5);

    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-archive-subtree-p"));

    // The PATCH carries the archive fact; the live list drops the subtree
    // (parent + both children), leaving the bystanders.
    await waitFor(() => expect(world.wire[0]).toMatchObject({ method: "PatchTask", id: "p", body: { archived: true } }));
    expect(world.wire[0]!.body).not.toHaveProperty("dissolve");
    await waitFor(() => expect(screen.queryAllByTestId("task-row")).toHaveLength(2));
    expect(screen.queryByText("Kitchen reno")).not.toBeInTheDocument();
    expect(screen.queryByText("Pick tile samples")).not.toBeInTheDocument();
  });

  it("single archive sends the dissolve companion — the row, not the subtree", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-archive-p"));

    // The wire is the contract split: single = archived + dissolve (the
    // server lifts the live children first), cascade = archived alone.
    await waitFor(() =>
      expect(world.wire[0]).toMatchObject({ method: "PatchTask", id: "p", body: { archived: true, dissolve: true } }),
    );
  });

  it("duplicate rides its own route — cascade on a parent, row-only on a leaf", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // Parent: the cascade flag widens the copy to the live subtree.
    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-duplicate-subtree-p"));
    await waitFor(() =>
      expect(world.wire[0]).toMatchObject({ method: "DuplicateTask", id: "p", body: { cascade: true } }),
    );
    // The envelope's `created` lands the copy without a refetch.
    await waitFor(() => expect(titles().filter((t) => t === "Kitchen reno")).toHaveLength(2));

    // Leaf: the single item copies the row alone.
    await userEvent.click(screen.getByTestId("row-menu-b"));
    await userEvent.click(await screen.findByTestId("menu-duplicate-b"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "DuplicateTask" && w.id === "b" && w.body.cascade === false)).toBe(true),
    );
    await waitFor(() => expect(titles().filter((t) => t === "Walk the dog")).toHaveLength(2));
  });

  it("Tab indents and Shift+Tab outdents the focused row through the move route", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Pick tile samples");

    // "c" is "p"'s second child: Tab nests it under the previous sibling
    // ("a") — the pure core's answer, not the key's.
    const rows = screen.getAllByTestId("task-row");
    const c = rows.find((r) => r.getAttribute("data-title") === "Pick tile samples")!;
    c.focus();
    expect(c).toHaveFocus();
    fireEvent.keyDown(c, { key: "Tab" });
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "MoveTask" && w.id === "c" && w.body.parent_id === "a")).toBe(true),
    );

    // Shift+Tab lifts it back out — resolveOutdent sends it to the
    // grandparent ("a"'s parent is "p"), not the floor.
    const afterMove = screen.getAllByTestId("task-row").find((r) => r.getAttribute("data-title") === "Pick tile samples")!;
    afterMove.focus();
    expect(afterMove).toHaveFocus();
    fireEvent.keyDown(afterMove, { key: "Tab", shiftKey: true });
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "MoveTask" && w.id === "c" && w.body.parent_id === "p")).toBe(true),
    );
  });

  it("the move palette leads with top level, excludes the subtree, and confirms through the move call", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // "a" is a leaf child: open the palette from its row menu.
    await userEvent.click(screen.getByTestId("row-menu-a"));
    await userEvent.click(await screen.findByTestId("menu-move-a"));

    // The palette leads with top level; the dragged task never appears
    // (the cycle guard's UI twin); other tasks carry breadcrumb labels.
    const palette = await screen.findByTestId("move-palette");
    expect(palette).toHaveTextContent("Top level");
    expect(screen.queryByTestId("move-target-a")).not.toBeInTheDocument();
    expect(screen.getByTestId("move-target-p")).toHaveTextContent("Kitchen reno");

    // Search narrows; picking top level confirms through the move call.
    await userEvent.type(screen.getByTestId("move-search"), "kitchen");
    expect(screen.queryByTestId("move-target-top")).not.toBeInTheDocument();
    await userEvent.clear(screen.getByTestId("move-search"));
    await userEvent.click(screen.getByTestId("move-target-top"));

    await waitFor(() =>
      // Top level rides as the resolver's own null — the Go contract reads
      // nil and "" as the same meaning (repository/move.go).
      expect(world.wire.some((w) => w.method === "MoveTask" && w.id === "a" && w.body.parent_id === null)).toBe(true),
    );
  });

  it("every row carries a drag handle (the drag itself is browser-verified)", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    expect(screen.getAllByTestId("drag-handle")).toHaveLength(5);
  });

  it("the grip is not a focus stop — presentation role, out of the tab order", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // The keyboard path is the row menu (Indent/Outdent/Move to…), so the
    // pointer-only grip must claim neither button semantics nor a tab stop.
    const grip = screen.getAllByTestId("drag-handle")[0]!;
    expect(grip).toHaveAttribute("role", "presentation");
    expect(grip).toHaveAttribute("tabindex", "-1");
    expect(grip).not.toHaveAttribute("aria-label");
  });
});

describe("TreeTable — undo/redo buttons", () => {
  // The page-level pair, in the toolbar — the visible affordance beside the chrome-wide
  // hotkeys; the disabled states are the reactive stack flags (canUndo/canRedo).

  it("start disabled; a write enables undo; undoing flips to redo", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findAllByTestId("task-row");

    expect(screen.getByTestId("page-undo")).toBeDisabled();
    expect(screen.getByTestId("page-redo")).toBeDisabled();

    // A real write (Tab-indent on "c" — a move through the move route)
    // records one entry.
    const c = screen.getAllByTestId("task-row").find((r) => r.getAttribute("data-title") === "Pick tile samples")!;
    c.focus();
    expect(c).toHaveFocus();
    fireEvent.keyDown(c, { key: "Tab" });
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "MoveTask" && w.id === "c" && w.body.parent_id === "a")).toBe(true),
    );

    // The write's landing enabled undo; nothing to redo yet.
    await waitFor(() => expect(screen.getByTestId("page-undo")).toBeEnabled());
    expect(screen.getByTestId("page-redo")).toBeDisabled();

    // The button drives the same replay as the hotkey: the eager write-back
    // replays the move back to "p", the stack flips.
    await userEvent.click(screen.getByTestId("page-undo"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "MoveTask" && w.id === "c" && w.body.parent_id === "p")).toBe(true),
    );
    await waitFor(() => expect(screen.getByTestId("page-undo")).toBeDisabled());
    await waitFor(() => expect(screen.getByTestId("page-redo")).toBeEnabled());

    // Redo replays forward through the button too (a second move to "a").
    await userEvent.click(screen.getByTestId("page-redo"));
    await waitFor(() =>
      expect(world.wire.filter((w) => w.method === "MoveTask" && w.id === "c" && w.body.parent_id === "a")).toHaveLength(2),
    );
  });
});

describe("TreeTable — task modals", () => {
  // The row menu's two modal flows, through the real routes:
  // create-with-parent via the capture action, deep edit via saveEdit.

  it("Add child… creates under its parent through the capture route and closes", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-add-child-p"));
    expect(await screen.findByTestId("add-child-form")).toBeInTheDocument();

    await userEvent.type(screen.getByTestId("add-child-title-input"), "New cabinet knobs");
    await userEvent.click(screen.getByTestId("add-child-confirm"));

    // The create carries its parent through the capture contract; the row
    // lands via the store apply; the modal closes on success.
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "CreateTask" && w.body.title === "New cabinet knobs" && w.body.parent_id === "p")).toBe(true),
    );
    expect(await screen.findByText("New cabinet knobs")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("add-child-form")).not.toBeInTheDocument());
  });

  it("a child landing under a folded parent unfolds it instead of hiding it", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // Fold the parent — its children leave the display.
    await userEvent.click(screen.getByTestId("collapse-toggle-p"));
    expect(screen.queryByText("Pick tile samples")).not.toBeInTheDocument();

    // The row menu's Add child… creates under the folded parent.
    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-add-child-p"));
    await userEvent.type(screen.getByTestId("add-child-title-input"), "Under the fold");
    await userEvent.click(screen.getByTestId("add-child-confirm"));

    // The new child unfolds its parent — the landing cue has a row to flash.
    expect(await screen.findByText("Under the fold")).toBeInTheDocument();
    expect(screen.getByText("Pick tile samples")).toBeInTheDocument();
  });

  it("a refused add-child toasts and keeps the modal open for retry", async () => {
    // One backend whose first write answers with a refusal.
    stubWorld({ refuseFirst: { code: "validation", message: "title too long" } });

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-add-child-p"));
    await userEvent.type(screen.getByTestId("add-child-title-input"), "Doomed child");
    await userEvent.click(screen.getByTestId("add-child-confirm"));

    await waitFor(() => expect(showErrorToastMock).toHaveBeenCalled());
    // The refusal crosses write() as the ApiError it came from — message
    // unchanged for the toast, code now surviving too.
    expect(showErrorToastMock.mock.calls[0]![0]).toMatchObject({ message: "title too long", code: "validation" });
    // The modal stays open — the input still holds the title for a retry.
    expect(screen.getByTestId("add-child-form")).toBeInTheDocument();
    expect(screen.getByTestId("add-child-title-input")).toHaveValue("Doomed child");
  });

  it("Add & edit details creates the child and opens the deep-edit modal on it", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-add-child-p"));
    expect(await screen.findByTestId("add-child-edit")).toBeInTheDocument();

    await userEvent.type(screen.getByTestId("add-child-title-input"), "Cabinet knobs too");
    await userEvent.click(screen.getByTestId("add-child-edit"));

    // The create still rides the capture contract with its parent…
    await waitFor(() =>
      expect(
        world.wire.some((w) => w.method === "CreateTask" && w.body.title === "Cabinet knobs too" && w.body.parent_id === "p"),
      ).toBe(true),
    );
    expect(await screen.findByText("Cabinet knobs too")).toBeInTheDocument();

    // …the title modal closes, and the deep-edit modal opens on the fresh
    // record — the response's task, not a stale store read.
    await waitFor(() => expect(screen.queryByTestId("add-child-form")).not.toBeInTheDocument());
    expect(await screen.findByTestId("edit-title")).toBeInTheDocument();
    expect(screen.getByTestId("edit-title")).toHaveValue("Cabinet knobs too");
  });

  it("Edit details… saves through saveEdit — changed fields ride, the record's values carry", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    await userEvent.click(screen.getByTestId("row-menu-b"));
    await userEvent.click(await screen.findByTestId("menu-edit-b"));
    expect(await screen.findByTestId("edit-task-form")).toBeInTheDocument();

    // The form opens carrying the record: title, size, priority.
    expect(screen.getByTestId("edit-title")).toHaveValue("Walk the dog");
    // …and the title holds focus: the row menu returns focus to its trigger 10ms after it
    // closes, which lands after the autofocus pass — the refocus seam re-takes it (the real 10ms race is proven in the e2e title-modal test).
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("edit-title")));

    await userEvent.clear(screen.getByTestId("edit-title"));
    await userEvent.type(screen.getByTestId("edit-title"), "Walk the dog v2");
    await userEvent.click(screen.getByTestId("edit-save-close"));

    // The PATCH carries the deep-edit contract: the title change plus the record's carried
    // values — size_id unchanged (the null→"" clear and empty-priority→clear_priority are pinned at the adapter seam in task-actions.test), goals as the JSON name array (untagged → []).
    await waitFor(() => expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b")).toBe(true));
    const patch = world.wire.find((w) => w.method === "PatchTask" && w.id === "b")!;
    expect(patch.body).toMatchObject({
      title: "Walk the dog v2",
      priority: 3,
      size_id: "sz-m",
      goals: [],
    });
    // Save & close takes the modal down only when the write landed.
    await waitFor(() => expect(screen.queryByTestId("edit-task-form")).not.toBeInTheDocument());
  });

  it("a refused save keeps the edit modal open", async () => {
    stubWorld({ refuseFirst: { code: "validation", message: "title cannot be empty" } });

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-edit-p"));
    await screen.findByTestId("edit-task-form");

    // Blank the title: the modal's own on-blur validation catches it before
    // the wire (inline error).
    await userEvent.clear(screen.getByTestId("edit-title"));
    await userEvent.tab();
    expect(await screen.findByText("Title is required")).toBeInTheDocument();

    // Even a server refusal keeps the modal open (the adapter toasts).
    stubWorld({ refuseFirst: { code: "validation", message: "title cannot be empty" } });
    await userEvent.type(screen.getByTestId("edit-title"), "Restored title");
    await userEvent.click(screen.getByTestId("edit-save"));
    await waitFor(() => expect(showErrorToastMock).toHaveBeenCalled());
    expect(screen.getByTestId("edit-task-form")).toBeInTheDocument();
  });

  it("undo under the open modal rebinds the form — Save cannot resurrect the pre-undo value", async () => {
    const world = stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // Create history on b: set priority p2 through the cell (b starts p3).
    await userEvent.click(screen.getByLabelText("Priority of Walk the dog"));
    await userEvent.click(await screen.findByTestId("priority-option-2"));
    await waitFor(() => expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && w.body.priority === 2)).toBe(true));
    // Wait for the cell to show the write (store applied, row re-rendered) and the menu to
    // unmount before the row-menu click (the stale-menu hazard the cell suite pins).
    await waitFor(() => expect(screen.getByLabelText("Priority of Walk the dog")).toHaveTextContent("p2"));
    await waitFor(() => expect(screen.queryAllByTestId("priority-option-2")).toHaveLength(0));

    // Open the edit modal — the form binds p2.
    await userEvent.click(screen.getByTestId("row-menu-b"));
    await userEvent.click(await screen.findByTestId("menu-edit-b"));
    await screen.findByTestId("edit-task-form");
    expect(screen.getByTestId("edit-priority")).toHaveValue("p2");

    // Undo from the modal's header: the store's b goes back to p3…
    await userEvent.click(screen.getByTestId("edit-undo"));
    await waitFor(() => expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && w.body.priority === 3)).toBe(true));

    // …the form tracks the LIVE record (mechanism)…
    await waitFor(() => expect(screen.getByTestId("edit-priority")).toHaveValue("p3"));

    // …and Save sends the post-undo truth, never the pre-undo value.
    await userEvent.click(screen.getByTestId("edit-save"));
    await waitFor(() => {
      const bWrites = world.wire.filter((w) => w.method === "PatchTask" && w.id === "b");
      expect(bWrites.length).toBeGreaterThan(0);
      expect(bWrites[bWrites.length - 1]!.body.priority).toBe(3);
    });
  });

  it("the header's Tree button roots the tree at the task — URL follows, modal closes", async () => {
    stubWorld();
    const { router } = renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    await userEvent.click(screen.getByTestId("row-menu-b"));
    await userEvent.click(await screen.findByTestId("menu-edit-b"));
    await screen.findByTestId("edit-task-form");

    // Clean form: the jump navigates at once. Same-route navigation does NOT remount
    // TreePage (editTarget is hook state), so the modal's own onClose is what closes it.
    await userEvent.click(screen.getByTestId("edit-root-tree"));

    await waitFor(() => expect(router.state.location.pathname).toBe("/tree"));
    expect(router.state.location.search).toBe("?root=b");
    await waitFor(() => expect(screen.queryByTestId("edit-task-form")).not.toBeInTheDocument());
    // The rooted world follows the URL: the RootBar names the new root.
    await waitFor(() => expect(screen.getByTestId("breadcrumb-root")).toHaveTextContent("Walk the dog"));
  });

  it("the header's Kanban button roots a leaf's board at its parent", async () => {
    stubWorld();
    const { router } = renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Pick tile samples");

    // "c" (Pick tile samples) is a leaf under "p" — the root is never a card, so a leaf root
    // would render an empty board; the parent is the board's re-root idiom.
    await userEvent.click(screen.getByTestId("row-menu-c"));
    await userEvent.click(await screen.findByTestId("menu-edit-c"));
    await screen.findByTestId("edit-task-form");

    await userEvent.click(screen.getByTestId("edit-root-kanban"));

    await waitFor(() => expect(router.state.location.pathname).toBe("/kanban"));
    expect(router.state.location.search).toBe("?root=p");
    await waitFor(() => expect(screen.queryByTestId("edit-task-form")).not.toBeInTheDocument());
  });

  it("a dirty jump asks first — cancel keeps URL and edits, confirm navigates", async () => {
    stubWorld();
    const { router } = renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.click(screen.getByTestId("row-menu-p"));
    await userEvent.click(await screen.findByTestId("menu-edit-p"));
    await screen.findByTestId("edit-task-form");

    // Dirty the form, then ask for a jump.
    await userEvent.clear(screen.getByTestId("edit-title"));
    await userEvent.type(screen.getByTestId("edit-title"), "Kitchen remodel");
    await userEvent.click(screen.getByTestId("edit-root-tree"));
    expect(await screen.findByTestId("edit-root-ask")).toBeInTheDocument();
    // The ask gates the navigation: the address bar has not moved.
    expect(router.state.location.search).toBe("");

    // Cancel: nothing left — URL untouched, modal open, edits intact.
    await userEvent.click(screen.getByTestId("edit-root-ask-cancel"));
    await waitFor(() => expect(screen.queryByTestId("edit-root-ask")).not.toBeInTheDocument());
    expect(router.state.location.search).toBe("");
    expect(screen.getByTestId("edit-title")).toHaveValue("Kitchen remodel");

    // Ask again and confirm: now it navigates (p has children → Tree roots
    // at the task itself), and the modal leaves with the jump.
    await userEvent.click(screen.getByTestId("edit-root-tree"));
    await userEvent.click(await screen.findByTestId("edit-root-ask-confirm"));
    await waitFor(() => expect(router.state.location.search).toBe("?root=p"));
    expect(router.state.location.pathname).toBe("/tree");
    await waitFor(() => expect(screen.queryByTestId("edit-task-form")).not.toBeInTheDocument());
  });
});

describe("TreeTable — cell editors", () => {
  // The five editors' triggers ARE the resting display: display assertions live in the
  // display-cells suite; these pin the gestures — each one field through the real write path.

  // Mantine menus exit-animate: a closing dropdown stays in the DOM briefly, so a re-opened
  // menu's items coexist with the stale ones; waiting for the option family to unmount keeps findByTestId honest (a stale item's closure would route the write to the WRONG row).
  const menuClosed = async (testid: string) => {
    await waitFor(() => expect(screen.queryAllByTestId(testid)).toHaveLength(0));
  };

  it("priority cell sets (p2) and clears — the clear rides clear_priority, never both fields", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // "b" (Walk the dog) carries p3: pick p2 from the menu.
    await userEvent.click(screen.getByLabelText("Priority of Walk the dog"));
    await userEvent.click(await screen.findByTestId("priority-option-2"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && w.body.priority === 2)).toBe(true),
    );
    expect(world.wire[0]!.body).not.toHaveProperty("clear_priority");

    // Clear: its own wire signal — the mutual exclusion the server enforces
    // (400 when both ride) starts with the client never sending both.
    await menuClosed("priority-option-2");
    await userEvent.click(screen.getByLabelText("Priority of Walk the dog"));
    await userEvent.click(await screen.findByTestId("priority-clear"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && w.body.clear_priority === true)).toBe(true),
    );
    const clear = world.wire.find((w) => w.body.clear_priority === true)!;
    expect(clear.body).not.toHaveProperty("priority");
  });

  it("status cell: non-done picks move the status; done picks route through the sweep-aware complete", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // Done pick → the complete route (sweep: false — the sweep prompt only
    // opens on the server's open_children conflict).
    await userEvent.click(screen.getByLabelText("Status of Walk the dog"));
    await userEvent.click(await screen.findByTestId("status-option-s-done"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "CompleteTask" && w.id === "b" && w.body.sweep === false)).toBe(true),
    );

    // Non-done pick → the status field on the update route — on the RIGHT
    // row (the stale-menu hazard above).
    await menuClosed("status-option-s-done");
    await userEvent.click(screen.getByLabelText("Status of Old chore"));
    await userEvent.click(await screen.findByTestId("status-option-s-todo"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "d" && w.body.status_id === "s-todo")).toBe(true),
    );
  });

  it("size cell sets (S) and clears — \"\" is the clear signal", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Old chore");

    // "d" (Old chore) is unsized; "b" carries M.
    await userEvent.click(screen.getByLabelText("Size of Old chore"));
    await userEvent.click(await screen.findByTestId("size-option-sz-s"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "d" && w.body.size_id === "sz-s")).toBe(true),
    );

    await menuClosed("size-option-sz-s");
    await userEvent.click(screen.getByLabelText("Size of Walk the dog"));
    await userEvent.click(await screen.findByTestId("size-clear"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && w.body.size_id === "")).toBe(true),
    );
  });

  it("due cell sets the date through the picker", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // The cell IS a DatePickerInput: pick a day and it commits immediately (no Set button);
    // it opens on the value's month — task b is due 2999-10-10, so the calendar lands on October 2999.
    await userEvent.click(screen.getByTestId("due-cell-b"));
    await userEvent.click(await screen.findByRole("button", { name: /20 October 2999/ }));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && w.body.due_date === "2999-10-20")).toBe(true),
    );
  });

  it("due cell clears through the dropdown's Clear preset", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // Clear lives INSIDE the dropdown as a preset row above the calendar; one open per test —
    // Mantine's popover does not reopen reliably under jsdom; the wire sends "" for the nullable column.
    await userEvent.click(screen.getByTestId("due-cell-b"));
    await userEvent.click(await screen.findByRole("button", { name: "Clear" }));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && w.body.due_date === "")).toBe(true),
    );
  });

  it("due cell sets a date through the capture-parity presets", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // The preset row carries the capture grammar's phrases — "Next week"
    // lands the same day parse.ts would from a typed capture.
    await userEvent.click(screen.getByTestId("due-cell-b"));
    await userEvent.click(await screen.findByRole("button", { name: "Next week" }));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && w.body.due_date === nextWeekLocal())).toBe(true),
    );
  });

  it("goals cell: the picker popover opens; Apply writes the JSON name array — ids translated, [] clears", async () => {
    const world = stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // "b" is untagged: Apply with nothing picked sends the empty array — FormData cannot
    // carry an empty multi-value, so the JSON field is the wire's honest "[] clears every tag".
    await userEvent.click(screen.getByLabelText("Goals of Walk the dog"));
    expect(await screen.findByTestId("goals-picker-b")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("goals-apply-b"));
    await waitFor(() =>
      expect(world.wire.some((w) => w.method === "PatchTask" && w.id === "b" && JSON.stringify(w.body.goals) === "[]")).toBe(true),
    );

    // "c" is tagged garden: its picker's initial selection IS the record's tags, so Apply
    // translates the id back to the wire's name-language (picker-selects-ids / wire-speaks-names), without opening the dropdown (Mantine's popover+combobox does not mount in jsdom).
    await userEvent.click(screen.getByLabelText("Goals of Pick tile samples"));
    await userEvent.click(await screen.findByTestId("goals-apply-c"));
    await waitFor(() =>
      expect(
        world.wire.some((w) => w.method === "PatchTask" && w.id === "c" && JSON.stringify(w.body.goals) === JSON.stringify(["garden"])),
      ).toBe(true),
    );
  });

  // The goals buffer lives between opens: every OPEN reseeds it from the task (an abandoned
  // draft never resurfaces; writes from elsewhere — undo — show on the next open); selections are read off the trigger's pills (the option lists live in the portal); options come from the main MultiSelect list, not the filter dropdown's Combobox surface.
  const pillText = () =>
    [...document.querySelectorAll("[class*='MultiSelect-pill']")]
      .map((el) => el.textContent ?? "")
      .join("|");
  const optionEl = (name: string) =>
    [...document.querySelectorAll(".mantine-MultiSelect-option")].find((el) => el.textContent === name);
  const openGoals = async () => {
    await userEvent.click(screen.getByLabelText("Goals of Pick tile samples"));
    await screen.findByTestId("goals-picker-c");
  };
  const closeGoals = async () => {
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("goals-picker-c")).not.toBeInTheDocument());
  };

  it("the goals buffer reseeds on reopen — an abandoned draft never resurfaces", async () => {
    stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Pick tile samples");

    // Draft without Apply: pick Errands next to the record's garden.
    await openGoals();
    const errands = optionEl("Errands");
    expect(errands, `pills so far: ${pillText()}`).toBeTruthy();
    await userEvent.click(errands!);
    expect(pillText()).toContain("Errands"); // the draft exists
    await closeGoals();

    // Reopen: the buffer shows the TASK's goals — the draft is gone.
    await openGoals();
    expect(pillText()).toContain("garden");
    expect(pillText()).not.toContain("Errands");
  });

  it("an undo while closed is reflected on the next open", async () => {
    const world = stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Pick tile samples");

    // Write garden + Errands through the cell (real write path → store).
    await openGoals();
    const errands = optionEl("Errands");
    expect(errands).toBeTruthy();
    await userEvent.click(errands!);
    await userEvent.click(await screen.findByTestId("goals-apply-c"));
    await waitFor(() =>
      expect(
        world.wire.some(
          (w) => w.method === "PatchTask" && w.id === "c" && JSON.stringify(w.body.goals) === JSON.stringify(["garden", "Errands"]),
        ),
      ).toBe(true),
    );
    await closeGoals();

    // Undo replays the goals write back to garden alone.
    await userEvent.click(await screen.findByTestId("page-undo"));
    await waitFor(() =>
      expect(
        world.wire.some((w) => w.method === "PatchTask" && w.id === "c" && JSON.stringify(w.body.goals) === JSON.stringify(["garden"])),
      ).toBe(true),
    );

    // The next open reflects the POST-undo task, not the pre-undo buffer.
    await openGoals();
    expect(pillText()).toContain("garden");
    expect(pillText()).not.toContain("Errands");
  });

  it("a parent shows its size roll-up as a letter — computed, never edited", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // "p" has children: the size cell is the roll-up, not a SizeEditor.
    expect(screen.getByTestId("effort-total")).toHaveTextContent("≈M");
    expect(screen.queryByLabelText("Size of Kitchen reno")).not.toBeInTheDocument();
  });
});

describe("TreeTable — display cells", () => {
  it("renders the record's display values as text and badges", async () => {
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // Status: the server's display value, no editor.
    expect(screen.getByTestId("task-status-b")).toHaveTextContent("Todo");
    // Priority badge, size badge (leaf), due label (far-future → plain).
    expect(screen.getByTestId("priority-cell-b")).toHaveTextContent("p3");
    expect(screen.getByTestId("size-badge")).toHaveTextContent("M");
    // The due cell is a DatePickerInput — the display is formatted in the
    // browser's locale (localDateLabel); the wire value stays YYYY-MM-DD.
    expect(screen.getByTestId("due-cell-b")).toHaveTextContent(localDateLabel("2999-10-10") ?? "");
    // Parent: the size roll-up buckets back to a letter (abstract-first).
    expect(screen.getByTestId("effort-total")).toHaveTextContent("≈M");
    // Parent: progress by count (the server's fact — 1 of 2 done) and the
    // descendant date span. Leaves carry neither.
    expect(screen.getByTestId("progress-p")).toHaveTextContent("1/2");
    expect(screen.getByTestId("span-p")).toHaveTextContent(
      `${localDateLabel("2026-10-01", { month: "numeric", day: "numeric" }) ?? ""}–${localDateLabel("2026-10-20", { month: "numeric", day: "numeric" }) ?? ""}`,
    );
    expect(screen.queryByTestId("progress-c")).not.toBeInTheDocument();
    // Goals: the record's tags as chips — the chips are edit triggers,
    // never links (goal pages live in the Goals view).
    expect(screen.queryByRole("link", { name: "garden" })).toBeNull();
    expect(screen.getByTestId("goal-chip-garden")).toBeInTheDocument();
    // Done leaf: line-through row, marked for the tint.
    expect(screen.getByText("Old chore").closest("[data-testid='task-row']")).toHaveAttribute("data-done", "true");
  });

  it("carries the derived hold labels beside the title", async () => {
    stubBindings(
      treeStubs([
        record({ id: "p", title: "Kitchen reno", position: "0000000010", blockers: true, done_count: 0, total_count: 1 }),
        record({ id: "c", title: "Pick tile samples", parent_id: "p", position: "0000000020", blocked: true }),
        record({ id: "b", title: "Walk the dog", position: "0000000040" }),
      ]),
    );

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Walk the dog");

    // Blocked (a state the task is in) on the held ancestor's descendant; Blockers (a tag
    // about what sits beneath) on the ancestor itself; a clean row carries neither.
    expect(screen.getByTestId("blocked-chip-c")).toBeInTheDocument();
    expect(screen.getByTestId("blockers-tag-p")).toBeInTheDocument();
    expect(screen.queryByTestId("blocked-chip-b")).not.toBeInTheDocument();
    expect(screen.queryByTestId("blockers-tag-b")).not.toBeInTheDocument();
  });

});

describe("TreeTable — column resizing", () => {
  // Pixel math lives in lib/table's planColumnWidths (unit-tested there); these pin the
  // gesture wiring (handle → colgroup → persisted prefs → remount) and the two environment-independent invariants: a drag moves ONLY its own column, and the colgroup sums to the table width (zero slack).
  const stubStorage = () => {
    const map = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    });
  };

  const colWidths = () =>
    [...document.querySelectorAll("col")].map((c) => parseInt((c as HTMLElement).style.width || "0", 10));
  const statusColWidth = () => colWidths()[2];

  const drag = (from: number, to: number) => {
    const handle = screen.getByTestId("resize-status");
    fireEvent.pointerDown(handle, { clientX: from, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: to, pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
  };

  it("a drag commits the new width to the store and survives a remount", async () => {
    stubStorage();
    stubBindings(treeStubs());

    const view = renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // What THIS pins is the gesture wiring (a drag reaches the store, a fresh mount reads it
    // back); jsdom has no layout engine — the colgroup is sized from a getBoundingClientRect probe that always reads 0 here, so an exact width would be a number this environment invented.
    drag(100, 150);
    const dragged = statusColWidth();
    expect(JSON.parse(localStorage.getItem("weorc.tree-table.v2")!).widths.status).toBe(dragged);

    // Unmount FIRST: a second render() lands in its own still-empty container while screen
    // queries keep hitting the stale first tree — that would make the assertion vacuous.
    view.unmount();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    expect(statusColWidth()).toBe(dragged);
  });

  it("multiple committed widths survive a real remount unchanged", async () => {
    // The sequence that breaks an order-dependent width model: title +20, then status −20 —
    // then a REAL remount (session refs gone); grow-to-fit pins are absolute, so every column must come back byte-identical.
    stubStorage();
    stubBindings(treeStubs());

    const view = renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    const dragOn = (testid: string, from: number, to: number) => {
      const handle = screen.getByTestId(testid);
      fireEvent.pointerDown(handle, { clientX: from, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: to, pointerId: 1 });
      fireEvent.pointerUp(handle, { pointerId: 1 });
    };
    dragOn("resize-title", 100, 120); // title +20
    dragOn("resize-status", 200, 180); // status −20
    const before = colWidths();

    view.unmount(); // the session dies with the tree — what a reload does
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    const after = colWidths();

    expect(after, `before ${JSON.stringify(before)}\n after  ${JSON.stringify(after)}`).toEqual(before);
  });

  it("a drag moves only its own column — neighbours keep their widths", async () => {
    stubStorage();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    const before = colWidths();

    drag(100, 150);
    const after = colWidths();

    // The neighbour bug would show up as a sibling column
    // changing here — every non-dragged column is byte-identical.
    after.forEach((w, i) => {
      if (i !== 2) expect(w).toBe(before[i]);
    });
  });

  it("the colgroup sizes every column — no column is left to the browser", async () => {
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // Leading frame, one <col> per field column, trailing menu frame. The browser hands any
    // surplus between the table width and the colgroup sum to every column — the neighbour bug — so an uncounted <col> would be slack it could redistribute.
    expect(document.querySelectorAll("col")).toHaveLength(10);
    // One grip per field column except the last — its edge is the rail's.
    expect(screen.getAllByTestId(/^resize-/)).toHaveLength(7);
  });

  it("double-clicking the handle resets the column to its declared width", async () => {
    stubStorage();
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    const declared = statusColWidth();

    drag(100, 250);
    expect(statusColWidth()).not.toBe(declared);

    fireEvent.doubleClick(screen.getByTestId("resize-status"));
    expect(statusColWidth()).toBe(declared);
  });

  it("every field column but the last carries a handle; the frames do not", async () => {
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // Default active set: title, status, priority, size, due, progress, span, goals. The frames
    // never carry a grip, and neither does the last field column — its right edge IS the rail's edge, where a drag line reads as a handle for the pinned lane.
    expect(screen.getAllByTestId(/^resize-/)).toHaveLength(7);
    expect(screen.queryByTestId("resize-goals")).not.toBeInTheDocument();
    expect(screen.queryByTestId("resize-span")).toBeInTheDocument();
    expect(screen.queryByTestId("resize-158")).not.toBeInTheDocument();
  });
});

describe("TreeTable — trailing controls rail", () => {
  // Grow-to-fit tables overflow horizontally; the trailing frame must stay pinned to the
  // scroll viewport's right edge (never scroll away or drift mid-viewport). jsdom can't prove sticky LAYOUT, so these pin the wiring (the real-browser proof is tree.spec.ts's computed-style check); jsdom has no layout either: the ScrollContainer's inner box reads 0, so the span test hands it a width and fires the observer the way a real viewport would.

  // The capture has to be a LIST keyed by target: the scrollport's observer is not the only
  // one on the page (Mantine's autosizing Textarea builds its own), so a last-instance capture lands on whichever mounted last, and a blanket notify would feed entries to callbacks that read them.
  let scrollportObservers: Array<{ cb: () => void; targets: unknown[] }> = [];
  const stubScrollport = (width: number) => {
    scrollportObservers = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        targets: unknown[] = [];
        constructor(cb: () => void) {
          scrollportObservers.push({ cb, targets: this.targets });
        }
        observe(target: unknown) {
          this.targets.push(target);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    return async () => {
      const table = document.querySelector("table")!;
      Object.defineProperty(table.parentElement, "clientWidth", { value: width, configurable: true });
      for (const { cb, targets } of scrollportObservers) {
        if (targets.includes(table.parentElement)) cb();
      }
      await waitFor(() => expect(table.style.width).toBe(`${width}px`));
    };
  };
  const colWidths = () =>
    [...document.querySelectorAll("col")].map((c) => parseInt((c as HTMLElement).style.width || "0", 10));
  it("the trailing column carries the sticky class on the header cell and every row cell", async () => {
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    const ths = [...document.querySelectorAll("thead th")];
    expect(ths[ths.length - 1]!.className).toMatch(/trailingCell/);
    // The frame columns never carry it — only the trailing rail.
    expect(ths[0]!.className).not.toMatch(/trailingCell/);

    const rows = [...document.querySelectorAll("tbody tr")].filter((tr) => tr.hasAttribute("data-testid"));
    expect(rows.length).toBeGreaterThan(0);
    for (const tr of rows) {
      const tds = tr.querySelectorAll("td");
      expect(tds[tds.length - 1]!.className, (tr as HTMLElement).dataset.title).toMatch(/trailingCell/);
      expect(tds[0]!.className).not.toMatch(/trailingCell/);
    }
  });

  it("the table spans the scrollport — the rail's row reaches the view's right edge", async () => {
    const widened = stubScrollport(1600);
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await widened();

    // A sticky cell never leaves its own row, so the row itself has to span the visible
    // width — and the span lands on the flex columns, keeping the colgroup summing EXACTLY to the table width (a leftover gap is what the browser would spread over the fixed columns).
    const cols = colWidths();
    expect(cols.reduce((a, b) => a + b, 0)).toBe(1600);
    expect(cols[cols.length - 1]).toBe(TRAILING_FRAME);
  });

  it("with every column pinned the rail absorbs the span instead of stranding mid-view", async () => {
    // Both flex columns resized to fixed widths — no absorber left, so the rail's own column
    // takes the span rather than leaving a gap for the browser to redistribute over the declared widths.
    localStorage.setItem(
      "weorc.tree-table.v2",
      JSON.stringify({ filters: {}, columns: {}, widths: { title: 400, goals: 300 } }),
    );
    const widened = stubScrollport(1600);
    stubBindings(treeStubs());

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await widened();

    const cols = colWidths();
    expect(cols.reduce((a, b) => a + b, 0)).toBe(1600);
    expect(cols[1]).toBe(400); // the pinned title keeps its width
    expect(cols[cols.length - 1]).toBeGreaterThan(TRAILING_FRAME);
  });
});

describe("TreeTable — leading controls column", () => {
  // Auto-fit: the grip+chevron column is as small as its content — floor = the header's
  // collapse/expand pair (96), +18px per visible depth level (collapses shrink it back); jsdom's rects are zero, so the probe measures nothing and the leading width is pure arithmetic.
  const leadingWidth = () =>
    parseInt((document.querySelectorAll("col")[0] as HTMLElement).style.width || "0", 10);

  it("grows with the deepest visible indent and shrinks when the tree collapses", async () => {
    const user = userEvent.setup();
    // A deep enough chain that indenting clears the header floor:59 +4*18 =131 >96. At one
    // level of nesting the indent is still under the floor, so the column would be96 either way — nothing to observe.
    stubBindings(
      treeStubs([
        record({ id: "p", title: "Kitchen reno", position: "0000000010" }),
        record({ id: "a", title: "Grout", parent_id: "p", position: "0000000020" }),
        record({ id: "b", title: "Sealant", parent_id: "a", position: "0000000030" }),
        record({ id: "c", title: "Caulk gun", parent_id: "b", position: "0000000040" }),
        record({ id: "d", title: "Painter's tape", parent_id: "c", position: "0000000050" }),
      ]),
    );

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // Deepest visible depth is 4, so the column clears the header floor.
    const grown = leadingWidth();
    expect(grown).toBeGreaterThan(96);

    // Collapse every parent: only depth-0 rows remain → back to the floor.
    await user.click(screen.getByTestId("header-collapse-all"));
    expect(leadingWidth()).toBeLessThan(grown);
  });
});

describe("TreeTable — rooted views", () => {
  // The root IS the URL (shareable, back-button-safe, refresh-safe), so every assertion below
  // reads the address bar as well as the screen — a root that renders without landing in the URL would lose all three.

  it("the root button roots the view at its row's task, and the URL follows", async () => {
    const user = userEvent.setup();
    stubWorld();

    const { router } = renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");
    expect(titles()).toEqual(["Kitchen reno", "Order cabinet hardware", "Pick tile samples", "Old chore", "Walk the dog"]);

    // "p" (Kitchen reno) is a parent, so its row carries the root button.
    // One click — no menu in between, which is the point of moving it out.
    await user.click(screen.getByTestId("row-root-p"));

    await waitFor(() => expect(router.state.location.search).toContain("root=p"));
    // The rooted world is the subtree: "p" plus its children, nothing else.
    await waitFor(() => expect(titles()).toEqual(["Kitchen reno", "Order cabinet hardware", "Pick tile samples"]));
    // And the trail names where we are — the root, as the last crumb.
    expect(screen.getByTestId("breadcrumb-root")).toHaveTextContent("Kitchen reno");
  });

  it("the root button unfolds the rooted subtree and leaves folds outside it alone", async () => {
    const user = userEvent.setup();
    stubBindings(
      treeStubs([
        record({ id: "p", title: "Kitchen reno", position: "0000000010" }),
        record({ id: "c", title: "Pick tile samples", parent_id: "p", position: "0000000020" }),
        record({ id: "g", title: "Grout lines", parent_id: "c", position: "0000000030" }),
        record({ id: "x", title: "Side project", position: "0000000040" }),
        record({ id: "y", title: "Side task", parent_id: "x", position: "0000000050" }),
      ]),
    );

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // Fold both levels of the subtree and the bystander branch.
    await user.click(screen.getByTestId("collapse-toggle-c"));
    await user.click(screen.getByTestId("collapse-toggle-p"));
    await user.click(screen.getByTestId("collapse-toggle-x"));
    expect(titles()).toEqual(["Kitchen reno", "Side project"]);

    await user.click(screen.getByTestId("row-root-p"));

    // Every fold under the new root opens — the rooted view is not a single line.
    await waitFor(() => expect(titles()).toEqual(["Kitchen reno", "Pick tile samples", "Grout lines"]));

    // Home restores the full world with the bystander's fold intact.
    await user.click(screen.getByTestId("breadcrumb-home"));
    await waitFor(() => expect(titles()).toEqual(["Kitchen reno", "Pick tile samples", "Grout lines", "Side project"]));
  });

  it("Back to full tree clears the param and restores the whole world", async () => {
    const user = userEvent.setup();
    stubWorld();

    const { router } = renderWithRouter(routes, ["/tree?root=p"]);
    await waitFor(() => expect(screen.getByTestId("breadcrumb-root")).toHaveTextContent("Kitchen reno"));

    await user.click(screen.getByTestId("breadcrumb-home"));

    await waitFor(() => expect(router.state.location.search).not.toContain("root="));
    await waitFor(() => expect(titles()).toContain("Walk the dog"));
    // Unrooted shares the trail with Home alone, so nothing jumps on exit.
    expect(screen.getByTestId("breadcrumb-nav")).toBeInTheDocument();
    expect(screen.queryByTestId("breadcrumb-root")).toBeNull();
  });

  it("an unknown or archived root falls back to the full tree and says so", async () => {
    const user = userEvent.setup();
    stubWorld();

    const { router } = renderWithRouter(routes, ["/tree?root=missing-id"]);
    await screen.findByText("Kitchen reno");

    // The full world renders — the stale id is not a root.
    await waitFor(() => expect(titles()).toContain("Walk the dog"));
    // The screen says why the root did not resolve.
    expect(screen.getByTestId("root-stale").textContent).toContain("no longer available");

    // Dismissing is also the way back: the stale param leaves the URL, and
    // the bar stops warning once it does.
    await user.click(screen.getByTestId("root-stale-dismiss"));
    await waitFor(() => expect(router.state.location.search).not.toContain("root="));
    await waitFor(() => expect(screen.queryByTestId("root-stale")).toBeNull());
    expect(screen.getByTestId("breadcrumb-nav")).toBeInTheDocument();
  });

  it("a leaf's row carries no root button — the gesture is parent-only", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // "b" (Walk the dog) is childless, so it gets no button — absent rather than disabled,
    // since a disabled one would be a dead affordance; the row menu beside it is unaffected.
    expect(screen.queryByTestId("row-root-b")).toBeNull();
    expect(await screen.findByTestId("row-menu-b")).toBeInTheDocument();
  });

  it("a hard reload re-reads the root from the URL", async () => {
    stubWorld();

    renderWithRouter(routes, ["/tree?root=c"]);
    // Wait on the table, not the text — the trail names the same task.
    await waitFor(() => expect(screen.queryAllByTestId("task-title")).toHaveLength(1));
    expect(screen.getAllByTestId("task-title")[0]).toHaveTextContent("Pick tile samples");
    expect(screen.getByTestId("breadcrumb-root")).toHaveTextContent("Pick tile samples");
  });

  it("crumbs are text only — the hold labels stay on the row", async () => {
    // The rooted task HAS held work beneath it (blockers), so its row wears the outline badge
    // while its crumb must not: a trail that badges some crumbs and not others reads as inconsistent, and the hold vocabulary belongs to rows and cards.
    stubBindings(
      treeStubs([
        record({ id: "p", title: "Kitchen reno", position: "0000000010", blockers: true, done_count: 0, total_count: 1 }),
        record({ id: "c", title: "Pick tile samples", parent_id: "p", position: "0000000020", blocked: true }),
      ]),
    );

    renderWithRouter(routes, ["/tree?root=p"]);
    await waitFor(() => expect(screen.getByTestId("breadcrumb-root")).toHaveTextContent("Kitchen reno"));

    // The row keeps its tag; the crumb for the SAME task carries none, and
    // no badge leaks into the trail from anywhere.
    expect(screen.getByTestId("blockers-tag-p")).toBeInTheDocument();
    expect(screen.getByTestId("breadcrumb-root").querySelector("[data-testid^='blockers-tag-']")).toBeNull();
    expect(screen.getByTestId("breadcrumb-nav").querySelector("[data-testid^='blockers-tag-']")).toBeNull();
    expect(screen.getByTestId("breadcrumb-nav").querySelector("[data-testid^='blocked-chip-']")).toBeNull();
  });
});

describe("TreeTable — insertion band wiring", () => {
  // jsdom's zero-rect world: every row measures at the origin, so a pointer at (0,0) sits in
  // the tail zone and arms the band — enough to pin what TreeTable WIRES into the band (its own arming math is insert-band's).
  const armAtOrigin = () => fireEvent.mouseMove(window, { clientX: 0, clientY: 0 });

  it("stays armed under a sibling sort, a query and a content filter", async () => {
    stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    armAtOrigin();
    expect(await screen.findByTestId("insert-band")).toBeInTheDocument();

    // A sibling sort keeps it armed: the create still records tree order, so
    // clearing the sort shows the row at the seam it was dropped on.
    await userEvent.click(screen.getByTestId("sort-title"));
    armAtOrigin();
    expect(await screen.findByTestId("insert-band")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("sort-clear-title"));
    armAtOrigin();
    expect(await screen.findByTestId("insert-band")).toBeInTheDocument();

    // A query that matches nothing arms the zero-row target.
    await userEvent.type(screen.getByTestId("tree-search"), "zz-nothing");
    armAtOrigin();
    expect(await screen.findByTestId("insert-band")).toBeInTheDocument();

    // A content filter keeps it armed — the band's seams stay, and the pin
    // keeps every create on screen.
    await userEvent.clear(screen.getByTestId("tree-search"));
    await userEvent.click(screen.getByLabelText("Filter Inbox"));
    await waitFor(() => expect(screen.getByTestId("filter-inbox-only")).toBeInTheDocument());
    await userEvent.click(screen.getByTestId("filter-inbox-only"));
    armAtOrigin();
    expect(await screen.findByTestId("insert-band")).toBeInTheDocument();

    // Show-completed off (a standing display pref) and collapse do NOT hide
    // them: display order is still tree order among the visible rows.
    await userEvent.click(screen.getByTestId("filter-show-completed"));
    armAtOrigin();
    expect(await screen.findByTestId("insert-band")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("header-collapse-all"));
    armAtOrigin();
    expect(await screen.findByTestId("insert-band")).toBeInTheDocument();
  });

  it("a create the search would hide is pinned until the query changes", async () => {
    stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.type(screen.getByTestId("tree-search"), "zz-nothing");
    armAtOrigin();
    fireEvent.click(await screen.findByTestId("insert-band"));
    await userEvent.type(screen.getByTestId("add-child-title-input"), "Grout colour");
    await userEvent.click(screen.getByTestId("add-child-confirm"));

    const rowFor = (title: string) => screen.getByText(title).closest('[data-testid="task-row"]') as HTMLElement;
    await screen.findByText("Grout colour");
    expect(showErrorToastMock).not.toHaveBeenCalled();
    expect(rowFor("Grout colour")).toHaveAttribute("data-pinned", "true");

    // A sort change does not drop it — sort never hides.
    await userEvent.click(screen.getByTestId("sort-title"));
    expect(rowFor("Grout colour")).toHaveAttribute("data-pinned", "true");

    // The query changes — the row obeys it again.
    await userEvent.type(screen.getByTestId("tree-search"), "x");
    await waitFor(() => expect(screen.queryByText("Grout colour")).not.toBeInTheDocument());
  });

  it("a filter change drops the pin too", async () => {
    stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    // A content filter the new row cannot pass: Done leaves only "Old chore" on screen.
    await userEvent.click(screen.getByLabelText("Filter Status"));
    await userEvent.click(await screen.findByRole("option", { name: "Done" }));
    expect(titles()).toEqual(["Old chore"]);

    armAtOrigin();
    fireEvent.click(await screen.findByTestId("insert-band"));
    await userEvent.type(screen.getByTestId("add-child-title-input"), "Pinned under filter");
    await userEvent.click(screen.getByTestId("add-child-confirm"));

    const created = await screen.findByText("Pinned under filter");
    expect(created.closest('[data-testid="task-row"]')).toHaveAttribute("data-pinned", "true");

    // Any filter change lets the row obey the predicate it was pinned against.
    await userEvent.click(screen.getByTestId("filter-show-completed"));
    await waitFor(() => expect(screen.queryByText("Pinned under filter")).not.toBeInTheDocument());
  });

  it("the row menu's Add child… lands with the same cue under a filter", async () => {
    stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    await userEvent.type(screen.getByTestId("tree-search"), "tile");
    await userEvent.click(screen.getByTestId("row-menu-c"));
    await userEvent.click(await screen.findByTestId("menu-add-child-c"));
    await userEvent.type(screen.getByTestId("add-child-title-input"), "Grout colour");
    await userEvent.click(screen.getByTestId("add-child-confirm"));

    const created = await screen.findByText("Grout colour");
    const tr = created.closest('[data-testid="task-row"]') as HTMLElement;
    expect(tr).toHaveAttribute("data-pinned", "true");
    await waitFor(() =>
      expect(document.querySelector('tbody tr[data-testid="task-row"][class*="insertFlash"]')).not.toBeNull(),
    );
  });

  it("an unfiltered create flashes without the pinned tint", async () => {
    stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    armAtOrigin();
    fireEvent.click(await screen.findByTestId("insert-band"));
    await userEvent.type(screen.getByTestId("add-child-title-input"), "Plain new row");
    await userEvent.click(screen.getByTestId("add-child-confirm"));

    const created = await screen.findByText("Plain new row");
    const tr = created.closest('[data-testid="task-row"]') as HTMLElement;
    // Nothing defeated the row — the pin exists only for a predicate that would hide it.
    expect(tr).not.toHaveAttribute("data-pinned");
    await waitFor(() =>
      expect(document.querySelector('tbody tr[data-testid="task-row"][class*="insertFlash"]')).not.toBeNull(),
    );
  });

  it("the band's save flashes the new row — the landing cue's other half", async () => {
    stubWorld();
    renderWithRouter(routes, ["/tree"]);
    await screen.findByText("Kitchen reno");

    armAtOrigin();
    fireEvent.click(await screen.findByTestId("insert-band"));

    const title = "Cue flash row";
    await userEvent.type(screen.getByTestId("add-child-title-input"), title);
    await userEvent.click(screen.getByTestId("add-child-confirm"));

    const created = await screen.findByText(title);
    const tr = created.closest('[data-testid="task-row"]') as HTMLElement;
    // The save went through the real write path — a refusal would have tosted instead of
    // landing the row; the class name is CSS-module hashed, so match the local name rather than a literal, and query the live DOM in case the row re-renders under the timer's window.
    expect(showErrorToastMock).not.toHaveBeenCalled();
    expect(tr).toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector('tbody tr[data-testid="task-row"][class*="insertFlash"]')).not.toBeNull(),
    );
  });
});
