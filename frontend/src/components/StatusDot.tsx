// The status dot's one home: 8px round — the shape rides the shared
// `.status-dot` class — painted with the Mantine scale step its colour name
// names. HeldDot is the held vocabulary (orange when the task is held, blue
// otherwise, the accent gate's sanctioned blue), shared by the row's status
// cell, the deep-edit selector, and the drag ghost.
export function StatusDot({ color }: { color: string }) {
  return <span className="status-dot" style={{ background: `var(--mantine-color-${color}-6)` }} />;
}

export function HeldDot({ held }: { held: boolean }) {
  return <StatusDot color={held ? "orange" : "blue"} />;
}
