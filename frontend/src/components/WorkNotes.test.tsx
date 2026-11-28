import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import userEvent from "@testing-library/user-event";
import { WorkNotes } from "@/components/WorkNotes";
import { stubBindings } from "@/test/bindingsStub";
import type { WorkNote } from "@/lib/types";

// WorkNotes contract: read per
// task, newest-first render, add (trimmed non-empty), in-place edit showing
// the edited stamp, outright delete. Only the bindings module is stubbed —
// the real component drives the real api client.

let notes: WorkNote[];

const note = (id: string, body: string, created: string, updated = created): WorkNote => ({
  id,
  task_id: "t1",
  body,
  created_at: created,
  updated_at: updated,
});

function stubNotesAPI() {
  stubBindings({
    ListNotes: () => [...notes],
    CreateNote: (_taskId: string, body: string) => {
      const created = note(`n${notes.length + 1}`, body.trim(), "2026-10-13T10:00:00.000Z");
      notes = [created, ...notes];
      return { note: created };
    },
    UpdateNote: (_taskId: string, noteId: string, body: string) => {
      const target = notes.find((n) => n.id === noteId)!;
      const updated = { ...target, body: body.trim(), updated_at: "2026-10-13T11:00:00.000Z" };
      notes = notes.map((n) => (n.id === target.id ? updated : n));
      return { note: updated };
    },
    DeleteNote: (_taskId: string, noteId: string) => {
      notes = notes.filter((n) => n.id !== noteId);
      return { deleted: true };
    },
  });
}

const renderNotes = () =>
  render(
    <MantineProvider env="test">
      <WorkNotes taskID="t1" />
    </MantineProvider>,
  );

beforeEach(() => {
  notes = [];
});

describe("WorkNotes", () => {
  it("lists entries newest-first and marks edits", async () => {
    notes = [
      note("n2", "second", "2026-10-13T09:00:00.000Z"),
      note("n1", "first", "2026-10-13T08:00:00.000Z", "2026-10-13T08:30:00.000Z"),
    ];
    stubNotesAPI();
    renderNotes();

    await screen.findByTestId("work-note-n2");
    const bodies = screen.getAllByText(/^(first|second)$/).map((el) => el.textContent);
    expect(bodies).toEqual(["second", "first"]);
    // The edited entry shows its edit stamp; the fresh one does not.
    expect(screen.getByTestId("work-note-n1").textContent).toContain("edited");
    expect(screen.getByTestId("work-note-n2").textContent).not.toContain("edited");
  });

  it("an empty journal says so", async () => {
    stubNotesAPI();
    renderNotes();
    await screen.findByTestId("work-notes-empty");
  });

  it("a failed load says so in place — state, not a toast", async () => {
    const show = vi.spyOn(notifications, "show");
    stubBindings({ ListNotes: { reject: "bindings unavailable" } });
    renderNotes();

    await screen.findByTestId("work-notes-error");
    expect(screen.getByTestId("work-notes-error")).toHaveTextContent("Could not load work notes.");
    expect(show).not.toHaveBeenCalled();
  });

  it("a refused save toasts instead of drawing an inline line", async () => {
    const show = vi.spyOn(notifications, "show");
    stubBindings({
      ListNotes: [],
      CreateNote: { refusal: { code: "validation", message: "note body too long", field: "body" } },
    });
    const user = userEvent.setup();
    renderNotes();
    await screen.findByTestId("work-notes-empty");

    await user.type(screen.getByTestId("work-note-draft"), "x".repeat(12));
    await user.click(screen.getByTestId("work-note-add"));

    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(expect.objectContaining({ message: "note body too long", color: "red" })),
    );
    expect(screen.queryByTestId("work-notes-error")).not.toBeInTheDocument();
    // The draft survives the refusal — nothing landed to clear it.
    expect(screen.getByTestId("work-note-draft")).toHaveValue("x".repeat(12));
  });

  it("add posts a trimmed body and clears the draft", async () => {
    stubNotesAPI();
    const user = userEvent.setup();
    renderNotes();
    await screen.findByTestId("work-notes-empty");

    await user.type(screen.getByTestId("work-note-draft"), "  remember the tiles  ");
    await user.click(screen.getByTestId("work-note-add"));

    await waitFor(() => expect(screen.getByTestId("work-note-n1").textContent).toContain("remember the tiles"));
    expect(screen.getByTestId("work-note-draft")).toHaveValue("");
    // The landed save ticks on the button (still disabled — blank draft).
    expect(screen.getByTestId("success-tick")).toBeInTheDocument();
    expect(screen.getByTestId("work-note-add")).toBeDisabled();
  });

  it("edit rewrites in place; delete removes the row", async () => {
    notes = [note("n1", "original", "2026-10-13T08:00:00.000Z")];
    stubNotesAPI();
    const user = userEvent.setup();
    renderNotes();
    await screen.findByTestId("work-note-n1");

    await user.click(screen.getByTestId("work-note-edit-n1"));
    const editor = screen.getByTestId("work-note-edit-n1");
    await user.clear(editor);
    await user.type(editor, "rewritten");
    await user.click(screen.getByTestId("work-note-save-n1"));

    await waitFor(() => expect(screen.getByTestId("work-note-n1").textContent).toContain("rewritten"));

    await user.click(screen.getByTestId("work-note-delete-n1"));
    // The house gate for an irreversible write: state the consequence, then
    // confirm — the gate only closes when the write landed.
    await user.click(await screen.findByTestId("work-note-delete-confirm"));
    await screen.findByTestId("work-notes-empty");
  });
});
