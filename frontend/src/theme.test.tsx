/// <reference types="node" />
// The gate scans the source tree from disk, so it needs Node's fs — the app
// project keeps node types out of the global scope for browser code, and this
// file opts back in rather than widening the project's types.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { MantineProvider, useMantineTheme } from "@mantine/core";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { theme } from "@/theme";

const SRC = join(process.cwd(), "src");

function shippedTheme() {
  const { result } = renderHook(() => useMantineTheme(), {
    wrapper: ({ children }) => <MantineProvider theme={theme} env="test">{children}</MantineProvider>,
  });
  return result.current;
}

describe("theme", () => {
  it("pins teal as the primary on the open-color scale", () => {
    // createTheme is an identity function — the scale only exists once the
    // provider merges the override onto the defaults, which is what the app
    // ships, so read it the way the app does.
    const shipped = shippedTheme();
    expect(shipped.primaryColor).toBe("teal");
    expect(shipped.colors.teal).toHaveLength(10);
    // open-color's teal-6: Mantine ships these exact values, and shade 6 is
    // the light-scheme primary the filled/outline variants derive from.
    expect(shipped.colors.teal[6]).toBe("#12b886");
    expect(shipped.primaryShade).toEqual({ light: 6, dark: 8 });
    expect(shipped.autoContrast).toBe(true);
  });
});

// The accent gate. Blue may survive only where the accent rule allows it:
// the work-status semantic, the capture token legend, FullCalendar's
// palette import — the import stays by design while its tokens are all
// retargeted — and the insertion band's accent, which is blue by the
// pinned look, not by drift (a small blue highlight marking where the
// task lands). Comments are stripped first,
// because a comment about blue paints nothing.
const ALLOWED: Array<{ file: string; pattern: RegExp }> = [
  { file: "lib/views.ts", pattern: /return "blue"/ },
  { file: "components/QuickAddComposer.tsx", pattern: /date: "blue"/ },
  { file: "components/StatusDot.tsx", pattern: /held \? "orange" : "blue"/ },
  { file: "components/HomeView.tsx", pattern: /color="blue"/ },
  { file: "components/WorkLogSection.tsx", pattern: /palettes\/blue\.css/ },
  { file: "components/ScheduleSection.tsx", pattern: /palettes\/blue\.css/ },
  // The band IS the accent — every blue pixel in these two files is the
  // sanctioned look (the prototype is the throwaway artifact it was pinned
  // on; it leaves with the capture step).
  { file: "components/InsertBand.tsx", pattern: /blue/i },
  { file: "prototype/tree-insertion/InsertBandPrototype.tsx", pattern: /blue/i },
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(path);
  }
  return out;
}

// The file's lines with comments removed, blanked in place so reported line
// numbers still point at the original file.
function codeLines(source: string): string[] {
  const withoutBlocks = source.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""));
  return withoutBlocks.split("\n").map((line) => line.replace(/(^|[^:])\/\/.*$/, "$1"));
}

describe("the accent gate", () => {
  it("leaves blue only where the accent rule allows it", () => {
    const violations: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).split(sep).join("/");
      if (/\.test\.tsx?$/.test(rel)) continue;
      const allowed = ALLOWED.filter((entry) => entry.file === rel).map((entry) => entry.pattern);
      codeLines(readFileSync(file, "utf8")).forEach((line, index) => {
        if (!/blue/i.test(line)) return;
        if (allowed.some((pattern) => pattern.test(line))) return;
        violations.push(`${rel}:${index + 1}: ${line.trim()}`);
      });
    }
    expect(violations).toEqual([]);
  });
});
