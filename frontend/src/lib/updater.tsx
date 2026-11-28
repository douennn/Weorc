import { create } from "zustand";
import { Events, Updater } from "@wailsio/runtime";
import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";

// The SPA's half of the shipped updater (internal/updatecheck). The host
// runs every check — on launch, and when the Settings row asks — because
// the JS runtime exposes updater events and no updater call; this module
// subscribes to the host's events and drives the two user actions back
// through the same bus. Server mode never configures the updater, so
// every subscription there stays inert (the e2e suite runs server-tag).

// Mirrors updatecheck.RecheckEvent (Go) — the event-name seam has no
// generated path.
export const RECHECK_EVENT = "weorc:updater:recheck";

interface UpdaterState {
  /** The version the host's check found, once it has. */
  available: string | null;
  /** Download + verification finished; a restart applies it. */
  ready: boolean;
  set: (patch: Partial<Pick<UpdaterState, "available" | "ready">>) => void;
}

export const useUpdater = create<UpdaterState>()((set) => ({
  available: null,
  ready: false,
  set: (patch) => set(patch),
}));

// A failed check stays silent until the user has asked for the flow:
// until releases exist, every launch would otherwise toast an error.
let userAsked = false;

export function installUpdate(): void {
  userAsked = true;
  void Events.Emit(Updater.Events.User.Install);
}

export function restartUpdate(): void {
  void Events.Emit(Updater.Events.User.Restart);
}

export function recheckForUpdates(): void {
  userAsked = true;
  void Events.Emit(RECHECK_EVENT);
}

let watching = false;

/** Subscribes the SPA to the host's updater events; AppShell owns the call. */
export function startUpdaterWatch(): void {
  if (watching) return;
  watching = true;

  Events.On(Updater.Events.UpdateAvailable, (e) => {
    const version: string = e.data?.version ?? "a new version";
    useUpdater.getState().set({ available: version });
    notifications.show({
      id: "update-available",
      color: "teal",
      title: "Update available",
      autoClose: false,
      withCloseButton: true,
      message: (
        <Group gap="xs" wrap="nowrap">
          <Text size="sm">Weorc {version} is ready to download.</Text>
          <Button size="xs" variant="light" onClick={installUpdate} data-testid="update-install">
            Install
          </Button>
        </Group>
      ),
    });
  });

  Events.On(Updater.Events.UpdateReady, () => {
    useUpdater.getState().set({ ready: true });
    notifications.show({
      id: "update-ready",
      color: "teal",
      title: "Update ready",
      autoClose: false,
      withCloseButton: true,
      message: (
        <Group gap="xs" wrap="nowrap">
          <Text size="sm">Restart to apply the update.</Text>
          <Button size="xs" variant="light" onClick={restartUpdate} data-testid="update-restart">
            Restart
          </Button>
        </Group>
      ),
    });
  });

  Events.On(Updater.Events.Error, (e) => {
    // The launch check against a not-yet-existing releases repo is
    // expected; only failures the user asked for are surfaced.
    if (!userAsked) return;
    notifications.show({ color: "red", message: e.data?.message || "Update failed" });
  });
}

/** Test seam: subscriptions and state back to zero. */
export function resetUpdater(): void {
  watching = false;
  userAsked = false;
  useUpdater.getState().set({ available: null, ready: false });
}

export type SimulatedHostEvent = "available" | "ready" | "error";

// Development-only: replay a host event through the same bus the real
// ones arrive on, so the flow can be viewed before releases exist. The
// guard is a build-time constant — production strips this path (the
// Settings row hides its simulator on the same condition).
export function simulateHostEvent(state: SimulatedHostEvent): void {
  if (!import.meta.env.DEV) return;
  const bus = (window as { _wails?: { dispatchWailsEvent?: (e: unknown) => void } })._wails;
  const events =
    state === "available"
      ? { name: Updater.Events.UpdateAvailable, data: { version: "9.9.9" } }
      : state === "ready"
        ? { name: Updater.Events.UpdateReady, data: { version: "9.9.9" } }
        : { name: Updater.Events.Error, data: { stage: "check", message: "Simulated update failure", provider: "dry-run" } };
  bus?.dispatchWailsEvent?.(events);
}
