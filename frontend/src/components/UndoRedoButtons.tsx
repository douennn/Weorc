import { Button } from "@mantine/core";
import { useUndo } from "@/lib/undo";

// The visible undo/redo affordance — the page toolbars and the edit modal's header are this
// one pair (the Ctrl+Z hotkeys are chrome-wide; these are the on-screen affordance), and the prefix keeps the suites' per-surface pins distinguishable.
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
