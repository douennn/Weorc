import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { TASK, datasetStubs } from "@/test/dataset";
import { routes } from "@/routes";
import { ApiError } from "@/lib/api";
import type { MutationResponse, TaskRecord } from "@/lib/types";

// QuickAddComposer through the REAL route table:
// the composer calls the real api client, and only the bindings module is
// stubbed — the
// stateful backend below hands out fresh ids so nested lines can thread
// parents.

const { showErrorToastMock } = vi.hoisted(() => ({ showErrorToastMock: vi.fn() }));
// The real extractor rides along (the partial-paste report composes with
// it); only the toast itself is mocked.
vi.mock("@/lib/notify", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/notify")>()),
  showErrorToast: showErrorToastMock,
}));


function taskStub(id: string, title: string): TaskRecord {
  return { ...TASK, id, title };
}

// Stateful backend over the bindings stub: CreateTask accumulates live
// records with fresh ids (archive drops them), reads serve the
// accumulated tree. `failOn` (1-based) refuses that create with the
// uniform refusal.
function stubBackend(
  opts: {
    failOn?: number;
    goals?: { id: string; name: string; color: string }[];
    sizes?: { id: string; name: string; points: number }[];
  } = {},
) {
  const posts: Array<Record<string, unknown>> = [];
  const records = new Map<string, TaskRecord>();

  stubBindings({
    ListTasks: () => [...records.values()],
    NextUp: () => [...records.values()],
    ListLogEntriesInRange: () => [],
    ListGoals: () => opts.goals ?? [],
    ListStatuses: () => datasetStubs.ListStatuses,
    ListSizes: () => opts.sizes ?? datasetStubs.ListSizes,
    CreateTask: (req: Record<string, unknown>) => {
      posts.push(req);
      if (opts.failOn === posts.length) {
        return { refusal: { code: "validation", message: "boom" } };
      }
      const task = taskStub(`t-${posts.length}`, String(req.title ?? ""));
      records.set(task.id, task);
      const resp: MutationResponse = { task, ancestors: [], swept: [] };
      return { task: resp };
    },
  });
  return { posts };
}

async function openComposer() {
  // The capture bar is always mounted (inline header) — no open gesture.
  return await screen.findByTestId("quick-add-textarea");
}

describe("QuickAddComposer", () => {
  it("parsed chips are a pure preview — no click-to-demote", async () => {
    const user = userEvent.setup();
    stubBackend();
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.type(textarea, "Walk the dog tomorrow p2");

    await waitFor(() => {
      expect(screen.getByTestId("token-date")).toBeInTheDocument();
      expect(screen.getByTestId("token-priority")).toBeInTheDocument();
    });

    // Clicking a chip changes nothing: if a recognition is wrong, the user
    // rewrites the input.
    await user.click(screen.getByTestId("token-date"));
    expect(textarea).toHaveValue("Walk the dog tomorrow p2");
    expect(screen.getByTestId("token-date")).toBeInTheDocument();
  });

  it("Esc blurs the capture bar (inline shape, no modal to close)", async () => {
    const user = userEvent.setup();
    stubBackend();
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.click(textarea);
    expect(textarea).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(textarea).not.toHaveFocus();
  });

  it("the Add button sits inline with the input, always visible, disabled when empty", async () => {
    const user = userEvent.setup();
    stubBackend();
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    const add = screen.getByTestId("quick-add-submit");
    // Always mounted (no saveable lines yet) — disabled, not hidden.
    expect(add).toBeVisible();
    expect(add).toBeDisabled();

    await user.type(textarea, "Something to add");
    expect(add).toBeEnabled();
  });

  it("Enter creates one task through the api client and keeps the composer open", async () => {
    const user = userEvent.setup();
    const backend = stubBackend();
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.type(textarea, "Groceries tomorrow");
    await user.type(textarea, "{Enter}");

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    expect(backend.posts[0]).toMatchObject({ title: "Groceries", due_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    // The clear follows the action's response, not the request — wait for
    // it rather than racing the round trip.
    await waitFor(() => {
      expect(screen.getByTestId("quick-add-textarea")).toHaveValue("");
    });
    // Still open (brain-dump loop)…
    expect(screen.getByTestId("quick-add-textarea")).toBeInTheDocument();
    // …and the landed save ticks on the Add button.
    expect(screen.getByTestId("success-tick")).toBeInTheDocument();
  });

  it("multi-line paste shows the will-create summary then threads parent ids", async () => {
    const user = userEvent.setup();
    const backend = stubBackend();
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.click(textarea);
    await user.paste("Kitchen reno p2\n\tPick tiles\n\tOrder hardware");

    await waitFor(() => {
      expect(screen.getByTestId("will-create-summary")).toHaveTextContent("Add 3 tasks?");
    });
    await user.click(screen.getByTestId("confirm-bulk-add"));

    await waitFor(() => {
      expect(backend.posts).toHaveLength(3);
    });
    // Parent line: indent 0 with no parent — a bare root, untriaged by
    // construction (the derived Inbox stamps nothing).
    expect(backend.posts[0]).toMatchObject({ title: "Kitchen reno" });
    // Indented lines nest: the action's envelope (task.id) threaded back.
    expect(backend.posts[1]).toMatchObject({ parent_id: "t-1" });
    expect(backend.posts[2]).toMatchObject({ parent_id: "t-1" });
  });

  it("a blank line in a paste never shifts a child onto the wrong parent", async () => {
    const user = userEvent.setup();
    const backend = stubBackend();
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.click(textarea);
    await user.paste("Root task\n\n\tNested task");
    await user.click(screen.getByTestId("confirm-bulk-add"));

    await waitFor(() => {
      expect(backend.posts).toHaveLength(2);
    });
    expect(backend.posts[0]).toMatchObject({ title: "Root task" });
    expect(backend.posts[1]).toMatchObject({ title: "Nested task", parent_id: "t-1" });
  });

  it("recognized #goal tags send goal NAMES — the create contract's language", async () => {
    const user = userEvent.setup();
    const backend = stubBackend({ goals: [{ id: "g1", name: "Reno", color: "" }] });
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.type(textarea, "Paint #Reno p2");
    await user.type(textarea, "{Enter}");

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    // The seam the contract pinned: names, never ids — the server resolves.
    expect(backend.posts[0]).toMatchObject({ title: "Paint", goals: ["Reno"], priority: 2 });
  });

  it("size rides the wire by catalog id, the retired >date claim sets nothing; ! stays title", async () => {
    const user = userEvent.setup();
    const backend = stubBackend({ sizes: [{ id: "sz-l", name: "L", points: 8 }] });
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.type(textarea, "Deck ~l >2026-11-01 !2026-11-03 //tiles budget");
    await user.type(textarea, "{Enter}");

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    // Size NAME resolved to the catalog id at the wire (same seam as goals
    // names). The `>date` sigil claims its date and drops it — no start
    // field, no due from it. The `!` sigil sets nothing either:
    // "!2026-11-03" is a bare date (the due date)
    // with the stray "!" left in the title.
    expect(backend.posts[0]).toMatchObject({
      title: "Deck !",
      size_id: "sz-l",
      due_date: "2026-11-03",
      description: "tiles budget",
    });
    expect(backend.posts[0]).not.toHaveProperty("start_date");
  });

  it("@status rides the wire by catalog id — the name-language seam", async () => {
    const user = userEvent.setup();
    const backend = stubBackend();
    renderWithRouter(routes, ["/home"]);
    const status = datasetStubs.ListStatuses.statuses[0]!;

    const textarea = await openComposer();
    await user.type(textarea, `Review @${status.name} p2`);

    // The chip previews the extraction before anything is written.
    await waitFor(() => expect(screen.getByTestId("token-status")).toBeInTheDocument());
    await user.type(textarea, "{Enter}");

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    // The status NAME resolved to the catalog id at the wire — same seam
    // as sizes (parse stays catalog-id-free).
    expect(backend.posts[0]).toMatchObject({ title: "Review", status_id: status.id, priority: 2 });
  });

  it("a saved paste lands in the dataset — the loader refetched and the raw page shows it", async () => {
    const user = userEvent.setup();
    stubBackend();
    renderWithRouter(routes, ["/tree"]);

    const textarea = await openComposer();
    await user.click(textarea);
    await user.paste("Visible line");
    await user.click(screen.getByTestId("quick-add-submit"));

    // The successful write landed in the store — the raw page now carries
    // the created task.
    expect(await screen.findByText(/Visible line/)).toBeInTheDocument();
  });

  it("Keep editing dismisses the preview without creating anything", async () => {
    const user = userEvent.setup();
    const backend = stubBackend();
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.click(textarea);
    await user.paste("First line\n\tSecond line");

    // Enter raises the will-create summary with its line preview.
    await waitFor(() => {
      expect(screen.getByTestId("will-create-summary")).toHaveTextContent("Add 2 tasks?");
    });
    await user.type(textarea, "{Enter}");
    await waitFor(() => {
      expect(screen.getByTestId("bulk-preview")).toBeInTheDocument();
    });

    await user.click(screen.getByTestId("keep-editing"));

    // No preview list: the input still holds the paste, nothing sent.
    await waitFor(() => {
      expect(screen.queryByTestId("bulk-preview")).not.toBeInTheDocument();
    });
    expect(textarea).toHaveValue("First line\n\tSecond line");
    expect(backend.posts).toHaveLength(0);

    // The next Enter re-raises the preview — dismissing is not losing it.
    await user.type(textarea, "{Enter}");
    expect(await screen.findByTestId("bulk-preview")).toBeInTheDocument();
  });

  it("a mid-paste failure reports the count and the landed line stands", async () => {
    const user = userEvent.setup();
    const backend = stubBackend({ failOn: 2 });
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.click(textarea);
    await user.paste("Landed line\n\tFailing line");
    await user.click(screen.getByTestId("confirm-bulk-add"));

    await waitFor(() => {
      expect(showErrorToastMock).toHaveBeenCalled();
    });
    // Best-effort: the landed creation stands; the report names the count
    // and the refusal that stopped the paste.
    expect(backend.posts).toHaveLength(2);
    expect(showErrorToastMock.mock.calls[0]![0]).toEqual(new Error("Added 1 of 2 tasks — boom"));
    // A partial paste reports by toast — it must not tick.
    expect(screen.queryByTestId("success-tick")).not.toBeInTheDocument();
  });

  it("a failure on the FIRST line surfaces the server's message, nothing lands", async () => {
    const user = userEvent.setup();
    const backend = stubBackend({ failOn: 1 });
    renderWithRouter(routes, ["/home"]);

    const textarea = await openComposer();
    await user.type(textarea, "Doomed line");
    await user.type(textarea, "{Enter}");

    await waitFor(() => {
      expect(showErrorToastMock).toHaveBeenCalled();
    });
    expect(backend.posts).toHaveLength(1);
    // The refusal arrives as the ApiError the api client throws — code and
    // message intact, no envelope in between.
    expect(showErrorToastMock.mock.calls[0]![0]).toEqual(new ApiError("validation", "boom"));
  });
});
