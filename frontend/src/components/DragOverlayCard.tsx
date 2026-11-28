import type { ReactNode } from "react";
import { Paper, type PaperProps } from "@mantine/core";

// The floating card every drag picture is drawn on: body-coloured, grabbing
// cursor, the `drag-overlay` testid the suites query. Per-site facts (padding,
// the measured box, a trail transform) ride the caller's style — and a child
// transform composes with DragOverlay's positioning transform, so this
// component never sets one of its own.
export function DragOverlayCard({ children, style, ...props }: PaperProps & { children: ReactNode }) {
  return (
    <Paper
      withBorder
      shadow="md"
      data-testid="drag-overlay"
      style={{ background: "var(--mantine-color-body)", cursor: "grabbing", ...style }}
      {...props}
    >
      {children}
    </Paper>
  );
}
