import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startConnectionWatch, useConnection } from "@/lib/connection";
import { resetStore, useAppStore } from "@/lib/store";
import { stubBindings } from "@/test/bindingsStub";
import { TASK, datasetStubs } from "@/test/dataset";

// The connection watch: a rejected fetch is a lost backend, an answered
// response never is (whatever its status), and a reconnect re-syncs the
// slices BEFORE the banner clears. Fake timers drive the interval; the api
// client runs for real over the bindings stub.

const transportDown = (): never => {
  throw new TypeError("Failed to fetch");
};

let stop: (() => void) | undefined;

beforeEach(() => {
  resetStore();
  useConnection.setState({ lost: false });
  vi.useFakeTimers();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

async function elapse() {
  await vi.advanceTimersByTimeAsync(10_000);
}

describe("connection watch", () => {
  it("stays silent while the backend answers — a healthy ping never resyncs", async () => {
    const { TaskService } = stubBindings({ ...datasetStubs });
    stop = startConnectionWatch();

    await elapse();

    expect(useConnection.getState().lost).toBe(false);
    expect(TaskService.ListTasks).not.toHaveBeenCalled();
  });

  it("marks the connection lost when the ping fails at the transport", async () => {
    stubBindings({ ListSizes: transportDown });
    stop = startConnectionWatch();

    await elapse();

    expect(useConnection.getState().lost).toBe(true);
    // No resync on failure: the slices keep what they have.
    expect(useAppStore.getState().tasks).toBeNull();
  });

  it("ignores an answered error — the backend is alive", async () => {
    stubBindings({
      ListSizes: () => {
        throw new Error("something server-side");
      },
    });
    stop = startConnectionWatch();

    await elapse();

    expect(useConnection.getState().lost).toBe(false);
  });

  it("resyncs before clearing the banner on reconnect", async () => {
    stubBindings({ ListSizes: transportDown });
    stop = startConnectionWatch();
    await elapse();
    expect(useConnection.getState().lost).toBe(true);

    // The backend is back and holds data the page has never seen.
    stubBindings({ ...datasetStubs, ListTasks: [{ ...TASK, title: "Fresh from server" }] });
    await elapse();

    expect(useConnection.getState().lost).toBe(false);
    expect(useAppStore.getState().tasks?.[0]?.title).toBe("Fresh from server");
  });

  it("stops pinging once stopped", async () => {
    stubBindings({ ListSizes: transportDown });
    stop = startConnectionWatch();
    stop();
    stop = undefined;

    await elapse();

    expect(useConnection.getState().lost).toBe(false);
  });
});
