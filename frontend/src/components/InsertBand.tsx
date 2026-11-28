import { useCallback, useEffect, useRef, useState } from "react";
import { AddChildModal } from "@/components/AddChildModal";
import type { ProtoRow } from "@/lib/table";
import type { TaskActions } from "@/lib/taskActions";

// The insertion band: the hover highlight that creates a task at a point in
// the tree. Geometry is measured from the live rows on every pointer move
// (collapse, filter and scroll can never strand a band); ids and titles
// come from the rows themselves — the DOM is layout truth, the records are
// wire truth, and neither is derived from the other.
//
// The look, placement rule, suppression matrix and device gate are settled:
// only variant D's shape ships — an 80%-wide rule with the pill riding it,
// clamped clear of the rail's lane — and the save is one create carrying
// before_id.

const BLUE = "#1971c2";
const SEAM_REACH = 9; // px each side of a row boundary that still arms it
const TAIL_REACH = 24; // px above the last row's bottom that means "the tail"

/** Where the band is armed, and what clicking it will do. */
interface InsertTarget {
  kind: "seam" | "tail" | "empty";
  /** Viewport y of the boundary the new row is inserted at. */
  y: number;
  /** Viewport x where the new row's title starts (the depth indent). */
  x: number;
  /** Stable identity — the modal's React key, so a re-arm resets input. */
  id: string;
  /** Wire target: seam = insert before this sibling; tail/empty = append
   *  under this parent (absent/empty = top level). */
  beforeID?: string;
  parentID?: string;
}

/** The expensive half of a refresh, measured once and reused: the row
 * elements, their rects and the id map. Valid only while the scroll
 * position, the viewport and the row set are the ones it was measured
 * against — each of those has a listener that drops it. */
interface BandLayout {
  rows: ProtoRow[];
  rowEls: HTMLElement[];
  rects: DOMRect[];
  byID: Map<string, ProtoRow>;
}

/** Same band at the same place — the four fields the band draws from. */
function sameTarget(a: InsertTarget | null, b: InsertTarget | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.id === b.id && a.y === b.y && a.x === b.x;
}

interface InsertBandProps {
  /** The visible rows in render order — ids, parents, titles, depths. */
  rows: ProtoRow[];
  /** The rooted view's root (null = the full world). */
  rootId: string | null;
  /** Sibling sort / query / content filter live: the screen would lie
   *  about where the task lands, so the bands hide. */
  suppressed: boolean;
  /** A grip drag is live: drop targets are the only insertion language. */
  dragging: boolean;
  /** The landing flash is playing — the pill wears its cue state while the
   *  new row flashes (the cue has two halves: the row, and the band). */
  flashing: boolean;
  actions: TaskActions;
  /** The new row's id — the caller flashes it (the landing cue). */
  onLanded: (taskID: string) => void;
}

export function InsertBand({ rows, rootId, suppressed, dragging, flashing, actions, onLanded }: InsertBandProps) {
  const [armed, setArmed] = useState<InsertTarget | null>(null);
  const [hot, setHot] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [modalFor, setModalFor] = useState<InsertTarget | null>(null);
  const pointer = useRef({ x: -1, y: -1 });
  // Mirror of `armed` for refresh's sticky band — a ref keeps it readable
  // across refresh's closures without resubscribing it.
  const armedRef = useRef<InsertTarget | null>(null);
  // The measured layout (see BandLayout). Dropped by anything that can move
  // the rows, and by a new `rows` array.
  const layout = useRef<BandLayout | null>(null);

  const refresh = useCallback(() => {
    const arm = (next: InsertTarget | null) => {
      // Same target → nothing to redraw, so no state write: a hover parked
      // on a seam stops re-rendering the band on every pointermove.
      if (sameTarget(armedRef.current, next)) return;
      armedRef.current = next;
      setArmed(next);
    };
    if (suppressed || dragging) {
      arm(null);
      return;
    }
    const scroll = document.querySelector('[data-tree-scroll]');
    if (!scroll) return;
    const sc = scroll.getBoundingClientRect();
    const p = pointer.current;
    if (p.x < sc.left || p.x > sc.right || p.y < sc.top || p.y > sc.bottom) {
      arm(null);
      return;
    }

    // The expensive half — one layout read per row — is measured once and
    // reused. The row elements, their rects and the id map only change when
    // something that can move them fires (a scroll, a resize, a DOM change
    // inside the scrollport, or a new `rows` array), and each of those
    // drops the cache. Only the scrollport's own rect above is read on every
    // refresh: one read, and it is what keeps the pointer-in-band test live.
    let measured = layout.current;
    if (!measured || measured.rows !== rows) {
      const fresh = [...scroll.querySelectorAll('tbody tr[data-id]')] as HTMLElement[];
      measured = {
        rows,
        rowEls: fresh,
        rects: fresh.map((el) => el.getBoundingClientRect()),
        byID: new Map(rows.map((r) => [r.task.id, r])),
      };
      layout.current = measured;
    }
    const { rowEls, rects, byID } = measured;
    const titleLeft = (el: HTMLElement): number => {
      const t = el.querySelector('[data-tree-title]') as HTMLElement | null;
      return t ? t.getBoundingClientRect().left : el.getBoundingClientRect().left + 120;
    };
    const rowAt = (el: HTMLElement): ProtoRow | undefined => byID.get(el.dataset.id ?? "");

    if (rowEls.length === 0) {
      // Empty tree: the tail's language at the top of the body — depth 0,
      // so the landing x is the leading frame's width plus the cell padding.
      const col = scroll.querySelector("colgroup col") as HTMLTableColElement | null;
      const leading = col ? parseFloat(col.style.width || "0") : 96;
      arm({
        kind: "empty",
        y: sc.top + 120,
        x: sc.left + leading + 12,
        id: `empty:${rootId ?? ""}`,
        parentID: rootId ?? undefined,
      });
      return;
    }

    const last = rects[rects.length - 1]!;
    const lastEl = rowEls[rowEls.length - 1]!;
    const lastRow = rowAt(lastEl);

    if (p.y >= last.bottom - TAIL_REACH && lastRow) {
      // In a rooted view the root ROW itself has a parent outside the world
      // on screen — appending there lands the task where the view cannot
      // show it. Every other row's parent is inside the rooted subtree.
      arm({
        kind: "tail",
        y: last.bottom,
        x: titleLeft(lastEl),
        id: `tail:${lastRow.task.id}`,
        parentID:
          rootId !== null && lastRow.task.id === rootId ? rootId : (lastRow.task.parent_id ?? undefined),
      });
      return;
    }

    for (let i = 0; i < rects.length - 1; i++) {
      const boundary = rects[i + 1]!.top;
      if (Math.abs(p.y - boundary) > SEAM_REACH) continue;
      const below = rowAt(rowEls[i + 1]!);
      if (!below) continue;
      arm({
        kind: "seam",
        y: boundary,
        x: titleLeft(rowEls[i + 1]!),
        id: `seam:${below.task.id}`,
        beforeID: below.task.id,
      });
      return;
    }

    // Sticky: the pointer may sit inside the band's own box (±SEAM_REACH —
    // 18px tall for every shape, not a whole row), and the band must
    // survive that move or it unmounts before the click can land.
    const keep = armedRef.current;
    if (keep && keep.kind === "seam") {
      if (p.y >= keep.y - SEAM_REACH && p.y <= keep.y + SEAM_REACH) return;
    }
    arm(null);
  }, [rows, rootId, suppressed, dragging]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      // Synchronous on purpose: the suite asserts the band immediately after
      // a move, and with the cached layout this path costs one layout read
      // (the scrollport above) rather than one per row.
      refresh();
    };
    // Everything that can move the rows drops the cache. Coalesced behind one
    // frame — wheel scrolling fires far more events than there are frames,
    // and each of those would otherwise re-walk every row.
    let frame = 0;
    const invalidate = () => {
      layout.current = null;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        refresh();
      });
    };
    const scroll = document.querySelector('[data-tree-scroll]');
    const observer = new MutationObserver(invalidate);
    if (scroll) observer.observe(scroll, { childList: true, subtree: true });
    window.addEventListener("mousemove", onMove);
    window.addEventListener("scroll", invalidate, true);
    window.addEventListener("resize", invalidate);
    // First measure on the next frame — setState belongs in a callback, not
    // in the effect body (react-hooks/set-state-in-effect).
    invalidate();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("scroll", invalidate, true);
      window.removeEventListener("resize", invalidate);
      observer.disconnect();
    };
  }, [refresh]);

  const scroll = document.querySelector('[data-tree-scroll]');
  const sc = scroll?.getBoundingClientRect();
  const open = modalFor;

  // The modal's save: one create. The second button keeps the fresh record
  // on the wire's path — insertAt hands it to the deep-edit modal itself
  // (thenEdit), so nothing here reads a store the caller's render hasn't
  // caught up with yet.
  const save = async (title: string, thenEdit: boolean): Promise<boolean> => {
    if (!open) return false;
    const id = await actions.insertAt(title, { beforeID: open.beforeID, parentID: open.parentID }, thenEdit);
    if (!id) return false;
    onLanded(id);
    setModalFor(null);
    return true;
  };

  return (
    <>
      {/* The armed band: the container is the hit target, the visuals live
          inside it, so a 1.6px rule is still clickable. */}
      {armed && sc && !open && (
        <div
          data-testid="insert-band"
          onMouseEnter={() => setHot(true)}
          onMouseLeave={() => {
            setHot(false);
            setPressed(false);
          }}
          onMouseDown={() => setPressed(true)}
          onMouseUp={() => setPressed(false)}
          onClick={() => setModalFor(armed)}
          style={{
            position: "fixed",
            left: sc.left,
            width: sc.width,
            top: armed.y - 9,
            height: 18,
            zIndex: 60,
            cursor: "pointer",
          }}
        >
          {/* The rule: 80% of the band, centred — the right inset is
              clamped to the rail lane (68px) + 12px margin so it clears the
              rail at every scrollport width. */}
          <div
            style={{
              position: "absolute",
              top: 8.2,
              left: "10%",
              right: "max(10%, 80px)",
              height: hot ? 2.4 : 1.6,
              background: BLUE,
              opacity: pressed ? 1 : hot ? 0.95 : 0.75,
              boxShadow: `0 0 ${hot ? 6.4 : 4.8}px ${hot ? 1.6 : 0.8}px rgba(25,113,194,.55)`,
              transition: "height .08s, box-shadow .08s, opacity .08s",
            }}
          />
          {/* The pill at the depth indent — capped clear of the lane the
              same way (164 = lane 68 + the pill's ~96). It wears the cue's
              darker blue while the row it created flashes. */}
          <div
            style={{
              position: "absolute",
              top: -2,
              left: `min(${armed.x - sc.left - 10}px, calc(100% - 164px))`,
              height: 22,
              padding: "0 12px",
              borderRadius: 999,
              background: flashing ? "#0b4f9e" : BLUE,
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              display: "flex",
              alignItems: "center",
              transform: pressed ? "scale(.97)" : hot ? "translateY(-1px)" : "none",
              boxShadow: hot ? "0 4px 12px rgba(25,113,194,.5)" : "0 1px 4px rgba(0,0,0,.22)",
              transition: "transform .08s, box-shadow .08s",
            }}
          >
            + Add task
          </div>
        </div>
      )}

      {/* The title prompt — the row-menu flow's modal with the insertion
          copy. A refused save returns false: the modal stays open for retry. */}
      {open && (
        <AddChildModal
          key={open.id}
          heading="Add task"
          submitLabel="Add task"
          adding={actions.adding}
          onClose={() => setModalFor(null)}
          onSave={(title) => save(title, false)}
          onSaveAndEdit={(title) => save(title, true)}
        />
      )}

      {/* The device gate: a coarse pointer never shows a band —
          a tap must not be able to synthesize the hover that arms one. */}
      <style>{`@media (hover: none) { [data-testid="insert-band"] { display: none; } }`}</style>
    </>
  );
}
