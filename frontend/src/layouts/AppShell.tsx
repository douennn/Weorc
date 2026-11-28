import { Alert, AppShell as MantineAppShell, Group, Text, UnstyledButton } from "@mantine/core";
import { useEffect, useState } from "react";
import { NavLink, Outlet, useSearchParams } from "react-router";
import {
  IconChartBar,
  IconHome,
  IconLayoutKanban,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconListTree,
  IconSettings,
  IconTarget,
  IconWifiOff,
} from "@tabler/icons-react";
import { safeStorage } from "@/lib/prefsStorage";
import { startConnectionWatch, useConnection } from "@/lib/connection";
import { startUpdaterWatch } from "@/lib/updater";
import { useUndo } from "@/lib/undo";
import { QuickAddComposer } from "@/components/QuickAddComposer";
import { TaskActionsScope } from "@/components/TaskActionsScope";
import classes from "./AppShell.module.css";

// The app chrome (standing directive: shared chrome lives in layouts/,
// never inline in pages). Navigation is the left sidebar — the NavbarSimple
// pattern — which deliberately replaced the earlier top header switcher.
//
// The header's occupant is the INLINE capture composer — the prototype's
// "capture beats ceremony" lock, sticky at the top of every screen. Not a
// modal, not a button: the input bar itself, always visible. The header's
// fixed position gives the stickiness for free; layout nesting decides
// visibility — every view. Breadcrumbs mount
// later, when a view has something to say.
//
// An always-mounted bar has nothing to open or close, so there is no modal
// open-state; a page that needs to reach into the composer would motivate a
// shared store then.
//
// Route grouping is layout nesting only — this shell carries no guard
// logic; there is no auth to guard.
//
// The sidebar collapses to an icon rail: an icon-only toggle swaps the width
// and hides the labels, keeping the icons. Expanded, the toggle sits beside
// the wordmark in the top row; collapsed, the wordmark shortens to "W" and
// the toggle moves to its own centered row beneath it (the rail is too narrow
// for both side by side). Collapsed state persists across visits: one versioned
// localStorage key, hydrated at mount, corrupt/absent falls back to expanded,
// private-mode failures degrade to session-only.

const NAV_COLLAPSE_KEY = "weorc.nav.v1";

function loadCollapsed(): boolean {
  try {
    return safeStorage()?.getItem(NAV_COLLAPSE_KEY) === "true";
  } catch {
    return false;
  }
}

function saveCollapsed(collapsed: boolean): void {
  try {
    safeStorage()?.setItem(NAV_COLLAPSE_KEY, String(collapsed));
  } catch {
    // Private mode or quota: the preference stays session-only, never fatal.
  }
}

const VIEWS = [
  { to: "/home", label: "Home", Icon: IconHome },
  { to: "/tree", label: "Tree", Icon: IconListTree },
  { to: "/kanban", label: "Kanban", Icon: IconLayoutKanban },
  { to: "/goals", label: "Goals", Icon: IconTarget },
  // Last on purpose: Performance reads over the other views rather than
  // being one of them (docs/weorc-ui.md §11).
  { to: "/performance", label: "Performance", Icon: IconChartBar },
] as const;

export default function AppShell() {
  const [searchParams] = useSearchParams();
  const connectionLost = useConnection((s) => s.lost);
  // The rooted views pin across the switcher: a ?root= in the URL rides the
  // view links, so tree → kanban round trips keep the same world (the
  // prototype's shared-root habit, expressed through the URL).
  const root = searchParams.get("root");
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  useEffect(() => {
    saveCollapsed(collapsed);
  }, [collapsed]);

  // Undo/redo (Ctrl+Z / Ctrl+Shift+Z): session-scoped stacks, wired at the
  // chrome layer so the hotkey works on every screen (global, no
  // toast) — except in text fields, which keep native text undo (the
  // composer textarea and the edit modal's inputs live under this listener).
  const { undo: runUndo, redo: runRedo } = useUndo();
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        const target = e.target as HTMLElement | null;
        const editable =
          target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable;
        if (editable) return;
        e.preventDefault();
        if (e.shiftKey) void runRedo();
        else void runUndo();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [runUndo, runRedo]);

  // The backend watch lives as long as the chrome does: one ping loop for
  // the whole session, stopped when the shell unmounts.
  useEffect(() => startConnectionWatch(), []);

  // The updater watch is the same shape: one subscription set for the
  // session (the host runs the checks itself — launch and re-check).
  useEffect(() => startUpdaterWatch(), []);

  // Icon-only in both states; the accessible name comes from aria-label,
  // so no visible "Collapse" text is needed.
  const toggle = (
    <UnstyledButton
      className={classes.link}
      data-testid="nav-collapse"
      aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
      aria-expanded={!collapsed}
      onClick={() => setCollapsed((c) => !c)}
    >
      {collapsed ? (
        <IconLayoutSidebarLeftExpand className={classes.linkIcon} stroke={1.5} />
      ) : (
        <IconLayoutSidebarLeftCollapse className={classes.linkIcon} stroke={1.5} />
      )}
    </UnstyledButton>
  );

  return (
    <MantineAppShell
      padding="md"
      navbar={{ width: collapsed ? 72 : 260, breakpoint: "sm" }}
      data-testid="app-shell"
    >
      <MantineAppShell.Navbar
        data-testid="app-navbar"
        data-collapsed={collapsed || undefined}
        p={collapsed ? "xs" : "md"}
      >
        {/* Rail: "W" alone on the top row, the toggle on its own centered row
            beneath it — 72px is too narrow to hold both side by side. */}
        {collapsed ? (
          <>
            <Group mb="xs" px="xs" justify="center" wrap="nowrap">
              <Text fw={700} size="lg">
                W
              </Text>
            </Group>
            <Group mb="lg" justify="center">
              {toggle}
            </Group>
          </>
        ) : (
          <Group mb="lg" px="xs" justify="space-between" wrap="nowrap">
            <Text fw={700} size="lg">
              Weorc
            </Text>
            {toggle}
          </Group>
        )}

        {/* The views ride Mantine's grow Section: its flex-grow is what
            pins the section after it to the navbar's bottom. */}
        <MantineAppShell.Section grow className={classes.navbarMain}>
          {VIEWS.map(({ to, label, Icon }) => (
            <NavLink
              key={to}
              to={root ? `${to}?root=${encodeURIComponent(root)}` : to}
              title={label}
              data-testid={`nav-${label.toLowerCase()}`}
              className={({ isActive }) =>
                isActive ? `${classes.link} ${classes.linkActive}` : classes.link
              }
            >
              <Icon className={classes.linkIcon} stroke={1.5} />
              {/* Hidden, not unmounted, so the link keeps its accessible name
                  when collapsed; the icon alone would be nameless. */}
              <span className={classes.linkLabel}>{label}</span>
            </NavLink>
          ))}
        </MantineAppShell.Section>
        {/* Settings is not a world view: it never rides ?root= (the
            rooted views' contract), so it lives in its own bottom section —
            below and separated from the group. Future settings sections join
            it here. */}
        <MantineAppShell.Section className={classes.settingsGroup}>
          <NavLink
            to="/settings"
            title="Settings"
            data-testid="nav-settings"
            className={({ isActive }) =>
              isActive ? `${classes.link} ${classes.linkActive}` : classes.link
            }
          >
            <IconSettings className={classes.linkIcon} stroke={1.5} />
            <span className={classes.linkLabel}>Settings</span>
          </NavLink>
        </MantineAppShell.Section>

      </MantineAppShell.Navbar>

      <MantineAppShell.Main data-testid="app-main" className={classes.appMain}>
        {/* The capture bar IS the header — always visible, sticky at the top
            of the scroll area on every screen (the prototype's sticky-div
            shape; Mantine's AppShell.Header takes a fixed height that would
            clip the chips/summary). No button, no modal. */}
        <div data-testid="app-header" className={classes.captureBar}>
          {connectionLost && (
            <Alert
              icon={<IconWifiOff size={14} />}
              color="red"
              variant="light"
              title="Connection lost"
              mb="xs"
              data-testid="connection-lost"
            >
              <Text size="sm">
                Can&apos;t reach the server — showing the last data it loaded. Reconnecting
                automatically.
              </Text>
            </Alert>
          )}
          <QuickAddComposer />
        </div>
        {/* One adapter, one sweep prompt, one edit host for every view —
            the scope outlives the pages, so an open modal survives a view
            change instead of being unmounted with it. */}
        <TaskActionsScope>
          <Outlet />
        </TaskActionsScope>
      </MantineAppShell.Main>
    </MantineAppShell>
  );
}
