import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { EditTaskModalHost } from "@/components/EditTaskModalHost";
import { GOAL, SIZE, STATUS, TASK } from "@/test/dataset";
import type { EditTaskValues, TaskRecord } from "@/lib/types";

// The host's one derived input: the parent suggestion bands read the PARENT record and records
// live at this layer (the modal never sees the tree); these pins cover the resolution and its two nulls (no parent_id, parent not in the live set).

function renderHost(
  child: TaskRecord,
  records: TaskRecord[],
  opts: {
    save?: (task: TaskRecord, values: EditTaskValues) => Promise<boolean>;
    archive?: (task: TaskRecord) => Promise<boolean>;
  } = {},
) {
  const save = opts.save ?? vi.fn().mockResolvedValue(true);
  const archive = opts.archive ?? vi.fn().mockResolvedValue(true);
  const onClose = vi.fn();
  render(
    <MantineProvider env="test">
      <EditTaskModalHost
        target={child}
        records={records}
        statuses={[STATUS]}
        goals={[GOAL]}
        sizes={[SIZE]}
        onClose={onClose}
        onNavigate={vi.fn()}
        save={save}
        archive={archive}
      />
    </MantineProvider>,
  );
  return { onClose, save, archive };
}

describe("EditTaskModalHost", () => {
  it("resolves the parent from the live records — the band renders", () => {
    const parent: TaskRecord = { ...TASK, id: "p-root", title: "Parent", priority: 1 };
    const child: TaskRecord = { ...TASK, id: "c1", title: "Child", parent_id: "p-root" };

    renderHost(child, [parent, child]);

    expect(screen.getByTestId("edit-priority-suggestion")).toHaveTextContent("p1");
  });

  it("a root task has no parent to offer", () => {
    renderHost(TASK, [TASK]);

    expect(screen.queryByTestId("edit-priority-suggestion")).not.toBeInTheDocument();
    expect(screen.queryByTestId("edit-due-suggestion")).not.toBeInTheDocument();
  });

  it("a parent outside the live set reads null — no band, no crash", () => {
    const child: TaskRecord = { ...TASK, id: "c1", title: "Child", parent_id: "archived-parent" };

    renderHost(child, [child]);

    expect(screen.queryByTestId("edit-priority-suggestion")).not.toBeInTheDocument();
  });

  it("Save leaves the modal open; Save & close closes it once the write lands", async () => {
    const user = userEvent.setup();
    const { onClose } = renderHost(TASK, [TASK]);

    await user.click(screen.getByTestId("edit-save"));
    await waitFor(() => expect(screen.getByTestId("edit-save")).toBeEnabled());
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("edit-save-close"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("Archive writes through and closes the modal on a landed write — no confirmation in between", async () => {
    const user = userEvent.setup();
    const { onClose, archive } = renderHost(TASK, [TASK]);

    await user.click(screen.getByTestId("edit-archive"));

    expect(archive).toHaveBeenCalledWith(TASK);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("a refused archive keeps the modal open", async () => {
    const user = userEvent.setup();
    const { onClose, archive } = renderHost(TASK, [TASK], { archive: vi.fn().mockResolvedValue(false) });

    await user.click(screen.getByTestId("edit-archive"));
    await waitFor(() => expect(archive).toHaveBeenCalled());

    expect(onClose).not.toHaveBeenCalled();
  });

  it("a refused write keeps it open even from Save & close", async () => {
    const user = userEvent.setup();
    const { onClose } = renderHost(TASK, [TASK], { save: vi.fn().mockResolvedValue(false) });

    await user.click(screen.getByTestId("edit-save-close"));

    await waitFor(() => expect(screen.getByTestId("edit-save-close")).toBeEnabled());
    expect(onClose).not.toHaveBeenCalled();
  });
});
