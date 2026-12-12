# Weorc

A local-first personal work manager. Real workflows, low friction operations
for managing different type of task/todo's/projects. Deeply nestable items
with bi-directional data flows for status and size estimation.

> [!WARNING]
> **Pre-Alpha / Prototype**
> This project is in early development and as such bugs, instabilities, breaking changes are expected, and data loss may occur. Use at your own risk.

## Features

- **Home** — the day's page: an always-on capture bar (quick-add grammar:
  `tomorrow`, `p2`, goal tags ride in the title; multi-line paste lands
  through a will-create summary), the **Next-up** ladder answering "what
  now" (overdue → priority → due → size → tree order, with a sort picker
  to re-order it), and the **Time-blocking schedule** beside it — drag a
  ladder row onto the day grid to place it.
- **Tree view** — the full task hierarchy: drag to re-parent and indent,
  resizable columns, search + filters, sweep-complete on a status cell,
  a deep-edit modal with work notes, hold/block states; session-wide
  undo/redo (Ctrl+Z).
- **Kanban view** — the same tasks as status columns: drag cards between
  columns or onto Done (sweep-aware), with the root scoping the board
  like every other view.
- **Goals** — colored goal tags on tasks, a goals page of progress cards
  (ring, overdue count, notes), and a per-goal **review**: the completed
  set drawn as its hierarchy, with review notes.
- **Performance** — snapshot numbers and completion charts over a date
  range, focusable by goal or rooted at any task subtree (URL state).
- **Settings** — the status catalog: create, rename, reorder, blocking
  semantics (the vocabulary every view reads).

## Install

Weorc ships with installers:

- **Linux**: AppImage
- **Windows**: NSIS installer
- **MacOS**: _Untestable: Help wanted_

Download, install, launch.

## Language & region

Date formats, week start, and sort order follow the language chosen in
**Settings → Language** (default: your OS language); UI text is English. Spell-check dictionaries are chosen outside the app: the Linux
build ships with spell checking disabled, and WebView2 on Windows follows
the Windows display language while ignoring the page's `lang` attribute.
To change the dictionary language, change the OS language.

## Contributing

Building from source — prerequisites, dev loops, the test suites, and
the gates — lives in [CONTRIBUTING.md](CONTRIBUTING.md).
