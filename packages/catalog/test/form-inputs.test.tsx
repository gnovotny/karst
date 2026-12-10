// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import * as fixtures from "./fixtures/form-inputs";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose(): void }> = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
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
async function submit(host: HTMLElement) {
  host
    .querySelector("form")!
    .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  await settle();
  await settle();
}
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.focus();
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.blur();
  await settle();
}
async function choose(host: HTMLElement, combobox = false) {
  if (combobox) {
    await type(host.querySelector<HTMLInputElement>('input[role="combobox"]')!, "pro");
    host.querySelector<HTMLInputElement>('input[role="combobox"]')!.focus();
    host.querySelector<HTMLElement>("button[aria-haspopup]")!.click();
  } else
    host
      .querySelector<HTMLElement>('button[aria-haspopup="listbox"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await settle();
  await waitUntil(() =>
    [...document.querySelectorAll('[role="option"]')].some(
      (option) => option.textContent?.trim() === "pro",
    ),
  );
  [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((option) => option.textContent?.trim() === "pro")!
    .click();
  await settle();
}

const DAY = '[role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month])';
async function pickDay(host: HTMLElement) {
  host.querySelector<HTMLElement>('button[aria-label^="Open "]')!.click();
  await settle();
  await waitUntil(() => document.querySelector(DAY) !== null);
  document.querySelector<HTMLElement>(DAY)!.click();
  await settle();
}

const cases = [
  {
    name: "text",
    fixture: fixtures.TextInputFixture,
    selector: "input",
    value: "hello",
    edit: (host: HTMLElement) => type(host.querySelector<HTMLInputElement>("input")!, "hello"),
  },
  {
    name: "textarea",
    fixture: fixtures.TextAreaInputFixture,
    selector: "textarea",
    value: "hello",
    edit: (host: HTMLElement) =>
      type(host.querySelector<HTMLTextAreaElement>("textarea")!, "hello"),
  },
  {
    name: "number",
    fixture: fixtures.NumberInputFixture,
    selector: "input",
    value: 22,
    edit: (host: HTMLElement) => type(host.querySelector<HTMLInputElement>("input")!, "22"),
  },
  {
    name: "select",
    fixture: fixtures.SelectInputFixture,
    selector: "select",
    value: "pro",
    edit: (host: HTMLElement) => choose(host),
  },
  {
    name: "combobox",
    fixture: fixtures.ComboboxInputFixture,
    selector: 'input[role="combobox"]',
    value: "pro",
    edit: (host: HTMLElement) => choose(host, true),
  },
  {
    name: "multi-combobox",
    fixture: fixtures.MultiComboboxInputFixture,
    selector: 'input[role="combobox"]',
    value: ["pro"],
    edit: (host: HTMLElement) => choose(host, true),
  },
  {
    name: "checkbox",
    fixture: fixtures.CheckboxInputFixture,
    selector: 'input[type="checkbox"]',
    value: true,
    edit: async (host: HTMLElement) => {
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      await settle();
    },
  },
  {
    name: "radio",
    fixture: fixtures.RadioInputFixture,
    selector: 'input[type="radio"]',
    value: "pro",
    edit: async (host: HTMLElement) => {
      host.querySelector<HTMLInputElement>('input[value="pro"]')!.click();
      await settle();
    },
  },
  {
    name: "rating",
    fixture: fixtures.RatingInputFixture,
    selector: '[role="radio"]',
    value: 3,
    edit: async (host: HTMLElement) => {
      host.querySelectorAll<HTMLElement>('[role="radio"]')[2]!.click();
      await settle();
    },
  },
  {
    name: "switch",
    fixture: fixtures.SwitchInputFixture,
    selector: 'input[role="switch"]',
    value: true,
    edit: async (host: HTMLElement) => {
      host.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
      await settle();
    },
  },
  {
    name: "slider",
    fixture: fixtures.SliderInputFixture,
    selector: 'input[type="range"]',
    value: 1,
    edit: async (host: HTMLElement) => {
      const thumb = host.querySelector<HTMLElement>('[role="slider"]')!;
      thumb.focus();
      await settle();
      thumb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      thumb.blur();
      await settle();
    },
  },
  {
    name: "date",
    fixture: fixtures.DateInputFixture,
    selector: '[role="spinbutton"]',
    value: "date",
    edit: pickDay,
  },
  {
    name: "otp",
    fixture: fixtures.OtpInputFixture,
    selector: "input[data-kb-otp-field-input]",
    value: "123456",
    edit: (host: HTMLElement) => type(host.querySelector<HTMLInputElement>("input")!, "123456"),
  },
];

describe("pre-wired Formisch catalog inputs", () => {
  for (const item of cases)
    test(`${item.name}: typed value, error linkage, submit focus and parsed output`, async () => {
      const submitted: unknown[] = [];
      const host = await render(() => <item.fixture onSubmit={(value) => submitted.push(value)} />);
      await submit(host);
      await waitUntil(() => host.textContent?.includes(`Required ${item.name}`) === true);
      expect(submitted).toEqual([]);
      const error = host.querySelector<HTMLElement>('[data-slot="field-error"]')!;
      expect(error.textContent).toBe(`Required ${item.name}`);
      expect(error.getAttribute("role")).toBe("alert");
      expect(host.querySelector('[data-slot="field"]')!.getAttribute("data-invalid")).toBe("true");
      const input = host.querySelector<HTMLElement>(item.selector)!;
      const accessible =
        item.name === "slider"
          ? host.querySelector<HTMLElement>('[role="slider"]')!
          : item.name === "select"
            ? host.querySelector<HTMLElement>('button[aria-haspopup="listbox"]')!
            : item.name === "rating"
              ? host.querySelector<HTMLElement>('[role="radiogroup"]')!
              : input;
      expect(accessible.getAttribute("aria-errormessage")).toBe(error.id);
      expect(accessible.getAttribute("aria-invalid")).toBe("true");
      if (item.name === "slider") {
        expect(document.activeElement).not.toBe(input);
        expect(document.activeElement).not.toBe(accessible);
        expect(input.getAttribute("aria-hidden")).toBe("true");
      } else expect(document.activeElement).toBe(input);
      await item.edit(host);
      await submit(host);
      await waitUntil(() => submitted.length === 1);
      if (item.name === "date") {
        expect(submitted[0]).toBeInstanceOf(Date);
        expect((submitted[0] as Date).toISOString()).toMatch(/T00:00:00\.000Z$/);
      } else {
        expect(submitted).toEqual([item.value]);
        expect(typeof submitted[0]).toBe(typeof item.value);
      }
      expect(host.querySelector('[data-slot="field-error"]')).toBeNull();
    });

  test("field names repeated across forms have page-unique error ids and labels", async () => {
    const host = await render(() => (
      <>
        <fixtures.TextInputFixture onSubmit={() => {}} />
        <fixtures.TextInputFixture onSubmit={() => {}} />
      </>
    ));
    for (const form of host.querySelectorAll("form"))
      form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settle();
    await settle();
    const inputs = [...host.querySelectorAll<HTMLInputElement>("input")];
    expect(new Set(inputs.map((input) => input.id)).size).toBe(2);
    expect(new Set(inputs.map((input) => input.getAttribute("aria-errormessage"))).size).toBe(2);
    for (const input of inputs) {
      expect(host.querySelector(`label[for="${input.id}"]`)!.textContent).toBe("Text");
      expect(document.getElementById(input.getAttribute("aria-errormessage")!)!.textContent).toBe(
        "Required text",
      );
      expect(
        input
          .getAttribute("aria-describedby")!
          .split(" ")
          .map((id) => document.getElementById(id)?.textContent),
      ).toContain("Help Text");
    }
  });
  test("an empty number field stores undefined and never exposes NaN", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.NumberInputFixture onSubmit={(value) => submitted.push(value)} />
    ));
    const input = () => host.querySelector<HTMLInputElement>('input[role="spinbutton"]')!;
    const valueText = () => input().getAttribute("aria-valuetext") ?? "";
    expect(valueText()).not.toMatch(/NaN|undefined/u);
    await type(input(), "7");
    expect(input().getAttribute("aria-valuenow")).toBe("7");
    await type(input(), "");
    expect(input().value).toBe("");
    expect(input().hasAttribute("aria-valuenow")).toBe(false);
    expect(valueText()).not.toMatch(/NaN|undefined/u);
  });
  test("rating: an empty rating has star 1 in the tab order, a set one only its own star", async () => {
    const host = await render(() => <fixtures.OptionalRatingFixture onSubmit={() => {}} />);
    const stops = () =>
      [...host.querySelectorAll<HTMLElement>('[role="radio"]')].map((star) =>
        star.getAttribute("tabindex"),
      );
    expect(stops()).toEqual(["0", "-1", "-1", "-1", "-1"]);
    host.querySelectorAll<HTMLElement>('[role="radio"]')[2]!.click();
    await settle();
    expect(stops()).toEqual(["-1", "-1", "0", "-1", "-1"]);
  });
  test("rating: arrow keys step the value and stepping below one stores undefined", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.OptionalRatingFixture onSubmit={(value) => submitted.push(value)} />
    ));
    const key = async (name: string) => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true }),
      );
      await settle();
    };
    host.querySelectorAll<HTMLElement>('[role="radio"]')[0]!.focus();
    await key("ArrowRight");
    await key("ArrowRight");
    await key("ArrowRight");
    await submit(host);
    expect(submitted).toEqual([1.5]);
    await key("ArrowLeft");
    await key("ArrowLeft");
    await key("ArrowLeft");
    await submit(host);
    expect(submitted).toEqual([1.5, undefined]);
  });
  test("root-owned values follow clearing and Formisch reset", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.ClearingInputsFixture onSubmit={(value) => submitted.push(value)} />
    ));
    const number = () => host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    const select = () => host.querySelector<HTMLElement>('button[aria-haspopup="listbox"]')!;
    const combobox = () => host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const date = () => host.querySelector<HTMLInputElement>(`input[name='["date"]']`)!;
    expect(number().value).toBe("22");
    expect(select().textContent).toContain("pro");
    expect(combobox().value).toBe("pro");
    expect(date().value).toBe("2026-10-07");
    await type(number(), "");
    await submit(host);
    expect(submitted[0]).toMatchObject({ number: undefined, select: "pro", combobox: "pro" });
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Clear")!
      .click();
    await settle();
    expect(number().value).toBe("");
    expect(select().textContent).toContain("Select...");
    expect(combobox().value).toBe("");
    expect(date().value).toBe("");
    await submit(host);
    expect(submitted[1]).toEqual({
      number: undefined,
      select: undefined,
      combobox: undefined,
      date: undefined,
    });
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Reset")!
      .click();
    await settle();
    expect(number().value).toBe("22");
    expect(select().textContent).toContain("pro");
    expect(combobox().value).toBe("pro");
    expect(date().value).toBe("2026-10-07");
  });
});

const chips = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>('[data-slot="combobox-chip"]')].map((chip) =>
    chip.textContent!.trim(),
  );
async function pick(host: HTMLElement, label: string) {
  if (!document.querySelector('[role="option"]')) {
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await settle();
  }
  await waitUntil(() =>
    [...document.querySelectorAll('[role="option"]')].some(
      (option) => option.textContent?.trim() === label,
    ),
  );
  [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((option) => option.textContent?.trim() === label)!
    .click();
  await settle();
}
async function openList(host: HTMLElement) {
  const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  input.focus();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await settle();
  await waitUntil(() => document.querySelector('[role="option"]') !== null);
}
const option = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (each) => each.textContent?.trim() === label,
  );
async function press(host: HTMLElement, name: string) {
  [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent === name || button.getAttribute("aria-label") === name)!
    .click();
  await settle();
}

describe("multi-value choice inputs", () => {
  test("multi combobox: picks submit in the options' order, whatever the pick order", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.SharedByFixture onSubmit={(value) => submitted.push(value)} />
    ));
    expect(host.querySelector<HTMLInputElement>('input[role="combobox"]')!.placeholder).toBe(
      "Pick flatmates",
    );
    await pick(host, "Gustav");
    await pick(host, "Chloe");
    await pick(host, "Ana");
    expect(chips(host)).toEqual(["Ana", "Chloe", "Gustav"]);
    expect(host.querySelector("form")!.getAttribute("data-dirty")).toBe("true");
    expect(host.querySelector<HTMLInputElement>('input[role="combobox"]')!.placeholder).toBe("");
    await submit(host);
    expect(submitted).toEqual([["Ana", "Chloe", "Gus"]]);
  });

  test("multi combobox: a chip's button or Backspace removes a pick, and a loaded value shows as chips", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.SharedByFixture
        initial={["Ben", "Dev", "Gus"]}
        onSubmit={(value) => submitted.push(value)}
      />
    ));
    expect(chips(host)).toEqual(["Ben", "Dev", "Gustav"]);
    const ben = host.querySelector<HTMLElement>('[data-slot="combobox-chip"]')!;
    expect(ben.className).toContain("bg-tag-green");
    expect(host.querySelectorAll('[data-slot="combobox-chip"]')[2]!.className).toContain(
      "bg-muted",
    );
    await press(host, "Remove Dev");
    expect(chips(host)).toEqual(["Ben", "Gustav"]);
    await submit(host);
    expect(submitted).toEqual([["Ben", "Gus"]]);
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    await settle();
    expect(chips(host)).toEqual(["Ben"]);
    await press(host, "Reset");
    expect(chips(host)).toEqual(["Ben", "Dev", "Gustav"]);
  });

  test("multi combobox: removing every pick leaves a required field invalid", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.SharedByFixture initial={["Ana"]} onSubmit={(value) => submitted.push(value)} />
    ));
    await press(host, "Remove Ana");
    expect(chips(host)).toEqual([]);
    await submit(host);
    await waitUntil(() => host.textContent?.includes("Pick who shares it") === true);
    expect(submitted).toEqual([]);
    expect(host.querySelector('[data-slot="field"]')!.getAttribute("data-invalid")).toBe("true");
    expect(host.querySelector('input[role="combobox"]')!.getAttribute("aria-invalid")).toBe("true");
  });

  test("multi combobox: a picked option shows a check in the list, an unpicked one none", async () => {
    const host = await render(() => (
      <fixtures.SharedByFixture initial={["Ben"]} onSubmit={() => {}} />
    ));
    await openList(host);
    const check = (label: string) =>
      option(label)!.querySelector('[data-slot="combobox-item-indicator"], svg');
    expect(check("Ben")).not.toBeNull();
    expect(check("Ana")).toBeNull();
  });

  test("multi combobox: typing an option's label finds it", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.SharedByFixture onSubmit={(value) => submitted.push(value)} />
    ));
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.focus();
    input.value = "Gusta";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    await waitUntil(() => option("Gustav") !== undefined);
    option("Gustav")!.click();
    await settle();
    await submit(host);
    expect(submitted).toEqual([["Gus"]]);
  });

  test("multi combobox: Backspace in an empty input with no picks leaves the field clean", async () => {
    const host = await render(() => <fixtures.SharedByFixture onSubmit={() => {}} />);
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    await settle();
    expect(host.querySelector("form")!.getAttribute("data-dirty")).toBe("false");
    expect(chips(host)).toEqual([]);
  });

  test("combobox: typing an option's label finds it, and the input shows the label", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.LabelledComboboxFixture onSubmit={(value) => submitted.push(value)} />
    ));
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.focus();
    input.value = "Profes";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    await waitUntil(() => option("Professional") !== undefined);
    option("Professional")!.click();
    await settle();
    expect(input.value).toBe("Professional");
    await submit(host);
    expect(submitted).toEqual(["pro"]);
  });

  test("multi combobox: a disabled field's chips cannot be removed", async () => {
    const host = await render(() => (
      <fixtures.SharedByFixture initial={["Ana", "Ben"]} disabled onSubmit={() => {}} />
    ));
    const removes = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Remove "]')];
    expect(removes.map((button) => button.disabled)).toEqual([true, true]);
    expect(host.querySelector<HTMLInputElement>('input[role="combobox"]')!.disabled).toBe(true);
  });

  test("checkbox group: one box per option, picks in the options' order, one error while empty", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <fixtures.SharedByFixture list onSubmit={(value) => submitted.push(value)} />
    ));
    const box = (label: string) =>
      [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
        (input) => host.querySelector(`label[for="${input.id}"]`)!.textContent === label,
      )!;
    expect(host.querySelector("legend")!.textContent).toBe("Shared by");
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(4);
    expect(
      host.querySelector(`label[for="${box("Ben").id}"] [class*="bg-tag-green"]`),
    ).not.toBeNull();
    await submit(host);
    await waitUntil(() => host.textContent?.includes("Pick who shares it") === true);
    expect(submitted).toEqual([]);
    expect(host.querySelectorAll('[data-slot="field-error"]')).toHaveLength(1);
    const fieldset = host.querySelector("fieldset")!;
    expect(fieldset.getAttribute("data-invalid")).toBe("true");
    const error = host.querySelector<HTMLElement>('[data-slot="field-error"]')!;
    expect(fieldset.getAttribute("aria-describedby")!.split(" ")).toContain(error.id);
    expect(fieldset.getAttribute("aria-describedby")!.split(" ")).toHaveLength(2);
    expect(document.activeElement).toBe(box("Ana"));
    box("Dev").click();
    await settle();
    box("Ben").click();
    await settle();
    box("Ana").click();
    await settle();
    box("Dev").click();
    await settle();
    await submit(host);
    expect(submitted).toEqual([["Ana", "Ben"]]);
    expect(host.querySelector('[data-slot="field-error"]')).toBeNull();
  });
});
