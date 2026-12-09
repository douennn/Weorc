import { describe, expect, it } from "vitest";
import { createDefaultStatus } from "@/lib/statuses";
import type { Status } from "@/lib/types";

// createDefaultStatus is the client mirror of the server's archive-default
// rule (lowest-rank live BACKLOG status, non-blocking preferred) — the
// archive dialog's preselect is exactly what an empty choice resolves to,
// so a drift here silently re-targets task reassignment. The common path
// is pinned through SettingsPage's preselect assertion; these pin the
// ordering policy's branches, especially the one the seed can't produce:
// a blocking status ranked first.

function status(overrides: Partial<Status> & { id: string; name: string }): Status {
  return { type: "backlog", rank: 1, blocking: false, ...overrides };
}

describe("createDefaultStatus", () => {
  it("prefers a non-blocking status over a lower-ranked blocking one", () => {
    const blockingFirst = [
      status({ id: "s-hold", name: "On hold", rank: 1, blocking: true }),
      status({ id: "s-todo", name: "Todo", rank: 2 }),
    ];
    expect(createDefaultStatus(blockingFirst)?.id).toBe("s-todo");
  });

  it("falls back to rank among equal blocking", () => {
    const open = [status({ id: "s-b", name: "Doing", rank: 2 }), status({ id: "s-a", name: "Todo", rank: 1 })];
    expect(createDefaultStatus(open)?.id).toBe("s-a");
  });

  it("breaks a rank tie by name", () => {
    const tied = [status({ id: "s-b", name: "Beta", rank: 1 }), status({ id: "s-a", name: "Alpha", rank: 1 })];
    expect(createDefaultStatus(tied)?.id).toBe("s-a");
  });

  it("considers only backlog statuses", () => {
    const noBacklog = [
      status({ id: "s-done", name: "Done", type: "done", rank: 1 }),
      status({ id: "s-cancel", name: "Cancelled", type: "cancelled", rank: 2 }),
      status({ id: "s-open", name: "Todo", type: "open", rank: 3 }),
    ];
    expect(createDefaultStatus(noBacklog)).toBeUndefined();
    expect(createDefaultStatus([])).toBeUndefined();
  });
});
