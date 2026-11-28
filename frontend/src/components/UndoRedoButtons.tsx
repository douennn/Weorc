import { Button } from "@mantine/core";
import { useUndo } from "@/lib/undo";

// The visible undo/redo affordance — the page toolbars and the edit modal's
// header are this one pair. The Ctrl+Z / Ctrl+Shift+Z hotkeys are chrome-wide
// (AppShell's listener); these buttons are the on-screen affordance. The
// prefix keeps the suites' per-surface pins (page-undo vs edit-undo)
// distinguishable.
export function UndoRedoButtons({ testidPrefix = "page" }: { testidPrefix?: string }) {
  const { canUndo, canRedo, undo, redo } = useUndo();
  return (
    <>
      <Button
        size="xs"
        variant="subtle"
        onClick={() => void undo()}
        disabled={!canUndo}
        data-testid={`${testidPrefix}-undo`}
      >
        Undo
      </Button>
      <Button
        size="xs"
        variant="subtle"
        onClick={() => void redo()}
        disabled={!canRedo}
        data-testid={`${testidPrefix}-redo`}
      >
        Redo
      </Button>
    </>
  );
}
