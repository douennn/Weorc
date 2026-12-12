import { type ReactNode } from "react";
import { DatesProvider } from "@mantine/dates";
import { useLocaleStore, weekStartDay } from "@/lib/locale";

// dayjs ships its names as side-effect locale modules — importing registers each language
// without touching dayjs's global current, so the pickers' dayjs chrome can follow the pref.
import "dayjs/locale/ar";
import "dayjs/locale/cs";
import "dayjs/locale/da";
import "dayjs/locale/de";
import "dayjs/locale/el";
import "dayjs/locale/es";
import "dayjs/locale/fi";
import "dayjs/locale/fr";
import "dayjs/locale/he";
import "dayjs/locale/hi";
import "dayjs/locale/id";
import "dayjs/locale/it";
import "dayjs/locale/ja";
import "dayjs/locale/ko";
import "dayjs/locale/nb";
import "dayjs/locale/nl";
import "dayjs/locale/pl";
import "dayjs/locale/pt";
import "dayjs/locale/ro";
import "dayjs/locale/ru";
import "dayjs/locale/sv";
import "dayjs/locale/th";
import "dayjs/locale/tr";
import "dayjs/locale/uk";
import "dayjs/locale/vi";
import "dayjs/locale/zh";

// One root provider: every DatePickerInput grid reads the pref's week start and language
// through this context; the store subscription recomputes both live — the root tree never remounts.
export function LocaleDatesProvider({ children }: { children: ReactNode }) {
  const tag = useLocaleStore((s) => s.locale);
  return (
    <DatesProvider settings={{ locale: tag, firstDayOfWeek: weekStartDay(tag) }}>{children}</DatesProvider>
  );
}
