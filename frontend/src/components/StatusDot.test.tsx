import { MantineProvider } from "@mantine/core";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { StatusDot, TaskStatusDot } from "@/components/StatusDot";
import type { Status } from "@/lib/types";

// The dot's contract: StatusDot paints the named scale step; TaskStatusDot
// is the task rule the row cell, the deep-edit selector, and the drag
// ghost all share — the status's own colour, held overriding to orange.

const status = (over: Partial<Status> = {}): Status => ({
  id: "s",
  name: "S",
  type: "open",
  rank: 0,
  blocking: false,
  ...over,
});

const paint = (ui: ReactNode): string | null => {
  const { container } = render(<MantineProvider env="test">{ui}</MantineProvider>);
  return container.querySelector(".status-dot")?.getAttribute("style") ?? null;
};

describe("StatusDot", () => {
  it("paints the Mantine scale step its colour name names", () => {
    expect(paint(<StatusDot color="teal" />)).toContain("teal-6");
  });
});

describe("TaskStatusDot", () => {
  it("paints the status's own colour", () => {
    expect(paint(<TaskStatusDot status={status({ type: "done" })} held={false} />)).toContain("green-6");
    expect(paint(<TaskStatusDot status={status({ type: "cancelled" })} held={false} />)).toContain("gray-6");
    expect(paint(<TaskStatusDot status={status()} held={false} />)).toContain("blue-6");
    expect(paint(<TaskStatusDot status={status({ blocking: true })} held={false} />)).toContain("orange-6");
  });

  it("held overrides to orange — the held vocabulary keeps its meaning", () => {
    expect(paint(<TaskStatusDot status={status()} held />)).toContain("orange-6");
    // Even a terminal status under a hold reads held first.
    expect(paint(<TaskStatusDot status={status({ type: "done" })} held />)).toContain("orange-6");
  });

  it("an absent status reads gray", () => {
    expect(paint(<TaskStatusDot status={undefined} held={false} />)).toContain("gray-6");
  });
});
