import { Group } from "@mantine/core";
import { HomeView } from "@/components/HomeView";
import { ScheduleSection } from "@/components/ScheduleSection";
import { UndoRedoButtons } from "@/components/UndoRedoButtons";
import { useTaskActions } from "@/lib/taskActions";
import { useIntervals, useNextUp, useSizes, useStatuses, useTasks } from "@/lib/store";

// Home: TreePage/KanbanPage's composition over the store. The ladder
// arrives server-ordered (next-up at bootstrap, reconciled after
// every write); the page owns the gesture wiring — sweep-aware complete
// (hence the prompt mount), title → deep edit, and the page-level
// undo/redo pair (session history is chrome-wide — Ctrl+Z works on every
// view). Capture is deliberately absent: the composer is the header.
export default function HomePage() {
  const nextUp = useNextUp();
  // First-run detection: no tasks AT ALL — distinct from a settled
  // account whose ladder is simply empty (all done or on hold).
  const firstRun = useTasks().length === 0;
  const sizes = useSizes();
  const statuses = useStatuses();
  const intervals = useIntervals();
  const actions = useTaskActions();

  return (
    <div data-testid="page-home" className="fill-column">
      <Group gap="md" align="center" mb="xs" justify="flex-end">
        <UndoRedoButtons />
      </Group>
      <div className="fill-column">
        <HomeView
          nextUp={nextUp}
          firstRun={firstRun}
          sizes={sizes}
          statuses={statuses}
          intervals={intervals}
          actions={{ onOpenEdit: actions.editDetails }}
          schedule={<ScheduleSection />}
        />
      </div>
    </div>
  );
}
