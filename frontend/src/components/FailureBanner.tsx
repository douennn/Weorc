import { Alert, Anchor, Button, Group, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import type { Record as FailureRecord } from "../../bindings/github.com/douennn/weorc/internal/failsurface";
import { FailureService } from "../../bindings/github.com/douennn/weorc/internal/failsurface";
import { setFailurePreviewSink } from "@/lib/failurePreview";

const TITLES: Record<string, string> = {
  migration: "The last launch didn't start",
  skew: "The last launch didn't start",
  "backup-abort": "Update cancelled",
  "rollback-performed": "Update rolled back",
  "rollback-exhausted": "Update couldn't be rolled back",
};

export function FailureBanner() {
  const [record, setRecord] = useState<FailureRecord | null>(null);

  useEffect(() => {
    let cancelled = false;
    setFailurePreviewSink(setRecord);
    void FailureService.GetLastFailure()
      .then((rec) => {
        if (!cancelled && rec.time) setRecord(rec);
      })
      // No record, or an unreadable one: the failing launch already had its dialog.
      .catch(() => undefined);
    return () => {
      cancelled = true;
      setFailurePreviewSink(null);
    };
  }, []);

  if (!record) return null;

  const dismiss = () => {
    setRecord(null);
    void FailureService.DismissFailure().catch(() => undefined);
  };

  return (
    <Alert
      color="orange"
      variant="light"
      icon={<IconAlertTriangle size={16} />}
      title={TITLES[record.class] ?? "The last launch didn't start"}
      mb="xs"
      data-testid="failure-banner"
    >
      <Text size="sm" fw={500} style={{ whiteSpace: "pre-line" }}>
        {record.headline}
      </Text>
      {record.action && (
        <Text size="sm" mt={4} style={{ whiteSpace: "pre-line" }}>
          {record.action}
        </Text>
      )}
      {record.record_path && (
        <Text size="sm" mt={4}>
          Saved to: {record.record_path}
        </Text>
      )}
      {record.error && (
        <Text size="xs" c="dimmed" mt={6} style={{ whiteSpace: "pre-line" }}>
          {"Technical details:\n"}
          {record.error}
        </Text>
      )}
      <Group justify="space-between" mt="xs" wrap="nowrap">
        {record.issue_url && (
          <Anchor
            href={record.issue_url}
            target="_blank"
            rel="noreferrer"
            size="xs"
            data-testid="failure-report"
          >
            Report an issue
          </Anchor>
        )}
        <Button
          size="xs"
          variant="white"
          onClick={dismiss}
          data-testid="failure-dismiss"
        >
          Got it
        </Button>
      </Group>
    </Alert>
  );
}
