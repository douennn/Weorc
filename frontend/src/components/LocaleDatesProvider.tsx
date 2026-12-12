import { type ReactNode } from "react";
import { DatesProvider } from "@mantine/dates";
import { useLocaleStore, weekStartDay } from "@/lib/locale";

// One root provider: every DatePickerInput grid reads the pref's week start through this
// context; the store subscription recomputes it live, since the root tree never remounts.
export function LocaleDatesProvider({ children }: { children: ReactNode }) {
  const tag = useLocaleStore((s) => s.locale);
  return <DatesProvider settings={{ firstDayOfWeek: weekStartDay(tag) }}>{children}</DatesProvider>;
}
