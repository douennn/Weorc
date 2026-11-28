import { useEffect, useRef } from "react";
import { TextInput } from "@mantine/core";
import { IconSearch } from "@tabler/icons-react";

// The views' search box (tree + kanban). Title-only
// substring per the locked design; Ctrl+F focuses it
// while the view is mounted. The filtering itself is view math
// (lib/table.matchesQuery / flattenVisible) — this component is the input.
export function SearchBox({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        ref.current?.focus();
        ref.current?.select();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <TextInput
      ref={ref}
      size="xs"
      w={260}
      leftSection={<IconSearch size={13} />}
      rightSection={
        value ? (
          <button
            onClick={() => onChange("")}
            aria-label="Clear search"
            data-testid="tree-search-clear"
            className="icon-btn"
          >
            ×
          </button>
        ) : undefined
      }
      placeholder="Search tasks…  (Ctrl+F)"
      value={value}
      onChange={(e) => onChange(e.currentTarget.value)}
      aria-label="Search tasks"
      data-testid="tree-search"
    />
  );
}
