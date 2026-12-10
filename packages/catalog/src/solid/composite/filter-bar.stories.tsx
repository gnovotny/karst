import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { FilterBar, type FilterBarField } from "./filter-bar";

const meta = { title: "Catalog/Composite/FilterBar" } satisfies Meta;

export default meta;

// The field table of `packages/catalog/test/filter-bar.test.tsx`, with hues and a relationship.
const FIELDS: readonly FilterBarField[] = [
  {
    name: "status",
    label: "Status",
    kind: "enum",
    options: ["open", "done", "blocked"],
    colors: [
      { value: "open", color: "blue" },
      { value: "done", color: "green" },
      { value: "blocked", color: "red" },
    ],
  },
  { name: "urgent", label: "Urgent", kind: "boolean" },
  { name: "due", label: "Due", kind: "date" },
  { name: "points", label: "Points", kind: "number" },
  {
    name: "owner",
    label: "Owner",
    kind: "relationship",
    loadOptions: async () => [
      { value: "u1", label: "Sam" },
      { value: "u2", label: "Ana" },
    ],
  },
];

/** Every field kind, nothing active. */
export const Default: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-8">
      <FilterBar fields={FIELDS} onChange={() => {}} />
    </div>
  ),
};

/** Clicks the element `selector` finds, after the story renders and after `delay` ms. */
const clickLater = (selector: string, delay: number, text?: string) =>
  setTimeout(() => {
    [...document.querySelectorAll<HTMLElement>(selector)]
      .find((element) => text === undefined || element.textContent?.trim() === text)
      ?.click();
  }, delay);

/** Types `value` into the number input labelled `label` and commits it, as a visitor does. */
const typeNumber = (label: string, value: string, delay: number) =>
  setTimeout(() => {
    const name = [...document.querySelectorAll("label")].find((l) => l.textContent === label);
    const input = name ? document.getElementById(name.htmlFor) : null;
    if (!(input instanceof HTMLInputElement)) return;
    input.value = value;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, delay);

/** Filters set: pressed pills, a number chip naming its bounds, an owner chosen, and Clear. */
export const ChipsActive: StoryObj<typeof meta> = {
  render: () => {
    clickLater('[data-filter-field="status"] button', 200, "open");
    clickLater('[data-filter-field="urgent"] button', 250, "Yes");
    clickLater('[data-filter-field="points"]', 300);
    typeNumber("Min", "3", 450);
    typeNumber("Max", "10", 500);
    clickLater('[data-filter-field="owner"]', 650);
    clickLater('[data-filter-panel="owner"] button', 800, "Ana");
    setTimeout(
      () =>
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
      950,
    );
    return (
      <div class="p-8">
        <FilterBar fields={FIELDS} onChange={() => {}} />
      </div>
    );
  },
};

/** A date chip open: the From and To DatePickers. */
export const DateOpen: StoryObj<typeof meta> = {
  render: () => {
    clickLater('[data-filter-field="due"]', 200);
    return (
      <div class="p-8 pb-48">
        <FilterBar fields={FIELDS} onChange={() => {}} />
      </div>
    );
  },
};

/** Options loading and failed to load, beside a date chip. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="p-8">
      <FilterBar
        fields={[
          { name: "due", label: "Due", kind: "date" },
          {
            name: "owner",
            label: "Owner",
            kind: "relationship",
            loadOptions: () => new Promise(() => {}),
          },
          {
            name: "team",
            label: "Team",
            kind: "relationship",
            loadOptions: async () => {
              throw new Error("Teams could not be loaded.");
            },
          },
        ]}
        onChange={() => {}}
      />
    </div>
  ),
};
