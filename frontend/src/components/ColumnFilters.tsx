// ColumnFilters.tsx — per-column filter dropdowns in the table header
// (ported from the prototype; read-side only
// — the predicate is lib/table.taskPasses, AND across, OR within). The
// funnel IS the Combobox target: one click opens the option list directly
// (no second click into an input); multi-select filters keep it open while
// picking, the due window closes on a pick. The icon lights up while its
// dimension is set. The Inbox filter (the derived untriaged fact) rides
// the title column header.
import { useState } from "react";
import { Checkbox, Combobox, Group, useCombobox } from "@mantine/core";
import { IconFilter } from "@tabler/icons-react";
import type { Goal, Size, Status } from "@/lib/types";
import type { DueWindow, FilterSet, ProgressWindow } from "@/lib/table";
import classes from "@/components/TreeTable.module.css";

const DUE_OPTIONS = [
  { value: "", label: "Any due" },
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Today" },
  { value: "week", label: "This week" },
  { value: "none", label: "No date" },
];

interface FilterControlProps {
  filters: FilterSet;
  onChange: (next: FilterSet) => void;
}

/** Toggle a value in an OR-within-dimension filter list: an unpicked value
 *  joins, an already-picked one leaves. Every multi-select dimension reads
 *  the same pick/unpick, so it is spelled once here. */
function toggleInArray<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

interface FilterMenuProps {
  active: boolean;
  label: string;
  options: { value: string; label: string }[];
  selected: string[];
  /** Multi: toggling keeps the dropdown open; single: closes on pick. */
  multi: boolean;
  /** Panel width — without it the dropdown sizes to the funnel button and
   * the options overflow the background. */
  w: number;
  onToggle: (value: string) => void;
}

function FilterMenu({ active, label, options, selected, multi, w, onToggle }: FilterMenuProps) {
  const combobox = useCombobox();
  return (
    <Combobox
      store={combobox}
      withinPortal
      position="bottom-start"
      shadow="md"
      middlewares={{ flip: true, shift: true, size: false }}
    >
      <Combobox.Target>
        <button
          aria-label={`Filter ${label}`}
          data-testid={`filter-${label.toLowerCase()}`}
          className={classes.headerBtn}
          style={{ color: active ? "var(--mantine-primary-color-6)" : undefined }}
          onClick={() => combobox.toggleDropdown()}
        >
          <IconFilter size={13} />
        </button>
      </Combobox.Target>
      <Combobox.Dropdown className={classes.filterDropdown} style={{ minWidth: w }}>
        <div>
          <Combobox.Options>
            {options.map((o) => (
              <Combobox.Option
                key={o.value || "any"}
                value={o.value}
                selected={selected.includes(o.value)}
                onClick={() => {
                  onToggle(o.value);
                  if (!multi) combobox.closeDropdown();
                }}
              >
                <Group gap={8} wrap="nowrap">
                  <Checkbox size="xs" readOnly checked={selected.includes(o.value)} style={{ pointerEvents: "none" }} tabIndex={-1} />
                  <span>{o.label}</span>
                </Group>
              </Combobox.Option>
            ))}
          </Combobox.Options>
        </div>
      </Combobox.Dropdown>
    </Combobox>
  );
}

export function StatusFilter({ filters, onChange, statuses }: FilterControlProps & { statuses: Status[] }) {
  return (
    <FilterMenu
      active={filters.statuses.length > 0}
      label="Status"
      multi
      w={180}
      options={statuses.map((s) => ({ value: s.id, label: s.name }))}
      selected={filters.statuses}
      onToggle={(v) => onChange({ ...filters, statuses: toggleInArray(filters.statuses, v) })}
    />
  );
}

export function GoalsFilter({ filters, onChange, goals }: FilterControlProps & { goals: Goal[] }) {
  return (
    <FilterMenu
      active={filters.goals.length > 0}
      label="Goals"
      multi
      w={180}
      options={goals.map((g) => ({ value: g.id, label: g.name }))}
      selected={filters.goals}
      onToggle={(v) => onChange({ ...filters, goals: toggleInArray(filters.goals, v) })}
    />
  );
}

export function PriorityFilter({ filters, onChange }: FilterControlProps) {
  return (
    <FilterMenu
      active={filters.priority.length > 0}
      label="Priority"
      multi
      w={120}
      options={[1, 2, 3, 4].map((p) => ({ value: String(p), label: `p${p}` }))}
      selected={filters.priority.map(String)}
      onToggle={(v) => onChange({ ...filters, priority: toggleInArray(filters.priority, Number(v)) })}
    />
  );
}

export function SizeFilter({ filters, onChange, sizes }: FilterControlProps & { sizes: Size[] }) {
  return (
    <FilterMenu
      active={filters.size.length > 0}
      label="Size"
      multi
      w={120}
      options={sizes.map((s) => ({ value: s.id, label: s.name }))}
      selected={filters.size}
      onToggle={(v) => onChange({ ...filters, size: toggleInArray(filters.size, v) })}
    />
  );
}

export function DueFilter({ filters, onChange }: FilterControlProps) {
  return (
    <FilterMenu
      active={filters.dueWindow !== null}
      label="Due"
      multi={false}
      w={140}
      options={DUE_OPTIONS}
      selected={[filters.dueWindow ?? ""]}
      onToggle={(v) => onChange({ ...filters, dueWindow: (v === "" ? null : v) as DueWindow })}
    />
  );
}

const PROGRESS_OPTIONS = [
  { value: "", label: "Any progress" },
  { value: "untouched", label: "Untouched (0 done)" },
  { value: "started", label: "Started (some done)" },
  { value: "complete", label: "Complete (all done)" },
];

export function ProgressFilter({ filters, onChange }: FilterControlProps) {
  return (
    <FilterMenu
      active={filters.progressWindow !== null}
      label="Progress"
      multi={false}
      w={170}
      options={PROGRESS_OPTIONS}
      selected={[filters.progressWindow ?? ""]}
      onToggle={(v) => onChange({ ...filters, progressWindow: (v === "" ? null : v) as ProgressWindow })}
    />
  );
}

const SPAN_OPTIONS = [
  { value: "", label: "Any span" },
  { value: "overdue", label: "Ending overdue" },
  { value: "today", label: "Ends today" },
  { value: "week", label: "Ends this week" },
  { value: "none", label: "No span" },
];

export function SpanFilter({ filters, onChange }: FilterControlProps) {
  return (
    <FilterMenu
      active={filters.spanWindow !== null}
      label="Span"
      multi={false}
      w={150}
      options={SPAN_OPTIONS}
      selected={[filters.spanWindow ?? ""]}
      onToggle={(v) => onChange({ ...filters, spanWindow: (v === "" ? null : v) as DueWindow })}
    />
  );
}

export function InboxFilter({ filters, onChange }: FilterControlProps) {
  const [open, setOpen] = useState(false);
  const combobox = useCombobox({ onDropdownClose: () => setOpen(false), onDropdownOpen: () => setOpen(true) });
  return (
    <Combobox
      store={combobox}
      withinPortal
      position="bottom-start"
      shadow="md"
      middlewares={{ flip: true, shift: true, size: false }}
    >
      <Combobox.Target>
        <button
          aria-label="Filter Inbox"
          data-testid="filter-inbox"
          className={classes.headerBtn}
          style={{ color: filters.inboxOnly ? "var(--mantine-primary-color-6)" : undefined }}
          onClick={() => combobox.toggleDropdown()}
        >
          <IconFilter size={13} />
        </button>
      </Combobox.Target>
      {open && (
        <Combobox.Dropdown className={classes.filterDropdown} style={{ minWidth: 190 }}>
          <div style={{ padding: 4 }}>
            <Checkbox
              size="xs"
              label="Only untriaged captures"
              checked={filters.inboxOnly}
              onChange={(e) => onChange({ ...filters, inboxOnly: e.currentTarget.checked })}
              data-testid="filter-inbox-only"
            />
          </div>
        </Combobox.Dropdown>
      )}
    </Combobox>
  );
}
