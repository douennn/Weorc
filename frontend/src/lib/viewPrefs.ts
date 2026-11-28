// lib/viewPrefs.ts — persistence for the table view's preferences (the
// persisted set: filters + columns + column widths). One versioned
// localStorage key; corrupt or ill-typed data falls back to defaults field
// by field. Query, sort, and collapse are transient and never touch
// storage.
import { create } from "zustand";
import {
  COLUMN_DEFS,
  DEFAULT_COLUMN_PREFS,
  DEFAULT_FILTERS,
  type ColumnPrefs,
  type ColumnWidths,
  type DueWindow,
  type FilterSet,
  type ProgressWindow,
} from "@/lib/table";
import { safeStorage } from "@/lib/prefsStorage";

// v2: the column widths joined the prefs; the bump discards stored v1
// prefs wholesale — no migration (standing rule).
export const VIEW_PREFS_KEY = "weorc.tree-table.v2";

interface ViewPrefs {
  filters: FilterSet;
  columns: ColumnPrefs;
  /** id → user-resized width; absent columns keep their default. */
  widths: ColumnWidths;
}

export const DEFAULT_VIEW_PREFS: ViewPrefs = { filters: DEFAULT_FILTERS, columns: DEFAULT_COLUMN_PREFS, widths: {} };

const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

const isNumArr = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === "number");
const DUE_WINDOWS: readonly DueWindow[] = [null, "overdue", "today", "week", "none"];
const PROGRESS_WINDOWS: readonly ProgressWindow[] = [null, "untouched", "started", "complete"];

function sanitizeFilters(raw: unknown): FilterSet {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    statuses: isStrArr(r.statuses) ? r.statuses : [],
    goals: isStrArr(r.goals) ? r.goals : [],
    priority: isNumArr(r.priority) ? r.priority : [],
    size: isStrArr(r.size) ? r.size : [],
    dueWindow: DUE_WINDOWS.includes(r.dueWindow as DueWindow) ? (r.dueWindow as DueWindow) : null,
    progressWindow: PROGRESS_WINDOWS.includes(r.progressWindow as ProgressWindow) ? (r.progressWindow as ProgressWindow) : null,
    spanWindow: DUE_WINDOWS.includes(r.spanWindow as DueWindow) ? (r.spanWindow as DueWindow) : null,
    inboxOnly: typeof r.inboxOnly === "boolean" ? r.inboxOnly : false,
    showCompleted: typeof r.showCompleted === "boolean" ? r.showCompleted : true,
  };
}

function sanitizeColumns(raw: unknown): ColumnPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  // Field-by-field over the full column set: stored prefs predating the
  // all-togglable menu lack the fixed columns' keys — they default on.
  const out = {} as ColumnPrefs;
  for (const c of COLUMN_DEFS) {
    const v = r[c.id];
    out[c.id] = typeof v === "boolean" ? v : DEFAULT_COLUMN_PREFS[c.id];
  }
  return out;
}

const COLUMN_IDS: ReadonlySet<string> = new Set(COLUMN_DEFS.map((c) => c.id));
// The sane drag range — a stray stored value can't blank the table.
const WIDTH_FLOOR = 40;
const WIDTH_CEILING = 2000;

/** Widths entries survive only for known columns with finite numbers,
 * clamped to the sane range; everything else sanitizes away. */
function sanitizeWidths(raw: unknown): ColumnWidths {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: ColumnWidths = {};
  for (const [id, w] of Object.entries(r)) {
    if (COLUMN_IDS.has(id) && typeof w === "number" && Number.isFinite(w)) {
      out[id as keyof ColumnWidths] = Math.min(WIDTH_CEILING, Math.max(WIDTH_FLOOR, Math.round(w)));
    }
  }
  return out;
}

/** Field-by-field sanitization of arbitrary stored data (tests pin this). */
export function sanitizeViewPrefs(raw: unknown): ViewPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { filters: sanitizeFilters(r.filters), columns: sanitizeColumns(r.columns), widths: sanitizeWidths(r.widths) };
}

export function loadViewPrefs(): ViewPrefs {
  try {
    const raw = safeStorage()?.getItem(VIEW_PREFS_KEY);
    if (!raw) return DEFAULT_VIEW_PREFS;
    return sanitizeViewPrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_VIEW_PREFS;
  }
}

export function saveViewPrefs(prefs: ViewPrefs): void {
  try {
    safeStorage()?.setItem(VIEW_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode or quota: prefs stay session-only, never fatal.
  }
}

// One home for the persisted prefs. It used to be per-caller state: every
// component took its own useState snapshot from localStorage, so two consumers
// would diverge silently and overwrite each other's key on their first write —
// a failure that only ever surfaces once a second view wants persisted filters
// (board filters are that second consumer). One store means one snapshot, one
// write per change, and any number of callers reading the same values.
interface ViewPrefsStore {
  prefs: ViewPrefs;
  setFilters: (filters: FilterSet) => void;
  setColumns: (columns: ColumnPrefs) => void;
  setWidths: (widths: ColumnWidths) => void;
}

const useViewPrefsStore = create<ViewPrefsStore>()((set, get) => {
  // The single write path: merge, persist, then publish — so no matter which
  // setter fired, storage and state always move together.
  const patch = (partial: Partial<ViewPrefs>) => {
    const prefs = { ...get().prefs, ...partial };
    saveViewPrefs(prefs);
    set({ prefs });
  };
  return {
    prefs: loadViewPrefs(),
    setFilters: (filters) => patch({ filters }),
    setColumns: (columns) => patch({ columns }),
    setWidths: (widths) => patch({ widths }),
  };
});

// The test seam: re-read storage into the store. The render harness calls this
// per render so every test starts from what its storage says — the fresh
// per-mount read the old per-caller state gave for free.
export function resetViewPrefs(): void {
  useViewPrefsStore.setState({ prefs: loadViewPrefs() });
}

// useViewPrefs: the persisted pair + field setters, backed by the store above.
// The signature is deliberately unchanged, so consumers never learn where the
// state lives — a second caller gets the same values instead of a second
// snapshot.
export function useViewPrefs(): {
  prefs: ViewPrefs;
  setFilters: (filters: FilterSet) => void;
  setColumns: (columns: ColumnPrefs) => void;
  setWidths: (widths: ColumnWidths) => void;
} {
  const prefs = useViewPrefsStore((s) => s.prefs);
  const setFilters = useViewPrefsStore((s) => s.setFilters);
  const setColumns = useViewPrefsStore((s) => s.setColumns);
  const setWidths = useViewPrefsStore((s) => s.setWidths);
  return { prefs, setFilters, setColumns, setWidths };
}
