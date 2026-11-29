import { render } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { RouterProvider, createMemoryRouter, type RouteObject } from "react-router";
import { resetStore } from "@/lib/store";
import { resetViewPrefs } from "@/lib/viewPrefs";
import { theme } from "@/theme";

// Data-router test harness. Hand-rolling a router
// in a test is banned — everything goes through these two seams so guard,
// loader, and redirect behavior is always exercised the real way. The
// provider stack mirrors main.tsx (MantineProvider outside RouterProvider).
// The task-state store is module-level, so every render starts
// from a fresh, un-bootstrapped store — same as a fresh page load. The
// view-prefs store is module-level for the same reason: re-read it from
// whatever storage this test stubbed, so one test's column widths never
// leak into the next.

function createTestRouter(routes: RouteObject[], initialEntries: string[] = ["/"]) {
  resetStore();
  resetViewPrefs();
  return createMemoryRouter(routes, { initialEntries });
}

export function renderWithRouter(routes: RouteObject[], initialEntries: string[] = ["/"]) {
  const router = createTestRouter(routes, initialEntries);
  const view = render(
    // env="test" is Mantine's documented test switch: it disables
    // transitions and the floating-ui referenceHidden rule, which in jsdom
    // (zero-size rects) marks every dropdown hidden from role queries.
    <MantineProvider theme={theme} env="test">
      <Notifications position="bottom-center" />
      <RouterProvider router={router} />
    </MantineProvider>,
  );
  return { ...view, router };
}
