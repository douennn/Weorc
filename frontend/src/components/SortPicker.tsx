import { ActionIcon, Group, Menu, Text } from "@mantine/core";
import { IconArrowDown, IconArrowUp, IconArrowsSort, IconArrowsUpDown, IconCheck } from "@tabler/icons-react";
import { NEXT_UP_SORTS, type NextUpSort, type NextUpSortKey } from "@/lib/nextUpSort";

// SortPicker: the sort button + menu — one component, two homes (the
// Next-up heading, the kanban toolbar). The HOST owns the state (transient
// per session — the view owns display order); this owns the interaction
// ruling: null = the ladder, a fresh key opens at its canonical direction,
// and re-picking the ACTIVE key flips it. testidPrefix/label keep each
// home's pins distinct ("Sort next-up: …" vs "Sort kanban: …").
interface SortPickerProps {
  sort: NextUpSort | null;
  /** null = back to the ladder (the default). */
  onChange: (sort: NextUpSort | null) => void;
  testidPrefix?: string;
  label?: string;
}

export function SortPicker({ sort, onChange, testidPrefix = "next-up-sort", label = "next-up" }: SortPickerProps) {
  const pick = (key: NextUpSortKey) =>
    onChange(sort?.key === key ? { key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" });

  return (
    <Menu withinPortal position="bottom-end" shadow="md" width={210}>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          size="sm"
          color={sort ? "teal" : "gray"}
          data-testid={testidPrefix}
          aria-label={
            sort
              ? `Sort ${label}: ${NEXT_UP_SORTS.find((s) => s.key === sort.key)!.label} — ${
                  sort.dir === "asc" ? NEXT_UP_SORTS.find((s) => s.key === sort.key)!.asc : NEXT_UP_SORTS.find((s) => s.key === sort.key)!.desc
                }`
              : `Sort ${label}: ladder order`
          }
        >
          {sort === null ? (
            <IconArrowsSort size={16} />
          ) : sort.dir === "asc" ? (
            <IconArrowUp size={16} />
          ) : (
            <IconArrowDown size={16} />
          )}
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Sort by</Menu.Label>
        <Menu.Item
          data-testid={`${testidPrefix}-ladder`}
          leftSection={sort === null ? <IconCheck size={14} /> : <span style={{ width: 14 }} />}
          onClick={() => onChange(null)}
        >
          Ladder (default)
        </Menu.Item>
        <Menu.Divider />
        {NEXT_UP_SORTS.map((s) => {
          const active = sort?.key === s.key;
          const dir = active ? sort!.dir : "asc";
          return (
            <Menu.Item
              key={s.key}
              data-testid={`${testidPrefix}-${s.key}`}
              data-dir={dir}
              title={active ? "Click to flip direction" : undefined}
              leftSection={active ? <IconCheck size={14} /> : <span style={{ width: 14 }} />}
              rightSection={
                active ? (
                  <Group gap={4} wrap="nowrap">
                    <Text size="xs" c="dimmed">
                      {dir === "asc" ? s.asc : s.desc}
                    </Text>
                    {/* The flip glyph: the row's words show WHERE
                        it reads now; this says it can change. */}
                    <IconArrowsUpDown size={14} />
                  </Group>
                ) : undefined
              }
              onClick={() => pick(s.key)}
            >
              {s.label}
            </Menu.Item>
          );
        })}
      </Menu.Dropdown>
    </Menu>
  );
}
