// The app's locale: one explicit BCP-47 tag. The stored pref wins; the default is
// navigator.language — in the shipped webviews that is the process/OS locale
// (WebKitGTK setlocale, WebView2's accept-lang chain), never the lang attribute.
// An unparsable stored tag renders from the default and is left untouched.

import { create } from "zustand";
import { safeStorage } from "@/lib/prefsStorage";

export const LOCALE_KEY = "weorc.locale";

function canonicalTag(tag: string): string | null {
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? null;
  } catch {
    return null;
  }
}

/** The effective default when no pref is stored — the OS language. */
export function defaultLocale(): string {
  return navigator.language || "en";
}

// The picker's common choices — advisory only: the current and OS tags join the list by
// name below, so a stored pref outside it is still shown and selectable, never rejected.
export const LOCALE_TAGS: readonly string[] = [
  "en-US", "en-GB", "en-AU", "en-CA", "en-IE", "en-IN", "en-NZ", "en-ZA",
  "de-DE", "de-AT", "de-CH", "fr-FR", "fr-CA", "fr-BE", "fr-CH",
  "nl-NL", "nl-BE", "es-ES", "es-MX", "es-AR", "it-IT", "pt-PT", "pt-BR",
  "sv-SE", "nb-NO", "da-DK", "fi-FI", "pl-PL", "cs-CZ", "ro-RO", "el-GR",
  "tr-TR", "ru-RU", "uk-UA", "ar-EG", "he-IL", "hi-IN", "th-TH", "vi-VN",
  "id-ID", "ja-JP", "ko-KR", "zh-Hans-CN", "zh-Hant-TW",
];

const englishNames = new Intl.DisplayNames(["en"], { type: "language" });

/** The option label for a tag — the runtime's CLDR names, English to match the UI. */
export function localeName(tag: string): string {
  try {
    return englishNames.of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** The picker's options: the common choices plus whatever the pref or OS actually holds,
 *  named and sorted by the app's own collation. */
export function localeOptions(): { value: string; label: string }[] {
  const tags = [...LOCALE_TAGS];
  for (const candidate of [locale(), defaultLocale()]) {
    if (!tags.includes(candidate)) tags.push(candidate);
  }
  return tags
    .map((value) => ({ value, label: localeName(value) }))
    .sort((a, b) => collator().compare(a.label, b.label));
}

export function loadLocale(): string {
  try {
    const raw = safeStorage()?.getItem(LOCALE_KEY);
    if (raw) {
      const tag = canonicalTag(raw);
      if (tag) return tag;
    }
  } catch {
    // Storage unreadable: the default applies.
  }
  return defaultLocale();
}

export function saveLocale(tag: string): void {
  try {
    safeStorage()?.setItem(LOCALE_KEY, tag);
  } catch {
    // Private mode or quota: the pref stays session-only, never fatal.
  }
}

interface LocaleStore {
  locale: string;
  setLocale: (tag: string) => void;
}

export const useLocaleStore = create<LocaleStore>()((set) => ({
  locale: loadLocale(),
  setLocale: (tag) => {
    const canonical = canonicalTag(tag);
    if (!canonical) return;
    saveLocale(canonical);
    set({ locale: canonical });
  },
}));

// The plain-function read for formatters outside React — the same value the
// store publishes to components.
export function locale(): string {
  return useLocaleStore.getState().locale;
}

// The pref's week first day as 0=Sunday..6=Saturday (Intl reports 1=Monday..7=Sunday).
// weekInfo shipped as an accessor (JSC 2021, V8 99) before becoming getWeekInfo()
// (V8 130, JSC 2025), so both forms are read; Monday is the fallback of record.
export function weekStartDay(tag: string = locale()): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  try {
    const intlTag = new Intl.Locale(tag) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const info = intlTag.getWeekInfo ? intlTag.getWeekInfo() : intlTag.weekInfo;
    if (info && Number.isInteger(info.firstDay)) return (info.firstDay % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  } catch {
    // Unreadable tag or a runtime without week info: Monday.
  }
  return 1;
}

// The document declares the language in force.
useLocaleStore.subscribe((state, prev) => {
  if (state.locale !== prev.locale) document.documentElement.lang = state.locale;
});
document.documentElement.lang = locale();

// One collator for the pref's tag, rebuilt only when the tag changes — the sort
// comparators call this per row, so ambient localeCompare is off the table.
let collatorTag: string | null = null;
let collatorInstance: Intl.Collator | null = null;

export function collator(): Intl.Collator {
  const tag = locale();
  if (!collatorInstance || collatorTag !== tag) {
    collatorInstance = new Intl.Collator(tag);
    collatorTag = tag;
  }
  return collatorInstance;
}

// Test seam: re-read storage into the store. The render harness calls this per
// render so every test starts from what its storage says.
export function resetLocale(): void {
  useLocaleStore.setState({ locale: loadLocale() });
}
