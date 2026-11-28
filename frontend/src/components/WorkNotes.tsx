import { useCallback, useEffect, useState } from "react";
import { Button, Group, Loader, Stack, Text, Textarea } from "@mantine/core";
import { ConfirmModal } from "@/components/ConfirmModal";
import { createWorkNote, deleteWorkNote, listWorkNotes, updateWorkNote } from "@/lib/api";
import { browserLocale } from "@/lib/day";
import { showErrorToast } from "@/lib/notify";
import { useSuccessTick } from "@/lib/successTick";
import type { WorkNote } from "@/lib/types";

interface WorkNotesProps {
  taskID: string;
}

// WorkNotes: the task's journal section. Notes
// are their own slice — fetched per task, never in the store or undo. Each
// entry shows its creation time, or its last-edit time when edited; entries
// are editable in place and deletable outright.
export function WorkNotes({ taskID }: WorkNotesProps) {
  const [notes, setNotes] = useState<WorkNote[] | null>(null);
  const [loadedFor, setLoadedFor] = useState(taskID);
  const [draft, setDraft] = useState("");
  const [editingID, setEditingID] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Op-scoped so each button spins only for its own write — one note
  // write at a time is the section's whole concurrency model.
  const [busy, setBusy] = useState<"post" | "edit" | "delete" | null>(null);
  // The delete gate: notes are HARD-deleted, so unlike goals there is no
  // restore to undo into — the house shape for an irreversible write is to
  // state the consequence and ask (goal delete, status archive).
  const [removing, setRemoving] = useState<WorkNote | null>(null);
  const tick = useSuccessTick();

  // The api client decodes responses by cast, not validation, so both fetch
  // paths normalize through here — a malformed body is a section-local load
  // failure, never a route crash.
  const applyList = useCallback((loaded: WorkNote[]) => {
    setNotes(Array.isArray(loaded) ? loaded : []);
    setError(null);
  }, []);
  const applyFailure = useCallback(() => {
    setError("Could not load work notes.");
    setNotes([]);
  }, []);

  const load = useCallback(async () => {
    try {
      const { notes: loaded } = await listWorkNotes(taskID);
      applyList(loaded);
    } catch {
      applyFailure();
    }
  }, [taskID, applyList, applyFailure]);

  // Switching tasks resets the section during render (the lint-clean
  // adjust-state pattern), then the effect refetches for the new task.
  if (loadedFor !== taskID) {
    setLoadedFor(taskID);
    setNotes(null);
    setDraft("");
    setEditingID(null);
    setError(null);
  }

  // The mount/task-switch fetch, applied behind the live flag so a response
  // landing after a switch cannot overwrite the new task's notes. The .then
  // chain (rather than a call into `load`) is react-hooks v7's requirement:
  // setState may not be reachable from the effect body itself.
  useEffect(() => {
    let live = true;
    listWorkNotes(taskID)
      .then(({ notes: loaded }) => {
        if (live) applyList(loaded);
      })
      .catch(() => {
        if (live) applyFailure();
      });
    return () => {
      live = false;
    };
  }, [taskID, applyList, applyFailure]);

  // The server enforces the cap; the button mirrors it so a refusal is rare.
  const trimmed = draft.trim();
  const canPost = trimmed.length > 0 && trimmed.length <= 10000 && !busy;

  const post = async (): Promise<boolean> => {
    if (!canPost) return false;
    setBusy("post");
    try {
      await createWorkNote(taskID, draft);
      setDraft("");
      await load();
      return true;
    } catch (err) {
      showErrorToast(err);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const startEdit = (note: WorkNote) => {
    setEditingID(note.id);
    setEditingBody(note.body);
  };

  const saveEdit = async (noteID: string) => {
    const trimmedEdit = editingBody.trim();
    if (!trimmedEdit) return;
    setBusy("edit");
    try {
      await updateWorkNote(taskID, noteID, editingBody);
      setEditingID(null);
      await load();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (noteID: string): Promise<boolean> => {
    setBusy("delete");
    try {
      await deleteWorkNote(taskID, noteID);
      await load();
      return true;
    } catch (err) {
      showErrorToast(err);
      return false;
    } finally {
      setBusy(null);
    }
  };

  // The gate closes only when the write landed — a refusal keeps it open to
  // retry; the failure toasts.
  const confirmRemove = async () => {
    if (!removing) return;
    if (await remove(removing.id)) setRemoving(null);
  };

  const stamp = (note: WorkNote): string => {
    const created = new Date(note.created_at);
    const base = created.toLocaleString(browserLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    if (note.updated_at === note.created_at) return base;
    const edited = new Date(note.updated_at).toLocaleString(browserLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    return `${base} · edited ${edited}`;
  };

  return (
    <Stack gap="xs" data-testid="work-notes">
      <Text size="sm" fw={500}>
        Work Notes
      </Text>
      {error && (
        <Text size="xs" c="red" data-testid="work-notes-error">
          {error}
        </Text>
      )}
      {notes === null ? (
        <Loader size="xs" />
      ) : (
        <Stack gap={6}>
          {notes.length === 0 && (
            <Text size="xs" c="dimmed" data-testid="work-notes-empty">
              No notes yet.
            </Text>
          )}
          {notes.map((note) =>
            editingID === note.id ? (
              <div key={note.id}>
                <Textarea
                  size="sm"
                  autosize
                  minRows={3}
                  value={editingBody}
                  onChange={(e) => setEditingBody(e.currentTarget.value)}
                  data-testid={`work-note-edit-${note.id}`}
                />
                <Group gap={4} mt={4}>
                  <Button
                    size="xs"
                    loading={busy === "edit"}
                    onClick={() => void saveEdit(note.id)}
                    data-testid={`work-note-save-${note.id}`}
                  >
                    Save
                  </Button>
                  <Button size="xs" variant="subtle" onClick={() => setEditingID(null)}>
                    Cancel
                  </Button>
                </Group>
              </div>
            ) : (
              <div key={note.id} data-testid={`work-note-${note.id}`}>
                <Text size="xs" style={{ whiteSpace: "pre-wrap" }}>
                  {note.body}
                </Text>
                <Group gap={4}>
                  <Text size="xs" c="dimmed">
                    {stamp(note)}
                  </Text>
                  <Button size="compact-xs" variant="subtle" onClick={() => startEdit(note)} data-testid={`work-note-edit-${note.id}`}>
                    Edit
                  </Button>
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="red"
                    onClick={() => setRemoving(note)}
                    data-testid={`work-note-delete-${note.id}`}
                  >
                    Delete
                  </Button>
                </Group>
              </div>
            ),
          )}
        </Stack>
      )}
      <Textarea
        size="sm"
        autosize
        minRows={5}
        placeholder="Add a note…"
        value={draft}
        onChange={(e) => setDraft(e.currentTarget.value)}
        data-testid="work-note-draft"
      />
      <Group justify="flex-end">
        <Button
          size="xs"
          loading={busy === "post"}
          onClick={() => void tick.run(post)}
          disabled={!canPost || tick.ticking}
          color={tick.ticking ? "green" : undefined}
          data-testid="work-note-add"
        >
          {tick.check ?? "Add note"}
        </Button>
      </Group>

      {removing && (
        <ConfirmModal
          opened
          onClose={() => setRemoving(null)}
          title="Delete note"
          message={<Text size="sm">Delete this note? It is removed outright and cannot be restored.</Text>}
          confirmLabel="Delete"
          confirmColor="red"
          confirming={busy === "delete"}
          cancelTestId="work-note-delete-cancel"
          confirmTestId="work-note-delete-confirm"
          onConfirm={() => void confirmRemove()}
        />
      )}
    </Stack>
  );
}
