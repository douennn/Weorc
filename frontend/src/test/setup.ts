// First: registering the bindings module mock before any test file (or its
// imports) loads the real module the api client calls.
import "./bindingsStub";
import { readFileSync } from "node:fs";
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { resetBindings } from "./bindingsStub";
// The shared app classes (app.css) reach jsdom's cascade the way a browser
// loads them — a style element carrying the real file's contents. Tests that
// pin a class-based style (the title button's underline offset) would
// otherwise see nothing: vitest stubs CSS imports by default, `?raw`
// included, and its module URLs are not file URLs, so the file is read from
// the package root the npm scripts run from.
const appStyles = document.createElement("style");
appStyles.textContent = readFileSync("src/app.css", "utf8");
document.head.appendChild(appStyles);

// jsdom does not implement matchMedia; Mantine's color-scheme hook needs it.
if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// jsdom does not implement ResizeObserver; Mantine's ScrollArea measures with it.
if (typeof window !== "undefined" && !window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

// jsdom does not implement the Font Face Set API; Mantine 9's autosizing
// Textarea re-measures on `document.fonts` `loadingdone` with no guard.
if (typeof document !== "undefined" && !document.fonts) {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: {
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    },
  });
}

// jsdom does not implement scrollIntoView; Mantine's Combobox scrolls the
// selected option into view when a dropdown opens.
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// Explicit, not relying on the libraries' auto-registration: cleanup between
// tests, and never leak a stubbed binding answer (or spy) into the next test.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetBindings();
});
