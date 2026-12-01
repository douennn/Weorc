import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AddChildModal } from "@/components/AddChildModal";
import type { ProtoRow } from "@/lib/table";
import type { TaskActions } from "@/lib/taskActions";
import type { TaskRecord } from "@/lib/types";

// The insertion band: the hover highlight that creates a task at a point in
// the tree. Geometry is measured from the live rows on every pointer move
// (collapse, filter can never strand a band; a scroll drops the band
// instead of chasing the rows — it re-arms on the next pointer move); ids
// and titles come from the rows themselves — the DOM is layout truth, the
// records are wire truth, and neither is derived from the other.
//
// Two acts, one sliding pill. The band's zones run left to right: the
// child rule's own span (the scrollport's middle) means Add Child (first
// child of the row above the seam, landing on the seam), the outside means
// Add Task (top level of the view, landing at the seam). A boundary whose
// task act cannot land there — the row below is not view-top-level —
// offers the child act alone; silence beats a row that would appear
// somewhere you did not point. Each act wears its own hue at one scale
// depth (Mantine blue-8 / orange-8): the task act on an 80%-wide rule
// clamped clear of the rail's lane, the child act on a shorter centred
// rule.

const SEAM_REACH = 9; // px each side of a row boundary that still arms it
const TAIL_REACH = 24; // px above the last row's bottom that means "the tail"
// The child rule spans CHILD_SPAN of the band on each side of the centre
// (30% → the middle 40%), and its trigger zone is exactly that span —
// pointing anywhere on the visible line means "add child". One constant
// draws the rule and arms the picker, so they cannot drift apart.
const CHILD_SPAN = 0.3;

/** The act's look: base hue, the darker cue the pill wears while the
 *  landing flash plays, the glow at .55, and the rule's span. */
const ACT_LOOK = {
  task: { line: "#1971c2", cue: "#0b4f9e", glow: "rgba(25,113,194,.55)", left: "10%", right: "max(10%, 80px)" },
  child: {
    line: "#e8590c",
    cue: "#d9480f",
    glow: "rgba(232,89,12,.55)",
    left: `${CHILD_SPAN * 100}%`,
    right: `${CHILD_SPAN * 100}%`,
  },
} as const;

/** Which act the pill offers at the pointer's x. */
type Act = "child" | "task";

interface ChildTarget {
  /** The parent the child lands under — also the modal's copy subject. */
  parent: TaskRecord;
  /** The parent's first child when it has one: the create rides before_id
   *  (mutually exclusive with parent_id) so the new row lands first, on
   *  the seam. Absent → parent_id appends the parent's only child. */
  beforeID?: string;
}

interface TaskTarget {
  /** before_id carries its own parent, so the two fields never travel
   *  together — the wire refuses the pair. */
  beforeID?: string;
  parentID?: string;
}

interface InsertTarget {
  kind: "head" | "seam" | "tail" | "empty";
  /** Viewport y of the boundary the new row is inserted at. */
  y: number;
  /** Viewport x where the task pill sits (the depth indent). */
  x: number;
  /** Stable identity — the modal's React key, so a re-arm resets input. */
  id: string;
  /** Absent where no row can parent a child (head, empty tree). */
  child?: ChildTarget;
  /** Absent where a view-top-level row cannot land at this boundary. */
  task?: TaskTarget;
}

/** The armed band: the boundary under the pointer and the act its x picks. */
interface ArmedBand {
  target: InsertTarget;
  act: Act;
}

/** Same boundary, same place, same act — everything the band draws from. */
function sameArmed(a: ArmedBand | null, b: ArmedBand | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.act === b.act &&
    a.target.kind === b.target.kind &&
    a.target.id === b.target.id &&
    a.target.y === b.target.y &&
    a.target.x === b.target.x &&
    a.target.child?.beforeID === b.target.child?.beforeID &&
    a.target.task?.beforeID === b.target.task?.beforeID &&
    a.target.task?.parentID === b.target.task?.parentID
  );
}

/** The expensive half of a refresh, measured once and reused: the row
 * elements, their rects and the id map. Valid only while the scroll
 * position, the viewport and the row set are the ones it was measured
 * against — a scroll drops it (and hides the band); a resize, a DOM change
 * inside the scrollport, or a new `rows` array each have a listener that
 * drops it. */
interface BandLayout {
  rows: ProtoRow[];
  rowEls: HTMLElement[];
  rects: DOMRect[];
  byID: Map<string, ProtoRow>;
}

interface InsertBandProps {
  /** The visible rows in render order — ids, parents, titles, depths. */
  rows: ProtoRow[];
  /** Every live record — the child act aims at the parent's first child
   *  even when a collapse hides it from `rows`. */
  records: TaskRecord[];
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

export function InsertBand({
  rows,
  records,
  rootId,
  suppressed,
  dragging,
  flashing,
  actions,
  onLanded,
}: InsertBandProps) {
  const [armed, setArmed] = useState<ArmedBand | null>(null);
  const [hot, setHot] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [modalFor, setModalFor] = useState<ArmedBand | null>(null);
  const pointer = useRef({ x: -1, y: -1 });
  // Mirror of `armed` for refresh's sticky band — a ref keeps it readable
  // across refresh's closures without resubscribing it.
  const armedRef = useRef<ArmedBand | null>(null);
  // The measured layout (see BandLayout). Dropped by anything that can move
  // the rows, and by a new `rows` array.
  const layout = useRef<BandLayout | null>(null);

  // Each parent's first child in sibling order (position, ULID tiebreak —
  // lib/tree's rule): the child act's before_id target, hidden children
  // included.
  const firstChild = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const r of records) {
      if (!r.parent_id) continue;
      const cur = map.get(r.parent_id);
      if (!cur || r.position < cur.position || (r.position === cur.position && r.id < cur.id)) {
        map.set(r.parent_id, r);
      }
    }
    return map;
  }, [records]);

  const refresh = useCallback(() => {
    const arm = (next: ArmedBand | null) => {
      // Same boundary and act → nothing to redraw, so no state write: a
      // hover parked on a seam stops re-rendering the band on every
      // pointermove.
      if (sameArmed(armedRef.current, next)) return;
      armedRef.current = next;
      setArmed(next);
    };
    if (suppressed || dragging) {
      arm(null);
      return;
    }
    const scroll = document.querySelector("[data-tree-scroll]");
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
      const fresh = [...scroll.querySelectorAll("tbody tr[data-id]")] as HTMLElement[];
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
      const t = el.querySelector("[data-tree-title]") as HTMLElement | null;
      return t ? t.getBoundingClientRect().left : el.getBoundingClientRect().left + 120;
    };
    const rowAt = (el: HTMLElement): ProtoRow | undefined => byID.get(el.dataset.id ?? "");

    const childTarget = (parent: TaskRecord): ChildTarget => ({
      parent,
      beforeID: firstChild.get(parent.id)?.id,
    });
    // View-top-level: parentless in the full world, a root child in a
    // rooted one — the level a parentless create renders at.
    const inViewTop = (r: TaskRecord) => (rootId === null ? !r.parent_id : r.parent_id === rootId);

    // The act the pointer's x picks — only where both acts exist; a lone
    // act answers everywhere on the band. The centre is the scrollport's
    // left/right midpoint (what the eye calls centre of the screen), and
    // the child zone is the child rule's own span, so the visible line and
    // the trigger are the same width.
    const centre = (sc.left + sc.right) / 2;
    const childReach = ((sc.right - sc.left) * (1 - 2 * CHILD_SPAN)) / 2;
    const actFor = (t: InsertTarget): Act =>
      t.child && t.task
        ? Math.abs(p.x - centre) <= childReach
          ? "child"
          : "task"
        : t.child
          ? "child"
          : "task";

    if (rowEls.length === 0) {
      // Empty tree: the task language only — there is no row to parent a
      // child. Depth 0, so the landing x is the leading frame's width plus
      // the cell padding.
      const col = scroll.querySelector("colgroup col") as HTMLTableColElement | null;
      const leading = col ? parseFloat(col.style.width || "0") : 96;
      const target: InsertTarget = {
        kind: "empty",
        y: sc.top + 120,
        x: sc.left + leading + 12,
        id: `empty:${rootId ?? ""}`,
        task: { parentID: rootId ?? undefined },
      };
      arm({ target, act: actFor(target) });
      return;
    }

    const last = rects[rects.length - 1]!;
    const lastEl = rowEls[rowEls.length - 1]!;
    const lastRow = rowAt(lastEl);

    if (p.y >= last.bottom - TAIL_REACH && lastRow) {
      // Both acts land on the tail line: the task appends to the view's top
      // level (the bottom of the whole tree is this line), the child lands
      // first under the last row. In a rooted view the top level is the
      // root's children — appending there is the bottom of the view.
      const target: InsertTarget = {
        kind: "tail",
        y: last.bottom,
        x: titleLeft(lastEl),
        id: `tail:${lastRow.task.id}`,
        task: { parentID: rootId ?? undefined },
        child: childTarget(lastRow.task),
      };
      arm({ target, act: actFor(target) });
      return;
    }

    // The head — above the first row, the tail's mirror, task act only.
    // inViewTop also keeps a rooted view silent: its first row is the root
    // itself, and a parentless row there would land outside the view.
    if (Math.abs(p.y - rects[0]!.top) <= SEAM_REACH && inViewTop(rows[0]!.task)) {
      const target: InsertTarget = {
        kind: "head",
        y: rects[0]!.top,
        x: titleLeft(rowEls[0]!),
        id: `head:${rows[0]!.task.id}`,
        task: { beforeID: rows[0]!.task.id, parentID: undefined },
      };
      arm({ target, act: actFor(target) });
      return;
    }

    for (let i = 0; i < rects.length - 1; i++) {
      const boundary = rects[i + 1]!.top;
      if (Math.abs(p.y - boundary) > SEAM_REACH) continue;
      const above = rowAt(rowEls[i]!);
      const below = rowAt(rowEls[i + 1]!);
      if (!above || !below) continue;
      // The child act is always there — the row above can always take one.
      // The task act needs the row below at the view's top level: a
      // parentless row cannot render inside a subtree.
      const target: InsertTarget = {
        kind: "seam",
        y: boundary,
        x: titleLeft(rowEls[i + 1]!),
        id: `seam:${below.task.id}`,
        child: childTarget(above.task),
        ...(inViewTop(below.task) ? { task: { beforeID: below.task.id, parentID: undefined } } : {}),
      };
      arm({ target, act: actFor(target) });
      return;
    }

    // Sticky: the pointer may sit inside the band's own box (±SEAM_REACH —
    // 18px tall for every shape, not a whole row), and the band must
    // survive that move or it unmounts before the click can land.
    const keep = armedRef.current;
    if (keep && keep.target.kind === "seam") {
      if (p.y >= keep.target.y - SEAM_REACH && p.y <= keep.target.y + SEAM_REACH) {
        arm({ target: keep.target, act: actFor(keep.target) });
        return;
      }
    }
    arm(null);
  }, [rows, firstChild, rootId, suppressed, dragging]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      // Synchronous on purpose: the suite asserts the band immediately after
      // a move, and with the cached layout this path costs one layout read
      // (the scrollport above) rather than one per row.
      refresh();
    };
    // Coalesced behind one frame: a reconcile can mutate the scrollport's
    // DOM many times per tick, and each of those would otherwise re-walk
    // every row.
    let frame = 0;
    const invalidate = () => {
      layout.current = null;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        refresh();
      });
    };
    // Scrolling DROPS the band instead of chasing the rows. The chase cost
    // rode every scroll frame — a full row-rect re-measure plus the fixed
    // band's reposition and glow repaint — and a band glued to a seam the
    // rows slid under is a hover target the pointer never aimed at (and a
    // wheel target sitting outside the scrollport's DOM). The next pointer
    // move re-arms it against the settled geometry.
    const hideOnScroll = () => {
      layout.current = null;
      if (armedRef.current === null) return;
      armedRef.current = null;
      setArmed(null);
    };
    const scroll = document.querySelector("[data-tree-scroll]");
    const observer = new MutationObserver(invalidate);
    if (scroll) observer.observe(scroll, { childList: true, subtree: true });
    window.addEventListener("mousemove", onMove);
    window.addEventListener("scroll", hideOnScroll, true);
    window.addEventListener("resize", invalidate);
    // First measure on the next frame — setState belongs in a callback, not
    // in the effect body (react-hooks/set-state-in-effect).
    invalidate();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("scroll", hideOnScroll, true);
      window.removeEventListener("resize", invalidate);
      observer.disconnect();
    };
  }, [refresh]);

  const scroll = document.querySelector("[data-tree-scroll]");
  const sc = scroll?.getBoundingClientRect();
  const open = modalFor;
  // Defaulted so the render block below reads it without a guard — the
  // band only renders while armed, which is exactly when it's set.
  const look = armed ? ACT_LOOK[armed.act] : ACT_LOOK.task;

  // The modal's save: one create carrying the act's wire target. The second
  // button keeps the fresh record on the wire's path — insertAt hands it to
  // the deep-edit modal itself (thenEdit), so nothing here reads a store the
  // caller's render hasn't caught up with yet.
  const save = async (title: string, thenEdit: boolean): Promise<boolean> => {
    if (!open) return false;
    const child = open.act === "child" ? open.target.child : undefined;
    const task = open.act === "task" ? open.target.task : undefined;
    if (!child && !task) return false;
    // Exactly one of the two fields: before_id carries its own parent, and
    // the wire refuses the pair.
    const wire: { beforeID?: string; parentID?: string } = child
      ? child.beforeID !== undefined
        ? { beforeID: child.beforeID, parentID: undefined }
        : { beforeID: undefined, parentID: child.parent.id }
      : { beforeID: task!.beforeID, parentID: task!.parentID };
    const id = await actions.insertAt(title, wire, thenEdit);
    if (!id) return false;
    onLanded(id);
    setModalFor(null);
    return true;
  };

  return (
    <>
      {/* The armed band: the container is the hit target, the visuals live
          inside it, so a 1.6px rule is still clickable. Portaled INTO the
          scrollport: a fixed overlay whose DOM sits outside the scroller
          resolves a wheel through the page's ancestor chain instead of the
          table's — the scroll gesture dies wherever the band is armed,
          engine-dependently. */}
      {armed && sc && scroll && !open && createPortal(
        <div
          data-testid="insert-band"
          data-act={armed.act}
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
            top: armed.target.y - 9,
            height: 18,
            zIndex: 60,
            cursor: "pointer",
          }}
        >
          {/* The rule: the task act spans 80% of the band, centred — the
              right inset clamped to the rail lane (68px) + 12px margin so
              it clears the rail at every scrollport width. The child act
              is the shorter centred span; it never reaches the lane. */}
          <div
            style={{
              position: "absolute",
              top: 8.2,
              left: look.left,
              right: look.right,
              height: hot ? 2.4 : 1.6,
              background: look.line,
              opacity: pressed ? 1 : hot ? 0.95 : 0.75,
              boxShadow: `0 0 ${hot ? 6.4 : 4.8}px ${hot ? 1.6 : 0.8}px ${look.glow}`,
              transition: "height .08s, box-shadow .08s, opacity .08s",
            }}
          />
          {/* The pill's home follows the act: the child's centre of the
              band, the task's depth indent (capped clear of the lane — 164
              = lane 68 + the pill's ~96). It wears the act's cue shade
              while the row it created flashes. */}
          <div
            style={{
              position: "absolute",
              top: -2,
              left: armed.act === "child" ? "50%" : `min(${armed.target.x - sc.left - 10}px, calc(100% - 164px))`,
              height: 22,
              padding: "0 12px",
              borderRadius: 999,
              background: flashing ? look.cue : look.line,
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              display: "flex",
              alignItems: "center",
              transform:
                armed.act === "child"
                  ? `translateX(-50%)${pressed ? " scale(.97)" : hot ? " translateY(-1px)" : ""}`
                  : pressed
                    ? "scale(.97)"
                    : hot
                      ? "translateY(-1px)"
                      : "none",
              boxShadow: hot ? "0 4px 12px rgba(25,113,194,.5)" : "0 1px 4px rgba(0,0,0,.22)",
              transition: "transform .08s, box-shadow .08s",
            }}
          >
            {armed.act === "child" ? "+ Add child" : "+ Add task"}
          </div>
        </div>,
        scroll,
      )}

      {/* The title prompt — the row-menu flow's modal with the insertion
          copy. A refused save returns false: the modal stays open for retry.
          The copy rides the act: the child flow keeps the row-menu's subject
          line, the task flow keeps the band's own. */}
      {open && open.act === "child" && open.target.child && (
        <AddChildModal
          key={`${open.target.id}:child`}
          task={open.target.child.parent}
          adding={actions.adding}
          onClose={() => setModalFor(null)}
          onSave={(title) => save(title, false)}
          onSaveAndEdit={(title) => save(title, true)}
        />
      )}
      {open && open.act === "task" && open.target.task && (
        <AddChildModal
          key={`${open.target.id}:task`}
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
