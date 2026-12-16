import type { Record as FailureRecord } from "../../bindings/github.com/douennn/weorc/internal/failsurface";

// The dev menu previews through this sink while the banner is mounted; a preview
// arriving with no banner mounted is a no-op.
let previewSink: ((rec: FailureRecord) => void) | null = null;

// A plausible record so the surface can be seen without breaking anything.
const TEST_RECORD: FailureRecord = {
  time: "2026-12-16T12:00:00.000Z",
  level: "ERROR",
  msg: "startup failure",
  class: "migration",
  app_version: "dev-preview",
  error:
    "apply migrations: partial migration error (type:sql,version:3): SQL logic error",
  db_path: "/home/you/.local/share/weorc/weorc.db",
  migration: "recorded=2 highest=3 pending=true",
  headline: "The database couldn't be upgraded, so Weorc has stopped.",
  action:
    "This launch started normally — if it fails again, restore a backup or reinstall the latest version.",
  record_path: "/home/you/.local/share/weorc/last-failure.json",
  issue_url:
    "https://github.com/douennn/Weorc/issues/new?title=Startup+failure%3A+migration",
  unseen: true,
};

export function setFailurePreviewSink(
  sink: ((rec: FailureRecord) => void) | null,
): void {
  previewSink = sink;
}

// showFailurePreview puts the test record in the banner; production builds strip it
// to a no-op, mirroring the updater's host-event simulator.
export function showFailurePreview(): void {
  if (!import.meta.env.DEV) return;
  previewSink?.(TEST_RECORD);
}
