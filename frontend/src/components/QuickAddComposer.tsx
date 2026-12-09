import { useMemo, useRef, useState } from "react";
import { Badge, Box, Button, Group, Paper, Stack, Text, Textarea } from "@mantine/core";
import { createTask } from "@/lib/api";
import { write } from "@/lib/taskActions";
import { parseMultiLine } from "@/lib/parse";
import { errorMessage, showErrorToast } from "@/lib/notify";
import { useSuccessTick } from "@/lib/successTick";
import { useGoals, useSizes, useStatuses } from "@/lib/store";
import type { CreateTaskRequest } from "@/lib/types";

// The capture composer: goals/sizes come from the task-state store, and
// the save path is sequential `createTask` calls — each response lands in
// the store, so the composer carries no undo seam of its own.
//
// Inline-only, sticky at the top of every screen — the "capture
// beats ceremony" lock. Esc blurs; there is no
// modal to close.
//
// Conservative recognition — NL dates, existing-goal #tags, p1-p4, //description,
// ~size, @status;
// Tab-indented lines nest; Enter saves and continues. The parsed line carries
// the create contract; this composer owns only I/O — threading the created
// ids as responses arrive. A bare root line is an untriaged capture by
// construction (the derived Inbox).

export function QuickAddComposer() {
  const goals = useGoals();
  const sizes = useSizes();
  const statuses = useStatuses();
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [showSummary, setShowSummary] = useState(false);
  const tick = useSuccessTick();

  const parsedLines = useMemo(
    () => parseMultiLine(input, goals, sizes, statuses),
    [input, goals, sizes, statuses],
  );
  // One filter, one truth: the saveable lines feed the count, the summary
  // gate, and the save loop.
  const saveable = useMemo(
    () => parsedLines.map((line, index) => ({ line, index })).filter(({ line }) => line.title.trim()),
    [parsedLines],
  );
  const multiline = saveable.length > 1;

  // force=true skips the will-create reveal (the confirm button path).
  // Returns whether the save fully landed — the tick's outcome signal
  // (a partial paste reports by toast and must not tick).
  async function save(force = false): Promise<boolean> {
    // One save at a time: Enter re-fires while the button's spinner is up.
    if (saving || saveable.length === 0) return false;
    if (!force && multiline && !showSummary) {
      setShowSummary(true);
      return false;
    }
    setShowSummary(false);
    setSaving(true);

    // Parent lookups key by the FULL parsed-lines index (parentLineIndex is
    // one); saveable lines record their created id under their own index.
    const created = new Map<number, string>();
    let added = 0;
    try {
      for (const { line, index } of saveable) {
        // Parse resolved the structure (parent line index); the created id
        // threads back for the next line.
        const parentID = line.parentLineIndex !== null ? created.get(line.parentLineIndex) : undefined;
        const req: CreateTaskRequest = { title: line.title };
        if (parentID) req.parent_id = parentID;
        if (line.priority !== null) req.priority = line.priority;
        if (line.description) req.description = line.description;
        if (line.dueDate) req.due_date = line.dueDate;
        // The size NAME from parse resolves to the catalog id here — same
        // name-language seam as goals (parse stays catalog-id-free).
        const size = line.sizeName
          ? sizes.find((s) => s.name.toLowerCase() === line.sizeName!.toLowerCase())
          : undefined;
        if (size) req.size_id = size.id;
        if (line.goalNames.length > 0) req.goals = line.goalNames;
        // The status NAME from parse resolves to the catalog id here —
        // same seam as sizes (parse stays catalog-id-free).
        const status = line.statusName
          ? statuses.find((s) => s.name.toLowerCase() === line.statusName!.toLowerCase())
          : undefined;
        if (status) req.status_id = status.id;

        // A refusal throws out of api.ts — surface it and stop the paste here.
        // `write` is the shared landing: the response applies to the store,
        // so the created row is on screen before the next line parses.
        const response = await write(() => createTask(req));
        created.set(index, response.task.id);
        added++;
      }
      setInput("");
      return true;
    } catch (err) {
      if (added > 0) {
        // Best-effort paste: partial creations stand; the report says how
        // many landed and why the paste stopped. (Undo of the paste is a
        // later retrofit.)
        setInput("");
        showErrorToast(new Error(`Added ${added} of ${saveable.length} tasks — ${errorMessage(err)}`));
      } else {
        showErrorToast(err);
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void tick.run(() => save());
    }
    // Esc blurs (inline shape) — nothing else listens for it.
    if (e.key === "Escape") {
      textareaRef.current?.blur();
    }
  }

  // Chips are a pure preview: what WILL be created — title stripped,
  // priority/due/goal applied. No click-to-demote — if a recognition is
  // wrong, rewrite the input.

  async function confirmSummary() {
    await tick.run(() => save(true));
  }

  const tokenColors: Record<string, string> = {
    goal: "grape",
    priority: "red",
    date: "blue",
    description: "gray",
    size: "cyan",
    status: "teal",
  };

  return (
    <Stack gap="md" data-testid="quick-add-composer">
      <Group gap="xs" align="center" wrap="nowrap">
        <Textarea
          ref={textareaRef}
          placeholder={"Reno #home p2 ~m tomorrow //tiles budget\n\tSub-task"}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          minRows={1}
          autosize
          maxRows={10}
          style={{ flex: 1 }}
          data-testid="quick-add-textarea"
          onClick={(e) => e.currentTarget.focus()}
        />
        {/* Inline with the input, right side, always visible —
            disabled while there is nothing to add. Same path as Enter:
            a multi-line paste still goes through the will-create summary. */}
        <Button
          size="xs"
          disabled={saveable.length === 0 || tick.ticking}
          onClick={() => void tick.run(() => save())}
          loading={saving}
          color={tick.ticking ? "green" : undefined}
          data-testid="quick-add-submit"
        >
          {tick.check ?? "Add"}
        </Button>
      </Group>

      {/* Live chips per line — the preview shows ONLY what will be
          extracted; the input above is the text of record (no title
          echo, no click-to-demote). */}
      {parsedLines.some((l) => l.tokens.length > 0) && !showSummary && (
        <Box data-testid="token-chips">
          <Text size="xs" c="dimmed" mb={4}>
            Parsed tokens:
          </Text>
          <Stack gap={4}>
            {parsedLines.map((line, li) =>
              line.tokens.length > 0 ? (
                <Paper key={li} p={4} withBorder radius="sm">
                  <Group gap={4}>
                    {line.tokens.map((token) => (
                      <Badge
                        key={`${li}-${token.start}`}
                        size="sm"
                        variant="light"
                        color={tokenColors[token.type] ?? "gray"}
                        data-testid={`token-${token.type}`}
                      >
                        {token.value}
                      </Badge>
                    ))}
                  </Group>
                </Paper>
              ) : null,
            )}
          </Stack>
        </Box>
      )}

      {/* Multi-line paste: "Add N tasks?" will-create summary. */}
      {multiline && (
        <Paper withBorder p="sm" data-testid="will-create-summary">
          <Group justify="space-between">
            <Text size="sm" fw={500}>
              Add {saveable.length} tasks?
            </Text>
            <Group gap="xs">
              <Button
                size="xs"
                onClick={confirmSummary}
                loading={saving}
                data-testid="confirm-bulk-add"
              >
                Create {saveable.length} tasks
              </Button>
              <Button size="xs" variant="subtle" onClick={() => setShowSummary(false)} data-testid="keep-editing">
                Keep editing
              </Button>
            </Group>
          </Group>
          {showSummary && (
            <Stack gap={2} mt={8} data-testid="bulk-preview">
              {saveable.map(({ line }, i) => (
                <Box key={i} style={{ paddingLeft: line.indentLevel * 20 }}>
                  <Text size="xs">• {line.title}</Text>
                </Box>
              ))}
            </Stack>
          )}
        </Paper>
      )}
    </Stack>
  );
}
