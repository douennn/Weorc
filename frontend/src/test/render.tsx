import { render } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { RouterProvider, createMemoryRouter, type RouteObject } from "react-router";
import { resetStore } from "@/lib/store";
import { LocaleDatesProvider } from "@/components/LocaleDatesProvider";
import { resetLocale } from "@/lib/locale";
import { resetViewPrefs } from "@/lib/viewPrefs";
import { theme } from "@/theme";

// Data-router test harness. Hand-rolling a router in a test is banned — everything goes
// through these two seams so guard, loader and redirect behavior is exercised the real way; the provider stack mirrors main.tsx (MantineProvider outside RouterProvider), and the stores are module-level so every render starts fresh and un-bootstrapped, with view-prefs re-read from the stubbed storage (one test's widths never leak into the next).

function createTestRouter(routes: RouteObject[], initialEntries: string[] = ["/"]) {
  resetStore();
  resetViewPrefs();
  resetLocale();
  return createMemoryRouter(routes, { initialEntries });
}

export function renderWithRouter(routes: RouteObject[], initialEntries: string[] = ["/"]) {
  const router = createTestRouter(routes, initialEntries);
  const view = render(
    // env="test" is Mantine's documented test switch: it disables transitions and the
    // floating-ui referenceHidden rule, which in jsdom (zero-size rects) marks every dropdown hidden from role queries.
    <MantineProvider theme={theme} env="test">
      <LocaleDatesProvider>
        <Notifications position="bottom-center" />
        <RouterProvider router={router} />
      </LocaleDatesProvider>
    </MantineProvider>,
  );
  return { ...view, router };
}
