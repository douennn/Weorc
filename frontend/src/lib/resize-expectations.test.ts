// Expected behavior of the tree table's column resizing — the grow-to-fit
// (scroll) contract, written after the 2026-10-21 revert.
//
// The contract: the table ENLARGES to fit its columns. Every committed
// width is an absolute pin; the table width is a pure function of the pins
// (`minTableWidth` floor → horizontal scroll instead of squeezing); the
// flex columns (title/goals, unpinned) split the remainder. There is no
// container-fill solving and no session state — so reload cannot shift
// anything and every committed width holds by construction.
//
// This suite pins that contract end to end. All plain `it`s: the brief
// fixed-width (exact container fill) model of 2026-10-21 violated every
// multi-pin invariant (357 fuzz violations); if a regression reintroduces order-dependent width solving, these
// go red.
import { describe, expect, it } from "vitest";
import {
  activeColumns,
  colWidth,
  DEFAULT_COLUMN_PREFS,
  flexMinWidth,
  minColumnWidth,
  minTableWidth,
  planColumnWidths,
  TRAILING_FRAME,
  type ColumnDef,
  type ColumnId,
  type ColumnWidths,
} from "@/lib/table";

const columns: ColumnDef[] = activeColumns(DEFAULT_COLUMN_PREFS);
const LEAD = 96; // the leading frame at default depth (header-pair floor)
const ids = columns.map((c) => c.id);

/** The component's table width, exactly (TreeTable): the scroll floor
 * tracks the live pins; the declared sum otherwise. */
function tableWidthFor(widths: ColumnWidths): number {
  const fixedSum = columns.reduce((s, c) => s + (colWidth(c, widths) ?? 0), 0);
  const totalMin = columns
    .filter((c) => colWidth(c, widths) === undefined)
    .reduce((s, c) => s + flexMinWidth(c), 0);
  return Math.max(minTableWidth(columns, widths, LEAD), fixedSum + LEAD + TRAILING_FRAME + totalMin);
}

/** The rendered plan for a prefs state — a pure function of the pins,
 * which is the whole point: no session refs, no tiers, no replay. */
function plan(widths: ColumnWidths) {
  return planColumnWidths(columns, widths, tableWidthFor(widths), LEAD);
}

const sum = (p: Map<ColumnId, number>) => [...p.values()].reduce((s, w) => s + w, 0);
/** The field columns' total for a state: table width minus the two
 * non-column frames (planColumnWidths returns field columns only). */
const colsTotal = (widths: ColumnWidths) => tableWidthFor(widths) - LEAD - TRAILING_FRAME;
const fmt = (p: Map<ColumnId, number>) =>
  JSON.stringify(Object.fromEntries(columns.map((c) => [c.id, p.get(c.id)])));

/** Faithful model of the gesture loop: grab reads the rendered width,
 * move clamps to the column floor, release persists the pin. */
function harness(initial: ColumnWidths = {}) {
  let prefs: ColumnWidths = { ...initial };
  return {
    prefs: () => prefs,
    plan: () => plan(prefs),
    grab: (id: ColumnId) => ({ id, startWidth: plan(prefs).get(id)! }),
    drag(id: ColumnId, d: number) {
      const startWidth = plan(prefs).get(id)!;
      const width = Math.max(minColumnWidth(id), startWidth + d); // component clamp
      const live = { ...prefs, [id]: width };
      const rendered = plan(live);
      prefs = live;
      return rendered;
    },
  };
}

describe("resize contract — grow to fit (scroll), absolute pins", () => {
  it("every committed width renders at its target — pins are absolute, however many", () => {
    const h = harness();
    h.drag("status", 80);
    h.drag("priority", -32);
    h.drag("title", 140);
    h.drag("goals", -60);
    const p = h.plan();
    for (const [id, want] of Object.entries(h.prefs()) as [ColumnId, number][]) {
      expect(p.get(id), `${id} committed ${want}, renders ${p.get(id)}\n ${fmt(p)}`).toBe(want);
    }
    expect(sum(p)).toBe(colsTotal(h.prefs()));
  });

  it("a widening drag ENLARGES the table instead of moving other columns — scroll, never squash", () => {
    // The table grows to fit the columns; the fixed-width (container-fill)
    // model was reverted (2026-10-21).
    const h = harness();
    const before = h.plan();
    const widthBefore = tableWidthFor(h.prefs());
    const after = h.drag("status", 300); // past what fits a 1400px container
    const widthAfter = tableWidthFor(h.prefs());

    expect(after.get("status")).toBe(before.get("status")! + 300);
    expect(widthAfter).toBe(widthBefore + 300); // the table grew by the drag
    expect(widthAfter).toBeGreaterThan(1400); // and may exceed the container → scroll
    for (const c of columns) {
      if (c.id === "status") continue;
      expect(after.get(c.id), `${c.id} must not move`).toBe(before.get(c.id));
    }
    expect(sum(after)).toBe(colsTotal(h.prefs())); // exact to the TABLE, not the container
  });

  it("a narrowing drag shrinks the table; neighbours keep their widths (the 980px scroll floor holds)", () => {
    const h = harness({ status: 400 });
    const before = h.plan();
    const widthBefore = tableWidthFor(h.prefs());
    const after = h.drag("status", -170);
    const widthAfter = tableWidthFor(h.prefs());

    expect(after.get("status")).toBe(before.get("status")! - 170);
    expect(widthAfter).toBe(widthBefore - 170);
    for (const c of columns) {
      if (c.id === "status") continue;
      expect(after.get(c.id), `${c.id} must not move`).toBe(before.get(c.id));
    }
    // Shrinking everything cannot crush a column: every drag clamps at the
    // column's own floor. While a column stays unpinned the 980px scroll
    // floor still holds (the flex column absorbs the floor's slack)…
    const open = harness();
    for (const id of ids.filter((i) => i !== "title" && i !== "goals")) open.drag(id, -10_000);
    expect(tableWidthFor(open.prefs())).toBeGreaterThanOrEqual(980);
    // …and once EVERY column is pinned the floor yields to the pins: the
    // table is exactly the declared sum, with no ownerless gap for the
    // browser to hand to the columns (the floor-slack edge fix).
    const squeezed = harness();
    for (const id of ids) squeezed.drag(id, -10_000); // every drag clamps to its floor
    expect(tableWidthFor(squeezed.prefs())).toBe(colsTotal(squeezed.prefs()) + LEAD + TRAILING_FRAME);
    expect(sum(squeezed.plan())).toBe(colsTotal(squeezed.prefs()));
  });

  it("sum stays exact to the table when the floor state has every column pinned", () => {
    // Was the floor-slack edge: the 980px floor raised the table over the
    // all-pinned declared sum with no unpinned column to absorb the gap, so
    // the browser redistributed it over the columns (neighbour drift in
    // this one state). `minTableWidth` now yields to the pins while no
    // absorber exists, and the colgroup always sums exactly to the table.
    const squeezed = harness();
    for (const id of ids) squeezed.drag(id, -10_000);
    expect(sum(squeezed.plan()), `table ${tableWidthFor(squeezed.prefs())}, cols ${sum(squeezed.plan())}`).toBe(
      colsTotal(squeezed.prefs()),
    );
  });

  it("round-trip: dragging out and back returns every column to where it was", () => {
    const h = harness({ due: 130 }); // a prior commit so pins exist
    const before = h.plan();
    h.drag("span", 119);
    h.drag("span", -119);
    const back = h.plan();
    for (const c of columns) {
      expect(back.get(c.id), `${c.id}: ${before.get(c.id)} → ${back.get(c.id)}`).toBe(before.get(c.id));
    }
    expect(sum(back)).toBe(colsTotal(h.prefs()));
  });

  it("grab is inert: taking a handle without moving changes nothing (with and without pins)", () => {
    for (const prefs of [{}, { status: 300, title: 480 } as ColumnWidths]) {
      const h = harness(prefs);
      const rest = h.plan();
      for (const id of ids) {
        const g = h.grab(id);
        const p = plan({ ...prefs, [id]: g.startWidth });
        for (const c of columns) {
          expect(p.get(c.id), `grab ${id} moved ${c.id}\n rest    ${fmt(rest)}\n grabbed ${fmt(p)}`).toBe(rest.get(c.id));
        }
      }
    }
  });

  it("reload cannot shift anything: the plan is a pure function of the persisted pins", () => {
    // The minimal repro under the reverted model —
    // title +20, then status −20 — then a "fresh mount": the same pins,
    // nothing carried over. Under the fill model this shifted status
    // 92→72 and priority 112→132.
    const h = harness();
    h.drag("title", 20);
    h.drag("status", -20);
    const inSession = h.plan();
    const reloaded = plan({ ...h.prefs() }); // pure recompute = fresh mount
    for (const c of columns) {
      expect(reloaded.get(c.id), `${c.id}: session ${inSession.get(c.id)} vs reload ${reloaded.get(c.id)}`).toBe(
        inSession.get(c.id),
      );
    }
  });

  it("fuzz: zero violations over random gesture sequences", () => {
    // Deterministic LCG so failures reproduce. Every step checks: sum
    // exact to the table width, table ≥ scroll floor, all pins hold,
    // grab-inert, reload-equal, round-trip exact.
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const fails: string[] = [];
    const check = (cond: boolean, msg: string) => {
      if (!cond) fails.push(msg);
    };

    for (let round = 0; round < 30; round++) {
      const h = harness();
      const seq: string[] = [];
      for (let step = 0; step < 8; step++) {
        const id = ids[Math.floor(rand() * ids.length)]!;
        const d = Math.round((rand() - 0.5) * 240);
        seq.push(`${id}${d >= 0 ? "+" : ""}${d}`);
        const before = h.plan();
        const widthBefore = tableWidthFor(h.prefs());
        const after = h.drag(id, d);
        const widthAfter = tableWidthFor(h.prefs());
        const ctx = `\n  seq  [${seq.join(", ")}]\n  prefs ${JSON.stringify(h.prefs())}\n  before ${fmt(before)}\n  after  ${fmt(after)}\n  table ${widthBefore} → ${widthAfter}`;

        // Sum exact — universally: the floor yields to the pins while no
        // unpinned column can absorb its slack (floor-slack edge fix).
        check(sum(after) === colsTotal(h.prefs()), `SUM != table width @${round}/${step}:${ctx}`);
        // The floor contract: exact max of floor-or-declared — the floor
        // holds while any column stays unpinned, yields to the pins once
        // every column carries one.
        const declared = colsTotal(h.prefs()) + LEAD + TRAILING_FRAME;
        const hasFlex = columns.some((c) => c.width === "flex" && h.prefs()[c.id] === undefined);
        check(widthAfter === Math.max(hasFlex ? 980 : 0, declared), `FLOOR table ${widthAfter} @${round}/${step}:${ctx}`);
        for (const [pid, want] of Object.entries(h.prefs()) as [ColumnId, number][]) {
          check(after.get(pid) === want, `FIDELITY ${pid} committed ${want} renders ${after.get(pid)} @${round}/${step}:${ctx}`);
        }
        // only the dragged column moved (table absorbs the delta)
        for (const c of columns) {
          if (c.id === id) continue;
          check(after.get(c.id) === before.get(c.id), `NEIGHBOUR ${c.id} moved @${round}/${step}:${ctx}`);
        }
        // grab-inert
        const g = h.grab(id);
        const pg = plan({ ...h.prefs(), [id]: g.startWidth });
        for (const c of columns) {
          check(pg.get(c.id) === after.get(c.id), `GRAB NOT INERT ${id}->${c.id} @${round}/${step}:${ctx}`);
        }
        // reload-equal (pure recompute)
        const rp = plan({ ...h.prefs() });
        for (const c of columns) {
          check(rp.get(c.id) === after.get(c.id), `RELOAD SHIFT ${c.id} @${round}/${step}:${ctx}`);
        }
        // round-trip on a clone of this state (skip when the forward drag
        // hit its floor clamp — the inverse can't be its exact inverse)
        const clamped = after.get(id)! !== before.get(id)! + d;
        if (!clamped) {
          const clone = harness({ ...h.prefs() });
          clone.drag(id, -d);
          const back = clone.plan();
          for (const c of columns) {
            check(back.get(c.id) === before.get(c.id), `ROUND-TRIP ${c.id}: ${before.get(c.id)} → ${back.get(c.id)} @${round}/${step}:${ctx}\n  back  ${fmt(back)}`);
          }
        }
      }
    }
    expect(fails.length, `\n${fails.length} violations:\n${fails.slice(0, 5).join("\n")}`).toBe(0);
  });
});
