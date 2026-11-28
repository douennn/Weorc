import { localHM } from "@/lib/day";
import type { WorkLogEntry } from "@/lib/types";

interface IntervalEventContentProps {
  /** The interval this event renders; absent only while a write converges
   * — the fallback keeps the event's own label visible. */
  entry: WorkLogEntry | undefined;
  /** The event's label — the task title on the schedule, the duration in
   * the log (both sections put it on the event when they build `events`). */
  title: string;
  isSelected: boolean;
  /** Busy gates the delete so two writes never race. */
  busy: boolean;
  onDelete: (entry: WorkLogEntry) => void;
  /** Per-section: each suite pins its own button. */
  deleteTestId: string;
  deleteAria: string;
}

// One event renderer behind both calendar sections — they differed only in
// the label (carried on the event) and the delete button's testid/aria.
// Compact (under 45 minutes) renders one line; the selected block trades
// its times for the delete affordance.
export function IntervalEventContent({
  entry,
  title,
  isSelected,
  busy,
  onDelete,
  deleteTestId,
  deleteAria,
}: IntervalEventContentProps) {
  if (!entry) return <div>{title}</div>;
  const times = `${localHM(entry.start_at)} – ${localHM(entry.end_at)}`;
  const minutes = (new Date(entry.end_at).getTime() - new Date(entry.start_at).getTime()) / 60000;
  const compact = minutes < 45;

  const deleteButton = (
    <button
      type="button"
      aria-label={deleteAria}
      data-testid={deleteTestId}
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation();
        onDelete(entry);
      }}
      style={{
        border: "none",
        background: "transparent",
        color: "inherit",
        cursor: "pointer",
        fontSize: 14,
        lineHeight: 1,
        padding: "0 2px",
        opacity: 0.8,
        flexShrink: 0,
      }}
    >
      ×
    </button>
  );

  if (compact) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 4, width: "100%", overflow: "hidden" }}>
        <span
          style={{
            fontWeight: 600,
            fontSize: 11,
            flexShrink: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {title}
        </span>
        {isSelected ? (
          deleteButton
        ) : (
          <span style={{ opacity: 0.85, fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {times}
          </span>
        )}
      </div>
    );
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, width: "100%", lineHeight: 1.25 }}>
      <div>
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div style={{ opacity: 0.85, fontSize: 11 }}>{times}</div>
      </div>
      {isSelected && <span style={{ marginLeft: "auto" }}>{deleteButton}</span>}
    </div>
  );
}
