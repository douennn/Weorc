import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { EditTaskModalHost } from "@/components/EditTaskModalHost";
import { GOAL, SIZE, STATUS, TASK } from "@/test/dataset";
import type { TaskRecord } from "@/lib/types";

// The host's one derived input: the parent suggestion bands read the
// PARENT record, and records live at this layer — the modal never sees the
// tree. These pins cover the resolution (live set → parent) and its two
// nulls (no parent_id, parent not in the live set).

function renderHost(child: TaskRecord, records: TaskRecord[]) {
  return render(
    <MantineProvider env="test">
      <EditTaskModalHost
        target={child}
        records={records}
        statuses={[STATUS]}
        goals={[GOAL]}
        sizes={[SIZE]}
        onClose={vi.fn()}
        onNavigate={vi.fn()}
        save={vi.fn().mockResolvedValue(true)}
      />
    </MantineProvider>,
  );
}

describe("EditTaskModalHost", () => {
  it("resolves the parent from the live records — the band renders", () => {
    const parent: TaskRecord = { ...TASK, id: "p-root", title: "Parent", priority: 1 };
    const child: TaskRecord = { ...TASK, id: "c1", title: "Child", parent_id: "p-root" };

    renderHost(child, [parent, child]);

    expect(screen.getByTestId("edit-priority-suggestion")).toHaveTextContent("Parent: p1");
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
});
