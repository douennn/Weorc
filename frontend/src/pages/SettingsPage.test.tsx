import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { notifications } from "@mantine/notifications";
import { renderWithRouter } from "@/test/render";
import { stubBindings } from "@/test/bindingsStub";
import { datasetStubs, TASK } from "@/test/dataset";
import { routes } from "@/routes";
import { resetUpdater, useUpdater } from "@/lib/updater";
import {
  localeName,
  resetLocale,
  saveLocale,
  useLocaleStore,
} from "@/lib/locale";
import type { Status, TaskRecord } from "@/lib/types";

// The updater's event bus is mocked: these tests drive the row through the store's state,
// while lib/updater's own suite pins the event wiring; the mock's On registrations double as the bus the dev simulator dispatches through — the real runtime wires window._wails to exactly these.
const { emit, handlers } = vi.hoisted(() => ({
  emit: vi.fn(),
  handlers: new Map<string, (e: unknown) => void>(),
}));
vi.mock("@wailsio/runtime", () => ({
  Events: {
    On: (name: string, cb: (e: unknown) => void) => handlers.set(name, cb),
    Emit: emit,
  },
  Updater: {
    Events: {
      UpdateAvailable: "wails:updater:update-available",
      UpdateReady: "wails:updater:update-ready",
      Error: "wails:updater:error",
      User: {
        Install: "wails:updater:user:install",
        Restart: "wails:updater:user:restart",
      },
    },
  },
}));

// The settings page composes the statuses section over a stateful in-test backend: reads
// answer the current lists, writes mutate them (with the server's guards), and every flow runs through the real api client and the real store refresh.

const BACKLOG: Status = {
  id: "s-backlog",
  name: "Backlog",
  type: "backlog",
  rank: 1,
  blocking: false,
};
const TODO: Status = {
  id: "s-todo",
  name: "Todo",
  type: "open",
  rank: 2,
  blocking: false,
};
const DOING: Status = {
  id: "s-doing",
  name: "Doing",
  type: "open",
  rank: 3,
  blocking: false,
};
const ON_HOLD: Status = {
  id: "s-hold",
  name: "On hold",
  type: "open",
  rank: 4,
  blocking: true,
};
const DONE: Status = {
  id: "s-done",
  name: "Done",
  type: "done",
  rank: 5,
  blocking: false,
};

function heldTask(id: string): TaskRecord {
  return { ...TASK, id, status_id: ON_HOLD.id, status_name: ON_HOLD.name };
}

// The in-test statuses backend. Guards mirror the server: case-insensitive duplicate names
// refuse with the field envelope, the last live status of a rules-critical type refuses archiving with the 409 copy, restore refuses a live name collision.
function statusBackend() {
  let live: Status[] = [BACKLOG, TODO, DOING, ON_HOLD, DONE];
  let archived: Status[] = [];
  let nextRank = live.length + 1;
  let nextId = 100;

  return {
    ListStatuses: () => ({ statuses: [...live], archived: [...archived] }),
    CreateStatus: (req: {
      name: string;
      type: Status["type"];
      blocking: boolean;
      description?: string;
      color?: string;
    }) => {
      if (req.blocking && req.type !== "open" && req.type !== "backlog") {
        return {
          refusal: {
            code: "validation",
            message: "only an open or backlog status can block",
            field: "blocking",
          },
        };
      }
      if (live.some((s) => s.name.toLowerCase() === req.name.toLowerCase())) {
        return {
          refusal: {
            code: "validation",
            message: `A live status named '${req.name}' already exists`,
            field: "name",
          },
        };
      }
      const created: Status = {
        id: `s-new${nextId++}`,
        ...req,
        rank: nextRank++,
      };
      live = [...live, created];
      return { status: created };
    },
    ReorderStatuses: (order: string[]) => {
      live = order.map((id, i) => ({
        ...live.find((s) => s.id === id)!,
        rank: i + 1,
      }));
      return { statuses: [...live] };
    },
    UpdateStatus: (id: string, patch: Partial<Status>) => {
      const current = live.find((s) => s.id === id);
      if (!current)
        return { refusal: { code: "not_found", message: "no such status" } };
      const updated = { ...current, ...patch };
      live = live.map((s) => (s.id === id ? updated : s));
      return { status: updated };
    },
    ArchiveStatus: (id: string) => {
      const target = live.find((s) => s.id === id);
      if (!target)
        return { refusal: { code: "not_found", message: "no such status" } };
      const count = live.filter((s) => s.type === target.type).length;
      // The server guards the capture target (backlog) and the completion target (done); open
      // and cancelled resolve nothing, so they archive down to zero.
      const guarded = target.type === "backlog" || target.type === "done";
      if (guarded && count <= 1) {
        const copy: Record<string, string> = {
          backlog:
            "The last Backlog status can't be archived — new tasks start there",
          done: "The last Done status can't be archived — completions write it",
        };
        return {
          refusal: { code: "last_of_type", message: copy[target.type] },
        };
      }
      live = live.filter((s) => s.id !== id);
      archived = [...archived, target];
      return { archived: true };
    },
    RestoreStatus: (id: string) => {
      const target = archived.find((s) => s.id === id);
      if (!target)
        return { refusal: { code: "not_found", message: "no such status" } };
      if (
        live.some((s) => s.name.toLowerCase() === target.name.toLowerCase())
      ) {
        return {
          refusal: {
            code: "validation",
            message: `A live status named '${target.name}' already exists`,
            field: "name",
          },
        };
      }
      archived = archived.filter((s) => s.id !== id);
      live = [...live, target].sort((a, b) => a.rank - b.rank);
      return { status: target };
    },
  };
}

function settingsStubs(tasks: TaskRecord[] = []) {
  return {
    ...datasetStubs,
    ListTasks: [...tasks],
    NextUp: [...tasks],
    Version: () => "0.0.1",
    AutoUpdateEnabled: () => false,
    ...statusBackend(),
  };
}

// hostEventBus points the dev simulator's dispatch at the mocked runtime's handler map —
// the same wiring the real window._wails gets — and returns the restore.
function hostEventBus(): () => void {
  const w = window as unknown as { _wails?: unknown };
  w._wails = {
    dispatchWailsEvent: (e: { name: string; data: unknown }) =>
      handlers.get(e.name)?.(e),
  };
  return () => {
    w._wails = undefined;
  };
}

beforeEach(() => {
  // The updater store is module-level: without a reset, one test's
  // available/ready leaks into the next row's button label.
  resetUpdater();
});

describe("SettingsPage — updates row", () => {
  it("shows the running version and offers the check", async () => {
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);

    // findByText, not the element: the row renders as "Weorc" first and
    // the version lands when the bindings read resolves.
    expect(await screen.findByText("Weorc 0.0.1")).toBeInTheDocument();
    expect(screen.getByTestId("update-action")).toHaveTextContent(
      "Check for updates",
    );
  });

  it("the check asks the host to re-run it", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("app-version");

    await user.click(screen.getByTestId("update-action"));

    expect(emit).toHaveBeenCalledWith("weorc:updater:recheck");
  });

  it("the row follows the updater's state — install, then restart", async () => {
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("app-version");

    act(() => useUpdater.setState({ available: "0.0.2" }));
    expect(screen.getByTestId("update-action")).toHaveTextContent(
      "Install 0.0.2",
    );

    act(() => useUpdater.setState({ ready: true }));
    expect(screen.getByTestId("update-action")).toHaveTextContent(
      "Restart & apply",
    );

    act(() => useUpdater.setState({ available: null, ready: false }));
  });

  it("the dev menu's Failure banner item drives the mounted banner with a test record", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("app-version");
    expect(screen.queryByTestId("failure-banner")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("simulate-update"));
    await user.click(await screen.findByTestId("simulate-failure"));

    expect(await screen.findByTestId("failure-banner")).toBeInTheDocument();
    expect(
      screen.getByText(/This launch started normally/),
    ).toBeInTheDocument();
  });

  it("DEV builds carry the host-event simulator; picking a state drives the row", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());

    // The mocked runtime's On registrations are the bus the simulator
    // dispatches through (the real runtime wires window._wails to them).
    const restore = hostEventBus();
    try {
      renderWithRouter(routes, ["/settings"]);
      await screen.findByTestId("app-version");

      // Vitest builds with DEV=true, the same condition the row hides on
      // in production — the simulator exists exactly where it was asked for.
      await user.click(screen.getByTestId("simulate-update"));
      await user.click(await screen.findByTestId("simulate-available"));
      // The consent prompt resolves through a settings read before it can render; the chain
      // lands outside the click's act window, so drain it inside act or the notification's store write never flushes.
      await act(async () => {});

      // Ask-first is the default: the event renders the prompt before the
      // row offers the install.
      expect(
        await screen.findByText(
          "Weorc 9.9.9 is available — download and install?",
        ),
      ).toBeInTheDocument();
      expect(screen.getByTestId("update-action")).toHaveTextContent(
        "Install 9.9.9",
      );
    } finally {
      restore();
    }
  });
});

describe("SettingsPage — update consent", () => {
  it("the prompt asks; Download consents through the install event", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());
    const restore = hostEventBus();
    try {
      renderWithRouter(routes, ["/settings"]);
      await screen.findByTestId("app-version");

      await user.click(screen.getByTestId("simulate-update"));
      await user.click(await screen.findByTestId("simulate-available"));
      await act(async () => {});
      await screen.findByText(/is available — download and install\?/);

      await user.click(screen.getByTestId("update-install"));
      expect(emit).toHaveBeenCalledWith("weorc:updater:install");
    } finally {
      restore();
    }
  });

  it("Later dismisses the prompt without installing", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());
    const restore = hostEventBus();
    try {
      renderWithRouter(routes, ["/settings"]);
      await screen.findByTestId("app-version");

      await user.click(screen.getByTestId("simulate-update"));
      await user.click(await screen.findByTestId("simulate-available"));
      await act(async () => {});
      await screen.findByText(/is available — download and install\?/);

      await user.click(screen.getByTestId("update-later"));
      // Removal lands a beat after the store empties (the host unmounts
      // on its own schedule) — the file's own pattern for removals.
      await waitFor(() =>
        expect(
          screen.queryByText(/is available — download and install\?/),
        ).not.toBeInTheDocument(),
      );
      expect(emit).not.toHaveBeenCalledWith("weorc:updater:install");
      // The row keeps the offer: Later only dismisses this prompt.
      expect(screen.getByTestId("update-action")).toHaveTextContent(
        "Install 9.9.9",
      );
    } finally {
      restore();
    }
  });

  it("silent mode: the available event never prompts", async () => {
    const user = userEvent.setup();
    stubBindings({ ...settingsStubs(), AutoUpdateEnabled: () => true });
    const restore = hostEventBus();
    try {
      renderWithRouter(routes, ["/settings"]);
      await screen.findByTestId("app-version");

      await user.click(screen.getByTestId("simulate-update"));
      await user.click(await screen.findByTestId("simulate-available"));
      await act(async () => {});

      expect(
        screen.queryByText(/is available — download and install\?/),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("update-action")).toHaveTextContent(
        "Check for updates",
      );
    } finally {
      restore();
    }
  });

  it("the checkbox reads the setting and persists the toggle", async () => {
    const user = userEvent.setup();
    const { SystemService } = stubBindings({
      ...settingsStubs(),
      AutoUpdateEnabled: () => true,
      SetAutoUpdate: vi.fn(),
    });

    renderWithRouter(routes, ["/settings"]);

    const box = (await screen.findByTestId("auto-update")) as HTMLInputElement;
    // The box renders disabled until the settings read lands — findByTestId
    // sees the element, not the loaded value, so wait for the read.
    await waitFor(() => expect(box).toBeChecked());

    await user.click(box);
    expect(SystemService.SetAutoUpdate).toHaveBeenLastCalledWith(false);

    await user.click(box);
    expect(SystemService.SetAutoUpdate).toHaveBeenLastCalledWith(true);
  });

  it("a failed save reverts the checkbox and toasts", async () => {
    const user = userEvent.setup();
    stubBindings({
      ...settingsStubs(),
      SetAutoUpdate: { reject: "database is locked" },
    });

    renderWithRouter(routes, ["/settings"]);

    const box = (await screen.findByTestId("auto-update")) as HTMLInputElement;
    // Same load gate as the read test: the box is disabled until the read
    // lands, and a click on the disabled input would silently do nothing.
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).not.toBeChecked();

    await user.click(box);
    await act(async () => {});

    expect(
      await screen.findByText("Couldn't save that setting"),
    ).toBeInTheDocument();
    expect(box).not.toBeChecked();
  });
});

describe("SettingsPage", () => {
  it("splits task style left and application settings right", async () => {
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    const statuses = screen.getByTestId("statuses-section");
    const locale = screen.getByTestId("locale-section");
    const updates = screen.getByTestId("updates-section");

    // Two columns: task style first (left); language and updates share the right one.
    expect(statuses.parentElement).not.toBe(locale.parentElement);
    expect(updates.parentElement).toBe(locale.parentElement);
    expect(
      statuses.compareDocumentPosition(locale) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders the statuses rows and keeps the nav link un-rooted", async () => {
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings?root=t1"]);

    expect(await screen.findByTestId("page-settings")).toBeInTheDocument();
    expect(screen.getByTestId("statuses-section")).toBeInTheDocument();
    for (const s of [TODO, DOING, ON_HOLD, DONE]) {
      expect(screen.getByTestId(`status-row-${s.id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("status-row-s-hold")).toHaveTextContent(
      "Holds subtree",
    );
    // The row's type column speaks the new vocabulary.
    expect(screen.getByTestId("status-row-s-todo")).toHaveTextContent("Open");
    expect(
      screen.getByText(/Every status is a column on the Kanban board/),
    ).toBeInTheDocument();
    // Settings never rides the root param; the world views still do.
    expect(screen.getByTestId("nav-settings")).toHaveAttribute(
      "href",
      "/settings",
    );
    expect(screen.getByTestId("nav-tree")).toHaveAttribute(
      "href",
      "/tree?root=t1",
    );
    // Nothing archived yet — no Restore surface to show.
    expect(screen.queryByTestId("archived-toggle")).not.toBeInTheDocument();
  });

  it("adds a status through the draft row — the write lands, the row appears", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    await user.click(screen.getByTestId("add-status"));
    await user.type(screen.getByTestId("status-name"), "Waiting");
    await user.click(screen.getByTestId("status-save"));

    expect(
      await screen.findByTestId("status-row-s-new100"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("status-draft")).not.toBeInTheDocument();
    expect(CatalogService.CreateStatus).toHaveBeenCalledWith({
      name: "Waiting",
      type: "open",
      blocking: false,
      description: "",
      color: "",
    });
  });

  it("the lifecycle select lists the axis in order — Backlog first", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    await user.click(screen.getByTestId("add-status"));
    await user.click(screen.getByTestId("status-type"));
    const options = await screen.findAllByTestId(/^status-type-option-/);
    expect(options.map((o) => o.getAttribute("data-testid"))).toEqual([
      "status-type-option-backlog",
      "status-type-option-open",
      "status-type-option-done",
      "status-type-option-cancelled",
    ]);
  });

  it("the form carries description and color — Default clears back to derived", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    // A new status with both presentation fields written through.
    await user.click(screen.getByTestId("add-status"));
    await user.type(screen.getByTestId("status-name"), "Waiting");
    await user.type(
      screen.getByTestId("status-description"),
      "Second pair of eyes",
    );
    // The field carries the derived paint, so a typed hex replaces it.
    let color = screen.getByTestId("status-color") as HTMLInputElement;
    await user.type(color, "#12ab34", {
      initialSelectionStart: 0,
      initialSelectionEnd: color.value.length,
    });
    await user.click(screen.getByTestId("status-save"));
    await waitFor(() =>
      expect(CatalogService.CreateStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Waiting",
          description: "Second pair of eyes",
          color: "#12ab34",
        }),
      ),
    );

    // Editing it: Default clears the color back to the derived lifecycle paint.
    await user.click(screen.getByTestId("status-edit-s-backlog"));
    color = screen.getByTestId("status-color") as HTMLInputElement;
    await user.type(color, "#abcdef", {
      initialSelectionStart: 0,
      initialSelectionEnd: color.value.length,
    });
    await user.click(screen.getByTestId("status-color-default"));
    expect(screen.getByTestId("status-color")).toHaveValue("#7950f2");
    await user.click(screen.getByTestId("status-save"));
    await waitFor(() =>
      expect(CatalogService.UpdateStatus).toHaveBeenCalledWith(
        "s-backlog",
        expect.objectContaining({ color: "" }),
      ),
    );
  });

  it("the color field reflects the current color — the custom hex or the derived paint", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());
    renderWithRouter(routes, ["/settings"]);
    // Mantine's own preview swatch in the field's left section — the
    // overlay span carrying the inline paint.
    const swatchColor = (inputTestId: string) => {
      const swatch = screen
        .getByTestId(inputTestId)
        .parentElement?.querySelector(".mantine-ColorSwatch-root");
      return [...(swatch?.querySelectorAll("span") ?? [])].find(
        (s) => s.style.backgroundColor,
      );
    };

    // Derived (an open status): the field carries the paint it resolves
    // to, so the picker opens on it — value and preview both.
    await user.click(await screen.findByTestId("status-edit-s-doing"));
    expect(screen.getByTestId("status-color")).toHaveValue("#228be6");
    // jsdom's computed style normalizes colors to rgb(): #228be6 → rgb(34, 139, 230).
    expect(swatchColor("status-color")).toHaveStyle({
      backgroundColor: "rgb(34, 139, 230)",
    });
    await user.click(screen.getByTestId("status-cancel"));

    // Custom: a hex set and saved carries into the reopened form as both
    // the value and the preview.
    await user.click(await screen.findByTestId("status-edit-s-todo"));
    const color = screen.getByTestId("status-color") as HTMLInputElement;
    await user.type(color, "#12ab34", {
      initialSelectionStart: 0,
      initialSelectionEnd: color.value.length,
    });
    await user.click(screen.getByTestId("status-save"));
    await waitFor(() => expect(screen.queryByTestId("status-form")).toBeNull());
    await user.click(await screen.findByTestId("status-edit-s-todo"));
    expect(screen.getByTestId("status-color")).toHaveValue("#12ab34");
    expect(swatchColor("status-color")).toHaveStyle({
      backgroundColor: "rgb(18, 171, 52)",
    }); // #12ab34
  });

  it("a duplicate name refuses inline on the name field — the draft stays open", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    await user.click(screen.getByTestId("add-status"));
    await user.type(screen.getByTestId("status-name"), "todo");
    await user.click(screen.getByTestId("status-save"));

    expect(
      await screen.findByText("A live status named 'todo' already exists"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("status-draft")).toBeInTheDocument();
  });

  it("renames a status inline — the row shows the new name", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    await user.click(screen.getByTestId("status-edit-s-doing"));
    const name = screen.getByTestId("status-name");
    await user.clear(name);
    await user.type(name, "Deep work");
    await user.click(screen.getByTestId("status-save"));

    expect(await screen.findByTestId("status-row-s-doing")).toHaveTextContent(
      "Deep work",
    );
    expect(CatalogService.UpdateStatus).toHaveBeenCalledWith(
      "s-doing",
      expect.objectContaining({ name: "Deep work" }),
    );
  });

  it("a non-Open lifecycle clears and locks the holding switch — Open takes it back", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    await user.click(screen.getByTestId("status-edit-s-todo"));
    await user.click(screen.getByTestId("status-blocking"));
    expect(screen.getByTestId("status-blocking")).toBeChecked();

    // Completed locks and clears it…
    await user.click(screen.getByTestId("status-type"));
    await user.click(await screen.findByTestId("status-type-option-done"));
    expect(screen.getByTestId("status-blocking")).toBeDisabled();
    expect(screen.getByTestId("status-blocking")).not.toBeChecked();

    // …Open takes the switch back…
    await user.click(screen.getByTestId("status-type"));
    await user.click(await screen.findByTestId("status-type-option-open"));
    expect(screen.getByTestId("status-blocking")).not.toBeDisabled();
    await user.click(screen.getByTestId("status-blocking"));
    expect(screen.getByTestId("status-blocking")).toBeChecked();

    // …and Backlog keeps it enabled — a holding-capable lifecycle.
    await user.click(screen.getByTestId("status-type"));
    await user.click(await screen.findByTestId("status-type-option-backlog"));
    expect(screen.getByTestId("status-blocking")).not.toBeDisabled();

    // …and Cancelled locks and clears it too — blocking lives on open only.
    await user.click(screen.getByTestId("status-type"));
    await user.click(await screen.findByTestId("status-type-option-cancelled"));
    expect(screen.getByTestId("status-blocking")).toBeDisabled();
    expect(screen.getByTestId("status-blocking")).not.toBeChecked();
  });

  it("archives with the reassign picker — the row moves to Archived", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(
      settingsStubs([heldTask("t1"), heldTask("t2")]),
    );

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    await user.click(screen.getByTestId("status-edit-s-hold"));
    await user.click(screen.getByTestId("status-archive"));

    expect(await screen.findByTestId("archive-dialog")).toBeInTheDocument();
    expect(screen.getByText("2 tasks will move to")).toBeInTheDocument();
    // The picker opens on the create-default: the non-blocking backlog.
    expect(screen.getByTestId("archive-target")).toHaveValue("Backlog");

    await user.click(screen.getByTestId("archive-confirm"));

    await waitFor(() =>
      expect(screen.queryByTestId("status-row-s-hold")).not.toBeInTheDocument(),
    );
    expect(CatalogService.ArchiveStatus).toHaveBeenCalledWith(
      "s-hold",
      "s-backlog",
    );
    expect(screen.getByTestId("archived-toggle")).toHaveTextContent(
      "Archived (1)",
    );
    expect(screen.queryByTestId("archive-dialog")).not.toBeInTheDocument();
  });

  it("the last-of-type refusal toasts; the dialog stays open", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());
    const show = vi.spyOn(notifications, "show");

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    // Done is the seeded row's only done-status — completion resolves it, so the archive
    // refuses with the server's copy: a toast carries it, and the dialog stays open (it only closes on a landed write).
    await user.click(screen.getByTestId("status-edit-s-done"));
    await user.click(screen.getByTestId("status-archive"));
    await user.click(await screen.findByTestId("archive-confirm"));

    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            "The last Done status can't be archived — completions write it",
          color: "red",
        }),
      ),
    );
    expect(screen.getByTestId("archive-dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("archived-toggle")).not.toBeInTheDocument();
  });

  it("the Archived group restores a row back into the list", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    // On hold is unguarded — it archives with the default target.
    await user.click(screen.getByTestId("status-edit-s-hold"));
    await user.click(screen.getByTestId("status-archive"));
    await user.click(await screen.findByTestId("archive-confirm"));
    await waitFor(() =>
      expect(screen.getByTestId("archived-toggle")).toBeInTheDocument(),
    );

    await user.click(screen.getByTestId("archived-toggle"));
    expect(
      await screen.findByTestId("archived-row-s-hold"),
    ).toBeInTheDocument();

    await user.click(screen.getByTestId("restore-status-s-hold"));
    expect(await screen.findByTestId("status-row-s-hold")).toBeInTheDocument();
    expect(screen.queryByTestId("archived-toggle")).not.toBeInTheDocument();
    expect(CatalogService.RestoreStatus).toHaveBeenCalledWith("s-hold");
  });

  it("the grip's arrow keys persist a reorder and announce it", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    const grip = screen.getByTestId("status-grip-s-doing");
    // The exception to the presentation-role rule: this grip answers the arrow keys, so it
    // keeps button semantics and its tab stop — the one handle a keyboard user can actually operate.
    expect(grip).toHaveAttribute("role", "button");
    expect(grip).toHaveAttribute("tabindex", "0");
    grip.focus();
    await user.keyboard("{ArrowUp}");

    await waitFor(() =>
      expect(CatalogService.ReorderStatuses).toHaveBeenCalledTimes(1),
    );
    expect(CatalogService.ReorderStatuses).toHaveBeenCalledWith([
      "s-backlog",
      "s-doing",
      "s-todo",
      "s-hold",
      "s-done",
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("reorder-announcer")).toHaveTextContent(
        "Moved Doing to position 2 of 5",
      ),
    );
    const rows = screen.getAllByTestId(/^status-row-/);
    expect(rows[0]).toHaveAttribute("data-testid", "status-row-s-backlog");
    expect(rows[1]).toHaveAttribute("data-testid", "status-row-s-doing");
  });

  it("a second arrow press while a reorder is in flight is refused — one request, one announcement", async () => {
    const user = userEvent.setup();
    const { CatalogService } = stubBindings(settingsStubs());

    // Hold the first reorder open: the store only holds the new order after the server answers
    // and the status world refreshes, so a press inside that window computes from a stale list.
    let release!: (value: unknown) => void;
    CatalogService.ReorderStatuses.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    const grip = screen.getByTestId("status-grip-s-todo");
    grip.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(CatalogService.ReorderStatuses).toHaveBeenCalledTimes(1),
    );

    // The grip is disabled while the write runs, so the second press never reaches the
    // handler — a stale list would post the same order twice and the announcement would claim two moves.
    await user.keyboard("{ArrowDown}");
    expect(CatalogService.ReorderStatuses).toHaveBeenCalledTimes(1);

    release({ statuses: [BACKLOG, TODO, DOING, ON_HOLD, DONE] });
    await waitFor(() =>
      expect(screen.getByTestId("reorder-announcer")).toHaveTextContent(
        "Moved Todo to position 3 of 5",
      ),
    );
    // Still one request: the refused press left no trace.
    expect(CatalogService.ReorderStatuses).toHaveBeenCalledTimes(1);
  });

  it("a drag onto another row persists the same order", async () => {
    const { CatalogService } = stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    await screen.findByTestId("page-settings");

    // jsdom has no layout: stub the rows' rects (insert-band's pattern) so dnd-kit's collision
    // detection sees a real column to hit — all-zero rects would collide with nothing and the drop would be a no-op.
    screen.getAllByTestId(/^status-row-/).forEach((row, i) => {
      row.getBoundingClientRect = () =>
        ({
          x: 0,
          y: i * 40,
          top: i * 40,
          bottom: i * 40 + 40,
          left: 0,
          right: 200,
          width: 200,
          height: 40,
          toJSON: () => {},
        }) as DOMRect;
    });

    // The house pointer path (the tree/board e2e use real drags; here the sensors run against
    // stubbed rects): press the grip, move past the 8px activation, land on the first row, release.
    const grip = screen.getByTestId("status-grip-s-hold");
    fireEvent.pointerDown(grip, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: 20,
      clientY: 60,
    });
    fireEvent.pointerMove(document, {
      pointerId: 1,
      isPrimary: true,
      buttons: 1,
      clientX: 20,
      clientY: 45,
    });

    // The drag overlay mirrors the row's testids beside the live row — two matches
    // mid-drag, one again after the drop.
    const overlay = screen.getByTestId("status-row-drag-overlay");
    expect(screen.getAllByTestId("status-row-s-hold")).toHaveLength(2);
    expect(
      within(overlay).getByTestId("status-row-s-hold"),
    ).toBeInTheDocument();
    expect(
      within(overlay).getByTestId("status-grip-s-hold"),
    ).toBeInTheDocument();
    expect(within(overlay).getByText("On hold")).toBeInTheDocument();
    expect(within(overlay).getByText("Holds subtree")).toBeInTheDocument();

    fireEvent.pointerMove(document, {
      pointerId: 1,
      isPrimary: true,
      buttons: 1,
      clientX: 20,
      clientY: 10,
    });
    fireEvent.pointerUp(document, {
      pointerId: 1,
      isPrimary: true,
      clientX: 20,
      clientY: 10,
    });

    await waitFor(() =>
      expect(CatalogService.ReorderStatuses).toHaveBeenCalledTimes(1),
    );
    expect(CatalogService.ReorderStatuses).toHaveBeenCalledWith([
      "s-hold",
      "s-backlog",
      "s-todo",
      "s-doing",
      "s-done",
    ]);
    expect(screen.queryByTestId("status-row-drag-overlay")).toBeNull();
  });
});

describe("SettingsPage — locale section", () => {
  afterEach(() => {
    localStorage.removeItem("weorc.locale");
    resetLocale();
  });

  it("lists languages by name, with the current one selected", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    const input = await screen.findByTestId<HTMLInputElement>("locale-input");

    // The pref's tag renders as its language name, never the code.
    expect(input).toHaveValue(localeName(navigator.language || "en"));
    expect(
      screen.getByText(/Default: .* \(OS language\)\./),
    ).toBeInTheDocument();

    await user.click(input);
    expect(
      await screen.findByRole("option", { name: "British English" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "German (Germany)" }),
    ).toBeInTheDocument();
  });

  it("picking a language writes the tag through", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());

    renderWithRouter(routes, ["/settings"]);
    const input = await screen.findByTestId<HTMLInputElement>("locale-input");

    await user.click(input);
    await user.click(
      await screen.findByRole("option", { name: "German (Germany)" }),
    );

    await waitFor(() => expect(document.documentElement.lang).toBe("de-DE"));
    expect(useLocaleStore.getState().locale).toBe("de-DE");
    await waitFor(() => expect(input).toHaveValue("German (Germany)"));
  });

  it("a stored tag outside the common list still shows by name", async () => {
    const user = userEvent.setup();
    stubBindings(settingsStubs());
    saveLocale("ca-ES");

    renderWithRouter(routes, ["/settings"]);
    const input = await screen.findByTestId<HTMLInputElement>("locale-input");
    expect(input).toHaveValue("Catalan (Spain)");

    await user.click(input);
    expect(
      await screen.findByRole("option", { name: "Catalan (Spain)" }),
    ).toBeInTheDocument();
  });
});
