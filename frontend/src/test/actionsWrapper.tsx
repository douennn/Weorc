import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { MantineProvider } from "@mantine/core";
import { TaskActionsScope } from "@/components/TaskActionsScope";

// A hook test needs the adapter the app actually mounts: the same scope, in a
// router of its own, so `useTaskActions()` resolves from context and the two
// modals the scope drives exist exactly as they do in production. Handing the
// hook a bare context value instead would test an instance production never
// creates.
export function ActionsWrapper({ children }: { children: ReactNode }) {
  return (
    <MantineProvider env="test">
      <MemoryRouter>
        <TaskActionsScope>{children}</TaskActionsScope>
      </MemoryRouter>
    </MantineProvider>
  );
}
