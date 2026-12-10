// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  CreateRecordForm,
  type CreateRecordField,
} from "../src/solid/composite/create-record-form";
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
function button(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent?.trim() === text,
  )!;
}
async function click(element: HTMLElement) {
  element.click();
  await settle();
}
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}

test.each(["create", "edit"] as const)(
  "adding a field to a mounted %s form preserves existing input and submits the new field",
  async (mode) => {
    const calls: unknown[] = [];
    const [fields, setFields] = createSignal<readonly CreateRecordField[]>([
      { name: "title", label: "Title", input: "text", required: true },
    ]);
    const host = await render(() => (
      <CreateRecordForm
        label={mode === "edit" ? "Edit" : "Create"}
        fields={fields()}
        loadInitialValues={mode === "edit" ? async () => ({ title: "Original" }) : undefined}
        run={async (value) => {
          calls.push(value);
        }}
      />
    ));
    if (mode === "edit") {
      await click(button("Edit"));
      await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
    }
    const form = mode === "edit" ? document.querySelector<HTMLElement>('[role="dialog"]')! : host;
    const submitLabel = mode === "edit" ? "Save" : "Create";
    await type(form.querySelector<HTMLInputElement>("input")!, "Open work");
    setFields([
      ...fields(),
      { name: "estimate", label: "Estimate", input: "number", required: true },
    ]);
    await settle();
    expect(form.querySelector<HTMLInputElement>("input")!.value).toBe("Open work");
    const estimate = form.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    expect(estimate).not.toBeNull();
    await click(button(submitLabel));
    expect(calls).toEqual([]);
    expect(form.querySelector('[role="alert"]')!.textContent).toBe("Required: Estimate");
    await type(estimate, "4");
    await click(button(submitLabel));
    await waitUntil(() => calls.length === 1);
    expect(calls).toEqual([{ title: "Open work", estimate: 4 }]);
  },
);

test("a field-table change during validation cancels the earlier submit", async () => {
  const calls: unknown[] = [];
  const [fields, setFields] = createSignal<readonly CreateRecordField[]>([
    { name: "title", label: "Title", input: "text", required: true },
  ]);
  const host = await render(() => (
    <CreateRecordForm
      label="Create"
      fields={fields()}
      run={async (value) => {
        calls.push(value);
      }}
    />
  ));
  await type(host.querySelector<HTMLInputElement>("input")!, "Open work");
  host
    .querySelector("form")!
    .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  setFields([
    ...fields(),
    { name: "estimate", label: "Estimate", input: "number", required: true },
  ]);
  await settle();
  await settle();
  expect(calls).toEqual([]);
  await click(button("Create"));
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Required: Estimate");
});

test("required validation comes from Formisch and links errors to the focused input", async () => {
  const calls: unknown[] = [];
  const host = await render(() => (
    <CreateRecordForm
      label="Create"
      fields={[{ name: "title", label: "Title", input: "text", required: true }]}
      run={async (value) => {
        calls.push(value);
      }}
    />
  ));
  await click(button("Create"));
  const input = host.querySelector<HTMLInputElement>("input")!;
  const error = host.querySelector<HTMLElement>('[data-slot="field-error"]')!;
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Required: Title");
  expect(error.textContent).toBe("Title");
  expect(input.getAttribute("aria-errormessage")).toBe(error.id);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(input);
  expect(calls).toEqual([]);
  await type(input, "Ready");
  await click(button("Create"));
  await waitUntil(() => calls.length === 1);
  expect(host.querySelector('[data-slot="field-error"]')).toBeNull();
  expect(calls).toEqual([{ title: "Ready" }]);
});

test("number increment controls retain typed values and edit clears submit null", async () => {
  const calls: unknown[] = [];
  await render(() => (
    <CreateRecordForm
      label="Edit"
      fields={[
        { name: "budget", label: "Budget", input: "number", required: false },
        { name: "public", label: "Public", input: "boolean", required: false },
      ]}
      loadInitialValues={async () => ({ budget: 0 })}
      run={async (value) => {
        calls.push(value);
      }}
    />
  ));
  await click(button("Edit"));
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  const open = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const input = open.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
  await click(open.querySelector<HTMLElement>('[aria-label="Increase Budget"]')!);
  expect(input.value).toBe("1");
  await type(input, "");
  await click(button("Save"));
  await waitUntil(() => calls.length === 1);
  expect(calls).toEqual([{ budget: null, public: false }]);
});

test.each([false, true])(
  "edit clears a saved optional text value to null (multiline %s)",
  async (multiline) => {
    const calls: unknown[] = [];
    await render(() => (
      <CreateRecordForm
        label="Edit"
        fields={[
          { name: "title", label: "Title", input: "text", required: true },
          { name: "notes", label: "Notes", input: "text", required: false },
        ]}
        multiline={multiline ? ["notes"] : undefined}
        loadInitialValues={async () => ({ title: "Login fails", notes: "Notes from record Edit" })}
        run={async (value) => {
          calls.push(value);
        }}
      />
    ));
    await click(button("Edit"));
    const control = () =>
      multiline
        ? document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')
        : document.querySelectorAll<HTMLInputElement>('[role="dialog"] input[type="text"]')[1];
    await waitUntil(() => control()?.value === "Notes from record Edit");
    await type(control()!, "");
    await click(button("Save"));
    await waitUntil(() => calls.length === 1);
    expect(calls).toEqual([{ title: "Login fails", notes: null }]);
  },
);

test("an input change during asynchronous validation cancels the earlier submit", async () => {
  const calls: unknown[] = [];
  const host = await render(() => (
    <CreateRecordForm
      label="Create"
      fields={[{ name: "title", label: "Title", input: "text", required: true }]}
      run={async (value) => {
        calls.push(value);
      }}
    />
  ));
  const input = host.querySelector<HTMLInputElement>("input")!;
  await type(input, "Ready");
  host
    .querySelector("form")!
    .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  input.value = "";
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  await settle();
  expect(calls).toEqual([]);
  await click(button("Create"));
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Required: Title");
});

test.each(["create", "edit"] as const)(
  "%s preserves selected empty enum values and relationship IDs",
  async (mode) => {
    const calls: unknown[] = [];
    const host = await render(() => (
      <CreateRecordForm
        label={mode === "edit" ? "Edit" : "Create"}
        fields={[
          { name: "status", label: "Status", input: "enum", required: true, options: ["", "open"] },
          {
            name: "ownerId",
            label: "Owner",
            input: "relationship",
            required: true,
            loadOptions: async () => [
              { value: "", label: "Empty owner" },
              { value: "row_1", label: "Ada" },
            ],
          },
        ]}
        loadInitialValues={
          mode === "edit" ? async () => ({ status: "open", ownerId: "row_1" }) : undefined
        }
        run={async (value) => {
          calls.push(value);
        }}
      />
    ));
    if (mode === "edit") await click(button("Edit"));
    const form = () =>
      mode === "edit" ? document.querySelector<HTMLElement>('[role="dialog"]') : host;
    await waitUntil(() => !!form()?.querySelector('button[aria-label="Owner"]'));
    for (const choice of [
      { label: "Status", text: "" },
      { label: "Owner", text: "Empty owner" },
    ]) {
      const trigger = form()!.querySelector<HTMLElement>(`button[aria-label="${choice.label}"]`)!;
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await settle();
      await waitUntil(() =>
        [...document.querySelectorAll('[role="option"]')].some(
          (option) => option.textContent?.trim() === choice.text,
        ),
      );
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.textContent?.trim() === choice.text,
      )!;
      await click(option);
    }
    await click(button(mode === "edit" ? "Save" : "Create"));
    await waitUntil(() => calls.length === 1);
    expect(calls).toEqual([{ status: "", ownerId: "" }]);
  },
);

test.each(["create", "edit"] as const)(
  "%s shows one picker per relationship field, each over its own options; an optional one may stay empty",
  async (mode) => {
    const calls: unknown[] = [];
    const loads: string[] = [];
    const host = await render(() => (
      <CreateRecordForm
        label={mode === "edit" ? "Edit" : "Create"}
        fields={[
          {
            name: "projectId",
            label: "Project",
            input: "relationship",
            required: true,
            loadOptions: async () => {
              loads.push("projectId");
              return [
                { value: "p1", label: "Alpha" },
                { value: "p2", label: "Beta" },
              ];
            },
          },
          {
            name: "ownerId",
            label: "Owner",
            input: "relationship",
            required: false,
            loadOptions: async () => {
              loads.push("ownerId");
              return [{ value: "u1", label: "Ada" }];
            },
          },
        ]}
        loadInitialValues={
          mode === "edit" ? async () => ({ projectId: "p1", ownerId: null }) : undefined
        }
        run={async (value) => {
          calls.push(value);
        }}
      />
    ));
    if (mode === "edit") await click(button("Edit"));
    const form = () =>
      mode === "edit" ? document.querySelector<HTMLElement>('[role="dialog"]') : host;
    const trigger = (label: string) =>
      form()?.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
    await waitUntil(() => !!trigger("Project") && !!trigger("Owner"));
    expect(loads.sort()).toEqual(["ownerId", "projectId"]);
    trigger("Project")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    await settle();
    await waitUntil(() =>
      [...document.querySelectorAll('[role="option"]')].some(
        (option) => option.textContent?.trim() === "Beta",
      ),
    );
    // The open list holds the project's options only.
    expect(
      [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent?.trim()),
    ).toEqual(["Alpha", "Beta"]);
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.textContent?.trim() === "Beta",
      )!,
    );
    await click(button(mode === "edit" ? "Save" : "Create"));
    await waitUntil(() => calls.length === 1);
    expect(calls).toEqual([
      mode === "edit" ? { projectId: "p2", ownerId: null } : { projectId: "p2" },
    ]);
  },
);

test.each(["create", "edit"] as const)(
  "%s renders the picker for its relationship field in place of the option select, and submits the id it picks",
  async (mode) => {
    const calls: unknown[] = [];
    const host = await render(() => (
      <CreateRecordForm
        label={mode === "edit" ? "Edit" : "Create"}
        fields={[
          {
            name: "projectId",
            label: "Project",
            input: "relationship",
            required: true,
            loadOptions: async () => [
              { value: "p1", label: "Alpha" },
              { value: "p2", label: "Beta" },
            ],
          },
          {
            name: "ownerId",
            label: "Owner",
            input: "relationship",
            required: false,
            loadOptions: async () => [{ value: "u1", label: "Ada" }],
          },
        ]}
        pickerField="projectId"
        picker={(props) => {
          const [options, setOptions] = createSignal<readonly { value: string; label: string }[]>(
            [],
          );
          void props.loadOptions().then(setOptions);
          return (
            <div
              data-picker={props.label}
              data-required={String(props.required)}
              data-value={props.value ?? ""}
            >
              {options().map((option) => (
                <button type="button" onClick={() => props.onChange(option.value)}>
                  {option.label}
                </button>
              ))}
            </div>
          );
        }}
        loadInitialValues={
          mode === "edit" ? async () => ({ projectId: "p1", ownerId: null }) : undefined
        }
        run={async (value) => {
          calls.push(value);
        }}
      />
    ));
    if (mode === "edit") await click(button("Edit"));
    const form = () =>
      mode === "edit" ? document.querySelector<HTMLElement>('[role="dialog"]') : host;
    const picker = () => form()?.querySelector<HTMLElement>('[data-picker="Project"]');
    await waitUntil(
      () => !!picker() && !!button("Beta") && !!form()!.querySelector('button[aria-label="Owner"]'),
    );
    // The picked field has no default select; the other relationship keeps it.
    expect(form()!.querySelector('button[aria-label="Project"]')).toBeNull();
    expect(picker()!.dataset.required).toBe("true");
    expect(picker()!.dataset.value).toBe(mode === "edit" ? "p1" : "");
    await click(button("Beta"));
    expect(picker()!.dataset.value).toBe("p2");
    await click(button(mode === "edit" ? "Save" : "Create"));
    await waitUntil(() => calls.length === 1);
    expect(calls).toEqual([
      mode === "edit" ? { projectId: "p2", ownerId: null } : { projectId: "p2" },
    ]);
  },
);
