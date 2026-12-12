import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MantineProvider } from "@mantine/core";
import { DatePickerInput, useDatesContext } from "@mantine/dates";
import { afterEach, describe, expect, it } from "vitest";
import { LocaleDatesProvider } from "./LocaleDatesProvider";
import { resetLocale, useLocaleStore } from "@/lib/locale";

afterEach(() => {
  resetLocale();
});

function Probe() {
  const ctx = useDatesContext();
  return <span data-testid="first-day">{ctx.getFirstDayOfWeek(undefined)}</span>;
}

function renderPicker() {
  return render(
    <MantineProvider env="test">
      <LocaleDatesProvider>
        <Probe />
        <DatePickerInput label="Due" />
      </LocaleDatesProvider>
    </MantineProvider>,
  );
}

const weekdayHeaders = (): (string | null)[] =>
  screen.getAllByRole("columnheader").map((c) => c.textContent);

describe("LocaleDatesProvider", () => {
  it("carries the pref's week start into the picker context", () => {
    useLocaleStore.setState({ locale: "en-US" });
    renderPicker();
    expect(screen.getByTestId("first-day")).toHaveTextContent("0");

    act(() => useLocaleStore.setState({ locale: "de-DE" }));
    expect(screen.getByTestId("first-day")).toHaveTextContent("1");
  });

  it("names the calendar chrome in the pref's language", async () => {
    const user = userEvent.setup();
    useLocaleStore.setState({ locale: "de-DE" });
    renderPicker();

    await user.click(screen.getByLabelText("Due"));
    // Month title via dayjs ("MMMM YYYY") — German only if the provider passes the pref's
    // locale and dayjs has the language registered.
    expect(await screen.findByText(/Dezember \d{4}/)).toBeInTheDocument();
  });

  it("the open grid re-derives its week start when the pref changes", async () => {
    const user = userEvent.setup();
    useLocaleStore.setState({ locale: "en-US" });
    renderPicker();

    await user.click(screen.getByLabelText("Due"));
    await waitFor(() => expect(weekdayHeaders()[0]).toBe("Su"));

    // The root tree never remounts on a pref change — the subscription is what moves the grid.
    act(() => useLocaleStore.setState({ locale: "de-DE" }));
    expect(weekdayHeaders()[0]).toBe("Mo");
  });
});
