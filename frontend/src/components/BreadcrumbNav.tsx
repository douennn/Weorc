import { Anchor, Breadcrumbs, Group, Text } from "@mantine/core";
import { IconHome } from "@tabler/icons-react";
import type { TaskRecord } from "@/lib/types";

interface BreadcrumbNavProps {
  /** Path from home to the root, inclusive; empty when unrooted. */
  path: TaskRecord[];
  /** Sets or clears the root. null = the full world. */
  onRoot: (id: string | null) => void;
}

// BreadcrumbNav: the ancestor trail on a rooted tree — Home resets the root,
// each ancestor crumb re-roots the view at that node, the current root is
// bold and inert. Crumbs are text only: the hold labels live on rows and
// cards, never here — a trail that badges some crumbs and not others reads
// as inconsistent. Renders in the page above the table.
export function BreadcrumbNav({ path, onRoot }: BreadcrumbNavProps) {
  return (
    <Breadcrumbs data-testid="breadcrumb-nav" separator="/">
      <Anchor component="button" type="button" size="sm" onClick={() => onRoot(null)} data-testid="breadcrumb-home">
        <Group gap={4}>
          <IconHome size={14} />
          <Text size="sm">Home</Text>
        </Group>
      </Anchor>
      {path.map((crumb, i) =>
        i === path.length - 1 ? (
          <Text key={crumb.id} size="sm" fw={700} data-testid="breadcrumb-root">
            {crumb.title}
          </Text>
        ) : (
          <Anchor
            key={crumb.id}
            component="button"
            type="button"
            size="sm"
            onClick={() => onRoot(crumb.id)}
            data-testid={`breadcrumb-${crumb.id}`}
          >
            {crumb.title}
          </Anchor>
        ),
      )}
    </Breadcrumbs>
  );
}
