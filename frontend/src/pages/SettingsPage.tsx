import { Checkbox, Text } from "@mantine/core";
import { ActionIcon, Button, Group, Menu } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconFlask } from "@tabler/icons-react";
import { StatusesSection } from "@/components/StatusesSection";
import { appVersion } from "@/lib/api";
import {
  installUpdate,
  loadAutoUpdate,
  recheckForUpdates,
  restartUpdate,
  simulateHostEvent,
  useUpdater,
} from "@/lib/updater";
import { SystemService } from "../../bindings/github.com/douennn/weorc/internal/services";
import { useEffect, useState } from "react";

// The settings surface. Statuses are its first section — sizes and daily
// capacity ride the same seam later (out of scope for now), so the route
// ships with this one. Not a rooted view: nothing here reads ?root=.
// The updates row is the version line and the one control over the
// shipped updater's flow: check (host re-checks), install when a release
// was found, restart when it is staged.
export default function SettingsPage() {
  const [version, setVersion] = useState<string | null>(null);
  const [auto, setAuto] = useState<boolean | null>(null);
  const available = useUpdater((s) => s.available);
  const ready = useUpdater((s) => s.ready);

  useEffect(() => {
    let alive = true;
    void appVersion()
      .then((v) => {
        if (alive) setVersion(v);
      })
      .catch(() => {
        // Degrade to the bare name — the version line is never worth an
        // error surface (the read is a pure constant in the real app).
      });
    // loadAutoUpdate never rejects (it degrades to ask-first), so a
    // settings read failure leaves the box unchecked, not broken.
    void loadAutoUpdate().then((v) => {
      if (alive) setAuto(v);
    });
    return () => {
      alive = false;
    };
  }, []);

  const action = ready
    ? { label: "Restart & apply", onClick: restartUpdate }
    : available
      ? { label: `Install ${available}`, onClick: installUpdate }
      : { label: "Check for updates", onClick: recheckForUpdates };

  return (
    <div
      data-testid="page-settings"
      className="fill-scroll"
      style={{ maxWidth: 720 }}
    >
      <Text fw={500} size="lg" mb="md">
        Settings
      </Text>
      <StatusesSection />
      <Group justify="space-between" mt="xl" data-testid="updates-section">
        <div>
          <Text fw={500}>Updates</Text>
          <Text size="sm" c="dimmed" data-testid="app-version">
            {version ? `Weorc ${version}` : "Weorc"}
          </Text>
          {/* Consent lives with the row it governs: unchecked (the
              default, and what any failed read degrades to) means the
              host prompts before downloading; checked means silent. */}
          <Checkbox
            mt="xs"
            size="sm"
            label="Automatically download and install updates"
            checked={auto ?? false}
            disabled={auto === null}
            data-testid="auto-update"
            onChange={(event) => {
              const on = event.currentTarget.checked;
              setAuto(on);
              void SystemService.SetAutoUpdate(on).catch(() => {
                setAuto(!on);
                notifications.show({ color: "red", message: "Couldn't save that setting" });
              });
            }}
          />
        </div>
        <Group gap="xs">
          <Button
            size="xs"
            variant={ready || available ? "light" : "default"}
            color={ready || available ? "teal" : undefined}
            onClick={action.onClick}
            data-testid="update-action"
          >
            {action.label}
          </Button>
          {/* DEV only: replay the host's events to view the flow before
              releases exist. import.meta.env.DEV is a build-time constant —
              production strips this whole subtree. */}
          {import.meta.env.DEV && (
            <Menu withinPortal position="bottom-end" shadow="md" width={210}>
              <Menu.Target>
                <ActionIcon
                  size="xs"
                  variant="default"
                  aria-label="Simulate update flow"
                  data-testid="simulate-update"
                >
                  <IconFlask size={14} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>Dev — replay a host event</Menu.Label>
                <Menu.Item data-testid="simulate-available" onClick={() => simulateHostEvent("available")}>
                  Update available
                </Menu.Item>
                <Menu.Item data-testid="simulate-ready" onClick={() => simulateHostEvent("ready")}>
                  Update ready
                </Menu.Item>
                <Menu.Item data-testid="simulate-error" onClick={() => simulateHostEvent("error")}>
                  Error (stays silent)
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  data-testid="simulate-reset"
                  onClick={() => useUpdater.setState({ available: null, ready: false })}
                >
                  Reset states
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          )}
        </Group>
      </Group>
    </div>
  );
}
