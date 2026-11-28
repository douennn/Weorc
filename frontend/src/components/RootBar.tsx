import { Alert, Button, Group, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import type { TaskRecord } from "@/lib/types";
import { BreadcrumbNav } from "@/components/BreadcrumbNav";

interface RootBarProps {
  /** The URL's root id — the raw address, before resolution. */
  rootId: string | null;
  /** The resolved path from home to the root; empty when unrooted OR when
   * the root does not resolve (see `resolving`). */
  path: TaskRecord[];
  /** False when the URL names a task the load does not contain. */
  resolving: boolean;
  /** Sets or clears the root. null = the full world. */
  onRoot: (id: string | null) => void;
  /** Dismisses the stale-root notice (and the stale param with it). */
  onDismissStale?: () => void;
}

// RootBar: the view's root state, and the way out of each. One component
// carries all three, because the failure this feature first read as missing
// was invisibility from the UNROOTED state — and that is solved by the
// row's root button, not by anything here.
//
// - Unrooted: the trail with Home alone. It shares the rooted layout, so
//   nothing jumps when the view becomes rooted, and it IS the exit.
// - Rooted: the ancestor trail. Home is the way back; each ancestor crumb
//   steps the view up one level, which a single title plus an exit button
//   could not do without leaving the subtree entirely.
// - Stale: the URL names a task that is gone, so the view fell back to the
//   full world and says so. Dismissing is also the way back.
export function RootBar({ rootId, path, resolving, onRoot, onDismissStale }: RootBarProps) {
  if (rootId && !resolving) {
    return (
      <Alert
        icon={<IconAlertTriangle size={14} />}
        color="yellow"
        variant="light"
        data-testid="root-stale"
        title="That task is no longer available"
      >
        <Group justify="space-between" align="center">
          <Text size="sm">Showing the full tree instead.</Text>
          <Button size="xs" variant="light" onClick={() => onDismissStale?.()} data-testid="root-stale-dismiss">
            Back to full tree
          </Button>
        </Group>
      </Alert>
    );
  }

  // Unrooted renders the same trail with no ancestors: Home alone. Sharing
  // the component keeps the two states visually identical, so rooting or
  // unrooting shifts nothing on the page.
  return <BreadcrumbNav path={path} onRoot={onRoot} />;
}
