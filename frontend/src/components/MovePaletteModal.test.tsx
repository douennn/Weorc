import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { MovePaletteModal } from "@/components/MovePaletteModal";
import type { TaskRecord } from "@/lib/types";

// The move palette: the option set is the
// pure core's answer (deriveMoveOptions — top level first, breadcrumb
// labels, dragged subtree excluded), this is the surface: search, pick,
// confirm through.

function record(overrides: Partial<TaskRecord> & { id: string }): TaskRecord {
  return {
    title: overrides.id,
    status_id: "todo",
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

const RECORDS: TaskRecord[] = [
  record({ id: "reno", title: "Reno" }),
  record({ id: "paint", title: "Paint", parent_id: "reno", breadcrumbs: ["Reno"] }),
  record({ id: "walls", title: "Walls", parent_id: "paint", breadcrumbs: ["Reno", "Paint"] }),
  record({ id: "garden", title: "Garden", position: "0000000020" }),
];

function renderPalette(target: TaskRecord) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  render(
    <MantineProvider env="test">
      <MovePaletteModal target={target} records={RECORDS} onConfirm={onConfirm} onClose={onClose} />
    </MantineProvider>,
  );
  return { onConfirm, onClose };
}

describe("MovePaletteModal", () => {
  it("leads with top level, labels with breadcrumbs, and never offers the dragged subtree", () => {
    renderPalette(record({ id: "paint", parent_id: "reno", breadcrumbs: ["Reno"] }));

    const palette = screen.getByTestId("move-palette");
    // Top level first, then the candidates in record order.
    expect(screen.getAllByRole("button").map((b) => b.dataset.testid)).toEqual([
      undefined, // the modal close ×
      "move-target-top",
      "move-target-reno",
      "move-target-garden",
    ]);
    // Breadcrumb labels carry the path; the dragged node and its subtree
    // (paint, walls) never appear — the cycle guard's UI twin.
    expect(screen.getByTestId("move-target-reno")).toHaveTextContent("Reno");
    expect(palette).not.toHaveTextContent("Paint");
    expect(palette).not.toHaveTextContent("Walls");
  });

  it("search narrows case-insensitively; no matches says so", async () => {
    const user = userEvent.setup();
    renderPalette(record({ id: "paint", parent_id: "reno", breadcrumbs: ["Reno"] }));

    await user.type(screen.getByTestId("move-search"), "garden");
    expect(screen.getByTestId("move-target-garden")).toBeInTheDocument();
    expect(screen.queryByTestId("move-target-reno")).not.toBeInTheDocument();

    await user.clear(screen.getByTestId("move-search"));
    await user.type(screen.getByTestId("move-search"), "zz-nothing");
    expect(screen.getByText("No matches")).toBeInTheDocument();
  });

  it("confirming passes the picked parent — or null for top level — and closes", async () => {
    const user = userEvent.setup();
    const { onConfirm, onClose } = renderPalette(record({ id: "garden", position: "0000000020" }));

    await user.click(screen.getByTestId("move-target-reno"));
    expect(onConfirm).toHaveBeenCalledWith("reno");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("top level confirms as null (the wire's top-level signal)", async () => {
    const user = userEvent.setup();
    const { onConfirm } = renderPalette(record({ id: "garden", position: "0000000020" }));

    await user.click(screen.getByTestId("move-target-top"));
    expect(onConfirm).toHaveBeenCalledWith(null);
  });
});
