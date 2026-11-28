import { Text } from "@mantine/core";

// The dimmed em-dash a cell shows when it holds no value — shared by the
// row's display cells and the cell editors. It lives apart from both
// because fast-refresh wants component modules to export only components.
export const unset = (
  <Text size="sm" c="dimmed">
    —
  </Text>
);
