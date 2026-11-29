import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifications } from "@mantine/notifications";
import {
  RECHECK_EVENT,
  installUpdate,
  recheckForUpdates,
  resetUpdater,
  restartUpdate,
  simulateHostEvent,
  startUpdaterWatch,
  useUpdater,
} from "@/lib/updater";
import { resetBindings, stubBindings } from "@/test/bindingsStub";

// The SPA's updater half: host events drive the store and the two toasts;
// user actions cross back to the host as events. The runtime is mocked —
// these tests pin the wiring, not the transport.

const { on, emit } = vi.hoisted(() => ({ on: vi.fn(), emit: vi.fn() }));
vi.mock("@wailsio/runtime", () => ({
  Events: { On: on, Emit: emit },
  Updater: {
    Events: {
      UpdateAvailable: "wails:updater:update-available",
      UpdateReady: "wails:updater:update-ready",
      Error: "wails:updater:error",
    },
  },
}));

const AVAILABLE = "wails:updater:update-available";
const READY = "wails:updater:update-ready";
const ERROR = "wails:updater:error";

function handler(name: string): (e: unknown) => void {
  const call = on.mock.calls.find(([n]) => n === name);
  if (!call) throw new Error(`no handler registered for ${name}`);
  return call[1] as (e: unknown) => void;
}

let show: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  on.mockClear();
  emit.mockClear();
  resetUpdater();
  show = vi.spyOn(notifications, "show");
});

afterEach(() => {
  vi.restoreAllMocks();
  resetBindings();
});

describe("updater watch", () => {
  it("subscribes once per page life — start is idempotent", () => {
    startUpdaterWatch();
    startUpdaterWatch();
    expect(on).toHaveBeenCalledTimes(3);
  });

  it("ask-first (the default): an available update prompts before anything downloads", async () => {
    startUpdaterWatch();
    handler(AVAILABLE)({ data: { version: "0.0.2" } });

    // The settings read resolves before the prompt: the host chose the
    // mode at check time, the SPA only renders the ask-first half.
    await vi.waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ id: "update-available", color: "teal" }),
      ),
    );
    expect(useUpdater.getState().available).toBe("0.0.2");
  });

  it("silent mode: the available event never prompts — the host installs in the background", async () => {
    stubBindings({ AutoUpdateEnabled: true });
    startUpdaterWatch();
    handler(AVAILABLE)({ data: { version: "0.0.2" } });
    await new Promise((r) => setTimeout(r, 0));

    expect(show).not.toHaveBeenCalled();
    expect(useUpdater.getState().available).toBeNull();
  });

  it("a staged update flips the store to ready", () => {
    startUpdaterWatch();
    handler(READY)({ data: { version: "0.0.2" } });

    expect(useUpdater.getState().ready).toBe(true);
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ id: "update-ready", color: "teal" }));
  });

  it("check errors stay silent until the user has asked for the flow", () => {
    startUpdaterWatch();
    handler(ERROR)({ data: { message: "repository not found" } });
    expect(show).not.toHaveBeenCalled();

    installUpdate();
    handler(ERROR)({ data: { message: "download failed" } });
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ color: "red", message: "download failed" }));
  });

  it("the user actions cross back as host events", () => {
    installUpdate();
    expect(emit).toHaveBeenCalledWith("weorc:updater:install");

    restartUpdate();
    expect(emit).toHaveBeenCalledWith("weorc:updater:restart");

    recheckForUpdates();
    expect(emit).toHaveBeenCalledWith(RECHECK_EVENT);
  });

  it("the test seam returns store and subscriptions to zero", () => {
    startUpdaterWatch();
    handler(AVAILABLE)({ data: { version: "0.0.2" } });
    handler(READY)({});

    resetUpdater();

    expect(useUpdater.getState().available).toBeNull();
    expect(useUpdater.getState().ready).toBe(false);
    // Re-armed: a fresh start subscribes again.
    startUpdaterWatch();
    expect(on).toHaveBeenCalledTimes(6);
  });

  it("the dev simulator replays host events through the same bus", () => {
    const dispatch = vi.fn();
    vi.stubGlobal("window", { ...window, _wails: { dispatchWailsEvent: dispatch } });

    simulateHostEvent("available");
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ name: AVAILABLE, data: expect.objectContaining({ version: "9.9.9" }) }),
    );

    simulateHostEvent("ready");
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ name: READY }));

    simulateHostEvent("error");
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ name: ERROR }));

    vi.unstubAllGlobals();
  });
});
