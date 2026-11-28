import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs } from "@/test/dataset";
import { routes } from "@/routes";
import type { MutationResponse, TaskRecord } from "@/lib/types";

// Undo end-to-end over the REAL route table —
// the capture composer calls the real api client, the write applies
// the MutationResponse to the store (the history entry), and the AppShell's
// Ctrl+Z / Ctrl+Shift+Z hotkeys drive the replay through the real api
// client. Only the bindings module is stubbed; the stateful backend
// converges the reconcile like production.

const { showErrorToastMock } = vi.hoisted(() => ({ showErrorToastMock: vi.fn() }));
vi.mock("@/lib/notify", () => ({ showErrorToast: showErrorToastMock }));


function taskStub(id: string, title: string): TaskRecord {
  return { ...TASK_SEED, id, title };
}
const TASK_SEED: TaskRecord = {
  id: "seed",
  title: "Seed",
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
};

// Stateful backend: creates get fresh ids, writes mutate the map (archive
// keeps fields but leaves the live list — the server's fact), reads serve
// it.
function stubBackend() {
  const records = new Map<string, TaskRecord>([["s1", taskStub("s1", "Seed task")]]);
  const wire: Array<{ method: string; id?: string; body: Record<string, unknown> }> = [];
  const mutation = (task: TaskRecord): MutationResponse => ({ task, ancestors: [], swept: [] });
  let seq = 0;

  stubBindings({
    ListTasks: () => [...records.values()].filter((r) => !r.archived),
    NextUp: () => [],
    ListLogEntriesInRange: () => [],
    ListGoals: () => [],
    ListStatuses: () => datasetStubs.ListStatuses,
    ListSizes: () => datasetStubs.ListSizes,
    CreateTask: (req: Record<string, unknown>) => {
      seq += 1;
      const created = taskStub(`n${seq}`, String(req.title ?? ""));
      records.set(created.id, created);
      wire.push({ method: "CreateTask", id: created.id, body: req });
      return { task: mutation(created) };
    },
    PatchTask: (id: string, req: Record<string, unknown>) => {
      const found = records.get(id);
      if (!found) return { refusal: { code: "not_found", message: "no such task" } };
      const updated = { ...found, ...req };
      records.set(updated.id, updated);
      wire.push({ method: "PatchTask", id, body: req });
      return { task: mutation(updated) };
    },
  });
  return { records, wire };
}

const ctrlZ = () => fireEvent.keyDown(window, { key: "z", ctrlKey: true });
const ctrlShiftZ = () => fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });

const rowTitles = () => [...document.querySelectorAll("[data-testid=task-row]")].map((r) => r.getAttribute("data-title"));

describe("undo — capture through the real write path", () => {
  it("a captured line lands in the store; Ctrl+Z archives it back out", async () => {
    const backend = stubBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/tree"]);
    expect(await screen.findByTestId("task-row")).toBeTruthy();
    expect(rowTitles()).toContain("Seed task");

    // Capture through the real composer → the api client → the
    // store's surgical apply (the history entry).
    await user.type(screen.getByTestId("quick-add-textarea"), "Fresh capture");
    await user.type(screen.getByTestId("quick-add-textarea"), "{Enter}");
    await waitFor(() => expect(rowTitles()).toContain("Fresh capture"));

    // Ctrl+Z: the replay archives the created record on the wire and the
    // row leaves the tree.
    ctrlZ();
    await waitFor(() =>
      expect(backend.wire.some((w) => w.id === "n1" && w.body.archived === true)).toBe(true),
    );
    await waitFor(() => expect(rowTitles()).not.toContain("Fresh capture"));

    // Redo restores it — unarchived on the wire, row back.
    ctrlShiftZ();
    await waitFor(() =>
      expect(backend.wire.some((w) => w.id === "n1" && w.body.archived === false)).toBe(true),
    );
    await waitFor(() => expect(rowTitles()).toContain("Fresh capture"));
  });

  it("a multi-line paste undoes ONE LINE AT A TIME — no batch grouping (the ratified mechanism)", async () => {
    stubBackend();
    const user = userEvent.setup();

    renderWithRouter(routes, ["/tree"]);
    expect(await screen.findByTestId("task-row")).toBeTruthy();

    // A two-line paste: the will-create summary gates it (the composer's
    // contract), then both lines land — two entries, two undo steps.
    await user.click(screen.getByTestId("quick-add-textarea"));
    await user.paste("First line\nSecond line");
    await user.click(await screen.findByTestId("confirm-bulk-add"));
    await waitFor(() => expect(rowTitles()).toContain("First line"));
    await waitFor(() => expect(rowTitles()).toContain("Second line"));

    // Seal-on-switch grouping is dropped —
    // each captured line is its own history entry. First Ctrl+Z reverts the
    // LAST line only; the first survives.
    ctrlZ();
    await waitFor(() => expect(rowTitles()).not.toContain("Second line"));
    expect(rowTitles()).toContain("First line");

    // Second Ctrl+Z reverts the first.
    ctrlZ();
    await waitFor(() => expect(rowTitles()).not.toContain("First line"));
  });

  it("undo works from every screen — the hotkey lives in the chrome", async () => {
    stubBackend();
    const user = userEvent.setup();

    // Capture on /home, undo while on /home — session-wide.
    renderWithRouter(routes, ["/home"]);
    expect(await screen.findByTestId("quick-add-textarea")).toBeTruthy();

    await user.type(screen.getByTestId("quick-add-textarea"), "Captured on home");
    await user.type(screen.getByTestId("quick-add-textarea"), "{Enter}");
    await new Promise((r) => setTimeout(r, 100));

    // The store carried it; the hotkey reverts it without any tree in view.
    const { useAppStore } = await import("@/lib/store");
    await waitFor(() => expect((useAppStore.getState().tasks ?? []).map((t) => t.title)).toContain("Captured on home"));
    ctrlZ();
    await waitFor(() => expect((useAppStore.getState().tasks ?? []).map((t) => t.title)).not.toContain("Captured on home"));
  });
});
