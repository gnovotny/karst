// @vitest-environment jsdom
// EventCalendar's month in a zone behind UTC, where a date-only value read as an instant would show
// on the day before, on 2026-11-16 (a faked clock). jsdom has no container queries: the narrow list
// of days is the stylesheet's.
const previousTZ = process.env.TZ;
process.env.TZ = "America/New_York";

import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { EventCalendar } from "../src/solid/composite/event-calendar";
import { installCatalogDomShims, mount, tick } from "./solid-harness";

let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 16, 12));
});
afterAll(() => {
  vi.useRealTimers();
  restoreDom?.();
  if (previousTZ === undefined) delete process.env.TZ;
  else process.env.TZ = previousTZ;
});

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

type Meeting = { id: string; title: string; at: Date };

// Local instants in New York.
const MEETINGS: Meeting[] = [
  { id: "m1", title: "Kickoff", at: new Date(2026, 10, 2, 9, 30) },
  { id: "m4", title: "Standup", at: new Date(2026, 10, 16, 9, 0) },
  { id: "m6", title: "Retro", at: new Date(2026, 10, 16, 16, 0) },
  { id: "m5", title: "Customer call", at: new Date(2026, 10, 16, 11, 0) },
  { id: "m7", title: "Drinks", at: new Date(2026, 10, 16, 18, 30) },
  { id: "m9", title: "Late", at: new Date(2026, 10, 30, 23, 30) },
];

/** Days stored as UTC midnight: the evening before in New York. */
const DEADLINES = [
  { id: "d1", title: "Invoice run", due: new Date(Date.UTC(2026, 10, 2)) },
  { id: "d2", title: "Tax filing", due: new Date(Date.UTC(2026, 10, 16)) },
];

const localDay = (at: Date) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

const eventsOn = (host: HTMLElement, day: string) =>
  [...host.querySelectorAll(`[data-day="${day}"] > div > ul [data-event]`)].map(
    (event) => event.getAttribute("aria-label") ?? event.getAttribute("title"),
  );

test("a Monday-first month of named days with today marked", async () => {
  const m = mount(() => (
    <EventCalendar
      data={MEETINGS}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialDate="2026-11"
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const days = [...m.host.querySelectorAll<HTMLElement>("li[data-day]")];
  expect(days).toHaveLength(42);
  // Each day is named by its heading: the sr-only long day, not the bare number.
  const today = m.host.querySelector<HTMLElement>('[aria-current="date"]')!;
  expect(today.dataset.day).toBe("2026-11-16");
  expect(today.querySelector("h3 .sr-only")?.textContent).toBe("Monday, November 16");
  expect(today.querySelector("h3")?.textContent).toContain("16");
  // The weekday heads start on Monday.
  expect(m.host.querySelector('[aria-hidden="true"].grid-cols-7')?.textContent).toBe(
    "MonTueWedThuFriSatSun",
  );
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("November 2026");
  // Events in time order; a busy day shows three, and "+N more" says so first, then names the day.
  expect(eventsOn(m.host, "2026-11-16")).toEqual([
    "9:00 AM Standup",
    "11:00 AM Customer call",
    "4:00 PM Retro",
  ]);
  expect(
    m.host
      .querySelector('[data-day="2026-11-16"] [aria-label^="+1 more"]')
      ?.getAttribute("aria-label"),
  ).toBe("+1 more: all 4 events on Monday, November 16");
  // A late local instant stays on its local day.
  expect(eventsOn(m.host, "2026-11-30")).toEqual(["11:30 PM Late"]);
  // Without onOpen or eventHref an event is not a control.
  expect(m.host.querySelector('[data-event="m1"]')?.tagName).toBe("SPAN");
});

test("date-only events sit on their own day without a time, by prop or by column", () => {
  for (const dateOnly of [true, undefined]) {
    const m = mount(() => (
      <EventCalendar
        data={DEADLINES}
        getRowId={(row) => row.id}
        dateKey="due"
        titleKey="title"
        dateOnly={dateOnly}
        initialDate="2026-11"
        onOpen={() => {}}
      />
    ));
    mounted.push(m);
    flush();
    expect(eventsOn(m.host, "2026-11-16")).toEqual(["Tax filing"]);
    expect(eventsOn(m.host, "2026-11-15")).toEqual([]);
    expect(eventsOn(m.host, "2026-11-02")).toEqual(["Invoice run"]);
  }
  // Read as instants, UTC midnight is the evening before in New York.
  const m = mount(() => (
    <EventCalendar
      data={DEADLINES}
      getRowId={(row) => row.id}
      dateKey="due"
      titleKey="title"
      dateOnly={false}
      initialDate="2026-11"
      onOpen={() => {}}
    />
  ));
  mounted.push(m);
  flush();
  expect(eventsOn(m.host, "2026-11-15")).toEqual(["7:00 PM Tax filing"]);
  // A date field holds instants too: 20:00 in New York is the next day in UTC, and the column of
  // instants keeps it on its local day with its time.
  const dinner = mount(() => (
    <EventCalendar
      data={[{ id: "e1", title: "Dinner", at: "2026-11-10T20:00:00-05:00" }]}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialDate="2026-11"
      onOpen={() => {}}
    />
  ));
  mounted.push(dinner);
  flush();
  expect(eventsOn(dinner.host, "2026-11-10")).toEqual(["8:00 PM Dinner"]);
});

test("a boolean title reads Yes or No", () => {
  const m = mount(() => (
    <EventCalendar
      data={[
        { id: "e1", done: true, due: new Date(Date.UTC(2026, 10, 16)) },
        { id: "e2", done: false, due: new Date(Date.UTC(2026, 10, 16)) },
      ]}
      getRowId={(row) => row.id}
      dateKey="due"
      titleKey="done"
      initialDate="2026-11"
      onOpen={() => {}}
    />
  ));
  mounted.push(m);
  flush();
  expect(eventsOn(m.host, "2026-11-16")).toEqual(["No", "Yes"]);
});

test("initialDate takes a day or a month; anything else shows this month", () => {
  for (const [initialDate, shown] of [
    ["2027-03-16", "March 2027"],
    ["2027-13", "November 2026"],
    ["soon", "November 2026"],
  ]) {
    const m = mount(() => (
      <EventCalendar
        data={MEETINGS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        initialDate={initialDate}
      />
    ));
    mounted.push(m);
    flush();
    expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe(shown);
  }
});

test("previous, next and Today move the month; Today hands focus to the month", async () => {
  const m = mount(() => (
    <EventCalendar
      data={MEETINGS}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialDate="2026-11"
    />
  ));
  mounted.push(m);
  flush();
  const button = (name: string) =>
    [...m.host.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
    )!;
  expect(button("Today").disabled).toBe(true);
  button("Next month").click();
  flush();
  await tick();
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("December 2026");
  expect(button("Today").disabled).toBe(false);
  button("Previous month").click();
  button("Previous month").click();
  flush();
  await tick();
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("October 2026");
  button("Today").focus();
  button("Today").click();
  flush();
  await tick();
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("November 2026");
  // Today disables itself; focus goes to the month, not to the page.
  expect(button("Today").disabled).toBe(true);
  expect(document.activeElement).toBe(m.host.querySelector("h2[aria-live]"));
});

test("a week lists every event of its seven days; previous and next move a week", async () => {
  const m = mount(() => (
    <EventCalendar
      data={MEETINGS}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialView="week"
      initialDate="2026-11-18"
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const shownDays = () =>
    [...m.host.querySelectorAll<HTMLElement>("li[data-day]")].map((day) => day.dataset.day);
  const button = (name: string) =>
    [...m.host.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
    )!;
  expect(shownDays()).toEqual([
    "2026-11-16",
    "2026-11-17",
    "2026-11-18",
    "2026-11-19",
    "2026-11-20",
    "2026-11-21",
    "2026-11-22",
  ]);
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("Week of Nov 16, 2026");
  expect(m.host.querySelector('[data-slot="event-calendar"]')?.getAttribute("data-view")).toBe(
    "week",
  );
  // No "+N more" in a week: a busy day lists all four.
  expect(eventsOn(m.host, "2026-11-16")).toEqual([
    "9:00 AM Standup",
    "11:00 AM Customer call",
    "4:00 PM Retro",
    "6:30 PM Drinks",
  ]);
  expect(m.host.querySelector('[aria-label^="+"]')).toBeNull();
  expect(button("Today").disabled).toBe(true);
  button("Next week").click();
  flush();
  await tick();
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("Week of Nov 23, 2026");
  expect(shownDays()[0]).toBe("2026-11-23");
  expect(eventsOn(m.host, "2026-11-30")).toEqual([]);
  expect(m.host.querySelector('[data-slot="empty-state"]')?.textContent).toBe(
    "No events this week.",
  );
  button("Next week").click();
  flush();
  await tick();
  // The week across two months shows both months' days, none dimmed.
  expect(shownDays()[0]).toBe("2026-11-30");
  expect(eventsOn(m.host, "2026-11-30")).toEqual(["11:30 PM Late"]);
  expect(m.host.querySelector('[data-day="2026-12-01"]')?.className).not.toContain("hidden");
  button("Previous week").click();
  button("Previous week").click();
  flush();
  await tick();
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("Week of Nov 16, 2026");
});

test("the Month and Week switch keeps the period: this month opens on today's week", async () => {
  const m = mount(() => (
    <EventCalendar data={MEETINGS} getRowId={(row) => row.id} dateKey="at" titleKey="title" />
  ));
  mounted.push(m);
  flush();
  await tick();
  const heading = () => m.host.querySelector("h2[aria-live]")?.textContent;
  const control = (name: string) =>
    [...m.host.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
    )!;
  const press = async (name: string) => {
    control(name).click();
    flush();
    await tick();
  };
  expect(heading()).toBe("November 2026");
  expect(control("Month").getAttribute("aria-pressed")).toBe("true");
  expect(control("Week").getAttribute("aria-pressed")).toBe("false");
  await press("Week");
  expect(heading()).toBe("Week of Nov 16, 2026");
  expect(control("Week").getAttribute("aria-pressed")).toBe("true");
  // Pressing the pressed view keeps it.
  await press("Week");
  expect(heading()).toBe("Week of Nov 16, 2026");
  await press("Next week");
  await press("Next week");
  await press("Month");
  // The week of Nov 30 holds its day: November.
  expect(heading()).toBe("November 2026");
  await press("Next month");
  await press("Week");
  // Another month opens on its first week.
  expect(heading()).toBe("Week of Nov 30, 2026");
  await press("Today");
  expect(heading()).toBe("Week of Nov 16, 2026");
});

test("on a Wednesday, weeks step from Monday, so Month after two weeks opens on their month", async () => {
  vi.setSystemTime(new Date(2026, 10, 18, 12));
  try {
    const m = mount(() => (
      <EventCalendar
        data={MEETINGS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        initialView="week"
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const press = async (name: string) => {
      [...m.host.querySelectorAll<HTMLButtonElement>("button")]
        .find(
          (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
        )!
        .click();
      flush();
      await tick();
    };
    const heading = () => m.host.querySelector("h2[aria-live]")?.textContent;
    expect(heading()).toBe("Week of Nov 16, 2026");
    await press("Next week");
    await press("Next week");
    expect(heading()).toBe("Week of Nov 30, 2026");
    await press("Month");
    expect(heading()).toBe("November 2026");
  } finally {
    vi.setSystemTime(new Date(2026, 10, 16, 12));
  }
});

test("a later move's answer wins over an earlier one that lands after it; the grid is busy meanwhile", async () => {
  const answers = new Map<string, (rows: Meeting[]) => void>();
  const m = mount(() => (
    <EventCalendar
      load={(range) =>
        new Promise<Meeting[]>((resolve) => {
          answers.set(range.from, (rows) =>
            resolve(
              rows.filter((row) => localDay(row.at) >= range.from && localDay(row.at) <= range.to),
            ),
          );
        })
      }
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialView="week"
      initialDate="2026-11-09"
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const settle = async () => {
    await tick();
    flush();
    await tick();
  };
  const press = async (name: string) => {
    [...m.host.querySelectorAll<HTMLButtonElement>("button")]
      .find(
        (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
      )!
      .click();
    flush();
    await tick();
  };
  const grid = () => m.host.querySelector("ol")!.parentElement!;
  answers.get("2026-11-09")!(MEETINGS);
  await settle();
  expect(grid().hasAttribute("aria-busy")).toBe(false);
  await press("Next week");
  expect(grid().getAttribute("aria-busy")).toBe("true");
  await press("Next week");
  // The second move's week (Nov 23) answers first, the first move's (Nov 16) last.
  answers.get("2026-11-23")!(MEETINGS);
  await settle();
  answers.get("2026-11-16")!(MEETINGS);
  await settle();
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("Week of Nov 23, 2026");
  expect(eventsOn(m.host, "2026-11-16")).toEqual([]);
  expect(m.host.querySelectorAll("[data-event]")).toHaveLength(0);
  expect(m.host.querySelector('[data-slot="empty-state"]')?.textContent).toBe(
    "No events this week.",
  );
  expect(grid().hasAttribute("aria-busy")).toBe(false);
});

test("load reads the shown days again after each move, under a loading state at first", async () => {
  const ranges: { from: string; to: string }[] = [];
  let answer: ((rows: Meeting[]) => void) | undefined;
  const m = mount(() => (
    <EventCalendar
      load={(range) => {
        ranges.push(range);
        return new Promise<Meeting[]>((resolve) => {
          answer = (rows) =>
            resolve(
              rows.filter((row) => localDay(row.at) >= range.from && localDay(row.at) <= range.to),
            );
        });
      }}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialDate="2026-11"
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(ranges).toEqual([{ from: "2026-10-26", to: "2026-12-06" }]);
  expect(m.host.querySelector('[data-slot="loading-state"]')).not.toBeNull();
  answer!(MEETINGS);
  await tick();
  flush();
  await tick();
  expect(m.host.querySelector('[data-slot="loading-state"]')).toBeNull();
  expect(eventsOn(m.host, "2026-11-02")).toEqual(["9:30 AM Kickoff"]);
  const press = async (name: string) => {
    [...m.host.querySelectorAll<HTMLButtonElement>("button")]
      .find(
        (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
      )!
      .click();
    flush();
    await tick();
  };
  await press("Week");
  answer!(MEETINGS);
  await tick();
  flush();
  await tick();
  await press("Next week");
  answer!(MEETINGS);
  await tick();
  flush();
  await tick();
  expect(ranges.slice(1)).toEqual([
    { from: "2026-11-16", to: "2026-11-22" },
    { from: "2026-11-23", to: "2026-11-29" },
  ]);
  expect(m.host.querySelector("h2[aria-live]")?.textContent).toBe("Week of Nov 23, 2026");
  expect(m.host.querySelector('[data-slot="empty-state"]')?.textContent).toBe(
    "No events this week.",
  );
});

test("a failed load shows ErrorState in place of the days; the header stays; Try again reads them again", async () => {
  let loads = 0;
  const m = mount(() => (
    <EventCalendar
      load={async () => {
        loads += 1;
        if (loads === 1)
          throw Object.assign(new Error("KST_SERVER_OPERATION_OUTCOME_UNKNOWN: no answer"), {
            code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
          });
        return MEETINGS;
      }}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialDate="2026-11"
    />
  ));
  mounted.push(m);
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
  const calendar = m.host.querySelector('[data-slot="event-calendar"]')!;
  expect(calendar.querySelector(':scope > [data-slot="error-state"]')?.textContent).toBe(
    "Something went wrong.Could not reach the server.Try again",
  );
  expect(calendar.querySelector("h2[aria-live]")?.textContent).toBe("November 2026");
  expect(calendar.querySelector("[data-day]")).toBeNull();
  calendar.querySelector<HTMLButtonElement>('[data-slot="error-state"] button')!.click();
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
  expect(calendar.querySelector('[data-slot="error-state"]')).toBeNull();
  expect(loads).toBe(2);
  expect(eventsOn(m.host, "2026-11-02")).toEqual(["9:30 AM Kickoff"]);
});

test("an event opens through onOpen or links through eventHref; selectedId marks one", () => {
  const opened: string[] = [];
  const m = mount(() => (
    <>
      <EventCalendar
        data={MEETINGS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        initialDate="2026-11"
        selectedId="m1"
        onOpen={(id) => opened.push(id)}
      />
      <EventCalendar
        data={MEETINGS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        initialDate="2026-11"
        eventHref={(row) => `/meetings/${row.id}`}
      />
    </>
  ));
  mounted.push(m);
  flush();
  const [buttons, links] = [...m.host.querySelectorAll('[data-slot="event-calendar"]')];
  const kickoff = buttons!.querySelector<HTMLButtonElement>('[data-event="m1"]')!;
  expect(kickoff.tagName).toBe("BUTTON");
  expect(kickoff.getAttribute("aria-current")).toBe("true");
  expect(buttons!.querySelector('[data-event="m4"]')?.hasAttribute("aria-current")).toBe(false);
  kickoff.click();
  expect(opened).toEqual(["m1"]);
  expect(links!.querySelector('[data-event="m1"]')?.getAttribute("href")).toBe("/meetings/m1");
});

test("a month without events keeps its days under the empty message", async () => {
  const m = mount(() => (
    <EventCalendar
      data={MEETINGS}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialDate="2027-01"
      emptyText="Nothing booked."
    />
  ));
  mounted.push(m);
  flush();
  expect(m.host.querySelector('[data-slot="empty-state"]')?.textContent).toBe("Nothing booked.");
  expect(m.host.querySelectorAll("li[data-day]").length).toBeGreaterThanOrEqual(35);
  [...m.host.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent === "Today")!
    .click();
  flush();
  await tick();
  // November has events: no message.
  expect(m.host.querySelector('[data-slot="empty-state"]')).toBeNull();
});

// BUGS #6536's sibling: a load that answered undefined threw "reading 'flatMap'". It shows no days
// and no empty message, which would say the month has no events; the header stays.
test("a load that answers undefined shows no days, no empty message and no fault, before and after events", async () => {
  const [answer, setAnswer] = createSignal<Meeting[] | undefined>(undefined);
  const m = mount(() => (
    <EventCalendar
      load={() => answer() as Meeting[]}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialDate="2026-11"
    />
  ));
  mounted.push(m);
  const shown = () => ({
    days: m.host.querySelectorAll("li[data-day]").length,
    empty: m.host.querySelector('[data-slot="empty-state"]'),
    error: m.host.querySelector('[data-slot="error-state"]'),
    heading: m.host.querySelector("h2[aria-live]")?.textContent,
  });
  flush();
  await tick();
  expect(shown()).toEqual({ days: 0, empty: null, error: null, heading: "November 2026" });
  setAnswer(MEETINGS);
  flush();
  await tick();
  expect(eventsOn(m.host, "2026-11-02")).toEqual(["9:30 AM Kickoff"]);
  setAnswer(undefined);
  flush();
  await tick();
  expect(shown()).toEqual({ days: 0, empty: null, error: null, heading: "November 2026" });
});
