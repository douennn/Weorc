import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { FailureBanner } from "@/components/FailureBanner";
import { showFailurePreview } from "@/lib/failurePreview";
import { resetBindings, stubBindings } from "@/test/bindingsStub";

// The banner is the record's reader: it shows an undismissed failure exactly once — the
// dismiss flips the flag over the wire and takes the banner down; no record, no banner.

const UNSEEN = {
  time: "2026-12-15T10:00:00.000Z",
  level: "ERROR",
  msg: "startup failure",
  class: "migration",
  app_version: "v0.0.6",
  error: "apply migrations: 00003 failed",
  db_path: "/home/u/.local/share/weorc/weorc.db",
  migration: "2",
  headline: "The database couldn't be upgraded, so Weorc has stopped.",
  action:
    "This launch started normally — if it fails again, restore a backup or reinstall the latest version.",
  record_path: "/home/u/.local/share/weorc/last-failure.json",
  issue_url:
    "https://github.com/douennn/Weorc/issues/new?title=Startup+failure%3A+migration",
  unseen: true,
};

function renderBanner() {
  return render(
    <MantineProvider env="test">
      <FailureBanner />
    </MantineProvider>,
  );
}

afterEach(() => resetBindings());

describe("failure banner", () => {
  it("shows an undismissed record with its message", async () => {
    stubBindings({ GetLastFailure: UNSEEN });

    renderBanner();

    expect(await screen.findByTestId("failure-banner")).toBeInTheDocument();
    expect(
      screen.getByText(
        "The database couldn't be upgraded, so Weorc has stopped.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/This launch started normally/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/apply migrations: 00003 failed/),
    ).toBeInTheDocument();
    expect(screen.getByTestId("failure-report")).toHaveAttribute(
      "href",
      "https://github.com/douennn/Weorc/issues/new?title=Startup+failure%3A+migration",
    );
  });

  it("stays hidden when the previous launch left no record", () => {
    stubBindings({ GetLastFailure: {} });

    renderBanner();

    expect(screen.queryByTestId("failure-banner")).not.toBeInTheDocument();
  });

  it("dismissal flips the record seen over the wire and hides the banner", async () => {
    const { FailureService } = stubBindings({
      GetLastFailure: UNSEEN,
      DismissFailure: undefined,
    });

    renderBanner();
    expect(await screen.findByTestId("failure-banner")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("failure-dismiss"));

    expect(FailureService.DismissFailure).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("failure-banner")).not.toBeInTheDocument();
  });

  it("the dev preview shows the test record with no record on disk", async () => {
    stubBindings({ GetLastFailure: {} });

    renderBanner();
    expect(screen.queryByTestId("failure-banner")).not.toBeInTheDocument();

    showFailurePreview();

    expect(await screen.findByTestId("failure-banner")).toBeInTheDocument();
    expect(
      screen.getByText(/This launch started normally/),
    ).toBeInTheDocument();
  });

  it("an unreadable record never blocks the shell", () => {
    stubBindings({
      GetLastFailure: { reject: "parse failure record: unexpected end" },
    });

    renderBanner();

    expect(screen.queryByTestId("failure-banner")).not.toBeInTheDocument();
  });
});
