// @vitest-environment jsdom
/** DatePicker, Calendar and FormDatePicker on Kobalte: ISO day values, month/year jumps, typed segments. */
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { Calendar, DatePicker, type DateRange } from "../src/solid/ui/date-picker";
import { solidCatalogFamilyExamples } from "../src/solid-roster/guidance-examples";
import * as fixtures from "./fixtures/form-inputs";
import {
  installCatalogDomShims,
  loadCatalogExamples,
  loadedCatalogExample,
  mount,
  tick,
  waitUntil,
} from "./solid-harness";

const mounted: Array<{ dispose(): void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

async function settle() {
  flush();
  await tick();
  flush();
}
async function render(fn: () => JSX.Element) {
  const view = mount(fn);
  mounted.push(view);
  await settle();
  return view.host;
}

const DAY = '[role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month])';
const days = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>(DAY)];
const day = (root: ParentNode, iso: string) =>
  root.querySelector<HTMLElement>(`[role="gridcell"] > [role="button"][data-value="${iso}"]`)!;
async function click(element: HTMLElement) {
  element.click();
  await settle();
}
const visibleMonths = (root: ParentNode) => [
  ...new Set(days(root).map((cell) => cell.getAttribute("data-value")!.slice(0, 7))),
];

async function choose(root: HTMLElement, label: string, option: string) {
  const trigger = root.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await settle();
  await waitUntil(() =>
    [...root.querySelectorAll('[role="option"]')].some(
      (item) => item.textContent?.trim() === option,
    ),
  );
  await click(
    [...root.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent?.trim() === option,
    )!,
  );
}

async function key(segment: HTMLElement, name: string) {
  segment.focus();
  segment.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
  );
  await settle();
}
const segment = (root: ParentNode, type: string) =>
  root.querySelector<HTMLElement>(`[role="spinbutton"][data-type="${type}"]`)!;
const segmentTypes = (root: ParentNode) =>
  [...root.querySelectorAll('[role="spinbutton"]')].map((item) => item.getAttribute("data-type"));

async function typeInto(segment: HTMLElement, text: string) {
  segment.focus();
  for (const data of text) {
    segment.dispatchEvent(
      new InputEvent("beforeinput", {
        data,
        inputType: "insertText",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
  }
}

/** Types a day into the editable segments of one DateField, in the order the locale shows them. */
async function typeDay(field: Element, iso: string) {
  const [year, month, date] = iso.split("-");
  const parts: Record<string, string> = { year: year!, month: month!, day: date! };
  for (const segment of field.querySelectorAll<HTMLElement>('[role="spinbutton"]')) {
    await typeInto(segment, parts[segment.getAttribute("data-type")!]!);
  }
}

describe("Calendar", () => {
  test("selects one day as an ISO day and jumps by the month and year Selects", async () => {
    const changes: Array<string | null> = [];
    const host = await render(() => (
      <Calendar defaultValue="2026-10-23" onChange={(value) => changes.push(value)} />
    ));
    expect(visibleMonths(host)).toEqual(["2026-10"]);
    expect(day(host, "2026-10-23").hasAttribute("data-selected")).toBe(true);
    await click(day(host, "2026-10-05"));
    expect(changes).toEqual(["2026-10-05"]);
    await choose(host, "Month", "March");
    expect(visibleMonths(host)).toEqual(["2026-03"]);
    await choose(host, "Year", "2031");
    expect(visibleMonths(host)).toEqual(["2031-03"]);
    await click(day(host, "2031-03-14"));
    expect(changes).toEqual(["2026-10-05", "2031-03-14"]);
  });

  test("selects a range in two clicks across side-by-side months", async () => {
    const [range, setRange] = createSignal<DateRange | null>(null);
    const host = await render(() => (
      <Calendar mode="range" months={2} value={range()} onChange={setRange} min="2026-10-02" />
    ));
    await choose(host, "Year", "2026");
    await choose(host, "Month", "October");
    expect(visibleMonths(host)).toEqual(["2026-10", "2026-11"]);
    expect(host.querySelectorAll('[role="grid"]')).toHaveLength(2);
    expect(day(host, "2026-10-01").hasAttribute("data-disabled")).toBe(true);
    await click(day(host, "2026-11-03"));
    expect(range()).toBeNull();
    await click(day(host, "2026-10-28"));
    expect(range()).toEqual({ start: "2026-10-28", end: "2026-11-03" });
    expect(day(host, "2026-10-30").hasAttribute("data-selected")).toBe(true);
  });

  test("toggles several days", async () => {
    const [picked, setPicked] = createSignal<string[]>(["2026-10-01"]);
    const host = await render(() => (
      <Calendar mode="multiple" value={picked()} onChange={setPicked} />
    ));
    await click(day(host, "2026-10-09"));
    await click(day(host, "2026-10-03"));
    expect(picked()).toEqual(["2026-10-01", "2026-10-03", "2026-10-09"]);
    await click(day(host, "2026-10-01"));
    expect(picked()).toEqual(["2026-10-03", "2026-10-09"]);
  });

  test("shows a value set after mount", async () => {
    const [value, setValue] = createSignal<string | null>(null);
    const host = await render(() => <Calendar value={value()} onChange={setValue} />);
    setValue("2027-05-10");
    await settle();
    expect(visibleMonths(host)).toEqual(["2027-05"]);
    expect(day(host, "2027-05-10").hasAttribute("data-selected")).toBe(true);
    // A pick in another visible month keeps the view.
    await click(day(host, "2027-05-20"));
    expect(value()).toBe("2027-05-20");
    expect(visibleMonths(host)).toEqual(["2027-05"]);
  });

  test("throws on a value that is not a YYYY-MM-DD day", async () => {
    expect(() => mount(() => <Calendar value="10/23/2026" />)).toThrow(
      /not a YYYY-MM-DD calendar day/u,
    );
  });
});

describe("DatePicker", () => {
  test("typed segments and the popover calendar report ISO days", async () => {
    const [value, setValue] = createSignal<string | null>(null);
    const host = await render(() => <DatePicker label="Due" value={value()} onChange={setValue} />);
    await typeDay(host.querySelector('[role="group"] [role="presentation"]')!, "2026-02-17");
    expect(value()).toBe("2026-02-17");
    // Each filled segment announces its value (patched: Kobalte left day and year "Empty" and month " – February").
    expect(
      [...host.querySelectorAll('[role="spinbutton"]')].map((segment) =>
        segment.getAttribute("aria-valuetext"),
      ),
    ).toEqual(["2 – February", "17", "2026"]);
    // The trigger's accessible name is its own label alone; the group is named by the visible label.
    expect(
      host.querySelector('button[aria-label="Open Due calendar"]')!.getAttribute("aria-labelledby"),
    ).toBeNull();
    const group = host.querySelector("[aria-labelledby]")!;
    expect(document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent).toBe(
      "Due",
    );
    await click(host.querySelector<HTMLElement>('button[aria-label="Open Due calendar"]')!);
    await waitUntil(() => document.querySelector(DAY) !== null);
    expect(visibleMonths(document)).toEqual(["2026-02"]);
    await click(day(document, "2026-02-20"));
    expect(value()).toBe("2026-02-20");
    expect(host.querySelector('[data-type="day"]')!.textContent).toBe("20");
  });

  test.each([
    [
      "the day",
      [
        ["year", "2026"],
        ["month", "03"],
        ["day", "8"],
      ],
    ],
    [
      "the month",
      [
        ["day", "08"],
        ["year", "2026"],
        ["month", "3"],
      ],
    ],
  ] as const)(
    "commits a day whose last typed segment is %s, typed as one digit",
    async (_last, steps) => {
      const changes: Array<string | null> = [];
      const host = await render(() => (
        <DatePicker label="Due" onChange={(value) => changes.push(value)} />
      ));
      for (const [type, text] of steps) await typeInto(segment(host, type), text);
      expect(changes).toEqual(["2026-03-08"]);
    },
  );

  // Kobalte 2.1.0 keeps the other segments, so the person retypes only the one cleared.
  test("Backspace on one segment of a full day reports no day and keeps the other segments", async () => {
    const changes: Array<string | null> = [];
    const [value, setValue] = createSignal<string | null>("2026-03-08");
    const host = await render(() => (
      <DatePicker
        label="Due"
        value={value()}
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      />
    ));
    await key(segment(host, "day"), "Backspace");
    expect(changes).toEqual([null]);
    expect(
      segmentTypes(host).map((type) => segment(host, type!).hasAttribute("data-placeholder")),
    ).toEqual([false, true, false]);
  });

  test("segments are month, day, year whatever the browser language", async () => {
    const language = Object.getOwnPropertyDescriptor(Navigator.prototype, "language")!;
    const languages = Object.getOwnPropertyDescriptor(Navigator.prototype, "languages")!;
    Object.defineProperty(Navigator.prototype, "language", {
      configurable: true,
      get: () => "cs-CZ",
    });
    Object.defineProperty(Navigator.prototype, "languages", {
      configurable: true,
      get: () => ["cs-CZ"],
    });
    try {
      const changes: Array<string | null> = [];
      const host = await render(() => (
        <DatePicker label="Due" onChange={(value) => changes.push(value)} />
      ));
      expect(segmentTypes(host)).toEqual(["month", "day", "year"]);
      const [first, second, third] = host.querySelectorAll<HTMLElement>('[role="spinbutton"]');
      await typeInto(first!, "10");
      await typeInto(second!, "16");
      await typeInto(third!, "2026");
      expect(changes.at(-1)).toBe("2026-10-16");
    } finally {
      Object.defineProperty(Navigator.prototype, "language", language);
      Object.defineProperty(Navigator.prototype, "languages", languages);
    }
  });

  test("a typed range reports only complete, ordered ranges", async () => {
    const changes: Array<DateRange | null> = [];
    const host = await render(() => (
      <DatePicker label="Stay" mode="range" onChange={(value) => changes.push(value)} />
    ));
    const [start, end] = host.querySelectorAll('[role="presentation"]');
    await typeDay(start!, "2026-05-10");
    expect(changes).toEqual([]);
    await typeDay(end!, "2026-05-12");
    expect(changes).toEqual([{ start: "2026-05-10", end: "2026-05-12" }]);
    await typeDay(start!, "2026-05-20");
    expect(changes.at(-1)).toBeNull();
  });

  test("the family example updates its text from a calendar pick", async () => {
    const loaded = await loadCatalogExamples({
      "family/date-picker": solidCatalogFamilyExamples["family/date-picker"]!,
    });
    try {
      const host = await render(loadedCatalogExample(loaded.module, "family/date-picker"));
      expect(host.textContent).toContain("Due: 2026-10-23");
      await click(host.querySelector<HTMLElement>('button[aria-label="Open Due calendar"]')!);
      await waitUntil(() => document.querySelector(DAY) !== null);
      await click(day(document, "2026-10-29"));
      expect(host.textContent).toContain("Due: 2026-10-29");
    } finally {
      loaded.dispose();
    }
  });
});

describe("FormDatePicker", () => {
  test("a day typed with its last segment as one digit submits as UTC midnight", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.DateInputFixture onSubmit={(value) => submitted.push(value)} />
    ));
    await typeInto(segment(host, "year"), "2026");
    await typeInto(segment(host, "month"), "03");
    await typeInto(segment(host, "day"), "8");
    host
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settle();
    await settle();
    expect(submitted.map((value) => (value as Date).toISOString())).toEqual([
      "2026-03-08T00:00:00.000Z",
    ]);
  });

  test("Backspace on one segment of a stored day leaves a partial day that does not submit", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.ClearingInputsFixture onSubmit={(value) => submitted.push(value)} />
    ));
    expect(host.querySelector<HTMLInputElement>(`input[name='["date"]']`)!.value).toBe(
      "2026-10-07",
    );
    await key(segment(host, "day"), "Backspace");
    expect(host.querySelector<HTMLInputElement>(`input[name='["date"]']`)!.value).toBe("");
    host
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settle();
    await settle();
    expect(submitted).toEqual([]);
    expect(segment(host, "day").getAttribute("aria-invalid")).toBe("true");
  });

  test("a partly typed day fails an optional Date schema instead of submitting empty", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.ClearingInputsFixture onSubmit={(value) => submitted.push(value)} />
    ));
    await click(
      [...host.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent === "Clear",
      )!,
    );
    await typeInto(host.querySelector<HTMLElement>('[data-type="month"]')!, "3");
    host
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settle();
    await settle();
    expect(submitted).toEqual([]);
    expect(host.querySelector('[data-type="month"]')!.getAttribute("aria-invalid")).toBe("true");
  });
});
