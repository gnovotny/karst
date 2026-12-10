// @vitest-environment jsdom
import { createMemo, createSignal, flush, Loading } from "solid-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { filterBarWhere } from "../src/logic/filter-bar-where";
import { FilterBar, filterBarQueryWhere } from "../src/solid/composite/filter-bar";
import type { FilterBarField } from "../src/solid/composite/filter-bar";
import { dayRangeText } from "../src/solid/lib/dates";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;

beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  document.body.replaceChildren();
});

const fields: readonly FilterBarField[] = [
  { name: "status", label: "Status", kind: "enum", options: ["open", "done", "blocked"] },
  { name: "urgent", label: "Urgent", kind: "boolean" },
  { name: "due", label: "Due", kind: "date" },
  { name: "points", label: "Points", kind: "number" },
];

async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}

async function setup(): Promise<{ host: HTMLElement; calls: Record<string, unknown>[] }> {
  const calls: Record<string, unknown>[] = [];
  const m = mount(() => <FilterBar fields={fields} onChange={(where) => calls.push(where)} />);
  mounted.push(m);
  await settle();
  return { host: m.host, calls };
}

/** A field's pills, or the chip that opens its inputs. */
const group = (host: HTMLElement, name: string): HTMLElement =>
  host.querySelector<HTMLElement>(`[data-filter-field="${name}"]`)!;
const clearButton = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Clear");
async function press(host: HTMLElement, name: string, label: string): Promise<void> {
  const button = [...group(host, name).querySelectorAll("button")].find(
    (b) => b.textContent === label,
  )!;
  button.click();
  await settle();
}
/** Opens a chip's popover and returns it. */
async function open(host: HTMLElement, name: string): Promise<HTMLElement> {
  group(host, name).click();
  await settle();
  await waitUntil(() => document.querySelector(`[data-filter-panel="${name}"]`) !== null);
  return document.querySelector<HTMLElement>(`[data-filter-panel="${name}"]`)!;
}
/** Types a day into the From or To DatePicker's segments, as the date-picker tests do. */
async function typeDay(panel: HTMLElement, bound: "From" | "To", iso: string): Promise<void> {
  await waitUntil(
    () => panel.querySelector(`[aria-label="${bound}"] [role="spinbutton"]`) !== null,
  );
  const [year, month, day] = iso.split("-");
  const parts: Record<string, string> = { year: year!, month: month!, day: day! };
  for (const segment of panel.querySelectorAll<HTMLElement>(
    `[aria-label="${bound}"] [role="spinbutton"]`,
  )) {
    segment.focus();
    for (const data of parts[segment.getAttribute("data-type")!]!) {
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
}
// NumberField commits typed text on change, which browsers fire in a later task.
async function typeNumber(panel: HTMLElement, bound: "Min" | "Max", value: string): Promise<void> {
  const label = [...panel.querySelectorAll("label")].find((l) => l.textContent === bound)!;
  const input = document.getElementById(label.getAttribute("for")!) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}
const last = (calls: Record<string, unknown>[]): Record<string, unknown> | undefined =>
  calls[calls.length - 1];

describe("FilterBar", () => {
  test("one row: enum and boolean as pills, date and number as chips, Clear only while set", async () => {
    const { host } = await setup();
    expect(group(host, "status").textContent).toBe("Statusopendoneblocked");
    expect(group(host, "urgent").textContent).toBe("UrgentAnyYesNo");
    expect(group(host, "due").tagName).toBe("BUTTON");
    expect(group(host, "due").textContent).toBe("Due");
    expect(group(host, "points").textContent).toBe("Points");
    expect(host.querySelector('input[type="date"]')).toBeNull();
    expect(clearButton(host)).toBeUndefined();
    await press(host, "status", "open");
    expect(clearButton(host)).toBeDefined();
  });

  test("enum multi-select emits in; deselecting all makes it inactive", async () => {
    const { host, calls } = await setup();
    expect(calls).toEqual([]);
    await press(host, "status", "open");
    expect(last(calls)).toEqual({ and: [{ status: { in: ["open"] } }] });
    await press(host, "status", "blocked");
    expect(last(calls)).toEqual({ and: [{ status: { in: ["open", "blocked"] } }] });
    await press(host, "status", "open");
    await press(host, "status", "blocked");
    expect(last(calls)).toEqual({});
  });

  test("boolean Yes, No and Any; only active fields are included", async () => {
    const { host, calls } = await setup();
    await press(host, "urgent", "Yes");
    expect(last(calls)).toEqual({ and: [{ urgent: { equals: true } }] });
    await press(host, "status", "done");
    expect(last(calls)).toEqual({
      and: [{ status: { in: ["done"] } }, { urgent: { equals: true } }],
    });
    await press(host, "urgent", "No");
    expect(last(calls)).toEqual({
      and: [{ status: { in: ["done"] } }, { urgent: { equals: false } }],
    });
    await press(host, "urgent", "Any");
    expect(last(calls)).toEqual({ and: [{ status: { in: ["done"] } }] });
  });

  test("date From and To pick days in DatePickers: UTC midnight of From and of the day after To", async () => {
    const { host, calls } = await setup();
    const panel = await open(host, "due");
    expect(panel.querySelectorAll('input[type="date"]')).toHaveLength(0);
    await typeDay(panel, "From", "2026-01-02");
    expect(last(calls)).toEqual({
      and: [{ due: { greater_than_equal: new Date("2026-01-02T00:00:00.000Z") } }],
    });
    await typeDay(panel, "To", "2026-01-31");
    expect(last(calls)).toEqual({
      and: [
        {
          due: {
            greater_than_equal: new Date("2026-01-02T00:00:00.000Z"),
            less_than: new Date("2026-02-01T00:00:00.000Z"),
          },
        },
      ],
    });
    // The chip names the range.
    expect(group(host, "due").textContent).toBe(`Due: ${dayRangeText("2026-01-02", "2026-01-31")}`);
  });

  test("an inverted range shows the message and still emits", async () => {
    const { host, calls } = await setup();
    const panel = await open(host, "due");
    await typeDay(panel, "From", "2026-03-10");
    await typeDay(panel, "To", "2026-03-01");
    expect(panel.querySelector('[role="alert"]')?.textContent).toBe("From is after To");
    expect(last(calls)).toEqual({
      and: [
        {
          due: {
            greater_than_equal: new Date("2026-03-10T00:00:00.000Z"),
            less_than: new Date("2026-03-02T00:00:00.000Z"),
          },
        },
      ],
    });
  });

  test("Clear resets every filter and emits {}", async () => {
    const { host, calls } = await setup();
    await press(host, "status", "open");
    await press(host, "urgent", "Yes");
    await typeDay(await open(host, "due"), "From", "2026-03-10");
    clearButton(host)!.click();
    await settle();
    expect(last(calls)).toEqual({});
    expect(group(host, "due").textContent).toBe("Due");
    expect(host.querySelectorAll("[data-pressed]").length).toBe(1);
    expect(clearButton(host)).toBeUndefined();
  });

  test("an unchanged where is not emitted again", async () => {
    const { host, calls } = await setup();
    await press(host, "urgent", "Any");
    expect(calls).toEqual([]);
    await press(host, "urgent", "Yes");
    await press(host, "urgent", "Any");
    await press(host, "urgent", "Any");
    expect(calls).toEqual([{ and: [{ urgent: { equals: true } }] }, {}]);
  });

  test("number Min and Max emit finite inclusive bounds, either alone or both", async () => {
    const { host, calls } = await setup();
    const panel = await open(host, "points");
    await typeNumber(panel, "Min", "3");
    expect(last(calls)).toEqual({ and: [{ points: { greater_than_equal: 3 } }] });
    await typeNumber(panel, "Max", "10");
    expect(last(calls)).toEqual({
      and: [{ points: { greater_than_equal: 3, less_than_equal: 10 } }],
    });
    expect(group(host, "points").textContent).toBe("Points: 3 – 10");
    await typeNumber(panel, "Min", "");
    expect(last(calls)).toEqual({ and: [{ points: { less_than_equal: 10 } }] });
    expect(group(host, "points").textContent).toBe("Points: ≤ 10");
  });

  test("empty and partial number input leave the bound inactive", async () => {
    const { host, calls } = await setup();
    const panel = await open(host, "points");
    await typeNumber(panel, "Min", "-");
    expect(calls).toEqual([]);
    await typeNumber(panel, "Max", "5");
    await typeNumber(panel, "Min", "-");
    expect(last(calls)).toEqual({ and: [{ points: { less_than_equal: 5 } }] });
    await typeNumber(panel, "Min", "-4");
    expect(last(calls)).toEqual({
      and: [{ points: { greater_than_equal: -4, less_than_equal: 5 } }],
    });
  });

  test("Min greater than Max shows the message and still emits; Min equal to Max does not", async () => {
    const { host, calls } = await setup();
    const panel = await open(host, "points");
    await typeNumber(panel, "Min", "8");
    await typeNumber(panel, "Max", "8");
    expect(panel.textContent).not.toContain("Min is greater than Max");
    await typeNumber(panel, "Max", "2");
    expect(panel.querySelector('[role="alert"]')?.textContent).toBe("Min is greater than Max");
    expect(last(calls)).toEqual({
      and: [{ points: { greater_than_equal: 8, less_than_equal: 2 } }],
    });
  });

  test("a reopened number chip shows its bounds, and Clear empties them", async () => {
    const { host, calls } = await setup();
    await typeNumber(await open(host, "points"), "Min", "3");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    clearButton(host)!.click();
    await settle();
    expect(last(calls)).toEqual({});
    const reopened = await open(host, "points");
    expect(
      [...reopened.querySelectorAll<HTMLInputElement>("input")]
        .map((i) => i.value)
        .filter((v) => v !== ""),
    ).toEqual([]);
  });
});

test("chips are non-modal: the nested calendar keeps the chip open, and a press on the next chip moves to it", async () => {
  const { host } = await setup();
  const due = await open(host, "due");
  const trigger = due.querySelector<HTMLElement>('button[aria-label="Open From calendar"]')!;
  trigger.click();
  await settle();
  await waitUntil(() => document.querySelector('[aria-label="From calendar"]') !== null);
  const calendar = document.querySelector<HTMLElement>('[aria-label="From calendar"]')!;
  // A press and focus in the calendar's own portal stay inside the chip.
  calendar.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  calendar.querySelector<HTMLElement>("button")?.focus();
  await settle();
  expect(due.isConnected).toBe(true);
  // Escape closes only the top layer: the calendar goes, the chip's panel stays.
  const escape = (target: EventTarget) => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    target.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
  };
  escape(document.activeElement ?? document);
  await settle();
  await waitUntil(() => document.querySelector('[aria-label="From calendar"]') === null);
  expect(due.isConnected).toBe(true);
  expect(document.querySelector('[data-filter-panel="due"]')).toBe(due);
  // The next chip opens on one press, and the first closes.
  const points = group(host, "points");
  points.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  points.click();
  await settle();
  await waitUntil(() => document.querySelector('[data-filter-panel="points"]') !== null);
  await waitUntil(() => !due.isConnected);
});

test("relationship options load once, select multiple IDs in the chip and clear with the other filters", async () => {
  let resolve: ((options: readonly { value: string; label: string }[]) => void) | undefined;
  let loads = 0;
  const calls: Record<string, unknown>[] = [];
  const loaded = new Promise<readonly { value: string; label: string }[]>((done) => {
    resolve = done;
  });
  const m = mount(() => (
    <FilterBar
      fields={[
        {
          name: "projectId",
          label: "Project",
          kind: "relationship",
          loadOptions: () => {
            loads += 1;
            return loaded;
          },
        },
      ]}
      onChange={(where) => calls.push(where)}
    />
  ));
  mounted.push(m);
  await settle();
  expect(group(m.host, "projectId").textContent).toContain("Loading options");
  expect(m.host.querySelectorAll("button")).toHaveLength(0);
  resolve!([
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta" },
  ]);
  await settle();
  const panel = await open(m.host, "projectId");
  for (const label of ["Alpha", "Beta"]) {
    [...panel.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
    await settle();
  }
  expect(last(calls)).toEqual({ and: [{ projectId: { in: ["a", "b"] } }] });
  expect(group(m.host, "projectId").textContent).toBe("Project: Alpha +1");
  // Escape on a focused option closes the chip and keeps the picks.
  const beta = [...panel.querySelectorAll("button")].find((b) => b.textContent === "Beta")!;
  beta.focus();
  beta.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  beta.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
  await settle();
  await waitUntil(() => !panel.isConnected);
  expect(last(calls)).toEqual({ and: [{ projectId: { in: ["a", "b"] } }] });
  expect(group(m.host, "projectId").textContent).toBe("Project: Alpha +1");
  clearButton(m.host)!.click();
  await settle();
  expect(last(calls)).toEqual({});
  expect(group(m.host, "projectId").textContent).toBe("Project");
  expect(loads).toBe(1);
});

test("an enum of more than six values is a chip whose list searches, shows hues and selects several", async () => {
  const stages = ["Lead", "Qualified", "Demo", "Proposal", "Negotiation", "Won", "Lost"];
  const calls: Record<string, unknown>[] = [];
  const m = mount(() => (
    <FilterBar
      fields={[
        {
          name: "stage",
          label: "Stage",
          kind: "enum",
          options: stages,
          colors: [{ value: "Won", color: "green" }],
        },
        { name: "size", label: "Size", kind: "enum", options: ["S", "M", "L"] },
      ]}
      onChange={(where) => calls.push(where)}
    />
  ));
  mounted.push(m);
  await settle();
  // Six or fewer values stay pills; more make one chip.
  expect(group(m.host, "size").textContent).toBe("SizeSML");
  expect(group(m.host, "stage").tagName).toBe("BUTTON");
  expect(group(m.host, "stage").textContent).toBe("Stage");
  const panel = await open(m.host, "stage");
  const shown = () =>
    [...panel.querySelectorAll<HTMLButtonElement>("[role=group] button")].map(
      (button) => button.textContent,
    );
  expect(shown()).toEqual(stages);
  // A hued value carries its dot.
  const won = [...panel.querySelectorAll("button")].find((b) => b.textContent === "Won")!;
  expect(won.querySelector(".bg-tag-green-foreground")).not.toBeNull();
  // The search narrows the list by text, case aside.
  const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(search.getAttribute("aria-label")).toBe("Search Stage");
  search.value = "o";
  search.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  expect(shown()).toEqual(["Demo", "Proposal", "Negotiation", "Won", "Lost"]);
  for (const label of ["Won", "Lost"]) {
    [...panel.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
    await settle();
  }
  expect(last(calls)).toEqual({ and: [{ stage: { in: ["Won", "Lost"] } }] });
  expect(group(m.host, "stage").textContent).toBe("Stage: Won +1");
  // A pick the search hides stays picked.
  search.value = "lead";
  search.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  expect(shown()).toEqual(["Lead"]);
  expect(last(calls)).toEqual({ and: [{ stage: { in: ["Won", "Lost"] } }] });
});

// A failed load shows the catalog's ErrorState in the chip's place, never the error's code text, and
// Try again loads the options again (BUGS #6516).
test("a failed relationship load shows ErrorState without an option control; Try again loads the options", async () => {
  let loads = 0;
  const m = mount(() => (
    <FilterBar
      fields={[
        {
          name: "projectId",
          label: "Project",
          kind: "relationship",
          loadOptions: async () => {
            loads += 1;
            if (loads === 1)
              throw new Error(
                "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options",
              );
            return [{ value: "a", label: "Alpha" }];
          },
        },
      ]}
      onChange={() => undefined}
    />
  ));
  mounted.push(m);
  await settle();
  await settle();
  const failed = group(m.host, "projectId");
  expect(failed.querySelector('[data-slot="error-state"]')?.getAttribute("role")).toBe("alert");
  expect(failed.textContent).toBe("Project:Something went wrong.Try again");
  expect(m.host.textContent).not.toContain("Loading options");
  expect([...m.host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Try again"]);
  failed.querySelector("button")!.click();
  await settle();
  await settle();
  expect(loads).toBe(2);
  expect(m.host.querySelector('[data-slot="error-state"]')).toBeNull();
  const panel = await open(m.host, "projectId");
  expect([...panel.querySelectorAll("button")].map((b) => b.textContent)).toContain("Alpha");
});

// A date-only value is stored as UTC midnight of its day; From and To must select that day in a
// zone behind UTC as well as ahead of it. A field listed in dateTime holds instants, which filter by
// the viewer's local day.
type Bounds = { greater_than_equal: Date; less_than: Date };
/** From = To = `day` on `name`, in a bar whose `at` field is listed in dateTime. */
async function pickOneDay(name: "due" | "at", day: string): Promise<Bounds> {
  const calls: Record<string, unknown>[] = [];
  const m = mount(() => (
    <FilterBar
      fields={[
        { name: "due", label: "Due", kind: "date" },
        { name: "at", label: "At", kind: "date" },
      ]}
      dateTime={["at"]}
      onChange={(where) => calls.push(where)}
    />
  ));
  mounted.push(m);
  await settle();
  const panel = await open(m.host, name);
  await typeDay(panel, "From", day);
  await typeDay(panel, "To", day);
  return (last(calls) as { and: [Record<string, Bounds>] }).and[0][name]!;
}
const matching = (values: readonly Date[], bounds: Bounds): Date[] =>
  values.filter((value) => value >= bounds.greater_than_equal && value < bounds.less_than);
/** Runs a describe block's tests in `zone`. */
function inZone(zone: string): void {
  let priorZone: string | undefined;
  beforeAll(() => {
    priorZone = process.env.TZ;
    process.env.TZ = zone;
  });
  afterAll(() => {
    if (priorZone === undefined) delete process.env.TZ;
    else process.env.TZ = priorZone;
  });
}

describe.each(["America/Los_Angeles", "Asia/Tokyo"])("date bounds in %s", (zone) => {
  inZone(zone);
  const pickNov10 = (name: "due" | "at") => pickOneDay(name, "2026-11-10");

  test("the zone is in effect", () => {
    expect(new Date(2026, 10, 10).getTimezoneOffset()).toBe(
      zone === "America/Los_Angeles" ? 480 : -540,
    );
  });

  test("a date-only field keeps exactly the stored UTC day", async () => {
    const bounds = await pickNov10("due");
    const stored = ["2026-11-09", "2026-11-10", "2026-11-11"].map(
      (day) => new Date(`${day}T00:00:00.000Z`),
    );
    expect(matching(stored, bounds).map((value) => value.toISOString())).toEqual([
      "2026-11-10T00:00:00.000Z",
    ]);
    expect([bounds.greater_than_equal.toISOString(), bounds.less_than.toISOString()]).toEqual([
      "2026-11-10T00:00:00.000Z",
      "2026-11-11T00:00:00.000Z",
    ]);
  });

  test("a dateTime field keeps exactly the viewer's local day", async () => {
    const bounds = await pickNov10("at");
    // Late evening, local time, on the day before, the day and the day after.
    const instants = [9, 10, 11].map((day) => new Date(2026, 10, day, 23, 30));
    expect(matching(instants, bounds)).toEqual([new Date(2026, 10, 10, 23, 30)]);
    expect(bounds).toEqual({
      greater_than_equal: new Date(2026, 10, 10),
      less_than: new Date(2026, 10, 11),
    });
  });
});

// Chile's daylight time starts at midnight: 2026-09-06 00:00 local does not exist and the day
// begins at 01:00 (-03). The next day still begins at 00:00.
describe("dateTime bounds where daylight time starts at midnight", () => {
  inZone("America/Santiago");

  test("To ends at the next day's local midnight, not an hour later", async () => {
    const bounds = await pickOneDay("at", "2026-09-06");
    expect([bounds.greater_than_equal.toISOString(), bounds.less_than.toISOString()]).toEqual([
      "2026-09-06T04:00:00.000Z",
      "2026-09-07T03:00:00.000Z",
    ]);
    // 00:30 local on the day after is outside the picked day.
    expect(matching([new Date("2026-09-07T03:30:00.000Z")], bounds)).toEqual([]);
  });
});

// A preset's `days` count from the viewer's local today, under a faked clock. A date-only value is
// stored as UTC midnight of its day, so its bounds are UTC midnights of the viewer's local days; a
// field listed in dateTime is bounded at the viewer's local midnights.
const PRESETS: readonly FilterBarField[] = [
  { name: "status", label: "Status", kind: "enum", options: ["todo", "doing", "done"] },
  {
    name: "preset:0",
    label: "Overdue only",
    kind: "preset",
    conditions: [{ due: { days: { to: -1 } } }, { status: { in: ["todo", "doing"] } }],
  },
  {
    name: "preset:1",
    label: "Due today",
    kind: "preset",
    conditions: [{ due: { days: { from: 0, to: 0 } } }],
  },
  {
    name: "preset:2",
    label: "Today",
    kind: "preset",
    conditions: [{ at: { days: { from: 0, to: 0 } } }],
  },
  {
    name: "preset:3",
    label: "Big",
    kind: "preset",
    conditions: [{ points: { greater_than_equal: 5 } }, { urgent: { equals: true } }],
  },
];
async function presetBar(): Promise<{ host: HTMLElement; calls: Record<string, unknown>[] }> {
  const calls: Record<string, unknown>[] = [];
  const m = mount(() => (
    <FilterBar fields={PRESETS} dateTime={["at"]} onChange={(where) => calls.push(where)} />
  ));
  mounted.push(m);
  await settle();
  return { host: m.host, calls };
}
async function toggle(host: HTMLElement, label: string): Promise<void> {
  [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent === label)!
    .click();
  await settle();
}
/** The one `name` entry of the last emitted where. */
const boundsOf = (calls: Record<string, unknown>[], name: string): Partial<Bounds> =>
  (last(calls) as { and: Record<string, Partial<Bounds>>[] }).and.find((entry) => name in entry)![
    name
  ]!;
const within = (values: readonly Date[], bounds: Partial<Bounds>): string[] =>
  values
    .filter(
      (value) =>
        (bounds.greater_than_equal === undefined || value >= bounds.greater_than_equal) &&
        (bounds.less_than === undefined || value < bounds.less_than),
    )
    .map((value) => value.toISOString());
/** Fakes the clock at `local` in the zone for each test. */
function at(local: () => Date): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(local());
  });
  afterEach(() => vi.useRealTimers());
}

describe("presets in America/Los_Angeles at 20:00 local, already the next day in UTC", () => {
  inZone("America/Los_Angeles");
  at(() => new Date(2026, 10, 24, 20));
  // Date-only values stored for yesterday, today and tomorrow.
  const stored = ["2026-11-23", "2026-11-24", "2026-11-25"].map(
    (day) => new Date(`${day}T00:00:00.000Z`),
  );

  test("the clock is 2026-11-25 in UTC", () => {
    expect(new Date().toISOString()).toBe("2026-11-25T04:00:00.000Z");
  });

  test("Overdue only (to: -1) matches yesterday only, with its other conditions", async () => {
    const { host, calls } = await presetBar();
    expect(group(host, "preset:0").textContent).toBe("Overdue only");
    await toggle(host, "Overdue only");
    expect(last(calls)).toEqual({
      and: [
        { due: { less_than: new Date("2026-11-24T00:00:00.000Z") } },
        { status: { in: ["todo", "doing"] } },
      ],
    });
    expect(within(stored, boundsOf(calls, "due"))).toEqual(["2026-11-23T00:00:00.000Z"]);
    expect(filterBarWhere(last(calls)!)).toBe(last(calls));
    expect(group(host, "preset:0").hasAttribute("data-pressed")).toBe(true);
  });

  test("Due today (from: 0, to: 0) matches today only", async () => {
    const { host, calls } = await presetBar();
    await toggle(host, "Due today");
    expect(within(stored, boundsOf(calls, "due"))).toEqual(["2026-11-24T00:00:00.000Z"]);
  });

  test("a dateTime field is bounded at the viewer's local midnights", async () => {
    const { host, calls } = await presetBar();
    await toggle(host, "Today");
    expect(boundsOf(calls, "at")).toEqual({
      greater_than_equal: new Date(2026, 10, 24),
      less_than: new Date(2026, 10, 25),
    });
    const instants = [23, 24, 25].map((day) => new Date(2026, 10, day, 23, 30));
    expect(within(instants, boundsOf(calls, "at"))).toEqual([
      new Date(2026, 10, 24, 23, 30).toISOString(),
    ]);
  });

  test("a preset combines with a field filter, releases, and goes on Clear", async () => {
    const { host, calls } = await presetBar();
    await press(host, "status", "done");
    await toggle(host, "Big");
    expect(last(calls)).toEqual({
      and: [
        { status: { in: ["done"] } },
        { points: { greater_than_equal: 5 } },
        { urgent: { equals: true } },
      ],
    });
    expect(filterBarWhere(last(calls)!)).toBe(last(calls));
    await toggle(host, "Big");
    expect(last(calls)).toEqual({ and: [{ status: { in: ["done"] } }] });
    await toggle(host, "Overdue only");
    expect(clearButton(host)).toBeDefined();
    clearButton(host)!.click();
    await settle();
    expect(last(calls)).toEqual({});
    expect(host.querySelectorAll("[data-pressed]")).toHaveLength(0);
    expect(clearButton(host)).toBeUndefined();
  });
});

// Chile's daylight time starts at midnight: 2026-09-06 begins at 01:00 (-03).
describe("presets on the day daylight time starts at midnight", () => {
  inZone("America/Santiago");
  at(() => new Date(2026, 8, 6, 20));

  test("today is the local day: a date-only field at UTC midnights, a dateTime field from 01:00 to the next midnight", async () => {
    const { host, calls } = await presetBar();
    await toggle(host, "Due today");
    expect(boundsOf(calls, "due")).toEqual({
      greater_than_equal: new Date("2026-09-06T00:00:00.000Z"),
      less_than: new Date("2026-09-07T00:00:00.000Z"),
    });
    await toggle(host, "Due today");
    await toggle(host, "Today");
    const bounds = boundsOf(calls, "at");
    expect([bounds.greater_than_equal!.toISOString(), bounds.less_than!.toISOString()]).toEqual([
      "2026-09-06T04:00:00.000Z",
      "2026-09-07T03:00:00.000Z",
    ]);
  });
});

describe("focus", () => {
  // The first control: the status field's first pill.
  const inFirst = (host: HTMLElement) =>
    document.activeElement === group(host, "status").querySelector("button");

  test("Clear goes once nothing is set; focus on it moves to the first control", async () => {
    const { host } = await setup();
    await press(host, "status", "open");
    clearButton(host)!.focus();
    clearButton(host)!.click();
    await settle();
    expect(clearButton(host)).toBeUndefined();
    expect(inFirst(host)).toBe(true);
  });

  test("autofocus takes the first control once settled, from nowhere", async () => {
    const m = mount(() => <FilterBar fields={fields} onChange={() => undefined} autofocus />);
    mounted.push(m);
    await settle();
    expect(inFirst(m.host)).toBe(true);
  });

  test("autofocus leaves focus that moved on before the bar settled", async () => {
    // The bar is made while Clear filters has focus, beside a read that holds it unsettled.
    const clearFilters = document.body.appendChild(document.createElement("button"));
    const elsewhere = document.body.appendChild(document.createElement("button"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    clearFilters.focus();
    const m = mount(() => {
      const rows = createMemo(async () => {
        await gate;
        return "rows";
      });
      return (
        <Loading>
          <FilterBar fields={fields} onChange={() => undefined} autofocus />
          {rows()}
        </Loading>
      );
    });
    mounted.push(m);
    await settle();
    elsewhere.focus();
    release();
    await settle();
    expect(m.host.textContent).toContain("rows");
    expect(document.activeElement).toBe(elsewhere);
    clearFilters.remove();
    elsewhere.remove();
  });

  test("without autofocus the bar takes no focus", async () => {
    const { host } = await setup();
    expect(host.contains(document.activeElement)).toBe(false);
  });
});

describe("URL query", () => {
  const urlFields: readonly FilterBarField[] = [
    ...fields,
    {
      name: "ownerId",
      label: "Owner",
      kind: "relationship",
      loadOptions: async () => [{ value: "p1", label: "Ada" }],
    },
    // A field named q or preset stays out of the URL: a list's search and the presets hold them.
    { name: "q", label: "Q", kind: "boolean" },
    {
      name: "preset:0",
      label: "Open only",
      kind: "preset",
      conditions: [{ status: { in: ["open"] } }],
    },
  ];
  const mountWith = async (query: Record<string, string | string[]>) => {
    const calls: { where: Record<string, unknown>; query: Record<string, unknown> }[] = [];
    const m = mount(() => (
      <FilterBar
        fields={urlFields}
        query={query}
        onChange={(where, change) => calls.push({ where, query: change })}
      />
    ));
    mounted.push(m);
    await settle();
    return { host: m.host, calls };
  };

  test("each kind's key starts its field; a value the field cannot take is left out", async () => {
    const query = {
      status: ["done", "lost", "open", "done"],
      urgent: "false",
      due: "2026-03-01..2026-03-31",
      points: "..10",
      ownerId: ["p1", ""],
      q: "true",
      preset: ["Open only", "Closed"],
    };
    const { host, calls } = await mountWith(query);
    const where = filterBarQueryWhere(urlFields, query);
    expect(where).toEqual({
      and: [
        { status: { in: ["done", "open"] } },
        { urgent: { equals: false } },
        {
          due: {
            greater_than_equal: new Date("2026-03-01T00:00:00.000Z"),
            less_than: new Date("2026-04-01T00:00:00.000Z"),
          },
        },
        { points: { less_than_equal: 10 } },
        { ownerId: { in: ["p1"] } },
        { status: { in: ["open"] } },
      ],
    });
    expect(group(host, "due").textContent).toBe(`Due: ${dayRangeText("2026-03-01", "2026-03-31")}`);
    expect(group(host, "points").textContent).toBe("Points: ≤ 10");
    expect([...host.querySelectorAll("[data-pressed]")].map((pill) => pill.textContent)).toEqual([
      "open",
      "done",
      "No",
      "Any",
      "Open only",
    ]);
    // Starting from the URL emits nothing; the next pick emits every key.
    expect(calls).toEqual([]);
    await press(host, "status", "open");
    expect(calls).toEqual([
      {
        where: { and: [{ status: { in: ["done"] } }, ...(where.and as unknown[]).slice(1)] },
        query: {
          status: ["done"],
          urgent: "false",
          due: "2026-03-01..2026-03-31",
          points: "..10",
          ownerId: ["p1"],
          preset: ["Open only"],
        },
      },
    ]);
  });

  test("a repeated boolean takes its first value; a reversed range stays as sent", () => {
    // Reversed, the range matches no rows, as the bar's own From after To or Min above Max does.
    expect(
      filterBarQueryWhere(fields, {
        urgent: ["true", "false"],
        due: "2026-03-09..2026-03-02",
        points: "10..3",
      }),
    ).toEqual({
      and: [
        { urgent: { equals: true } },
        {
          due: {
            greater_than_equal: new Date("2026-03-09T00:00:00.000Z"),
            less_than: new Date("2026-03-03T00:00:00.000Z"),
          },
        },
        { points: { greater_than_equal: 10, less_than_equal: 3 } },
      ],
    });
  });

  test("typing in a range field adds one history entry: its next changes replace it", async () => {
    const writes: boolean[] = [];
    const m = mount(() => (
      <FilterBar
        fields={fields}
        onChange={(_where, _change, history) => writes.push(history.replace)}
      />
    ));
    mounted.push(m);
    await settle();
    // NumberField reports every keystroke: 1, 12, 120 is one entry.
    let panel = await open(m.host, "points");
    for (const text of ["1", "12", "120"]) await typeNumber(panel, "Min", text);
    expect(writes).toEqual([false, true, true]);
    // Max is the same key, points=120..200.
    await typeNumber(panel, "Max", "200");
    expect(writes).toEqual([false, true, true, true]);
    // Another field's write is an entry of its own, and so is the range's next one after it.
    await press(m.host, "status", "open");
    if (!panel.isConnected) panel = await open(m.host, "points");
    await typeNumber(panel, "Min", "5");
    expect(writes).toEqual([false, true, true, true, false, false]);
  });

  test("a single day or number is both ends; malformed values are ignored", () => {
    expect(filterBarQueryWhere(fields, { due: "2026-03-05", points: "4" })).toEqual({
      and: [
        {
          due: {
            greater_than_equal: new Date("2026-03-05T00:00:00.000Z"),
            less_than: new Date("2026-03-06T00:00:00.000Z"),
          },
        },
        { points: { greater_than_equal: 4, less_than_equal: 4 } },
      ],
    });
    expect(
      filterBarQueryWhere(fields, {
        status: "",
        urgent: "yes",
        due: "2026-02-30..soon",
        points: "1..2..3",
        unknown: "x",
      }),
    ).toEqual({});
  });

  test("a later query with other picks makes the bar again; the bar's own picks keep it", async () => {
    const [query, setQuery] = createSignal<Record<string, string | string[]>>({ status: "open" });
    const calls: Record<string, unknown>[] = [];
    const m = mount(() => (
      <FilterBar
        fields={fields}
        query={query()}
        onChange={(where, change) => {
          calls.push(where);
          // The consumer writes the change back, as a URL does.
          const next: Record<string, string | string[]> = {};
          for (const [key, value] of Object.entries({ ...query(), ...change }))
            if (value !== null) next[key] = value as string | string[];
          setQuery(next);
        }}
      />
    ));
    mounted.push(m);
    await settle();
    const pressed = () =>
      [...m.host.querySelectorAll("[data-pressed]")].map((pill) => pill.textContent);
    const first = group(m.host, "status");
    await press(m.host, "status", "done");
    await settle();
    // Its own pick, written back, keeps the bar (the same element) and emits once.
    expect(calls).toEqual([{ and: [{ status: { in: ["open", "done"] } }] }]);
    expect(group(m.host, "status")).toBe(first);
    // Another query (Back, a link) makes the bar again from it, emitting nothing. Focus outside
    // the bar stays where it is.
    (document.activeElement as HTMLElement | null)?.blur();
    setQuery({ status: "blocked", urgent: "true" });
    await settle();
    expect(group(m.host, "status")).not.toBe(first);
    expect(pressed()).toEqual(["blocked", "Yes"]);
    expect(calls).toHaveLength(1);
    expect(document.activeElement).toBe(document.body);
    // Focus on a control the new bar replaces moves to its first control.
    group(m.host, "urgent").querySelector("button")!.focus();
    setQuery({ status: "open" });
    await settle();
    expect(pressed()).toEqual(["open", "Any"]);
    expect(group(m.host, "status").contains(document.activeElement)).toBe(true);
  });

  test("Clear emits null for each key", async () => {
    const { host, calls } = await mountWith({ status: "open", preset: "Open only" });
    clearButton(host)!.click();
    await settle();
    expect(calls).toEqual([
      {
        where: {},
        query: {
          status: null,
          urgent: null,
          due: null,
          points: null,
          ownerId: null,
          preset: null,
        },
      },
    ]);
  });
});
