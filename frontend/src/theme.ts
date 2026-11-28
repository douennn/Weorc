import { createTheme } from "@mantine/core";

// Mantine's built-in teal scale already carries open-color's teal values byte
// for byte, so the theme picks the primary rather than constructing a palette.
//
// primaryShade is pinned instead of inherited so both ends of the scale are
// explicit: light 6 (Mantine's own default) and dark 8 — the value a future
// dark scheme would start from rather than inherit silently.
//
// autoContrast follows from the arithmetic: white on teal-6 is 2.55:1, which
// fails WCAG AA, while black on it is 8.23:1. The flag picks filled text by
// luminance, so it also fixes the filled orange/green/cyan badges, and leaves
// red alone — it sits below the luminance threshold, where white is already
// the right answer.
export const theme = createTheme({
  primaryColor: "teal",
  primaryShade: { light: 6, dark: 8 },
  autoContrast: true,
});
