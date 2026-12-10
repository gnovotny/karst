// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { validateResultValue } from "../../server-operation/src/result-value";
import { parseInlineResultType } from "../../nf-transform/src/inline-result-type";
import {
  inputFormDefinitionV1,
  type InputFormOptionsV1,
} from "../../nf-transform/src/template/input-form";
import { InputForm, type InputFormSubmitResult } from "../src/solid/input-form";
import { ChoicesForm, ConfirmForm, OptionPickerForm } from "../src/solid/question-forms";
import { SINGLE_PICK_DWELL_MS as PICK_HOLD_MS } from "../src/solid/choices-flow";
import { formischGuidance } from "../src/solid-roster/formisch-guidance";
import { solidCatalogUsageFragments } from "../src/solid-roster/guidance-examples";
import {
  installCatalogDomShims,
  loadCatalogExamples,
  loadedCatalogExample,
  mount,
  tick,
  waitUntil,
} from "./solid-harness";

const mounted: Array<{ dispose(): void }> = [];
let restore: (() => void) | undefined;
beforeAll(() => {
  restore = installCatalogDomShims();
});
afterAll(() => restore?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});
async function settle() {
  flush();
  await tick();
  flush();
}
async function render(fn: () => JSX.Element) {
  const result = mount(fn);
  mounted.push(result);
  await settle();
  return result.host;
}
function definition(source: string, options?: InputFormOptionsV1) {
  const mapped = inputFormDefinitionV1(source, options);
  if (!mapped.ok) throw new Error(mapped.reason);
  return mapped.definition;
}
function button(host: HTMLElement, text: string) {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent?.trim() === text,
  );
  if (found === undefined) throw new Error(`missing button ${text}`);
  return found;
}
function input(host: HTMLElement, text: string): HTMLInputElement {
  const label = [...host.querySelectorAll<HTMLLabelElement>("label")].find(
    (element) => element.textContent?.trim() === text,
  );
  const element = label?.htmlFor ? document.getElementById(label.htmlFor) : undefined;
  if (!(element instanceof HTMLInputElement)) throw new Error(`missing input ${text}`);
  return element;
}
async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  element.focus();
  element.value = value;
  element.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  element.dispatchEvent(new Event("change", { bubbles: true }));
  element.blur();
  await settle();
}
async function click(element: HTMLElement) {
  element.click();
  await settle();
}
async function submit(host: HTMLElement) {
  host
    .querySelector("form")!
    .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  await settle();
  await tick();
  await settle();
}
const errors = (host: HTMLElement) =>
  [...host.querySelectorAll('[role="alert"]')]
    .map((element) => element.textContent?.trim())
    .filter(Boolean);

const DAY = '[role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month])';
async function chooseDay(host: HTMLElement) {
  await click(host.querySelector<HTMLElement>('button[aria-label^="Open "]')!);
  await waitUntil(() => document.querySelector(DAY) !== null);
  const day = document.querySelector<HTMLElement>(DAY)!;
  const iso = day.getAttribute("data-value")!;
  await click(day);
  return iso;
}

describe("Form and Wizard standalone runtime", () => {
  it("submits null for empty nullable scalars, including after clearing text and number", async () => {
    const source = "{ note: string | null; amount: number | null; when: Date | null }";
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const host = await render(() => (
      <InputForm definition={definition(source)} submit={submitValue} cancel={() => {}} />
    ));
    expect([...host.querySelectorAll("input")].every((element) => !element.required)).toBe(true);
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenLastCalledWith({ note: null, amount: null, when: null });
    await type(input(host, "note"), "hello");
    await type(input(host, "amount"), "12");
    await type(input(host, "note"), "");
    await type(input(host, "amount"), "");
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 2);
    const answer = submitValue.mock.calls[1]![0];
    expect(answer).toEqual({ note: null, amount: null, when: null });
    const lowered = parseInlineResultType(source);
    if (!lowered.ok) throw new Error(lowered.reason);
    expect(validateResultValue(answer, lowered.contract)).toMatchObject({ ok: true });
  });

  it("renders a textarea and submits selected literal-union values in option order", async () => {
    const source = '{ note: string | null; tags: ("a" | "b" | "c")[] }';
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const host = await render(() => (
      <InputForm
        definition={definition(source, { multiline: ["note"] })}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    expect(host.querySelectorAll("textarea")).toHaveLength(1);
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(3);
    await click(input(host, "c"));
    await click(input(host, "a"));
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith({ note: null, tags: ["a", "c"] });
    const lowered = parseInlineResultType(source);
    if (!lowered.ok) throw new Error(lowered.reason);
    expect(validateResultValue(submitValue.mock.calls[0]![0], lowered.contract)).toMatchObject({
      ok: true,
    });
    await type(host.querySelector<HTMLTextAreaElement>("textarea")!, "two\nlines");
    await click(input(host, "a"));
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 2);
    expect(submitValue).toHaveBeenLastCalledWith({ note: "two\nlines", tags: ["c"] });
  });

  it("shows a host literal-array element rejection on its checkbox group", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [{ path: ["tags", 0], expected: '"b"' }],
    }));
    const host = await render(() => (
      <InputForm
        definition={definition('{ tags: ("a" | "b")[] }')}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await click(input(host, "a"));
    await submit(host);
    await waitUntil(() => errors(host).length > 0);
    expect(host.querySelector('[data-slot="field-set"]')?.textContent).toContain('Expected "b"');
  });

  it.each(["start: Date", "start: Date | null", "start?: Date"])(
    "rejects a day without a time for %s, then submits the local instant",
    async (member) => {
      const source = `{ ${member} }`;
      const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
        ok: true,
      }));
      const host = await render(() => (
        <InputForm
          definition={definition(source, { dateTime: ["start"] })}
          submit={submitValue}
          cancel={() => {}}
        />
      ));
      const iso = await chooseDay(host);
      const selected = new Date(`${iso}T00:00:00.000Z`);
      await submit(host);
      await waitUntil(() => errors(host).length > 0);
      expect(submitValue).not.toHaveBeenCalled();
      const time = host.querySelector<HTMLInputElement>('input[type="time"]')!;
      expect(time).toBeDefined();
      await type(time, "14:30");
      await submit(host);
      await waitUntil(() => submitValue.mock.calls.length === 1);
      const expected = new Date(
        selected.getUTCFullYear(),
        selected.getUTCMonth(),
        selected.getUTCDate(),
        14,
        30,
      );
      expect(submitValue).toHaveBeenCalledWith({ start: expected });
      expect(host.querySelector<HTMLInputElement>(`input[name='["start"]']`)!.value).toBe(iso);
      const lowered = parseInlineResultType(source);
      if (!lowered.ok) throw new Error(lowered.reason);
      expect(validateResultValue(submitValue.mock.calls[0]![0], lowered.contract)).toMatchObject({
        ok: true,
      });
      await type(time, "");
      await submit(host);
      await waitUntil(() => errors(host).length > 0);
      expect(submitValue).toHaveBeenCalledTimes(1);
    },
  );

  it("renders typed fields, arrays and host issues, then submits and cancels", async () => {
    const submitted: unknown[] = [];
    const cancel = vi.fn();
    const submitValue = vi.fn(async (value: unknown): Promise<InputFormSubmitResult> => {
      submitted.push(value);
      return submitted.length === 1
        ? { ok: false, issues: [{ path: ["amount"], expected: "positive number" }] }
        : { ok: true };
    });
    const host = await render(() => (
      <InputForm
        definition={definition(
          '{ amount: number; reason: "damaged" | "late"; note?: string; when: Date; items: string[] }',
        )}
        submit={submitValue}
        cancel={cancel}
      />
    ));
    expect(input(host, "amount")).toBeDefined();
    expect(input(host, "note")).toBeDefined();
    expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    await type(input(host, "amount"), "40");
    await click(host.querySelector<HTMLInputElement>('input[type="radio"][value="0"]')!);
    const when = new Date(`${await chooseDay(host)}T00:00:00.000Z`);
    await click(button(host, "Add items"));
    await type(input(host, "items 0"), "box");
    await submit(host);
    await waitUntil(() => submitted.length === 1);
    expect(submitted[0]).toEqual({
      amount: 40,
      reason: "damaged",
      when,
      items: ["box"],
      note: undefined,
    });
    expect(errors(host)).toContain("Expected positive number");
    expect(input(host, "amount").closest('[data-slot="field"]')?.textContent).toContain(
      "Expected positive number",
    );
    await type(input(host, "amount"), "41");
    await submit(host);
    await waitUntil(() => submitted.length === 2);
    expect(errors(host)).toEqual([]);
    await click(button(host, "Cancel"));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("unwraps a non-object answer and shows its root issue on the value field", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [{ path: [], expected: "approved option" }],
    }));
    const host = await render(() => (
      <InputForm
        definition={definition('"basic" | "pro"')}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await click(host.querySelector<HTMLInputElement>('input[type="radio"][value="1"]')!);
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith("pro");
    expect(errors(host)).toContain("Expected approved option");
    expect(host.querySelector('[data-slot="field"]')?.textContent).toContain(
      "Expected approved option",
    );
  });

  it("retains primitive literal types through the choice control", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const host = await render(() => (
      <InputForm
        definition={definition("1 | true | null")}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    for (const [token, expected] of [
      ["0", 1],
      ["1", true],
      ["2", null],
    ]) {
      await click(host.querySelector<HTMLInputElement>(`input[type="radio"][value="${token}"]`)!);
      await submit(host);
      await waitUntil(() => submitValue.mock.calls.some(([value]) => value === expected));
    }
    expect(submitValue.mock.calls.map(([value]) => value)).toEqual([1, true, null]);
  });

  it("validates only the current Wizard group, preserves Back values, and submits at the last step", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const cancel = vi.fn();
    const host = await render(() => (
      <InputForm
        wizard
        definition={definition("{ title: string; count: number }")}
        steps={[
          { label: "Name", fields: ["title"] },
          { label: "Count", fields: ["count"] },
        ]}
        submit={submitValue}
        cancel={cancel}
      />
    ));
    await click(button(host, "Next"));
    await waitUntil(() => errors(host).length > 0);
    expect(errors(host)).toEqual(["Required"]);
    expect(host.querySelectorAll('button[type="submit"]')).toHaveLength(0);
    await type(input(host, "title"), "Box");
    await click(button(host, "Next"));
    await waitUntil(() => host.textContent?.includes("Back") === true);
    expect(errors(host)).toEqual([]);
    await click(button(host, "Back"));
    expect(input(host, "title").value).toBe("Box");
    await click(button(host, "Next"));
    await type(input(host, "count"), "2");
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith({ title: "Box", count: 2 });
    await click(button(host, "Cancel"));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("shows every Wizard step in a Steps header that follows Next and Back", async () => {
    const host = await render(() => (
      <InputForm
        wizard
        definition={definition("{ title: string; count: number }")}
        steps={[
          { label: "Name", fields: ["title"] },
          { label: "Count", fields: ["count"] },
        ]}
        submit={async () => ({ ok: true })}
        cancel={() => {}}
      />
    ));
    const states = () =>
      [...host.querySelectorAll<HTMLElement>("ol > li")].map(
        (item) =>
          `${item.textContent?.replace(/^\d/, "")}:${item.hasAttribute("data-current") ? "current" : item.hasAttribute("data-complete") ? "complete" : "incomplete"}`,
      );
    expect(states()).toEqual(["Name (current):current", "Count (upcoming):incomplete"]);
    await type(input(host, "title"), "Box");
    await click(button(host, "Next"));
    await waitUntil(() => states()[0] === "Name (completed):complete");
    expect(states()).toEqual(["Name (completed):complete", "Count (current):current"]);
    await click(button(host, "Back"));
    expect(states()).toEqual(["Name (current):current", "Count (upcoming):incomplete"]);
  });

  it("enters each Wizard step from the side it comes from and focuses its first field", async () => {
    const host = await render(() => (
      <InputForm
        wizard
        definition={definition("{ title: string; count: number }")}
        steps={[
          { label: "Name", fields: ["title"] },
          { label: "Count", fields: ["count"] },
        ]}
        submit={async () => ({ ok: true })}
        cancel={() => {}}
      />
    ));
    const heading = () => host.querySelector("h3")!;
    const shown = () =>
      host.querySelector<HTMLElement>("[data-slot=field-group] > div:not([hidden])")!;
    // The first step is the form's start: nothing slides in.
    expect(heading().textContent).toBe("Name");
    expect(heading().className).not.toContain("animate-step");
    expect(shown().className).toBe("");
    // The footer: ghost Cancel at the start, then Next at the end.
    expect(
      [...host.querySelectorAll("form > div:last-child button")].map((b) => b.textContent),
    ).toEqual(["Cancel", "Next"]);
    await type(input(host, "title"), "Box");
    await click(button(host, "Next"));
    await waitUntil(() => heading().textContent === "Count");
    expect(heading().className).toContain("animate-step-heading-forward");
    expect(shown().className).toContain("animate-step-body-forward");
    expect(document.activeElement).toBe(input(host, "count"));
    await click(button(host, "Back"));
    expect(heading().textContent).toBe("Name");
    expect(heading().className).toContain("animate-step-heading-back");
    expect(shown().className).toContain("animate-step-body-back");
    expect(document.activeElement).toBe(input(host, "title"));
  });

  it("blocks a valid earlier-step submit even when every step already has values", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const host = await render(() => (
      <InputForm
        wizard
        definition={definition("{ title: string; count: number }")}
        steps={[
          { label: "Name", fields: ["title"] },
          { label: "Count", fields: ["count"] },
        ]}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await type(input(host, "title"), "Box");
    await type(input(host, "count"), "2");
    await submit(host);
    expect(submitValue).not.toHaveBeenCalled();
    await waitUntil(() => host.textContent?.includes("Back") === true);
    await click(button(host, "Back"));
    await submit(host);
    expect(submitValue).not.toHaveBeenCalled();
    await waitUntil(() => host.textContent?.includes("Back") === true);
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
  });

  it("prevents early Wizard Enter before validating blank later fields", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const host = await render(() => (
      <InputForm
        wizard
        definition={definition("{ title: string; count: number }")}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await type(input(host, "title"), "Box");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input(host, "title").dispatchEvent(enter);
    await settle();
    expect(enter.defaultPrevented).toBe(true);
    expect(submitValue).not.toHaveBeenCalled();
    expect(errors(host)).toEqual([]);
    expect(button(host, "Next")).toBeDefined();
    const activateNext = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    button(host, "Next").dispatchEvent(activateNext);
    expect(activateNext.defaultPrevented).toBe(false);
    await click(button(host, "Next"));
    await waitUntil(() => host.textContent?.includes("Back") === true);
    expect(errors(host)).toEqual([]);
  });

  it("preserves unknown host paths as visible ancestor and form errors", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [
        { path: ["total"], expected: "required total" },
        { path: ["other"], expected: "known field" },
        { path: ["amount", "detail"], expected: "approved amount" },
      ],
    }));
    const host = await render(() => (
      <InputForm
        definition={definition("{ amount: number }")}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await type(input(host, "amount"), "4");
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1 && errors(host).length > 0);
    expect(host.textContent).toContain("Expected required total");
    expect(host.textContent).toContain("Expected known field");
    expect(input(host, "amount").closest('[data-slot="field"]')?.textContent).toContain(
      "Expected approved amount",
    );
    expect(host.textContent).not.toContain("No field store found");
  });

  it("omits untouched optional object and array containers", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const host = await render(() => (
      <InputForm
        definition={definition("{ detail?: { city: string }; items?: string[] }")}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    const output = submitValue.mock.calls[0]![0];
    expect(output).toEqual({ detail: undefined, items: undefined });
  });

  it("shows host issues at a nested object path", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [{ path: ["detail"], expected: "approved detail" }],
    }));
    const host = await render(() => (
      <InputForm
        definition={definition("{ detail: { city: string } }")}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await type(input(host, "detail city"), "London");
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(host.querySelector('[data-slot="field-set"]')?.textContent).toContain(
      "Expected approved detail",
    );
  });

  it("renders nested objects and preserves array issue indices after unwrapping", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [{ path: [0, "city"], expected: "known city" }],
    }));
    const host = await render(() => (
      <InputForm
        definition={definition("{ city: string }[]")}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await click(button(host, "Add Value"));
    await type(input(host, "0 city"), "London");
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith([{ city: "London" }]);
    expect(input(host, "0 city").closest('[data-slot="field"]')?.textContent).toContain(
      "Expected known city",
    );
  });

  it("starts from initial values with array rows, labels every row through index-free paths, and reports input", async () => {
    const source =
      '{ name: string; fields: { name: string; kind: "text" | "enum"; values: string[] }[] }';
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [{ path: ["fields", 1, "values"], expected: "at least one value" }],
    }));
    const reported: unknown[] = [];
    const initial = {
      name: "tasks",
      fields: [
        { name: "title", kind: "text", values: [] },
        { name: "status", kind: "enum", values: ["open"] },
      ],
    };
    const host = await render(() => (
      <InputForm
        definition={definition(source)}
        initial={initial}
        labels={[
          { path: "fields.*.kind", label: "Kind" },
          { path: "fields.*.name", label: "Field name" },
          { path: "fields.1.name", label: "Second name" },
        ]}
        optionLabels={[{ path: "fields.*.kind", option: "enum", label: "List of values" }]}
        onInput={(value) => reported.push(value)}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    expect(input(host, "name").value).toBe("tasks");
    const fieldRows = () =>
      [...host.querySelectorAll("[data-input-form-array-row]")].filter(
        (row) => row.parentElement?.closest("[data-input-form-array-row]") === null,
      );
    expect(fieldRows()).toHaveLength(2);
    expect(input(host, "Field name").value).toBe("title");
    expect(input(host, "Second name").value).toBe("status");
    expect(input(host, "fields 1 values 0").value).toBe("open");
    const rowLabels = [...host.querySelectorAll("[data-input-form-array-row] label")].map(
      (element) => element.textContent?.trim(),
    );
    expect(rowLabels.filter((text) => text === "Kind")).toHaveLength(2);
    expect(rowLabels.filter((text) => text === "List of values")).toHaveLength(2);
    const radios = host.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect([...radios].map((radio) => radio.checked)).toEqual([true, false, false, true]);
    expect(reported.at(-1)).toEqual(initial);
    await type(input(host, "Field name"), "headline");
    expect(reported.at(-1)).toEqual({
      ...initial,
      fields: [{ ...initial.fields[0], name: "headline" }, initial.fields[1]],
    });
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1 && errors(host).length > 0);
    expect(submitValue).toHaveBeenCalledWith({
      ...initial,
      fields: [{ ...initial.fields[0], name: "headline" }, initial.fields[1]],
    });
    expect(fieldRows()[1]!.textContent).toContain("Expected at least one value");
    expect(fieldRows()[0]!.textContent).not.toContain("Expected at least one value");
  });

  it("reports structural edits through onInput and prefers exact option label paths", async () => {
    const source = '{ fields: { name: string; kind: "text" | "enum" }[] }';
    const reported: unknown[] = [];
    const initial = {
      fields: [
        { name: "title", kind: "text" },
        { name: "status", kind: "enum" },
      ],
    };
    const host = await render(() => (
      <InputForm
        definition={definition(source)}
        initial={initial}
        optionLabels={[
          { path: "fields.*.kind", option: "enum", label: "List of values" },
          { path: "fields.1.kind", option: "enum", label: "Status values" },
        ]}
        onInput={(value) => reported.push(value)}
        submit={async () => ({ ok: true })}
        cancel={() => {}}
      />
    ));
    const rowText = (row: number) =>
      host.querySelectorAll("[data-input-form-array-row]")[row]!.textContent;
    expect(rowText(0)).toContain("List of values");
    expect(rowText(1)).toContain("Status values");
    expect(rowText(1)).not.toContain("List of values");
    await click(button(host, "Add fields"));
    expect((reported.at(-1) as typeof initial).fields).toHaveLength(3);
    const firstRow = host.querySelectorAll<HTMLElement>("[data-input-form-array-row]")[0]!;
    await click(
      [...firstRow.querySelectorAll<HTMLButtonElement>("button")].find(
        (element) => element.textContent?.trim() === "Remove",
      )!,
    );
    expect((reported.at(-1) as typeof initial).fields.map((field) => field.name)).toEqual([
      "status",
      "",
    ]);
    await click(host.querySelectorAll<HTMLInputElement>('input[type="radio"]')[0]!);
    expect((reported.at(-1) as typeof initial).fields[0]!.kind).toBe("text");
  });

  it("merges a partial initial value over defaults and unwraps it for a wrapped answer", async () => {
    const reported: unknown[] = [];
    const host = await render(() => (
      <InputForm
        definition={definition('"basic" | "pro"')}
        initial="pro"
        optionLabels={[{ path: "", option: "pro", label: "Professional" }]}
        onInput={(value) => reported.push(value)}
        submit={async () => ({ ok: true })}
        cancel={() => {}}
      />
    ));
    expect(host.querySelector<HTMLInputElement>('input[type="radio"][value="1"]')!.checked).toBe(
      true,
    );
    expect(host.textContent).toContain("Professional");
    expect(reported.at(-1)).toBe("pro");
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const partial = await render(() => (
      <InputForm
        definition={definition("{ title: string; items: { label: string; done: boolean }[] }")}
        initial={{ items: [{ label: "box" }] }}
        submit={submitValue}
        cancel={() => {}}
      />
    ));
    await type(input(partial, "title"), "Moving");
    await submit(partial);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith({
      title: "Moving",
      items: [{ label: "box", done: false }],
    });
  });
});

describe("OptionPickerForm and ConfirmForm standalone runtime", () => {
  it.each([false, true])("submits %s multiple choice and offers Cancel", async (multiple) => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [{ path: [], expected: "available option" }],
    }));
    const cancel = vi.fn();
    const host = await render(() => (
      <OptionPickerForm
        options={["basic", "pro"]}
        multiple={multiple}
        submit={submitValue}
        cancel={cancel}
      />
    ));
    await click(
      host.querySelector<HTMLInputElement>(
        multiple ? 'input[type="checkbox"]' : 'input[type="radio"]',
      )!,
    );
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith(multiple ? ["basic"] : "basic");
    expect(errors(host)).toContain("Expected available option");
    await click(button(host, "Cancel"));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("shows option labels while answering option keys", async () => {
    for (const multiple of [false, true]) {
      const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
        ok: true,
      }));
      const host = await render(() => (
        <OptionPickerForm
          options={["basic", "pro"]}
          optionLabels={{ pro: "Professional" }}
          multiple={multiple}
          submit={submitValue}
          cancel={() => {}}
        />
      ));
      expect(host.textContent).toContain("Professional");
      expect(host.textContent).toContain("basic");
      await click(input(host, "Professional"));
      await submit(host);
      await waitUntil(() => submitValue.mock.calls.length === 1);
      expect(submitValue).toHaveBeenCalledWith(multiple ? ["pro"] : "pro");
    }
  });

  it("offers Reject only when labelled, answering false", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: true,
    }));
    const cancel = vi.fn();
    const plain = await render(() => (
      <ConfirmForm message="Proceed?" submit={submitValue} cancel={cancel} />
    ));
    expect(
      [...plain.querySelectorAll("button")].map((element) => element.textContent?.trim()),
    ).toEqual(["Confirm", "Cancel"]);
    const host = await render(() => (
      <ConfirmForm
        message="Create tasks?"
        label="Approve"
        reject="Reject"
        submit={submitValue}
        cancel={cancel}
      />
    ));
    expect(
      [...host.querySelectorAll("button")].map((element) => element.textContent?.trim()),
    ).toEqual(["Approve", "Reject", "Cancel"]);
    await click(button(host, "Reject"));
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith(false);
    await click(button(host, "Approve"));
    await waitUntil(() => submitValue.mock.calls.length === 2);
    expect(submitValue).toHaveBeenLastCalledWith(true);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("submits true, displays a rejected confirmation's issues, and offers Cancel", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [{ path: [], expected: "confirmation" }],
    }));
    const cancel = vi.fn();
    const host = await render(() => (
      <ConfirmForm message="Proceed?" submit={submitValue} cancel={cancel} />
    ));
    await submit(host);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith(true);
    expect(errors(host)).toEqual(["Expected confirmation"]);
    await click(button(host, "Cancel"));
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("ChoicesForm standalone runtime", () => {
  const QUESTIONS = [
    {
      question: "Which direction?",
      why: "It sets the palette.",
      options: [
        { label: "Warm", description: "Earthy tones", recommended: true },
        { label: "Minimal" },
      ],
    },
    {
      question: "Which pages?",
      options: [{ label: "Home" }, { label: "About", description: "Team and story" }],
      allow_multiple: true,
      allow_custom: false,
    },
    { question: "Anything else?" },
  ] as const;
  const submitted = () =>
    vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({ ok: true }));
  const page = (host: HTMLElement, at: number) =>
    host.querySelector<HTMLElement>(`[data-choices-question="${String(at)}"]`)!;
  const current = (host: HTMLElement) =>
    host.querySelector<HTMLElement>('[data-choices-question][data-pos="current"]');
  const option = (host: HTMLElement, at: number, label: string) =>
    [...page(host, at).querySelectorAll<HTMLInputElement>("input")].find(
      (element) => element.value === label,
    )!;
  /** A pointer pick: a single answer moves on `PICK_HOLD_MS` after it. */
  async function pick(element: HTMLInputElement) {
    element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await click(element);
  }
  async function key(target: HTMLElement, name: string) {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name }),
    );
    await settle();
  }
  const custom = (host: HTMLElement, at: number) =>
    page(host, at).querySelector<HTMLInputElement>("[data-choices-custom]")!;
  const letters = (host: HTMLElement, at: number) =>
    [...page(host, at).querySelectorAll('label > span[aria-hidden="true"]')].map(
      (element) => element.textContent,
    );

  it("shows one question per page with lettered options, why, descriptions and a recommended mark", async () => {
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitted()} skip={() => {}} />
    ));
    expect(current(host)?.dataset.choicesQuestion).toBe("0");
    for (const at of [1, 2]) {
      expect(page(host, at).dataset.pos).toBe("next");
      expect(page(host, at).hasAttribute("inert")).toBe(true);
      expect(page(host, at).getAttribute("aria-hidden")).toBe("true");
    }
    const first = page(host, 0);
    expect(first.querySelector("h2")!.textContent).toBe("Which direction?");
    expect(first.textContent).toContain("It sets the palette.");
    expect(first.textContent).toContain("Earthy tones");
    expect(first.textContent).toContain("Warm (recommended)");
    expect(first.querySelector('[role="radiogroup"]')).not.toBeNull();
    // An option's name is its label; its description is read after it.
    const warm = option(host, 0, "Warm");
    const named = (id: string | null) => document.getElementById(id!)?.textContent;
    expect(named(warm.getAttribute("aria-labelledby"))).toBe("Warm (recommended)");
    expect(named(warm.getAttribute("aria-describedby"))).toBe("Earthy tones");
    expect(option(host, 0, "Minimal").hasAttribute("aria-describedby")).toBe(false);
    expect(letters(host, 0)).toEqual(["A", "B", "C"]);
    // The multiple choice takes no custom text and says to choose all that apply.
    expect(letters(host, 1)).toEqual(["A", "B"]);
    expect(page(host, 1).querySelector('[role="group"]')).not.toBeNull();
    expect(page(host, 1).textContent).toContain("Choose all that apply.");
    // A question without options is its typed row alone.
    expect(letters(host, 2)).toEqual(["A"]);
    expect(custom(host, 2).placeholder).toBe("Type your answer");
    expect(
      [...host.querySelectorAll("footer button")].map((element) => element.textContent?.trim()),
    ).toEqual(["Skip", "Next"]);
    expect(button(host, "Next").disabled).toBe(true);
    expect(host.querySelector('[aria-label="Use your defaults"]')).not.toBeNull();
    // A modal's first focus lands on an option: the skip comes last in the tab order.
    expect(host.querySelector("form :is(input, button)")).toBe(option(host, 0, "Warm"));
    const progress = host.querySelector('[role="progressbar"]')!;
    expect(progress.getAttribute("aria-valuetext")).toBe("Question 1 of 3");
  });

  it("fixed answers show chosen, nothing changes them, Skip and defaults are off, and Done sends them", async () => {
    const submitValue = submitted();
    const skip = vi.fn();
    const fixed = [
      { question: "Which direction?", selected: ["Minimal"], custom: "" },
      { question: "Which pages?", selected: ["Home", "About"], custom: "" },
      { question: "Anything else?", selected: [], custom: "Dark mode" },
    ];
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} fixed={fixed} submit={submitValue} skip={skip} />
    ));
    expect(option(host, 0, "Minimal").checked, "initial").toBe(true);
    // A click or a letter key keeps the recorded choice.
    await click(option(host, 0, "Warm"));
    await key(option(host, 0, "Minimal"), "A");
    expect(option(host, 0, "Warm").checked, "warm after").toBe(false);
    expect(option(host, 0, "Minimal").checked, "minimal after").toBe(true);
    expect(button(host, "Skip").disabled).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[aria-label="Use your defaults"]')!.disabled,
    ).toBe(true);
    await click(button(host, "Next"));
    expect(option(host, 1, "About").checked).toBe(true);
    await click(button(host, "Next"));
    expect(custom(host, 2).value).toBe("Dark mode");
    expect(custom(host, 2).readOnly).toBe(true);
    await click(button(host, "Done"));
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith(fixed);
    expect(skip).not.toHaveBeenCalled();
  });

  it("a pointer pick moves on after the hold, letters pick and toggle, Done sends every answer in order and the summary shows them", async () => {
    const submitValue = submitted();
    const skip = vi.fn();
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitValue} skip={skip} />
    ));
    const picked = Date.now();
    await pick(option(host, 0, "Minimal"));
    expect(current(host)?.dataset.choicesQuestion).toBe("0");
    await waitUntil(() => current(host)?.dataset.choicesQuestion === "1");
    // Timers may fire a millisecond early; the page never moves before the hold.
    expect(Date.now() - picked).toBeGreaterThanOrEqual(PICK_HOLD_MS - 2);
    expect(page(host, 0).dataset.pos).toBe("prev");
    expect(host.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow")).toBe("2");
    // Letters toggle the multiple choice, in option order whatever the order picked.
    await key(option(host, 1, "Home"), "B");
    await key(option(host, 1, "Home"), "A");
    expect(option(host, 1, "Home").checked).toBe(true);
    expect(option(host, 1, "About").checked).toBe(true);
    await click(button(host, "Next"));
    expect(current(host)?.dataset.choicesQuestion).toBe("2");
    expect(button(host, "Done").disabled).toBe(true);
    await type(custom(host, 2), "Dark mode");
    await click(button(host, "Done"));
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith([
      { question: "Which direction?", selected: ["Minimal"], custom: "" },
      { question: "Which pages?", selected: ["Home", "About"], custom: "" },
      { question: "Anything else?", selected: [], custom: "Dark mode" },
    ]);
    expect(skip).not.toHaveBeenCalled();
    await waitUntil(() => host.querySelector("form")?.dataset.state === "done");
    const summary = host.querySelector<HTMLElement>("[data-choices-summary]")!;
    expect(summary.dataset.pos).toBe("current");
    expect(
      [...summary.querySelectorAll("li")].map((row) => row.textContent?.replace(/\s+/g, " ")),
    ).toEqual(["BMinimal", "AHome", "BAbout", "ADark mode"]);
    // The pages and the footer fold away, the summary unfolds and the close button goes.
    const fold = (inner: Element) => inner.closest("[data-fold]")!.getAttribute("data-fold");
    expect(fold(host.querySelector("footer")!)).toBe("closed");
    expect(fold(page(host, 0))).toBe("closed");
    expect(fold(summary)).toBe("open");
    expect(host.querySelector('[aria-label="Use your defaults"]')).toBeNull();
  });

  it("arrow keys choose without moving on; Enter moves on; Back returns", async () => {
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitted()} skip={() => {}} />
    ));
    // An arrow key on a radio changes it without a pointer.
    const minimal = option(host, 0, "Minimal");
    minimal.checked = true;
    minimal.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    await new Promise((resolve) => setTimeout(resolve, PICK_HOLD_MS + 60));
    await settle();
    expect(current(host)?.dataset.choicesQuestion).toBe("0");
    expect(button(host, "Next").disabled).toBe(false);
    await key(minimal, "Enter");
    expect(current(host)?.dataset.choicesQuestion, "after Enter").toBe("1");
    await click(button(host, "Back"));
    expect(current(host)?.dataset.choicesQuestion).toBe("0");
    expect(option(host, 0, "Minimal").checked).toBe(true);
  });

  it("stacks the question pages in one grid cell and sets no height of its own", async () => {
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitted()} skip={() => {}} />
    ));
    const cell = page(host, 0).parentElement!;
    expect(
      [...cell.children].map((child) => (child as HTMLElement).dataset.choicesQuestion),
    ).toEqual(["0", "1", "2"]);
    // CSS grid sizes the form: nothing measures a page or writes a height.
    expect(host.querySelector('[style*="height"]')).toBeNull();
    await key(option(host, 0, "Warm"), "Enter");
    await pick(option(host, 0, "Warm"));
    await waitUntil(() => current(host)?.dataset.choicesQuestion === "1");
    expect(host.querySelector('[style*="height"]')).toBeNull();
  });

  it("a page change moves focus that was in the form to the page's first tab stop; the end moves it to the summary", async () => {
    const submitValue = submitted();
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitValue} skip={() => {}} />
    ));
    // A key past the typed answer's letter names nothing; the typed answer's letter focuses it.
    const warm = option(host, 0, "Warm");
    warm.focus();
    const past = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "d" });
    warm.dispatchEvent(past);
    expect(past.defaultPrevented).toBe(false);
    await key(warm, "c");
    expect(document.activeElement).toBe(custom(host, 0));
    // A pick without a pointer, then Enter: the multiple choice's first box takes focus.
    const minimal = option(host, 0, "Minimal");
    minimal.focus();
    minimal.checked = true;
    minimal.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    await key(minimal, "Enter");
    expect(current(host)?.dataset.choicesQuestion).toBe("1");
    expect(document.activeElement).toBe(option(host, 1, "Home"));
    await key(option(host, 1, "Home"), "B");
    await key(option(host, 1, "Home"), "Enter");
    expect(document.activeElement).toBe(custom(host, 2));
    // Back: a box page's stop is its first box, a radio page's its checked radio.
    await click(button(host, "Back"));
    expect(document.activeElement).toBe(option(host, 1, "Home"));
    await click(button(host, "Back"));
    expect(document.activeElement).toBe(option(host, 0, "Minimal"));
    // Focus outside the form stays there; the question is announced instead.
    minimal.blur();
    await click(button(host, "Next"));
    expect(current(host)?.dataset.choicesQuestion).toBe("1");
    expect(document.activeElement).toBe(document.body);
    expect(host.querySelector('[aria-live="polite"]')!.textContent).toBe("Which pages?");
    await click(button(host, "Next"));
    await type(custom(host, 2), "Dark mode");
    custom(host, 2).focus();
    await key(custom(host, 2), "Enter");
    await waitUntil(() => host.querySelector("form")?.dataset.state === "done");
    expect(document.activeElement).toBe(host.querySelector("[data-choices-summary]"));
  });

  it("never sends custom text beside a selection: each clears the other", async () => {
    const submitValue = submitted();
    const host = await render(() => (
      <ChoicesForm questions={[QUESTIONS[0]]} submit={submitValue} skip={() => {}} />
    ));
    expect(custom(host, 0).placeholder).toBe("Something else");
    await click(option(host, 0, "Minimal"));
    await type(custom(host, 0), "Something brutalist");
    expect(option(host, 0, "Minimal").checked).toBe(false);
    await click(option(host, 0, "Warm"));
    expect(custom(host, 0).value).toBe("");
    await type(custom(host, 0), "Something brutalist");
    await click(button(host, "Done"));
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenLastCalledWith([
      { question: "Which direction?", selected: [], custom: "Something brutalist" },
    ]);
    // The typed answer takes the custom row's letter in the summary.
    await waitUntil(() => host.querySelector("[data-choices-summary] li") !== null);
    expect(host.querySelector("[data-choices-summary] li")!.textContent).toBe(
      "CSomething brutalist",
    );
  });

  it("Skip sends an empty answer and the summary says Skipped", async () => {
    const submitValue = submitted();
    const host = await render(() => (
      <ChoicesForm questions={[QUESTIONS[0]]} submit={submitValue} skip={() => {}} />
    ));
    await click(button(host, "Skip"));
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith([
      { question: "Which direction?", selected: [], custom: "" },
    ]);
    await waitUntil(
      () => host.querySelector("[data-choices-summary]")?.textContent?.includes("Skipped") === true,
    );
  });

  it("Skip after a pick sends the question empty; a chorded letter passes through; a key stops a pending move", async () => {
    const submitValue = submitted();
    const host = await render(() => (
      <ChoicesForm questions={[QUESTIONS[0]]} submit={submitValue} skip={() => {}} />
    ));
    const warm = option(host, 0, "Warm");
    const chord = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "a",
      ctrlKey: true,
    });
    warm.dispatchEvent(chord);
    await settle();
    expect(chord.defaultPrevented).toBe(false);
    expect(warm.checked).toBe(false);
    // A pointer pick waits before moving on; a key pressed meanwhile keeps the page.
    await pick(warm);
    await key(warm, "Tab");
    await new Promise((resolve) => setTimeout(resolve, PICK_HOLD_MS + 60));
    await settle();
    expect(submitValue).not.toHaveBeenCalled();
    expect(warm.checked).toBe(true);
    await click(button(host, "Skip"));
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith([
      { question: "Which direction?", selected: [], custom: "" },
    ]);
  });

  it("shows the host's issues on their question's page and the form's own, and stays open", async () => {
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => ({
      ok: false,
      issues: [
        { path: [0, "selected", 0], expected: "one of the question's option labels" },
        { path: [2, "custom"], expected: "at most 1000 characters" },
        { path: [], expected: "an array of 3 answers" },
      ],
    }));
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitValue} skip={() => {}} />
    ));
    await click(button(host, "Skip"));
    await click(button(host, "Skip"));
    await click(button(host, "Skip"));
    await waitUntil(() => submitValue.mock.calls.length === 1);
    await waitUntil(() => errors(host).length === 3);
    // The first page with an issue opens.
    expect(current(host)?.dataset.choicesQuestion).toBe("0");
    expect(page(host, 0).querySelector('[role="alert"]')?.textContent).toContain(
      "Expected one of the question's option labels",
    );
    expect(page(host, 2).querySelector('[role="alert"]')?.textContent).toContain(
      "Expected at most 1000 characters",
    );
    expect(errors(host)).toContain("Expected an array of 3 answers");
    expect(host.querySelector("form")!.dataset.state).toBe("idle");
  });

  it("Use your defaults skips, and the summary says the defaults were used", async () => {
    const skip = vi.fn(async () => {});
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitted()} skip={skip} />
    ));
    await click(host.querySelector<HTMLButtonElement>('[aria-label="Use your defaults"]')!);
    await waitUntil(() => skip.mock.calls.length === 1);
    await waitUntil(
      () =>
        host.querySelector('[data-choices-summary] [role="status"]')?.textContent ===
        "Left to the defaults",
    );
  });

  it("a failed Use your defaults or submit says so and leaves the form usable, to retry", async () => {
    let skipFails = true;
    const skip = vi.fn(async () => {
      if (skipFails) throw new Error("The question channel is offline.");
    });
    const submitValue = vi.fn(async (_value: unknown): Promise<InputFormSubmitResult> => {
      throw new Error("");
    });
    const host = await render(() => (
      <ChoicesForm questions={[QUESTIONS[0]]} submit={submitValue} skip={skip} />
    ));
    const defaults = () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Use your defaults"]')!;
    await click(defaults());
    await waitUntil(() => errors(host).includes("The question channel is offline."));
    expect(host.querySelector('[data-choices-summary] [role="status"]')).toBeNull();
    expect(host.querySelector("form")!.dataset.state).toBe("idle");
    expect(option(host, 0, "Warm").disabled).toBe(false);
    // A rejection without words says so in the form's own.
    await click(option(host, 0, "Warm"));
    await click(button(host, "Done"));
    await waitUntil(() => errors(host).includes("Your answers could not be sent. Try again."));
    expect(host.querySelector("form")!.dataset.state).toBe("idle");
    // Trying again works and clears the failure.
    skipFails = false;
    await click(defaults());
    await waitUntil(
      () =>
        host.querySelector('[data-choices-summary] [role="status"]')?.textContent ===
        "Left to the defaults",
    );
    expect(errors(host)).not.toContain("Your answers could not be sent. Try again.");
  });

  it("a cancelled or keyed press never moves on: only a full pointer pick does", async () => {
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitted()} skip={() => {}} />
    ));
    const label = (input: HTMLInputElement) => input.closest("label")!;
    async function pickAfter(before: (input: HTMLInputElement) => void, name: string) {
      const input = option(host, 0, name);
      before(input);
      input.checked = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
      await new Promise((resolve) => setTimeout(resolve, PICK_HOLD_MS + 60));
      await settle();
    }
    await pickAfter((input) => {
      label(input).dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      label(input).dispatchEvent(new MouseEvent("pointercancel", { bubbles: true }));
    }, "Minimal");
    expect(current(host)?.dataset.choicesQuestion).toBe("0");
    await pickAfter((input) => {
      label(input).dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "ArrowDown" }),
      );
    }, "Minimal");
    expect(current(host)?.dataset.choicesQuestion).toBe("0");
    expect(option(host, 0, "Minimal").checked).toBe(true);
  });

  it("a touch tap moves on although the pointer leaves the row before the click", async () => {
    const host = await render(() => (
      <ChoicesForm questions={QUESTIONS} submit={submitted()} skip={() => {}} />
    ));
    // A touch tap sends pointerdown, pointerup and pointerleave, and only then the click.
    const input = option(host, 0, "Warm");
    const row = input.closest("label")!;
    for (const type of ["pointerdown", "pointerup", "pointerleave"])
      row.dispatchEvent(new MouseEvent(type, { bubbles: type !== "pointerleave" }));
    await click(input);
    await new Promise((resolve) => setTimeout(resolve, PICK_HOLD_MS + 60));
    await settle();
    expect(current(host)?.dataset.choicesQuestion).toBe("1");
  });

  it("a typed answer takes several lines: Shift+Enter breaks the line, Enter moves on", async () => {
    const submitValue = submitted();
    const host = await render(() => (
      <ChoicesForm questions={[QUESTIONS[2]]} submit={submitValue} skip={() => {}} />
    ));
    const field = custom(host, 0) as unknown as HTMLTextAreaElement;
    expect(field.localName).toBe("textarea");
    expect(field.rows).toBe(1);
    await type(field, "Dark mode\nand larger type");
    const shifted = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
      shiftKey: true,
    });
    field.dispatchEvent(shifted);
    await settle();
    expect(shifted.defaultPrevented).toBe(false);
    expect(submitValue).not.toHaveBeenCalled();
    const enter = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" });
    field.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    await waitUntil(() => submitValue.mock.calls.length === 1);
    expect(submitValue).toHaveBeenCalledWith([
      { question: "Anything else?", selected: [], custom: "Dark mode\nand larger type" },
    ]);
  });

  it("a resolution shows only the summary of a form that ended earlier", async () => {
    const host = await render(() => (
      <ChoicesForm
        questions={QUESTIONS}
        submit={submitted()}
        skip={() => {}}
        resolution={{
          status: "answered",
          answers: [
            { question: "Which direction?", selected: ["Warm"], custom: "" },
            { question: "Which pages?", selected: [], custom: "" },
            { question: "Anything else?", selected: [], custom: "No" },
          ],
        }}
      />
    ));
    expect(host.querySelector("form")!.dataset.state).toBe("done");
    expect(host.querySelector("[data-choices-summary]")!.getAttribute("data-pos")).toBe("current");
    expect(host.querySelector('[aria-label="Use your defaults"]')).toBeNull();
    const sections = [...host.querySelectorAll("[data-choices-summary] > section")];
    expect(sections.map((section) => section.textContent?.replace(/\s+/g, " "))).toEqual([
      "Which direction?AWarm",
      "Which pages?–Skipped",
      "Anything else?ANo",
    ]);
    // No answered badge pops on a form shown already answered.
    expect(host.querySelector("[data-answered]")!.className).not.toContain("animate-in");
  });
});

describe("authored Formisch guidance examples", () => {
  let examples: Awaited<ReturnType<typeof loadCatalogExamples>>;
  beforeAll(async () => {
    const sources = Object.fromEntries(
      [
        ["example/formisch-schema-first", "Refund"],
        ["example/formisch-arrays-and-steps", "Wizard"],
      ].map(([id, name]) => {
        const source = formischGuidance.find((entry) => entry.id === id)!.examples[0]!;
        return [
          id!,
          `${source.replace(`export default function ${name}`, `function ${name}`)}
export function Guidance${name}() {
  return <${name} submit={async () => ({ ok: false, issues: [{ path: ["total"], expected: "required total" }] })} cancel={() => {}} />;
}`,
        ];
      }),
    );
    examples = await loadCatalogExamples({
      ...sources,
      "usage/message-form": solidCatalogUsageFragments[2]!,
    });
  });
  afterAll(() => examples?.dispose());

  it("shows the schema-first example's typed host rejection", async () => {
    const host = await render(
      loadedCatalogExample(examples.module, "example/formisch-schema-first"),
    );
    await type(input(host, "Name"), "Box");
    await type(input(host, "Amount"), "4");
    host
      .querySelector<HTMLElement>('button[aria-haspopup="listbox"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await settle();
    await waitUntil(() => document.querySelector('[role="option"]') !== null);
    await click(document.querySelector<HTMLElement>('[role="option"]')!);
    await submit(host);
    await waitUntil(() => host.textContent?.includes("Expected required total") === true);
  });

  it("shows the inline usage form's field errors, sends its typed value, then clears", async () => {
    const MessageForm = loadedCatalogExample(
      examples.module,
      "usage/message-form",
    ) as unknown as (props: { send(value: unknown): Promise<void> }) => JSX.Element;
    const send = vi.fn(async (_value: unknown) => {});
    const host = await render(() => <MessageForm send={send} />);
    await submit(host);
    expect(errors(host)).toEqual(["Email is required", "Message is required"]);
    expect(send).not.toHaveBeenCalled();
    await type(input(host, "Email"), "ada@example.com");
    const message = document.getElementById(
      [...host.querySelectorAll("label")].find((label) => label.textContent?.trim() === "Message")!
        .htmlFor,
    );
    if (!(message instanceof HTMLTextAreaElement)) throw new Error("missing textarea Message");
    await type(message, "Hello");
    await submit(host);
    await waitUntil(() => send.mock.calls.length === 1);
    expect(send).toHaveBeenCalledWith({ email: "ada@example.com", message: "Hello" });
    await waitUntil(() => input(host, "Email").value === "" && message.value === "");
    expect(errors(host)).toEqual([]);
    expect(button(host, "Send").type).toBe("submit");
  });

  it("prevents early Wizard Enter and shows the final typed host rejection", async () => {
    const host = await render(
      loadedCatalogExample(examples.module, "example/formisch-arrays-and-steps"),
    );
    await type(input(host, "Name"), "Box");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input(host, "Name").dispatchEvent(enter);
    await settle();
    expect(enter.defaultPrevented).toBe(true);
    expect(errors(host)).toEqual([]);
    const activateNext = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    button(host, "Next").dispatchEvent(activateNext);
    expect(activateNext.defaultPrevented).toBe(false);
    await click(button(host, "Next"));
    await type(input(host, "Item"), "box");
    await submit(host);
    await waitUntil(() => host.textContent?.includes("Expected required total") === true);
  });
});
