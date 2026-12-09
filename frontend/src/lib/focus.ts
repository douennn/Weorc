import { useEffect, type RefObject } from "react";

// Mantine's row Menu returns focus to its trigger 10ms after it closes
// (use-focus-return's setTimeout), and that lands AFTER the modal's own
// [data-autofocus] pass — so a modal opened from the menu keeps the
// TRIGGER's focus instead of its autofocused input. (Opening from a
// non-menu trigger has no such race; a modal closing into another modal
// cancels its pending return on unmount.) Re-focus once the late return
// has settled: 30ms is comfortably past the menu's 10ms and imperceptible
// to a person. Every title input in a modal needs this, so the mechanism
// lives in one place.
export function useRefocusOnOpen(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const timer = window.setTimeout(() => ref.current?.focus({ preventScroll: true }), 30);
    return () => window.clearTimeout(timer);
  }, [ref]);
}

// The Escape/blur collapse the board header's add-forms share — Escape
// always closes; a blur closes only an EMPTY draft (clicking away with a
// half-typed title would silently lose it, while an empty input is just
// an unclosed affordance).
export function addFormCollapse(draft: string, close: () => void) {
  return {
    onKeyDown: (e: { key: string }) => {
      if (e.key === "Escape") close();
    },
    onBlur: () => {
      if (draft.trim() === "") close();
    },
  };
}
