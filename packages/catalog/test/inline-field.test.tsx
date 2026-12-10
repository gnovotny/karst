// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { actionDepth } from "solid-js/internal";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { InlineField, type InlineFieldDescriptor } from "../src/solid/composite/inline-field";
import { DetailList } from "../src/solid/composite/detail-list";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
let restore: (() => void) | undefined;
beforeAll(() => {
  restore = installCatalogDomShims();
});
afterAll(() => restore?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
});
const descriptor: InlineFieldDescriptor = {
  name: "title",
  label: "Title",
  input: "text",
  required: true,
};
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
function button(text: string) {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent?.trim() === text,
  );
  expect(found, text).toHaveLength(1);
  return found[0]!;
}
async function click(text: string) {
  button(text).click();
  await settle();
}
/** The display row's value, then its pencil. */
async function edit(host: HTMLElement, value: string) {
  expect(host.querySelector("[data-inline-field-value]")?.textContent).toBe(value);
  host.querySelector<HTMLButtonElement>('button[aria-label="Edit Title"]')!.click();
  await settle();
}
async function enter(host: HTMLElement, value: string) {
  const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}

test("entering edit mode and Escape make no write; Save writes once without a confirmation and refreshes detail", async () => {
  const writes: unknown[] = [];
  const [record, setRecord] = createSignal({ title: "Before" });
  let stored = "Before";
  let refreshes = 0;
  const host = await render(() => (
    <>
      <DetailList record={record()} />
      <InlineField
        id="first"
        record={record()}
        field={descriptor}
        run={async (id, value) => {
          writes.push([id, value, actionDepth > 0 ? "in action" : "outside an action"]);
          stored = value as string;
        }}
        onDone={() => {
          refreshes += 1;
          setRecord({ title: stored });
        }}
      />
    </>
  ));
  await edit(host, "Before");
  expect(writes).toEqual([]);
  await enter(host, "Discarded");
  host.querySelector<HTMLInputElement>("input")!.focus();
  host
    .querySelector("form")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await settle();
  expect(host.querySelector("input")).toBeNull();
  // Focus that was in the form returns to the row's pencil.
  await waitUntil(() => document.activeElement?.getAttribute("aria-label") === "Edit Title");
  await edit(host, "Before");
  await enter(host, "After");
  const save = button("Save");
  save.click();
  save.click();
  await settle();
  await waitUntil(() => refreshes === 1);
  expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  expect(writes).toEqual([["first", "After", "in action"]]);
  expect(refreshes).toBe(1);
  expect(host.querySelector("dd")!.textContent).toBe("After");
  expect(host.querySelector("[data-inline-field-value]")?.textContent).toBe("After");
});

test("a refusal shows its failure and keeps the draft for another save", async () => {
  let done = 0;
  const host = await render(() => (
    <InlineField
      id="first"
      record={{ title: "Before" }}
      field={descriptor}
      run={async () => {
        throw new Error("KST_TEST_UNKNOWN update refused");
      }}
      onDone={() => {
        done += 1;
      }}
    />
  ));
  await edit(host, "Before");
  await enter(host, "Draft");
  await click("Save");
  await waitUntil(() => host.querySelector('[role="alert"]') != null);
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("The action failed.");
  expect(done).toBe(0);
  expect(host.querySelector<HTMLInputElement>("input")!.value).toBe("Draft");
});

test("changing record id discards edits; no draft is written to the successor", async () => {
  const [id, setId] = createSignal("first");
  const writes: unknown[] = [];
  const host = await render(() => (
    <InlineField
      id={id()}
      record={{ title: id() }}
      field={descriptor}
      run={async (id, value) => {
        writes.push([id, value]);
      }}
    />
  ));
  await edit(host, "first");
  await enter(host, "Old draft");
  setId("second");
  await settle();
  expect(host.querySelector("input")).toBeNull();
  await edit(host, "second");
  expect(host.querySelector<HTMLInputElement>("input")!.value).toBe("second");
  await click("Save");
  await waitUntil(() => writes.length === 1);
  expect(writes).toEqual([["second", "second"]]);
});

test("a pending save retains its captured id and does not refresh a newly selected record", async () => {
  const [id, setId] = createSignal("first");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes: unknown[] = [];
  let done = 0;
  const host = await render(() => (
    <InlineField
      id={id()}
      record={{ title: id() }}
      field={descriptor}
      run={async (id, value) => {
        writes.push([id, value]);
        await pending;
      }}
      onDone={() => {
        done += 1;
      }}
    />
  ));
  await edit(host, "first");
  await enter(host, "Draft");
  await click("Save");
  setId("second");
  await settle();
  release();
  await settle();
  expect(writes).toEqual([["first", "Draft"]]);
  expect(done).toBe(0);
  expect(host.querySelector("[data-inline-field-value]")?.textContent).toBe("second");
});

test("required field validation blocks saving an empty draft", async () => {
  let writes = 0;
  const host = await render(() => (
    <InlineField
      id="first"
      record={{ title: "Before" }}
      field={descriptor}
      run={async () => {
        writes += 1;
      }}
    />
  ));
  await edit(host, "Before");
  await enter(host, "");
  await click("Save");
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Required: Title");
  expect(writes).toBe(0);
});

test.each([
  [{ name: "value", label: "Value", input: "text", required: false }, "hello", "input"],
  [
    { name: "value", label: "Value", input: "number", required: false },
    0,
    'input[role="spinbutton"]',
  ],
  [{ name: "value", label: "Value", input: "boolean", required: false }, true, '[role="switch"]'],
  [
    { name: "value", label: "Value", input: "date", required: false },
    new Date("2026-10-04T00:00:00Z"),
    '[role="spinbutton"]',
  ],
  [
    { name: "value", label: "Value", input: "enum", required: true, options: ["open", "closed"] },
    "closed",
    'button[aria-label="Value"]',
  ],
] satisfies readonly [InlineFieldDescriptor, unknown, string][])(
  "renders the %j field input, preserves values and offers exact enum options",
  async (field, value, selector) => {
    const writes: unknown[] = [];
    const host = await render(() => (
      <InlineField
        id="first"
        record={{ value }}
        field={field}
        run={async (_id, value) => {
          writes.push(value);
        }}
      />
    ));
    host.querySelector<HTMLButtonElement>("button")!.click();
    await settle();
    expect(host.querySelector(selector)).not.toBeNull();
    if (field.input === "enum") {
      const trigger = host.querySelector<HTMLElement>(selector)!;
      trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
      trigger.click();
      await settle();
      await waitUntil(() => document.body.querySelector('[role="listbox"]') !== null);
      expect(
        [...document.body.querySelectorAll('[role="option"]')].map((option) =>
          option.textContent?.trim(),
        ),
      ).toEqual(["open", "closed"]);
      const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.textContent?.trim() === "open",
      )!;
      option.click();
      await settle();
    }
    await click("Save");
    await waitUntil(() => writes.length === 1);
    expect(writes).toEqual([field.input === "enum" ? "open" : value]);
  },
);

test("a boolean field's display row shows Yes or No, and empty when unset", async () => {
  const field: InlineFieldDescriptor = {
    name: "value",
    label: "Value",
    input: "boolean",
    required: false,
  };
  const [value, setValue] = createSignal<boolean | null>(true);
  const host = await render(() => (
    <InlineField id="first" record={{ value: value() }} field={field} run={async () => {}} />
  ));
  const shown = () => host.querySelector("[data-inline-field-value]")?.textContent;
  expect(shown()).toBe("Yes");
  setValue(false);
  await settle();
  expect(shown()).toBe("No");
  setValue(null);
  await settle();
  expect(shown()).toBe("");
});
