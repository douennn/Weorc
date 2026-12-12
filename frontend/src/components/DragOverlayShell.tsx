import type { CSSProperties, ReactNode } from "react";

// Correction + trail in ONE transform: a child transform overrides the wrapper's
// positioning transform, and the trail keeps the pointer's drop state visible.
const TRAIL = { x: -12, y: -24 };

interface DragOverlayShellProps {
  /** The per-surface testid — queries scope inside it (the face mirrors the source's testids under it). */
  testid: string;
  /** The source's measured rect — the drag overlay wears the source's exact footprint. */
  width: number;
  height: number;
  /** Active-node origin → source origin. Absent when the source IS the active node. */
  correction?: { x: number; y: number };
  /** Per-site layout the face needs (the lane's flex column). */
  style?: CSSProperties;
  children: ReactNode;
}

// The floating wrapper every drag picture sits in: dnd-kit's overlay ships no
// pointer-events or aria-hidden — the consumer brings both; the face brings its chrome.
export function DragOverlayShell({ testid, width, height, correction, style, children }: DragOverlayShellProps) {
  return (
    <div
      data-testid={testid}
      inert
      aria-hidden="true"
      style={{
        width,
        height,
        transform: `translate(${(correction?.x ?? 0) + TRAIL.x}px, ${(correction?.y ?? 0) + TRAIL.y}px)`,
        pointerEvents: "none",
        ...style,
      }}
    >
      {children}
    </div>
  );
}
