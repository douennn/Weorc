import { MantineProvider } from "@mantine/core";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { StatusDot, TaskStatusDot } from "@/components/StatusDot";
import type { Status } from "@/lib/types";

// The dot's contract: StatusDot paints the color it is handed; TaskStatusDot
// is the task rule the row cell, the deep-edit selector, and the drag
// overlay all share — the status's own colour, held overriding to orange.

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

// jsdom's style serializer normalizes the hex the component is handed:
// #40c057 comes back as rgb(64, 192, 87).

describe("StatusDot", () => {
  it("paints the color it is handed", () => {
    expect(paint(<StatusDot color="#12b886" />)).toContain("rgb(18, 184, 134)");
  });
});

describe("TaskStatusDot", () => {
  it("paints the status's own colour", () => {
    expect(paint(<TaskStatusDot status={status({ type: "done" })} held={false} />)).toContain("rgb(64, 192, 87)");
    expect(paint(<TaskStatusDot status={status({ type: "cancelled" })} held={false} />)).toContain("rgb(134, 142, 150)");
    expect(paint(<TaskStatusDot status={status()} held={false} />)).toContain("rgb(34, 139, 230)");
    expect(paint(<TaskStatusDot status={status({ blocking: true })} held={false} />)).toContain("rgb(253, 126, 20)");
  });

  it("held overrides to orange — the held vocabulary keeps its meaning", () => {
    expect(paint(<TaskStatusDot status={status()} held />)).toContain("rgb(253, 126, 20)");
    // Even a terminal status under a hold reads held first.
    expect(paint(<TaskStatusDot status={status({ type: "done" })} held />)).toContain("rgb(253, 126, 20)");
  });

  it("an absent status reads gray", () => {
    expect(paint(<TaskStatusDot status={undefined} held={false} />)).toContain("rgb(134, 142, 150)");
  });
});
