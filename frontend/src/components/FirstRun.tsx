import { type ReactNode } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { IconListTree } from "@tabler/icons-react";

// FirstRun: the empty first-visit welcome — one invitation instead of
// either the removed wall-of-tutorial text or a bare dimmed line. The
// defaults are the task flavor (Home's Next-up, the tree's table body);
// the goals page overrides them (its CTA opens the create modal, its id
// stays goals-empty). Once any record exists, each view's ordinary empty
// copy takes over ("Nothing ready…", "No tasks match.").
interface FirstRunProps {
  icon?: ReactNode;
  title?: string;
  line?: string;
  cta?: string;
  /** What the CTA does — defaults to focusing the capture bar, which
   * lives in the app chrome on every route. */
  onCta?: () => void;
  /** Surface pin — the goals page keeps its long-standing goals-empty id. */
  testid?: string;
}

function focusCaptureBar(): void {
  document.querySelector<HTMLTextAreaElement>('[data-testid="quick-add-textarea"]')?.focus();
}

export function FirstRun({ icon, title, line, cta, onCta, testid = "first-run" }: FirstRunProps) {
  return (
    <Stack align="center" gap={6} py="md" data-testid={testid}>
      {icon ?? <IconListTree size={28} stroke={1.5} style={{ color: "var(--mantine-color-dimmed)" }} />}
      <Text fw={600} size="sm">
        {title ?? "No tasks yet"}
      </Text>
      <Text size="sm" c="dimmed" ta="center">
        {line ?? "Type your first task in the bar above and press Enter."}
      </Text>
      <Button size="xs" variant="light" mt={4} onClick={onCta ?? focusCaptureBar} data-testid="first-run-add">
        {cta ?? "Add your first task"}
      </Button>
    </Stack>
  );
}
