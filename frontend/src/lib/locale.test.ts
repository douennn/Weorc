import { afterEach, describe, expect, it } from "vitest";
import { collator, localeName, localeOptions, resetLocale, useLocaleStore, weekStartDay } from "./locale";

afterEach(() => {
  resetLocale();
});

describe("weekStartDay", () => {
  it("reads the pref's first day as 0=Sunday..6=Saturday", () => {
    useLocaleStore.setState({ locale: "en-US" });
    expect(weekStartDay()).toBe(0);
    useLocaleStore.setState({ locale: "de-DE" });
    expect(weekStartDay()).toBe(1);
    useLocaleStore.setState({ locale: "ar-EG" });
    expect(weekStartDay()).toBe(6);
  });

  it("falls back to Monday when the tag cannot be read", () => {
    // setState bypasses the store's canonicalization on purpose — the fallback path.
    useLocaleStore.setState({ locale: "not a locale!" });
    expect(weekStartDay()).toBe(1);
  });
});

describe("collator", () => {
  it("collates by the pref's tag and caches per tag", () => {
    useLocaleStore.setState({ locale: "en-US" });
    const en = collator();
    expect(collator()).toBe(en);
    expect(en.compare("z", "ä")).toBeGreaterThan(0); // ä folds near a
    useLocaleStore.setState({ locale: "sv-SE" });
    const sv = collator();
    expect(sv).not.toBe(en);
    expect(sv.compare("z", "ä")).toBeLessThan(0); // ä is its own letter after z
  });
});

describe("localeName", () => {
  it("names tags from the runtime's CLDR and falls back to the tag", () => {
    expect(localeName("de-DE")).toBe("German (Germany)");
    expect(localeName("en-GB")).toBe("British English");
    expect(localeName("!!!")).toBe("!!!");
  });
});

describe("localeOptions", () => {
  it("common choices plus whatever the pref and OS hold, named and sorted", () => {
    // ca-ES is outside LOCALE_TAGS — the list must still show it.
    useLocaleStore.setState({ locale: "ca-ES" });
    const options = localeOptions();
    const values = options.map((o) => o.value);

    expect(values).toContain("en-GB");
    expect(values).toContain("ca-ES");
    expect(values).toContain(navigator.language || "en");
    expect(new Set(values).size).toBe(values.length);
    expect(options.find((o) => o.value === "ca-ES")?.label).toBe("Catalan (Spain)");

    const labels = options.map((o) => o.label);
    const byCollation = [...labels].sort((a, b) => collator().compare(a, b));
    expect(labels).toEqual(byCollation);
  });
});

describe("document language", () => {
  it("declares <html lang> from the pref and re-declares on change", () => {
    useLocaleStore.setState({ locale: "de-DE" });
    expect(document.documentElement.lang).toBe("de-DE");
    resetLocale();
    expect(document.documentElement.lang).toBe(navigator.language || "en");
  });
});
