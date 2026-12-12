import { createTheme } from "@mantine/core";

// Mantine's built-in teal scale already carries open-color's teal values byte for byte (the
// theme picks the primary rather than constructing a palette); primaryShade is pinned so both ends are explicit (light 6, dark 8) rather than inherited silently, and autoContrast follows from the arithmetic: white on teal-6 is 2.55:1 (fails WCAG AA) while black is 8.23:1 — the flag picks filled text by luminance, fixing the filled orange/green/cyan badges and leaving red alone where white is already right.
export const theme = createTheme({
  primaryColor: "teal",
  primaryShade: { light: 6, dark: 8 },
  autoContrast: true,
});
