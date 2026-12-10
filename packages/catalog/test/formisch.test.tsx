// @vitest-environment jsdom
// Permanent adapter and native form coverage carried forward from the Formisch spike.
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createRoot, flush, untrack } from "solid-js";
import * as v from "valibot";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { CatalogFormFixture, StepFormFixture, type ProjectOutput } from "./fixtures/formisch-form";
import { getFieldInput } from "../src/solid/vendor/formisch/core/field/getFieldInput/getFieldInput";
import { setFieldInput } from "../src/solid/vendor/formisch/core/field/setFieldInput/setFieldInput";
import { createFormStore } from "../src/solid/vendor/formisch/core/form/createFormStore/createFormStore";
import { batch, createSignal } from "../src/solid/vendor/formisch/core/framework/index";
import {
  createForm,
  getDeepErrorEntries,
  setInput,
} from "../src/solid/vendor/formisch/solid/index";
import { validateFormStep } from "../src/solid/form-step";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

describe("upstream Solid 2 adapter cases on the vendored Solid kernel", () => {
  test("every write is visible immediately, including repeated increments", () => {
    const count = createSignal(0);
    for (let index = 1; index <= 3; index++) {
      count.value++;
      expect(count.value).toBe(index);
    }
    flush();
    expect(count.value).toBe(3);
  });

  test("nested batches publish together", () => {
    createRoot((dispose) => {
      const first = createSignal(0);
      const second = createSignal(0);
      const observed: number[][] = [];
      createEffect(
        () => [first.value, second.value],
        (value) => {
          observed.push([...value]);
        },
      );
      flush();
      expect(
        batch(() => {
          first.value = 1;
          expect(
            batch(() => {
              second.value = 2;
              return second.value;
            }),
          ).toBe(2);
          first.value++;
          return first.value;
        }),
      ).toBe(2);
      flush();
      expect(observed).toEqual([
        [0, 0],
        [2, 2],
      ]);
      dispose();
    });
  });

  test("writes and immediate reads inside an owned computation", () => {
    createRoot((dispose) => {
      const count = createSignal(0);
      const result = createMemo(() =>
        untrack(() =>
          batch(() => {
            count.value = 1;
            count.value++;
            return count.value;
          }),
        ),
      );
      expect(result()).toBe(2);
      dispose();
    });
  });

  test("array resize updates input and dirty state immediately", () => {
    createRoot((dispose) => {
      const schema = v.object({ items: v.array(v.string()) });
      const store = createFormStore(
        { schema, initialInput: { items: ["a", "b"] } },
        async (input) => v.safeParse(schema, input),
      );
      const items = store.children.items!;
      if (items.kind !== "array") throw new Error("expected array store");
      setFieldInput(store, ["items"], ["x"]);
      expect(getFieldInput(store)).toEqual({ items: ["x"] });
      expect(items.isDirty.value).toBe(true);
      setFieldInput(store, ["items"], ["a", "b"]);
      expect(items.isDirty.value).toBe(false);
      flush();
      expect(getFieldInput(store)).toEqual({ items: ["a", "b"] });
      dispose();
    });
  });
});

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}

async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const m = mount(fn);
  mounted.push(m);
  await settle();
  return m.host;
}

function labelled(host: HTMLElement, label: string): HTMLElement {
  const element = [...host.querySelectorAll<HTMLElement>("label")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  expect(element, `label ${label}`).toBeDefined();
  return element!;
}

function inputFor(host: HTMLElement, label: string): HTMLInputElement {
  const id = labelled(host, label).getAttribute("for");
  const input = id === null ? null : document.getElementById(id);
  expect(input, `input for ${label}`).toBeInstanceOf(HTMLInputElement);
  return input as HTMLInputElement;
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  input.focus();
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.blur();
  await settle();
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
    (b) => b.textContent?.trim() === text,
  );
  expect(found, `button ${text}`).toHaveLength(1);
  return found[0]!;
}

async function click(element: HTMLElement): Promise<void> {
  element.click();
  await settle();
}

async function submit(host: HTMLElement, text = "Create"): Promise<void> {
  // jsdom does not implement requestSubmit from a click on a submit button reliably; dispatch submit.
  const form = host.querySelector("form")!;
  const submitter = button(host, text);
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));
  await settle();
  await tick();
  await settle();
}

async function choose(trigger: HTMLElement, option: string): Promise<void> {
  trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  trigger.click();
  await settle();
  await waitUntil(() =>
    [...document.body.querySelectorAll('[role="option"]')].some(
      (e) => e.textContent?.trim() === option,
    ),
  );
  [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((e) => e.textContent?.trim() === option)!
    .click();
  await settle();
  await waitUntil(() => trigger.textContent?.includes(option) === true);
}

const errorsShown = (host: HTMLElement): string[] =>
  [
    ...host.querySelectorAll<HTMLElement>(
      '[id$="-error-message"], [data-part="error-message"], [role="alert"]',
    ),
  ]
    .map((e) => e.textContent?.trim() ?? "")
    .filter((text) => text !== "");

describe("CatalogFormFixture in native client code", () => {
  test("submit shows per-field errors, input clears them, a valid submit yields the parsed output", async () => {
    const submitted: ProjectOutput[] = [];
    const host = await render(() => (
      <CatalogFormFixture onSubmit={(output) => submitted.push(output)} />
    ));

    await submit(host);
    expect(submitted).toEqual([]);
    const first = errorsShown(host);
    expect(first).toEqual(
      expect.arrayContaining([
        "Title is required",
        "Pick a priority",
        "Owner name is required",
        "Owner email is required",
      ]),
    );
    expect(first).not.toContain("Budget must be a number");

    await typeInto(inputFor(host, "Title"), "Apollo");
    expect(errorsShown(host)).not.toContain("Title is required");
    await typeInto(inputFor(host, "Owner email"), "not-an-email");
    expect(errorsShown(host)).toContain("Owner email is invalid");
    await typeInto(inputFor(host, "Owner email"), "ada@example.com");
    await typeInto(inputFor(host, "Owner name"), "Ada");
    await typeInto(inputFor(host, "Budget"), "1200");
    await choose(host.querySelector<HTMLElement>('button[aria-label="Priority"]')!, "high");
    await click(host.querySelector<HTMLInputElement>('input[role="switch"]')!);

    // Field array: add two tags, remove the first; an empty tag blocks submit.
    await click(button(host, "Add tag"));
    await click(button(host, "Add tag"));
    expect(host.querySelectorAll("[data-tag-row]")).toHaveLength(2);
    await typeInto(inputFor(host, "Tag 1"), "drop-me");
    await submit(host);
    expect(submitted).toEqual([]);
    expect(errorsShown(host)).toEqual(["Tag is required"]);
    await click(host.querySelectorAll<HTMLElement>("[data-tag-row] button")[0]!);
    expect(host.querySelectorAll("[data-tag-row]")).toHaveLength(1);
    await typeInto(inputFor(host, "Tag 1"), "space");

    // Date: pick a visible day.
    await click(host.querySelector<HTMLElement>('button[aria-label="Open Due calendar"]')!);
    const day =
      '[role="dialog"] [role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month])';
    await waitUntil(() => document.querySelector(day) !== null);
    const cell = document.querySelector<HTMLElement>(day)!;
    const iso = cell.getAttribute("data-value")!;
    await click(cell);

    await submit(host);
    expect(errorsShown(host)).toEqual([]);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toEqual({
      title: "Apollo",
      budget: 1200,
      priority: "high",
      public: true,
      due: new Date(`${iso}T00:00:00.000Z`),
      owner: { name: "Ada", email: "ada@example.com" },
      tags: ["space"],
    });
  });
});

describe("StepFormFixture in native client code", () => {
  test("an input change invalidates pending step validation", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const schema = v.objectAsync({
      name: v.pipeAsync(
        v.string(),
        v.checkAsync(async () => {
          await pending;
          return true;
        }),
      ),
    });
    const form = createForm({ schema, initialInput: { name: "before" } });
    const validation = validateFormStep(form, [["name"]]);
    setInput(form, { path: ["name"], input: "after" });
    release();
    expect(await validation).toBe(false);
  });

  test("an invalid parent object blocks a selected nested field", async () => {
    const schema = v.object({
      user: v.pipe(
        v.object({ name: v.string() }),
        v.check(() => false, "User is invalid"),
      ),
      later: v.pipe(v.string(), v.nonEmpty("Later is required")),
    });
    const form = createForm({ schema });
    expect(await validateFormStep(form, [["user", "name"]])).toBe(false);
    expect(getDeepErrorEntries(form)).toEqual([{ path: ["user"], errors: ["User is invalid"] }]);
  });

  test("Next validates only the current step, Back keeps values, the last step submits", async () => {
    const submitted: ProjectOutput[] = [];
    const host = await render(() => (
      <StepFormFixture onSubmit={(output) => submitted.push(output)} />
    ));
    const heading = () => host.querySelector("h3")!.textContent;

    expect(heading()).toBe("Step 1 of 2: Basics");
    await click(button(host, "Next"));
    await waitUntil(() => errorsShown(host).length > 0);
    expect(heading()).toBe("Step 1 of 2: Basics");
    expect(errorsShown(host).sort()).toEqual(["Pick a priority", "Title is required"]);

    await typeInto(inputFor(host, "Title"), "Apollo");
    await choose(host.querySelector<HTMLElement>('button[aria-label="Priority"]')!, "low");
    await click(button(host, "Next"));
    await waitUntil(() => heading() === "Step 2 of 2: Owner");
    // Step 2's fields were invalid during step 1's Next but show no errors on arrival.
    expect(errorsShown(host)).toEqual([]);

    await click(button(host, "Back"));
    expect(heading()).toBe("Step 1 of 2: Basics");
    expect(inputFor(host, "Title").value).toBe("Apollo");
    expect(host.querySelector('button[aria-label="Priority"]')!.textContent).toContain("low");
    await click(button(host, "Next"));
    await waitUntil(() => heading() === "Step 2 of 2: Owner");

    await submit(host);
    expect(submitted).toEqual([]);
    expect(errorsShown(host)).toEqual(
      expect.arrayContaining(["Owner name is required", "Owner email is required"]),
    );
    await typeInto(inputFor(host, "Owner name"), "Ada");
    await typeInto(inputFor(host, "Owner email"), "ada@example.com");
    await submit(host);
    expect(submitted).toEqual([
      {
        title: "Apollo",
        priority: "low",
        public: false,
        owner: { name: "Ada", email: "ada@example.com" },
        tags: [],
      },
    ]);
  });
});
