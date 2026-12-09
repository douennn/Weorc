import { useRef, useState } from "react";
import { ActionIcon, Button, ColorInput, Group, Menu, TextInput, useMantineTheme } from "@mantine/core";
import { useNavigate } from "react-router";
import { IconDots, IconPalette, IconPencil, IconSettings } from "@tabler/icons-react";
import type { Status } from "@/lib/types";
import { showErrorToast } from "@/lib/notify";
import { statusActions } from "@/lib/statuses";
import { statusColor, themeSwatches } from "@/lib/views";

interface StatusColumnActionsProps {
  column: Status;
}

// Board-side quick edits: rename and color live in the ⋯ menu's panels
// (a popover cannot share focus with a header input — its own
// focus-outside dismissal closes it mid-typing). Creating and archiving
// statuses are settings-list actions, not this menu's.
export function StatusColumnActions({ column }: StatusColumnActionsProps) {
  const [renameValue, setRenameValue] = useState("");
  // "No further writes" for the rename in flight or cancelled — Enter and
  // blur both fire around the unmount, and a refusal resets it for retry.
  const renameDone = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPanel, setMenuPanel] = useState<"menu" | "rename" | "color">("menu");
  const [colorDraft, setColorDraft] = useState("");
  const navigate = useNavigate();
  const theme = useMantineTheme();
  const swatches = themeSwatches(theme.colors);
  // The paint the column resolves to without a custom color — Default's
  // promise, never written into the draft.
  const derived = statusColor({ ...column, color: "" });
  // The panel carries the paint the column uses, so the preview and the
  // picker open on it.
  const colorValue = colorDraft || derived;
  // Only a real change enters the draft: the picker restores the value on
  // blur, and a paint equal to the derived one is Default rather than a
  // pin — pinning it would stop the column recoloring with its type.
  const onColorChange = (value: string) => {
    if (value === colorValue) return;
    setColorDraft(value === derived ? "" : value);
  };

  const commitRename = async () => {
    if (renameDone.current) return;
    renameDone.current = true;
    const name = renameValue.trim();
    if (!name || name === column.name) {
      // Nothing to write — close the panel's menu.
      setMenuOpen(false);
      return;
    }
    try {
      await statusActions.update(column.id, { name });
      setMenuOpen(false);
    } catch (err) {
      // The duplicate-name refusal lands here — the panel stays open so
      // the fix is one edit away.
      renameDone.current = false;
      showErrorToast(err);
    }
  };

  const saveColor = async (color: string) => {
    try {
      await statusActions.update(column.id, { color });
      setMenuOpen(false);
      setMenuPanel("menu");
    } catch (err) {
      showErrorToast(err);
    }
  };

  return (
    <Menu
      opened={menuOpen}
      onChange={(open) => {
        setMenuOpen(open);
        if (!open) setMenuPanel("menu");
      }}
      withinPortal
      position="bottom-end"
      shadow="md"
      width={220}
    >
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={`Status actions for ${column.name}`}
          data-testid={`kanban-status-menu-${column.id}`}
        >
          <IconDots size={14} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {menuPanel === "rename" ? (
          <form
            style={{ padding: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              void commitRename();
            }}
          >
            <TextInput
              size="xs"
              autoFocus
              label="Name"
              value={renameValue}
              onChange={(e) => setRenameValue(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setMenuPanel("menu");
              }}
              aria-label={`Rename ${column.name}`}
              data-testid={`kanban-rename-input-${column.id}`}
            />
            <Group justify="space-between" mt={6}>
              <Button size="xs" variant="default" onClick={() => setMenuPanel("menu")} data-testid={`kanban-rename-back-${column.id}`}>
                Back
              </Button>
              <Button size="xs" type="submit" data-testid={`kanban-rename-save-${column.id}`}>
                Save
              </Button>
            </Group>
          </form>
        ) : menuPanel === "color" ? (
          <div style={{ padding: 8 }}>
            <ColorInput
              label="Color"
              size="xs"
              value={colorValue}
              onChange={onColorChange}
              swatches={swatches}
              swatchesPerRow={7}
              data-testid={`kanban-color-input-${column.id}`}
            />
            <Group justify="space-between" mt={6}>
              <Button size="xs" variant="subtle" onClick={() => void saveColor("")} data-testid={`kanban-color-default-${column.id}`}>
                Default
              </Button>
              <Group gap="xs">
                <Button size="xs" variant="default" onClick={() => setMenuPanel("menu")} data-testid={`kanban-color-back-${column.id}`}>
                  Back
                </Button>
                <Button size="xs" onClick={() => void saveColor(colorDraft)} data-testid={`kanban-color-save-${column.id}`}>
                  Save
                </Button>
              </Group>
            </Group>
          </div>
        ) : (
          <>
            <Menu.Item
              leftSection={<IconPencil size={14} />}
              // Kept open while the header edits: the menu's focus
              // restore on close would otherwise steal the rename
              // input's focus mid-typing.
              closeMenuOnClick={false}
              data-testid={`kanban-rename-${column.id}`}
              onClick={() => {
                renameDone.current = false;
                setRenameValue(column.name);
                setMenuPanel("rename");
              }}
            >
              Rename…
            </Menu.Item>
            <Menu.Item
              leftSection={<IconPalette size={14} />}
              closeMenuOnClick={false}
              data-testid={`kanban-color-${column.id}`}
              onClick={() => {
                setColorDraft(column.color ?? "");
                setMenuPanel("color");
              }}
            >
              Color…
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              leftSection={<IconSettings size={14} />}
              data-testid={`kanban-more-settings-${column.id}`}
              onClick={() => navigate("/settings")}
            >
              More settings…
            </Menu.Item>
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
