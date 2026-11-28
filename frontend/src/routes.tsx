import { redirect, type RouteObject } from "react-router";
import RootLayout from "@/layouts/RootLayout";
import AppShell from "@/layouts/AppShell";
import RootErrorBoundary from "@/components/RootErrorBoundary";
import ViewErrorBoundary from "@/components/ViewErrorBoundary";
import { bootstrapLoader } from "@/lib/dataset";
import HomePage from "@/pages/HomePage";
import TreePage from "@/pages/TreePage";
import KanbanPage from "@/pages/KanbanPage";
import GoalsPage from "@/pages/GoalsPage";
import SettingsPage from "@/pages/SettingsPage";

// The route table. Groups are layout nesting only. Route ids are explicit
// (don't rely on auto-ids) — stable anchors for test probes and error
// boundaries.
export const routes: RouteObject[] = [
  {
    id: "root",
    path: "/",
    Component: RootLayout,
    ErrorBoundary: RootErrorBoundary,
    // Initial-load pending UI: one dataset
    // load is the first thing worth pending on. Root-only by router rule —
    // a HydrateFallback on a child route is ignored during hydration.
    HydrateFallback: () => (
      <main role="status" style={{ padding: "2rem" }}>
        <p>Loading…</p>
      </main>
    ),
    children: [
      // Views — under the chrome layout (App shell fills it).
      // The layout loader awaits the store's one-time bootstrap:
      // one load shared by every view, then instant store reads.
      {
        id: "shell",
        Component: AppShell,
        loader: bootstrapLoader,
        children: [
          // Each view carries its own boundary so a throw in one view leaves
          // the shell — sidebar, capture bar, navigation — standing.
          // Deliberately NOT on the shell route: a boundary there would
          // replace that very chrome, and it would catch the shell's own
          // loader failure instead of the root boundary, which is where a
          // refused bootstrap belongs.
          { id: "home", path: "home", Component: HomePage, ErrorBoundary: ViewErrorBoundary },
          { id: "tree", path: "tree", Component: TreePage, ErrorBoundary: ViewErrorBoundary },
          { id: "kanban", path: "kanban", Component: KanbanPage, ErrorBoundary: ViewErrorBoundary },
          { id: "goals", path: "goals", Component: GoalsPage, ErrorBoundary: ViewErrorBoundary },
          // Split off the entry: the chart stack (recharts via
          // @mantine/charts) is reachable only here, and the entry drops
          // ~29% raw / ~28% gzip without it. The `.then` mapping is not
          // optional — a bare `import()` does not satisfy react-router's
          // route-module type, which wants a `Component` key rather than a
          // default export.
          {
            id: "performance",
            path: "performance",
            lazy: () => import("@/pages/PerformancePage").then((m) => ({ Component: m.default })),
            ErrorBoundary: ViewErrorBoundary,
          },
          // Settings is not a rooted view: no ?root= riding, plain path.
          { id: "settings", path: "settings", Component: SettingsPage, ErrorBoundary: ViewErrorBoundary },
        ],
      },
      { id: "index", index: true, loader: () => redirect("/home") },
      { id: "catch-all", path: "*", loader: () => redirect("/home") },
    ],
  },
];
