import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { RouterProvider, createHashRouter } from "react-router";
import "@mantine/core/styles.css";
import "@mantine/dates/styles.css";
import "@mantine/notifications/styles.css";
import "./app.css";
import { routes } from "./routes";
import { theme } from "./theme";

// The router is created once, outside the React tree (react-router v8 rule).
// Hash mode is wails' recommended routing (v3 routing guide): the stock
// asset server serves "/" and real assets only — no history fallback — so
// every navigation and reload requests "/" and the fragment carries the
// route.
const router = createHashRouter(routes);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MantineProvider theme={theme}>
      <Notifications position="bottom-center" />
      <RouterProvider router={router} />
    </MantineProvider>
  </StrictMode>,
);
