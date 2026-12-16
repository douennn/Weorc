import { Box, Checkbox, Select, SimpleGrid, Text } from "@mantine/core";
import { ActionIcon, Button, Group, Menu } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconFlask } from "@tabler/icons-react";
import { StatusesSection } from "@/components/StatusesSection";
import { showFailurePreview } from "@/lib/failurePreview";
import { defaultLocale, localeOptions, useLocaleStore } from "@/lib/locale";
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

// The locale section: the pref's one surface — a searchable picker of language names; the
// option list never gates the pref (the current and OS tags join it), so any stored tag shows.
function LocaleSection() {
  const tag = useLocaleStore((s) => s.locale);
  const options = localeOptions();

  return (
    <Box data-testid="locale-section">
      <Text fw={500}>Language</Text>
      <Text size="sm" c="dimmed">
        Date formats, week start, and sort order follow this language. Default:{" "}
        {defaultLocale()} (OS language).
      </Text>
      <Select
        mt="xs"
        maw={280}
        size="sm"
        aria-label="Language"
        searchable
        allowDeselect={false}
        data={options}
        value={tag}
        onChange={(value) => {
          if (value) useLocaleStore.getState().setLocale(value);
        }}
        data-testid="locale-input"
      />
    </Box>
  );
}

// The settings surface in two columns — task style left, application right (sizes and daily
// capacity ride the statuses seam later). Not a rooted view: nothing here reads ?root=.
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
    <div data-testid="page-settings" className="fill-scroll">
      <Text fw={500} size="lg" mb="md">
        Settings
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="lg">
        <div>
          <Text fw={600} mb="xs">
            Task settings
          </Text>
          <StatusesSection />
        </div>
        <div>
          <Text fw={600} mb="xs">
            Application settings
          </Text>
          <LocaleSection />
          <Group justify="space-between" mt="xl" data-testid="updates-section">
            <div>
              <Text fw={500}>Updates</Text>
              <Text size="sm" c="dimmed" data-testid="app-version">
                {version ? `Weorc ${version}` : "Weorc"}
              </Text>
              {/* Consent lives with the row it governs: unchecked (the default, and what any failed
                  read degrades to) means the host prompts before downloading; checked means silent. */}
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
                    notifications.show({
                      color: "red",
                      message: "Couldn't save that setting",
                    });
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
              {/* DEV only: replay the host's events to view the flow before releases exist;
                  import.meta.env.DEV is a build-time constant — production strips this whole subtree. */}
              {import.meta.env.DEV && (
                <Menu
                  withinPortal
                  position="bottom-end"
                  shadow="md"
                  width={210}
                >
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
                    <Menu.Label>Dev — simulate a flow</Menu.Label>
                    <Menu.Item
                      data-testid="simulate-available"
                      onClick={() => simulateHostEvent("available")}
                    >
                      Update available
                    </Menu.Item>
                    <Menu.Item
                      data-testid="simulate-ready"
                      onClick={() => simulateHostEvent("ready")}
                    >
                      Update ready
                    </Menu.Item>
                    <Menu.Item
                      data-testid="simulate-error"
                      onClick={() => simulateHostEvent("error")}
                    >
                      Error (stays silent)
                    </Menu.Item>
                    <Menu.Item
                      data-testid="simulate-failure"
                      onClick={showFailurePreview}
                    >
                      Failure banner
                    </Menu.Item>
                    <Menu.Divider />
                    <Menu.Item
                      data-testid="simulate-reset"
                      onClick={() =>
                        useUpdater.setState({ available: null, ready: false })
                      }
                    >
                      Reset states
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              )}
            </Group>
          </Group>
        </div>
      </SimpleGrid>
    </div>
  );
}
