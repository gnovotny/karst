// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { createRoot, createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  CreateRecordForm,
  RecordForm,
  RecordFormActions,
  RecordFormBack,
  RecordFormBody,
  RecordFormButton,
  RecordFormDialog,
  RecordFormSubmit,
} from "../src/solid/composite/create-record-form";
import { ActionMenu } from "../src/solid/composite/action-menu";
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
  );
}
async function click(element: HTMLElement) {
  element.click();
  await settle();
}
async function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}

const TITLE = [{ name: "title", label: "Title", input: "text", required: true }] as const;

test("a composed create form renders its authored button row, submit text and variant, steps and submits", async () => {
  const calls: unknown[] = [];
  const host = await render(() => (
    <RecordForm
      fields={[...TITLE, { name: "done", label: "Done", input: "boolean", required: false }]}
      steps={[
        { label: "Name", fields: ["title"] },
        { label: "State", fields: ["done"] },
      ]}
      run={async (values) => {
        calls.push(values);
      }}
    >
      <RecordFormBody>
        <RecordFormActions align="end" class="pt-2">
          <RecordFormBack>Previous</RecordFormBack>
          <RecordFormSubmit variant="destructive">Add task</RecordFormSubmit>
        </RecordFormActions>
      </RecordFormBody>
    </RecordForm>
  ));
  expect(button("Previous")).toBeUndefined();
  expect(button("Next")!.parentElement!.className).toBe("flex gap-2 justify-end pt-2");
  expect(button("Next")!.className).toContain("bg-destructive");
  await type(host.querySelector<HTMLInputElement>("input")!, "Write");
  await click(button("Next")!);
  expect(button("Add task")!.type).toBe("submit");
  await click(button("Previous")!);
  expect(host.querySelector<HTMLInputElement>("input")!.value).toBe("Write");
  await click(button("Next")!);
  await click(button("Add task")!);
  await waitUntil(() => calls.length === 1);
  expect(calls).toEqual([{ title: "Write", done: false }]);
});

test("a composed edit form opens its dialog from the authored button and saves the loaded record", async () => {
  const calls: unknown[] = [];
  await render(() => (
    <RecordForm
      fields={TITLE}
      loadInitialValues={async () => ({ title: "Draft" })}
      run={async (values) => {
        calls.push(values);
      }}
    >
      <RecordFormButton variant="outline">Rename</RecordFormButton>
      <RecordFormDialog title="Rename task">
        <RecordFormBody>
          <RecordFormSubmit>Keep</RecordFormSubmit>
        </RecordFormBody>
      </RecordFormDialog>
    </RecordForm>
  ));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(button("Rename")!.className).toContain("border-border");
  await click(button("Rename")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Rename task");
  const input = dialog.querySelector<HTMLInputElement>("input")!;
  expect(input.value).toBe("Draft");
  await type(input, "Final");
  await click(button("Keep")!);
  await waitUntil(() => calls.length === 1);
  expect(calls).toEqual([{ title: "Final" }]);
  await waitUntil(() => document.querySelector('[role="dialog"]') === null);
});

test("a part outside RecordForm throws, naming the part", () => {
  expect(() => mount(() => <RecordFormSubmit>Add</RecordFormSubmit>)).toThrow(
    "RecordFormSubmit must be placed inside RecordForm",
  );
});

test("a create form in a dialog keeps its draft when cancelled and closes after a create", async () => {
  const calls: unknown[] = [];
  await render(() => (
    <RecordForm
      fields={TITLE}
      run={async (values) => {
        calls.push(values);
      }}
    >
      <RecordFormButton>New</RecordFormButton>
      <RecordFormDialog title="New task">
        <RecordFormBody>
          <RecordFormSubmit>Create</RecordFormSubmit>
        </RecordFormBody>
      </RecordFormDialog>
    </RecordForm>
  ));
  // Secondary and small by default.
  expect(button("New")!.className).toContain("h-8");
  await click(button("New")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain("Fill in the fields.");
  await type(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, "Draft");
  await click(button("Cancel")!);
  await waitUntil(() => document.querySelector('[role="dialog"]') === null);
  await click(button("New")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  expect(input.value).toBe("Draft");
  await click(button("Create")!);
  await waitUntil(() => calls.length === 1);
  expect(calls).toEqual([{ title: "Draft" }]);
  await waitUntil(() => document.querySelector('[role="dialog"]') === null);
});

// The class-booking trials of 2026-11-27: the row's Book opened a dialog whose submit read Create.
test("a dialog CreateRecordForm's submit reads submitLabel, such as Book, and Create without it", async () => {
  const calls: unknown[] = [];
  const submitOf = async (submitLabel: string | undefined) => {
    const view = mount(() => (
      <CreateRecordForm
        dialog
        label="Book"
        submitLabel={submitLabel}
        fields={TITLE}
        run={async (values) => {
          calls.push(values);
        }}
      />
    ));
    mounted.push(view);
    await settle();
    await click(button("Book")!);
    await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const texts = [...dialog.querySelectorAll("button")].map((entry) => entry.textContent?.trim());
    return { dialog, texts };
  };
  const booked = await submitOf("Book");
  expect(booked.dialog.querySelector("h2")?.textContent).toBe("Book");
  expect(booked.texts).toContain("Book");
  expect(booked.texts).not.toContain("Create");
  await type(booked.dialog.querySelector<HTMLInputElement>("input")!, "Ana");
  await click(
    [...booked.dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Book")!,
  );
  await waitUntil(() => calls.length === 1);
  expect(calls).toEqual([{ title: "Ana" }]);
  mounted.pop()!.dispose();
  await settle();
  expect((await submitOf(undefined)).texts).toContain("Create");
});

// The composite's dialog and edit forms render the markup of the parts composed as the
// CreateRecordAction and EditRecordAction templates composed them, closed and open; a relationship
// entry's own loader there and the form-level loader here give the same field.
const OPTIONS = [{ value: "p1", label: "Alpha" }] as const;
const FORM_FIELDS = [
  ...TITLE,
  { name: "status", label: "Status", input: "enum", required: true, options: ["open", "done"] },
  { name: "projectId", label: "Project", input: "relationship", required: false },
] as const;
const loadOptions = async () => OPTIONS;
const withLoaders = FORM_FIELDS.map((field) =>
  "input" in field && field.input === "relationship" ? { ...field, loadOptions } : field,
);
const loadRecord = async () => ({ id: "r1", _label: "Ship", title: "Ship", status: "open" });

/** The document's markup with generated ids replaced by ordinals. */
function markup(): string {
  const ids = new Map<string, number>();
  return document.body.innerHTML.replace(
    /(id|for|aria-labelledby|aria-describedby|aria-controls|aria-errormessage)="([^"]*)"/gu,
    (_match, name: string, value: string) => {
      if (!ids.has(value)) ids.set(value, ids.size);
      return `${name}="#${ids.get(value)}"`;
    },
  );
}

/** The markup closed, then open after a click on `opener`; the view is disposed after. */
async function snapshots(fn: () => JSX.Element, opener: string): Promise<[string, string]> {
  const view = mount(fn);
  await settle();
  const closed = markup();
  await click(button(opener)!);
  await waitUntil(
    () => !!document.querySelector('[role="dialog"] button[aria-label="Project"]:not([disabled])'),
  );
  await settle();
  const open = markup();
  view.dispose();
  return [closed, open];
}

test("a dialog CreateRecordForm renders the markup of CreateRecordAction's parts, closed and open", async () => {
  const run = async () => undefined;
  const parts = await snapshots(
    () => (
      <RecordForm fields={withLoaders} run={run}>
        <RecordFormButton variant="default">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12h14" />
            <path d="M12 5v14" />
          </svg>
          {"New"}
        </RecordFormButton>
        <RecordFormDialog title="New record">
          <RecordFormBody>
            <RecordFormActions>
              <RecordFormBack />
              <RecordFormSubmit>Create</RecordFormSubmit>
            </RecordFormActions>
          </RecordFormBody>
        </RecordFormDialog>
      </RecordForm>
    ),
    "New",
  );
  const composite = await snapshots(
    () => <CreateRecordForm dialog fields={FORM_FIELDS} loadOptions={loadOptions} run={run} />,
    "New",
  );
  expect(parts[1]).toContain("New record");
  expect(composite).toEqual(parts);
});

test("an edit CreateRecordForm renders the markup of EditRecordAction's parts, closed and open", async () => {
  const run = async () => undefined;
  const parts = await snapshots(
    () => (
      <RecordForm fields={withLoaders} loadInitialValues={loadRecord} run={run}>
        <RecordFormButton>{"Edit"}</RecordFormButton>
        <RecordFormDialog title="Edit">
          <RecordFormBody>
            <RecordFormSubmit>Save</RecordFormSubmit>
          </RecordFormBody>
        </RecordFormDialog>
      </RecordForm>
    ),
    "Edit",
  );
  const composite = await snapshots(
    () => (
      <CreateRecordForm
        fields={FORM_FIELDS}
        loadOptions={loadOptions}
        loadInitialValues={loadRecord}
        run={run}
      />
    ),
    "Edit",
  );
  expect(parts[1]).toContain("Edit Ship");
  expect(composite).toEqual(parts);
});

test("a dialog CreateRecordForm opens from a default New button, titled New record, and creates", async () => {
  const calls: unknown[] = [];
  await render(() => (
    <CreateRecordForm
      dialog
      fields={TITLE}
      run={async (values) => {
        calls.push(values);
      }}
    />
  ));
  expect(button("New")!.className).toContain("bg-primary");
  expect(button("New")!.querySelector("svg")).not.toBeNull();
  await click(button("New")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  expect(document.querySelector('[role="dialog"] h2')!.textContent).toBe("New record");
  await type(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, "Draft");
  await click(button("Create")!);
  await waitUntil(() => calls.length === 1);
  expect(calls).toEqual([{ title: "Draft" }]);
  await waitUntil(() => document.querySelector('[role="dialog"]') === null);
});

test("label is the dialog form's button text and dialog title", async () => {
  await render(() => (
    <CreateRecordForm dialog label="Add task" fields={TITLE} run={async () => undefined} />
  ));
  expect(button("New")).toBeUndefined();
  await click(button("Add task")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  expect(document.querySelector('[role="dialog"] h2')!.textContent).toBe("Add task");
});

test("unavailable disables the dialog form's button and shows its text in place of label", async () => {
  const [full, setFull] = createSignal(true);
  await render(() => (
    <CreateRecordForm
      dialog
      label="Book"
      unavailable={full() ? "Full" : undefined}
      fields={TITLE}
      run={async () => undefined}
    />
  ));
  expect(button("Book")).toBeUndefined();
  expect(button("Full")!.disabled).toBe(true);
  await click(button("Full")!);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  setFull(false);
  await settle();
  expect(button("Full")).toBeUndefined();
  await click(button("Book")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
});

test("confirmation shows in a dialog after a save, until Done; a failed save shows its message instead", async () => {
  let refuse = true;
  const calls: unknown[] = [];
  await render(() => (
    <CreateRecordForm
      dialog
      label="Book"
      confirmation="You're booked."
      fields={TITLE}
      run={async (values) => {
        if (refuse) throw new Error("It's full, so nothing was saved.");
        calls.push(values);
      }}
    />
  ));
  await click(button("Book")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  await type(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, "Ana");
  await click(button("Create")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] [role="alert"]'));
  expect(document.querySelector('[role="dialog"] [role="alert"]')!.textContent).toContain(
    "It's full",
  );
  expect(document.body.textContent).not.toContain("You're booked.");
  refuse = false;
  await click(button("Create")!);
  await waitUntil(() => calls.length === 1);
  await waitUntil(
    () => document.querySelector('[role="dialog"] h2')?.textContent === "You're booked.",
  );
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await click(button("Done")!);
  await waitUntil(() => document.querySelector('[role="dialog"]') === null);
});

// BUGS #6514: a write that got no answer, or never reached the server, reads as plain text; a server
// function's thrown answer reads as its message; no failure shows a diagnostic code.
test.each([
  [
    "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
    "server-operation transport failed with an unknown acceptance outcome",
    "The server did not answer. Check before trying again.",
  ],
  [
    "KST_SERVER_TRANSPORT_UNAVAILABLE",
    "server-operation transport unavailable",
    "Could not reach the server. Nothing was saved.",
  ],
  [
    "KST_UNCAUGHT_THROW",
    "Error: A due date is required for tasks.",
    "A due date is required for tasks.",
  ],
  ["KST_REQUIRED_FIELD_MISSING", "Task.title is required", "The action failed."],
])("a create whose run rejects with %s shows plain text", async (code, message, shown) => {
  await render(() => (
    <CreateRecordForm
      fields={TITLE}
      run={async () => {
        throw Object.assign(new Error(`${code}: ${message}`), { code, fault: "system" });
      }}
    />
  ));
  await type(document.querySelector<HTMLInputElement>("input")!, "Ana");
  await click(button("Create")!);
  await waitUntil(() => !!document.querySelector('[role="alert"]'));
  expect(document.querySelector('[role="alert"]')!.textContent).toBe(shown);
  expect(document.querySelector<HTMLInputElement>("input")!.value).toBe("Ana");
});

test("menuItem false keeps a dialog form's button a button inside an ActionMenu", async () => {
  await render(() => (
    <ActionMenu label="Actions for Sunrise Flow">
      <CreateRecordForm
        dialog
        menuItem={false}
        label="Book"
        fields={TITLE}
        run={async () => undefined}
      />
    </ActionMenu>
  ));
  expect(button("Book")).not.toBeUndefined();
  expect(document.querySelector('button[aria-label="Actions for Sunrise Flow"]')).toBeNull();
});

const PROJECT = { name: "projectId", label: "Project", input: "relationship", required: false };

/** The option labels the Project select offers once open. */
async function projectOptions(): Promise<string[]> {
  const trigger = document.querySelector<HTMLElement>('button[aria-label="Project"]')!;
  trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  trigger.click();
  await settle();
  await waitUntil(() => document.querySelectorAll('[role="option"]').length > 0);
  return [...document.querySelectorAll('[role="option"]')].map(
    (option) => option.textContent?.trim() ?? "",
  );
}

test("a relationship entry's own loader wins over the form's loadOptions", async () => {
  const asked: string[] = [];
  await render(() => (
    <CreateRecordForm
      fields={[{ ...PROJECT, input: "relationship", loadOptions: async () => OPTIONS }]}
      loadOptions={async (field) => {
        asked.push(field);
        return [{ value: "x", label: "Form" }];
      }}
      run={async () => undefined}
    />
  ));
  await waitUntil(() => !!document.querySelector('button[aria-label="Project"]:not([disabled])'));
  expect(await projectOptions()).toEqual(["Alpha"]);
  expect(asked).toEqual([]);
});

test("an entry without a loader loads through the form's loadOptions by its name", async () => {
  const asked: string[] = [];
  await render(() => (
    <CreateRecordForm
      fields={[{ ...PROJECT, input: "relationship" }]}
      loadOptions={async (field) => {
        asked.push(field);
        return OPTIONS;
      }}
      run={async () => undefined}
    />
  ));
  await waitUntil(() => !!document.querySelector('button[aria-label="Project"]:not([disabled])'));
  expect(await projectOptions()).toEqual(["Alpha"]);
  expect(asked).toEqual(["projectId"]);
});

test("an entry without a loader in a form without loadOptions shows a failed load", async () => {
  const host = await render(() => (
    <CreateRecordForm
      fields={[{ ...PROJECT, input: "relationship" }]}
      run={async () => undefined}
    />
  ));
  await waitUntil(() => host.querySelector('[role="alert"]') !== null);
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Something went wrong.Try again");
  expect(host.textContent).toContain("Project");
  expect(button("Try again")).toBeDefined();
});

// A page update hands the form new props: an equal fields list and new closures. The open dialog,
// its form, the focused input and its draft stay; the next submit runs the new run.
type Page = {
  readonly fields: readonly (typeof FORM_FIELDS)[number][];
  readonly run: (values: unknown) => Promise<void>;
  readonly loadOptions: () => Promise<typeof OPTIONS>;
  readonly loadInitialValues?: () => Promise<Readonly<Record<string, string>>>;
};
const page = (calls: string[], name: string, edit: boolean): Page => ({
  // Title and the optional Project: a create submits with the title alone.
  fields: structuredClone([...TITLE, FORM_FIELDS[2]]),
  run: async () => {
    calls.push(name);
  },
  loadOptions: async () => OPTIONS,
  ...(edit ? { loadInitialValues: async () => loadRecord() } : {}),
});

for (const [kind, opener, submit] of [
  ["dialog", "New", "Create"],
  ["edit", "Edit", "Save"],
] as const) {
  test(`the ${kind} form keeps its open dialog, focus and draft across equal props`, async () => {
    const calls: string[] = [];
    const [props, setProps] = createSignal(page(calls, "first", kind === "edit"));
    await render(() => (
      <CreateRecordForm
        dialog={kind === "dialog"}
        fields={props().fields}
        run={props().run}
        loadOptions={props().loadOptions}
        loadInitialValues={props().loadInitialValues}
      />
    ));
    await click(button(opener)!);
    await waitUntil(
      () =>
        !!document.querySelector('[role="dialog"] button[aria-label="Project"]:not([disabled])'),
    );
    const form = document.querySelector('[role="dialog"] form');
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    await type(input, "Draft");
    input.focus();

    setProps(page(calls, "second", kind === "edit"));
    await settle();
    expect(document.querySelector('[role="dialog"] form')).toBe(form);
    expect(document.querySelector('[role="dialog"] input')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Draft");

    await click(button(submit)!);
    await waitUntil(() => calls.length === 1);
    expect(calls).toEqual(["second"]);
  });
}

test("a field added to an open form keeps the values of the fields that stay", async () => {
  const [fields, setFields] = createSignal<readonly (typeof FORM_FIELDS)[number][]>(TITLE);
  await render(() => (
    <CreateRecordForm dialog fields={fields()} loadOptions={loadOptions} run={async () => {}} />
  ));
  await click(button("New")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  await type(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, "Draft");

  setFields([...TITLE, FORM_FIELDS[1]]);
  await settle();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')!.value).toBe("Draft");
  expect(document.querySelector('[role="dialog"] button[aria-label="Status"]')).not.toBeNull();
});

// An update re-runs the code that inserted a kept form: the form outlives that computation.
test("the open form outlives the computation that inserted it", async () => {
  let disposeForm!: () => void;
  const view = createRoot((dispose) => {
    disposeForm = dispose;
    return <CreateRecordForm dialog fields={TITLE} run={async () => {}} />;
  });
  mounted.push({ dispose: () => disposeForm() });
  const first = mount(() => view);
  await settle();
  await click(button("New")!);
  await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
  const form = document.querySelector('[role="dialog"] form');
  await type(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, "Draft");

  first.dispose();
  await settle();
  const second = mount(() => view);
  mounted.push(second);
  await settle();
  expect(document.querySelector('[role="dialog"] form')).toBe(form);
  expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')!.value).toBe("Draft");
});
