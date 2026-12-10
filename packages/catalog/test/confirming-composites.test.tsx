// @vitest-environment jsdom
/**
 * The confirming composites: an action runs only after the person confirms
 * host-generated text, exactly once per confirmation, and a failure is shown without `onDone`.
 * Record create and edit forms (CreateRecordForm) submit without a confirmation step.
 */
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { actionDepth } from "solid-js/internal";
import {
  configureServerFunctionsClient,
  createServerReference,
  SINGLE_FLIGHT_HEADER,
  subscribeFlightData,
} from "@solidjs/web/server-functions/client";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import {
  ActionButton,
  ActionMenu,
  ChoiceAction,
  ConfirmedAction,
  CreateRecordForm,
} from "../src/solid/index";
import type { CreateRecordField } from "../src/solid/composite/create-record-form";
import { CreateLinkedRecordAction } from "../src/templates/create-linked";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

// CreateLinkedRecordAction, a library template: `hole` stands in for the fill, and `karst/db`'s
// create for the server, reached as an exported app reaches it, through a server reference.
const linked = vi.hoisted(() => ({
  holes: {} as Record<string, unknown>,
  create: undefined as ((input: unknown) => Promise<unknown>) | undefined,
  findById: (async () => null) as (input: unknown) => Promise<unknown>,
}));
vi.mock("karst/templates", () => ({
  hole: (name: string) => linked.holes[name],
  instanceKey: () => "CreateLinked i:0;",
  optionalMember: (enabled: boolean | undefined, value: unknown) => (enabled ? value : undefined),
}));
vi.mock("karst/db", () => ({
  create: (input: unknown) => linked.create!(input),
  find: async () => [],
  findById: (input: unknown) => linked.findById(input),
  update: async () => undefined,
  relationshipOptions: async () => [],
}));
vi.mock("karst/auth", () => ({ asSystem: (run: () => unknown) => run() }));
const nameField = { name: "name", label: "Name", input: "text", required: true } as const;

const CALENDAR_DAY =
  '[role="dialog"] [role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month])';
/** The Due date field's hidden form input, holding the ISO day. */
const DUE_VALUE = `input[name='["due"]']`;

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;

beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const m = mount(fn);
  mounted.push(m);
  flush();
  await tick();
  return m.host;
}

async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}

function buttons(text: string): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent?.trim() === text,
  );
}

function button(text: string): HTMLButtonElement {
  const found = buttons(text);
  expect(found, `button ${text}`).toHaveLength(1);
  return found[0]!;
}

/** The open dialog's confirm button, which repeats the action's label. */
function confirmButton(): HTMLButtonElement {
  const dialog = document.body.querySelector('[role="alertdialog"]');
  expect(dialog, "an open dialog").not.toBeNull();
  return [...dialog!.querySelectorAll<HTMLButtonElement>("button")].at(-1)!;
}

async function click(element: HTMLElement): Promise<void> {
  element.click();
  await settle();
}

const dialog = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('[role="alertdialog"]');

async function openDialog(trigger: string): Promise<HTMLElement> {
  await click(button(trigger));
  await waitUntil(() => dialog() !== null);
  return dialog()!;
}

async function dialogClosed(): Promise<void> {
  await waitUntil(() => dialog() === null);
}

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
} {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("ConfirmedAction", () => {
  test("shows the host text verbatim and Cancel makes no call", async () => {
    const calls: string[] = [];
    const markup = 'Delete 1 project <b data-probe="markup">now</b>';
    await render(() => (
      <ConfirmedAction
        label="Delete"
        variant="destructive"
        confirmation={markup}
        run={async () => {
          calls.push("run");
        }}
        onDone={() => calls.push("done")}
      />
    ));
    const open = await openDialog("Delete");
    expect(open.textContent).toContain(markup);
    expect(document.body.querySelector('[data-probe="markup"]')).toBeNull();
    await click(button("Cancel"));
    await dialogClosed();
    expect(calls).toEqual([]);
  });

  test("the confirm button, named by the label, calls run once, closes, then calls onDone", async () => {
    const calls: string[] = [];
    await render(() => (
      <ConfirmedAction
        label="Archive"
        confirmation="Set status to archived on 1 project"
        run={async () => {
          calls.push(actionDepth > 0 ? "run in action" : "run");
        }}
        onDone={() => calls.push("done")}
      />
    ));
    const open = await openDialog("Archive");
    expect(open.textContent).toContain("Set status to archived on 1 project");
    expect(confirmButton().textContent?.trim()).toBe("Archive");
    await click(confirmButton());
    await dialogClosed();
    expect(calls).toEqual(["run in action", "done"]);
  });

  test.each([
    { variant: "default", initialFocus: undefined, focused: "Remove" },
    { variant: "destructive", initialFocus: undefined, focused: "Remove" },
    { variant: "destructive", initialFocus: "cancel", focused: "Cancel" },
  ] as const)(
    "a $variant confirmation with initialFocus $initialFocus opens with focus on $focused",
    async ({ variant, initialFocus, focused }) => {
      await render(() => (
        <ConfirmedAction
          label="Remove"
          variant={variant}
          {...(initialFocus === undefined ? {} : { initialFocus })}
          confirmation="Remove 1 project"
          run={async () => {}}
        />
      ));
      const open = await openDialog("Remove");
      const target = [...open.querySelectorAll("button")].find(
        (candidate) => candidate.textContent?.trim() === focused,
      );
      await waitUntil(() => document.activeElement === target);
      expect(document.activeElement).toBe(target);
    },
  );

  test("a pending call shows the confirm button loading and ignores repeated confirms", async () => {
    const gate = deferred();
    let runs = 0;
    let done = 0;
    await render(() => (
      <ConfirmedAction
        label="Delete"
        confirmation="Delete 1 project"
        run={() => {
          runs += 1;
          return gate.promise;
        }}
        onDone={() => {
          done += 1;
        }}
      />
    ));
    await openDialog("Delete");
    const confirm = confirmButton();
    confirm.click();
    confirm.click();
    await settle();
    confirm.click();
    await settle();
    expect(runs).toBe(1);
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect(dialog()).not.toBeNull();
    gate.resolve();
    await dialogClosed();
    expect(runs).toBe(1);
    expect(done).toBe(1);
  });

  test("an auth-off assignment refusal stays in the dialog and does not call onDone", async () => {
    let runs = 0;
    let done = 0;
    await render(() => (
      <ConfirmedAction
        label="Assign to me"
        confirmation="Assign this record to you"
        run={async () => {
          runs += 1;
          throw Object.assign(
            new Error(
              "KST_NO_SIGNED_IN_USER: No signed-in user to assign. Sign in, or turn on auth.enabled.",
            ),
            {
              code: "KST_NO_SIGNED_IN_USER",
              fault: "user",
              repair: { id: "enable-auth", params: { field: "assignee" } },
            },
          );
        }}
        onDone={() => {
          done += 1;
        }}
      />
    ));
    await openDialog("Assign to me");
    await click(confirmButton());
    await waitUntil(() => dialog()?.querySelector('[role="alert"]') != null);
    // The refusal reads as a plain sentence, without its code or the model's repair.
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("No one is signed in.");
    expect(confirmButton().disabled).toBe(false);
    expect(runs).toBe(1);
    expect(done).toBe(0);
  });

  test("confirm false runs once on a press with no dialog, loading while pending, then calls onDone", async () => {
    const gate = deferred();
    const calls: string[] = [];
    await render(() => (
      <ConfirmedAction
        label="Mark done"
        confirmation="Set status to done"
        confirm={false}
        run={() => {
          calls.push(actionDepth > 0 ? "run in action" : "run");
          return gate.promise;
        }}
        onDone={() => calls.push("done")}
      />
    ));
    const press = button("Mark done");
    press.click();
    press.click();
    await settle();
    expect(dialog()).toBeNull();
    expect(press.getAttribute("aria-busy")).toBe("true");
    gate.resolve();
    await waitUntil(() => calls.length === 2);
    expect(calls).toEqual(["run in action", "done"]);
  });

  test("confirm false shows a failure under the button and does not call onDone", async () => {
    let done = 0;
    const host = await render(() => (
      <ConfirmedAction
        label="Mark done"
        confirmation="Set status to done"
        confirm={false}
        run={async () => {
          throw new Error("KST_EXAMPLE: refused");
        }}
        onDone={() => {
          done += 1;
        }}
      />
    ));
    await click(button("Mark done"));
    await waitUntil(() => host.querySelector('[role="alert"]') !== null);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("The action failed.");
    expect(dialog()).toBeNull();
    expect(done).toBe(0);
  });
});

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  // Browsers fire change in a later task; NumberField's change handler reads the committed input value.
  await settle();
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}

function labelled(host: HTMLElement, label: string): HTMLElement {
  const element = [...host.querySelectorAll<HTMLElement>("label, span, div")].find(
    (candidate) => candidate.textContent?.trim() === label && candidate.children.length === 0,
  );
  expect(element, `label ${label}`).toBeDefined();
  return element!;
}

function inputFor(host: HTMLElement, label: string): HTMLInputElement {
  const element = labelled(host, label);
  const id = element.getAttribute("for");
  const input = id === null ? null : document.getElementById(id);
  expect(input, `input for ${label}`).toBeInstanceOf(HTMLInputElement);
  return input as HTMLInputElement;
}

async function choose(trigger: HTMLElement, option: string): Promise<void> {
  trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  trigger.click();
  await settle();
  await waitUntil(() =>
    [...document.body.querySelectorAll('[role="option"]')].some(
      (element) => element.textContent?.trim() === option,
    ),
  );
  const target = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (element) => element.textContent?.trim() === option,
  )!;
  target.click();
  await settle();
  await waitUntil(() => trigger.textContent?.includes(option) === true);
}

function selectTrigger(host: HTMLElement, label: string): HTMLElement {
  const trigger = host.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
  expect(trigger, `select ${label}`).not.toBeNull();
  return trigger!;
}

describe("CreateRecordForm", () => {
  const owners = [
    { value: "user_1", label: "Ada" },
    { value: "user_2", label: "Grace" },
  ] as const;

  function projectFields(
    load: () => Promise<readonly { value: string; label: string }[]>,
  ): readonly CreateRecordField[] {
    return [
      { name: "title", label: "Title", input: "text", required: true },
      { name: "budget", label: "Budget", input: "number", required: false },
      { name: "public", label: "Public", input: "boolean", required: false },
      {
        name: "status",
        label: "Status",
        input: "enum",
        required: true,
        options: ["open", "closed"],
      },
      { name: "ownerId", label: "Owner", input: "relationship", required: true, loadOptions: load },
      { name: "due", label: "Due", input: "date", required: false },
      { name: "tags", label: "Tags", fixed: ["new"] },
      { name: "priority", label: "Priority", fixed: 2 },
    ];
  }

  test("renders the catalog input chosen for each field and no input for fixed fields", async () => {
    const host = await render(() => (
      <CreateRecordForm
        label="Create project"
        fields={projectFields(async () => owners)}
        run={async () => undefined}
      />
    ));
    await waitUntil(() => host.querySelector('button[aria-label="Owner"]') !== null);
    expect(inputFor(host, "Title").type).toBe("text");
    expect(inputFor(host, "Budget").getAttribute("inputmode")).not.toBeNull();
    expect(
      host.querySelector('input[type="checkbox"][role="switch"], input[role="switch"]'),
    ).not.toBeNull();
    expect(labelled(host, "Public")).toBeDefined();
    expect(selectTrigger(host, "Status")).toBeDefined();
    expect(selectTrigger(host, "Owner")).toBeDefined();
    expect(host.querySelector('[role="spinbutton"]')).not.toBeNull();
    expect(labelled(host, "Due")).toBeDefined();
    expect(host.textContent).not.toContain("Tags");
    expect(host.textContent).not.toContain("Priority");
  });

  test("shows a multiline text field as a text area and submits its text", async () => {
    const submitted: unknown[] = [];
    const host = await render(() => (
      <CreateRecordForm
        label="Create recipe"
        fields={[
          { name: "name", label: "Name", input: "text", required: true },
          { name: "instructions", label: "Instructions", input: "text", required: false },
        ]}
        multiline={["instructions"]}
        run={async (values) => {
          submitted.push(values);
        }}
      />
    ));
    expect(inputFor(host, "Name").type).toBe("text");
    const area = document.getElementById(labelled(host, "Instructions").getAttribute("for")!);
    expect(area).toBeInstanceOf(HTMLTextAreaElement);
    await typeInto(inputFor(host, "Name"), "Soup");
    (area as HTMLTextAreaElement).value = "Boil.\nServe.";
    area!.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    await click(button("Create recipe"));
    await waitUntil(() => submitted.length === 1);
    expect(submitted).toEqual([{ name: "Soup", instructions: "Boil.\nServe." }]);
  });

  // An exported app runs on stock Solid: its transport asks for flight data only for a call made
  // inside a core action, and Router (here a stand-in consumer) refreshes its queries from the
  // answer. A write outside one would leave the app's lists stale until the next poll.
  test("an exported app's create runs on stock Solid's transport as a single flight", async () => {
    const requests: Headers[] = [];
    configureServerFunctionsClient({
      fetch: async (_url, init) => {
        requests.push(new Headers(init?.headers));
        return new Response(JSON.stringify({ id: "recipe_1" }), {
          headers: { "content-type": "application/json", "x-server-function-format": "8" },
        });
      },
    });
    const consumer = vi.fn();
    const unsubscribe = subscribeFlightData(consumer);
    const createRecipe = createServerReference("recipes.create") as unknown as (
      values: unknown,
    ) => Promise<unknown>;
    try {
      const host = await render(() => (
        <CreateRecordForm
          label="Create recipe"
          fields={[{ name: "name", label: "Name", input: "text", required: true }]}
          run={(values) => createRecipe(values)}
        />
      ));
      await typeInto(inputFor(host, "Name"), "Soup");
      await click(button("Create recipe"));
      await waitUntil(() => consumer.mock.calls.length === 1);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.get(SINGLE_FLIGHT_HEADER)).toBe("true");
    } finally {
      unsubscribe();
      // The worker is shared with other files: put back the default transport fetch.
      configureServerFunctionsClient({ fetch: (url, init) => fetch(url, init) });
    }
  });

  // On a save-at-end export, CreateLinkedRecordAction's save that lost a race to an overlapping one
  // is refused KST_WRITE_TARGET_STALE and tried again; the retry, which saves the booking, must also
  // be a single flight, or the export's lists stay stale until the next poll (BACKLOG #6520).
  test("an exported app's retried create-linked booking is a single flight too", async () => {
    linked.holes = {
      collection: "classes",
      relatedCollection: "bookings",
      parentField: "class",
      rowId: "class_1",
      label: "Book",
      fields: [nameField],
    };
    const requests: Headers[] = [];
    configureServerFunctionsClient({
      fetch: async (_url, init) => {
        requests.push(new Headers(init?.headers));
        const refused = requests.length === 1;
        return new Response(
          JSON.stringify(refused ? { code: "KST_WRITE_TARGET_STALE" } : { id: "booking_1" }),
          {
            headers: {
              "content-type": "application/json",
              "x-server-function-format": "8",
              ...(refused ? { "x-server-function-error": "1" } : {}),
            },
          },
        );
      },
    });
    const consumer = vi.fn();
    const unsubscribe = subscribeFlightData(consumer);
    linked.create = createServerReference("bookings.create") as unknown as (
      input: unknown,
    ) => Promise<unknown>;
    try {
      const host = await render(() => <CreateLinkedRecordAction />);
      await click(button("Book"));
      await waitUntil(() => document.body.querySelector('[role="dialog"]') !== null);
      await typeInto(inputFor(document.body, "Name"), "Ada");
      await click(buttons("Book").at(-1)!);
      await waitUntil(() => document.body.querySelector('[role="dialog"]') === null);
      expect(requests.map((headers) => headers.get(SINGLE_FLIGHT_HEADER))).toEqual([
        "true",
        "true",
      ]);
      // The refused try's answer is a failure, which carries no flight data; the retry's does.
      expect(consumer).toHaveBeenCalledTimes(1);
      expect(host.textContent).not.toContain("KST_");
    } finally {
      unsubscribe();
      linked.create = undefined;
      configureServerFunctionsClient({ fetch: (url, init) => fetch(url, init) });
    }
  });

  test("create-linked tries a stale refusal 3 times, any other failure once, and a full row once; each keeps the dialog open with its message", async () => {
    linked.holes = {
      collection: "classes",
      relatedCollection: "bookings",
      parentField: "class",
      rowId: "class_1",
      label: "Book",
      fields: [nameField],
    };
    let refusal: unknown;
    const create = vi.fn(async () => {
      throw refusal;
    });
    linked.create = create;
    const alert = () => document.body.querySelector('[role="dialog"] [role="alert"]');
    /** Books once and answers the dialog's message once the book has settled. */
    const book = async (): Promise<string | null | undefined> => {
      await typeInto(inputFor(document.body, "Name"), "Ada");
      await click(buttons("Book").at(-1)!);
      await waitUntil(() => alert() !== null);
      return alert()!.textContent;
    };
    try {
      await render(() => <CreateLinkedRecordAction />);
      await click(button("Book"));
      await waitUntil(() => document.body.querySelector('[role="dialog"]') !== null);
      refusal = Object.assign(new Error("stale"), { code: "KST_WRITE_TARGET_STALE" });
      expect(await book()).toBe("This record was changed or deleted; reload and try again.");
      expect(create).toHaveBeenCalledTimes(3);
      create.mockClear();
      refusal = Object.assign(new Error("taken"), { code: "KST_UNIQUE_FIELD_CONFLICT" });
      expect(await book()).toBe("Another record already has this value.");
      expect(create).toHaveBeenCalledTimes(1);
      // With totalField, a row whose linked records reach its total: the save reads it once,
      // answers false and creates nothing, and the action does not try it again.
      create.mockClear();
      const read = vi.fn(async () => ({ capacity: 1, _rollups: { taken: 1 } }));
      linked.findById = read;
      linked.holes.totalField = "capacity";
      expect(await book()).toBe("It's full, so nothing was saved.");
      expect(read).toHaveBeenCalledTimes(1);
      expect(create).not.toHaveBeenCalled();
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    } finally {
      linked.create = undefined;
      linked.findById = async () => null;
    }
  });

  test("refuses to submit until required fields have values", async () => {
    let runs = 0;
    const host = await render(() => (
      <CreateRecordForm
        label="Create project"
        fields={projectFields(async () => owners)}
        run={async () => {
          runs += 1;
        }}
      />
    ));
    await waitUntil(() => host.querySelector('button[aria-label="Owner"]') !== null);
    await click(button("Create project"));
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("Required: Title, Status, Owner");
    expect(dialog()).toBeNull();
    expect(runs).toBe(0);
  });

  test("submits directly, without a confirmation, fixed values merged with the picked row id", async () => {
    const submitted: unknown[] = [];
    let done = 0;
    const host = await render(() => (
      <CreateRecordForm
        label="Create project"
        fields={projectFields(async () => owners)}
        run={async (values) => {
          submitted.push(values);
        }}
        onDone={() => {
          done += 1;
        }}
      />
    ));
    await waitUntil(() => host.querySelector('button[aria-label="Owner"]') !== null);
    await typeInto(inputFor(host, "Title"), "Launch");
    await choose(selectTrigger(host, "Status"), "open");
    await choose(selectTrigger(host, "Owner"), "Grace");
    await click(button("Create project"));
    await waitUntil(() => submitted.length === 1);
    expect(dialog()).toBeNull();
    expect(submitted).toEqual([
      {
        title: "Launch",
        public: false,
        status: "open",
        ownerId: "user_2",
        tags: ["new"],
        priority: 2,
      },
    ]);
    expect(done).toBe(1);
    await waitUntil(() => inputFor(host, "Title").value === "");
  });

  test("submits a picked date as a UTC day", async () => {
    const submitted: Array<Record<string, unknown>> = [];
    const host = await render(() => (
      <CreateRecordForm
        label="Create task"
        fields={[{ name: "due", label: "Due", input: "date", required: true }]}
        run={async (values) => {
          submitted.push(values);
        }}
      />
    ));
    await click(host.querySelector<HTMLElement>('button[aria-label="Open Due calendar"]')!);
    await waitUntil(() => document.querySelector(CALENDAR_DAY) !== null);
    const cell = document.querySelector<HTMLElement>(CALENDAR_DAY)!;
    const iso = cell.getAttribute("data-value")!;
    await click(cell);
    await click(button("Create task"));
    await waitUntil(() => submitted.length === 1);
    expect((submitted[0]!.due as Date).toISOString()).toBe(`${iso}T00:00:00.000Z`);
  });

  test("keeps a relationship field's label and select while loading, and retries a failed load", async () => {
    const gate = deferred();
    let loads = 0;
    const host = await render(() => (
      <CreateRecordForm
        label="Create project"
        fields={[
          {
            name: "ownerId",
            label: "Owner",
            input: "relationship",
            required: true,
            loadOptions: async () => {
              loads += 1;
              if (loads === 1) await gate.promise;
              return owners;
            },
          },
        ]}
        run={async () => undefined}
      />
    ));
    const select = (): HTMLElement | null =>
      [...host.querySelectorAll<HTMLElement>("button")].find((element) =>
        element.closest("[aria-busy], .grid")?.textContent?.includes("Owner"),
      ) ?? null;
    expect(host.textContent).toContain("Owner");
    // The disabled trigger itself reads Loading… beside a spinner.
    expect(select()?.textContent).toContain("Loading…");
    expect(select()?.querySelector("svg.animate-spin")).not.toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(select()?.hasAttribute("disabled") || select()?.hasAttribute("data-disabled")).toBe(
      true,
    );
    gate.reject(
      Object.assign(new Error("KST_SERVER_OPERATION_OUTCOME_UNKNOWN: no answer"), {
        code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      }),
    );
    await waitUntil(() => host.querySelector('[role="alert"]') !== null);
    // The label and the disabled select stay; ErrorState under them, with no code text.
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      "Something went wrong.Could not reach the server.Try again",
    );
    expect(select()?.textContent).toContain("Unavailable");
    expect(host.textContent).not.toContain("KST_");
    await click(button("Try again"));
    await waitUntil(() => host.querySelector('[role="alert"]') === null && loads === 2);
    await waitUntil(() => !host.textContent!.includes("Loading…"));
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  });

  test("a pending create shows submit loading; a failed one shows its message, keeps entered values and does not call onDone", async () => {
    let runs = 0;
    let done = 0;
    const gate = deferred();
    const host = await render(() => (
      <CreateRecordForm
        label="Create project"
        fields={[{ name: "title", label: "Title", input: "text", required: true }]}
        run={async () => {
          runs += 1;
          await gate.promise;
          throw new Error("duplicate title");
        }}
        onDone={() => {
          done += 1;
        }}
      />
    ));
    await typeInto(inputFor(host, "Title"), "Launch");
    const submit = button("Create project");
    submit.click();
    submit.click();
    await settle();
    expect(submit.getAttribute("aria-busy")).toBe("true");
    gate.resolve();
    await waitUntil(() => host.querySelector('[role="alert"]') != null);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("duplicate title");
    expect(runs).toBe(1);
    expect(done).toBe(0);
    expect(submit.getAttribute("aria-busy")).toBeNull();
    expect(inputFor(host, "Title").value).toBe("Launch");
  });
});

describe("CreateRecordForm edit loading", () => {
  const fields: readonly CreateRecordField[] = [
    { name: "title", label: "Title", input: "text", required: true },
    { name: "budget", label: "Budget", input: "number", required: false },
    { name: "public", label: "Public", input: "boolean", required: false },
    { name: "status", label: "Status", input: "enum", required: true, options: ["open", "closed"] },
    { name: "due", label: "Due", input: "date", required: false },
  ];
  const editDialog = (): HTMLElement =>
    document.body.querySelector<HTMLElement>('[role="dialog"]')!;

  test("loads each open, displays defaults and preserves values until changed", async () => {
    const submitted: unknown[] = [];
    let loads = 0;
    const due = new Date("2026-10-04T15:30:00.000Z");
    const values = {
      title: "Launch",
      budget: 0,
      public: true,
      status: "closed",
      due,
      metadata: { keep: true },
    };
    await render(() => (
      <CreateRecordForm
        label="Edit"
        fields={fields}
        loadInitialValues={async () => {
          loads += 1;
          return values;
        }}
        run={async (value) => {
          submitted.push(value);
        }}
      />
    ));
    expect(loads).toBe(0);
    await click(button("Edit"));
    await waitUntil(() => editDialog()?.querySelector("input") != null);
    const open = editDialog();
    expect(inputFor(open, "Title").value).toBe("Launch");
    expect(inputFor(open, "Budget").value).toBe("0");
    expect(open.querySelector<HTMLInputElement>('[role="switch"]')?.checked).toBe(true);
    expect(selectTrigger(open, "Status").textContent).toContain("closed");
    expect(open.querySelector<HTMLInputElement>(DUE_VALUE)?.value).not.toBe("");
    await typeInto(inputFor(open, "Title"), "Updated");
    await typeInto(inputFor(open, "Budget"), "");
    await click(button("Save"));
    await waitUntil(() => document.body.querySelector('[role="dialog"]') === null);
    expect(dialog()).toBeNull();
    expect(loads).toBe(1);
    expect(submitted).toEqual([
      { title: "Updated", budget: null, public: true, status: "closed", due },
    ]);
    await click(button("Edit"));
    await waitUntil(() => editDialog()?.querySelector("input") != null);
    expect(inputFor(editDialog(), "Title").value).toBe("Launch");
    expect(loads).toBe(2);
  });

  test("blocks saving while loading and after failure, then retries on reopen", async () => {
    const gate = deferred();
    let loads = 0;
    let runs = 0;
    await render(() => (
      <CreateRecordForm
        label="Edit"
        fields={[{ name: "title", label: "Title", input: "text", required: true }]}
        loadInitialValues={async () => {
          loads += 1;
          if (loads === 1) {
            await gate.promise;
            throw new Error("record unavailable");
          }
          return { title: "Current" };
        }}
        run={async () => {
          runs += 1;
        }}
      />
    ));
    await click(button("Edit"));
    expect(editDialog().textContent).toContain("Loading record...");
    // Each field loads as a skeleton label over a skeleton control.
    expect(editDialog().querySelectorAll('[role="status"] [data-animate]')).toHaveLength(2);
    expect(button("Save").disabled).toBe(true);
    expect(editDialog().querySelector("input")).toBeNull();
    gate.resolve();
    await waitUntil(() => editDialog()?.querySelector('[role="alert"]') != null);
    expect(editDialog().textContent).toContain("record unavailable");
    expect(button("Save").disabled).toBe(true);
    expect(runs).toBe(0);
    await click(button("Close"));
    await waitUntil(() => document.body.querySelector('[role="dialog"]') === null);
    await click(button("Edit"));
    await waitUntil(() => editDialog()?.querySelector("input") != null);
    expect(inputFor(editDialog(), "Title").value).toBe("Current");
    expect(loads).toBe(2);
    // The buttons are the dialog's footer: Cancel at the start closes it, Save at the end.
    const footer = button("Save").closest("form > div:last-child")!;
    expect([...footer.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Cancel",
      "Save",
    ]);
    await click(button("Cancel"));
    await waitUntil(() => document.body.querySelector('[role="dialog"]') === null);
    expect(runs).toBe(0);
  });

  test("an untouched nullable boolean remains null", async () => {
    const submitted: unknown[] = [];
    await render(() => (
      <CreateRecordForm
        label="Edit"
        fields={[{ name: "public", label: "Public", input: "boolean", required: false }]}
        loadInitialValues={async () => ({ public: null })}
        run={async (values) => {
          submitted.push(values);
        }}
      />
    ));
    await click(button("Edit"));
    await waitUntil(() => editDialog()?.querySelector("input") != null);
    await click(button("Save"));
    await waitUntil(() => submitted.length === 1);
    expect(submitted).toEqual([{ public: null }]);
  });
});

describe("CreateRecordForm edit relationship", () => {
  const projects = [
    { value: "p1", label: "Alpha" },
    { value: "p2", label: "Beta" },
  ] as const;
  const editDialog = (): HTMLElement =>
    document.body.querySelector<HTMLElement>('[role="dialog"]')!;

  async function open(projectId: string | null, required = false): Promise<unknown[]> {
    const submitted: unknown[] = [];
    await render(() => (
      <CreateRecordForm
        label="Edit"
        fields={[
          { name: "label", label: "Label", input: "text", required: true },
          {
            name: "projectId",
            label: "Project",
            input: "relationship",
            required,
            loadOptions: async () => projects,
          },
        ]}
        loadInitialValues={async () => ({ label: "Ship", projectId })}
        run={async (values) => {
          submitted.push(values);
        }}
      />
    ));
    await click(button("Edit"));
    await waitUntil(() => editDialog()?.querySelector('button[aria-label="Project"]') != null);
    await settle();
    return submitted;
  }

  async function save(submitted: unknown[]): Promise<void> {
    await click(button("Save"));
    await waitUntil(() => submitted.length === 1);
    await waitUntil(() => document.body.querySelector('[role="dialog"]') === null);
  }

  test("selects the record's current target and saves it", async () => {
    const submitted = await open("p1");
    expect(selectTrigger(editDialog(), "Project").textContent).toContain("Alpha");
    await save(submitted);
    expect(submitted).toEqual([{ label: "Ship", projectId: "p1" }]);
  });

  test("picking another target moves the record", async () => {
    const submitted = await open("p1", true);
    await choose(selectTrigger(editDialog(), "Project"), "Beta");
    await save(submitted);
    expect(submitted).toEqual([{ label: "Ship", projectId: "p2" }]);
  });

  test("deselecting an optional relationship submits null", async () => {
    const submitted = await open("p1");
    const trigger = selectTrigger(editDialog(), "Project");
    trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    trigger.click();
    await settle();
    await waitUntil(() =>
      [...document.body.querySelectorAll('[role="option"]')].some(
        (element) => element.textContent?.trim() === "Alpha",
      ),
    );
    [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((element) => element.textContent?.trim() === "Alpha")!
      .click();
    await settle();
    await waitUntil(() => trigger.textContent?.includes("Alpha") === false);
    await save(submitted);
    expect(submitted).toEqual([{ label: "Ship", projectId: null }]);
  });

  test("a deselected required relationship is missing", async () => {
    await open(null, true);
    await click(button("Save"));
    expect(editDialog().querySelector('[role="alert"]')?.textContent).toBe("Required: Project");
    expect(dialog()).toBeNull();
  });

  test("a target that no longer exists keeps its id", async () => {
    const submitted = await open("gone");
    await save(submitted);
    expect(submitted).toEqual([{ label: "Ship", projectId: "gone" }]);
  });

  test("a loaded empty optional relationship saves null", async () => {
    const submitted = await open(null);
    await save(submitted);
    expect(submitted).toEqual([{ label: "Ship", projectId: null }]);
  });
});

describe("CreateRecordForm steps", () => {
  const fields: readonly CreateRecordField[] = [
    { name: "title", label: "Title", input: "text", required: true },
    { name: "status", label: "Status", input: "enum", required: true, options: ["open", "closed"] },
    { name: "public", label: "Public", input: "boolean", required: false },
    { name: "due", label: "Due", input: "date", required: false },
    { name: "budget", label: "Budget", input: "number", required: true },
    { name: "tags", label: "Tags", fixed: ["new"] },
  ];
  const steps = [
    { label: "Basics", fields: ["title", "status"] },
    { label: "Schedule", fields: ["public", "due"] },
    { label: "Money", fields: ["budget"] },
  ] as const;
  // The Steps item marked current, then the step's own heading.
  const heading = (host: ParentNode): string => {
    const items = [...host.querySelectorAll("ol > li")];
    const current = items.findIndex((item) => item.getAttribute("aria-current") === "step");
    return `Step ${current + 1} of ${items.length}: ${host.querySelector("h3")?.textContent?.trim()}`;
  };
  const switchInput = (host: ParentNode): HTMLInputElement =>
    host.querySelector<HTMLInputElement>('[role="switch"]')!;
  const dateInput = (host: ParentNode): HTMLInputElement =>
    host.querySelector<HTMLInputElement>(DUE_VALUE)!;
  // The date picker's month trigger is also titled "Next".
  const next = (): HTMLButtonElement =>
    buttons("Next").find((candidate) => candidate.type === "submit")!;

  async function pickDate(host: HTMLElement): Promise<string> {
    await click(host.querySelector<HTMLElement>('button[aria-label="Open Due calendar"]')!);
    await waitUntil(() => document.querySelector(CALENDAR_DAY) !== null);
    const cell = document.querySelector<HTMLElement>(CALENDAR_DAY)!;
    const iso = cell.getAttribute("data-value")!;
    await click(cell);
    return iso;
  }

  async function fillBasics(host: HTMLElement): Promise<void> {
    await typeInto(inputFor(host, "Title"), "Launch");
    await choose(selectTrigger(host, "Status"), "open");
  }

  async function renderSteps(
    run: (values: Readonly<Record<string, unknown>>) => Promise<unknown>,
  ): Promise<HTMLElement> {
    return render(() => (
      <CreateRecordForm label="Create project" fields={fields} steps={steps} run={run} />
    ));
  }

  test("renders only the current step and no Back or submit on step 1", async () => {
    const host = await renderSteps(async () => undefined);
    expect(heading(host)).toBe("Step 1 of 3: Basics");
    expect(inputFor(host, "Title").type).toBe("text");
    expect(selectTrigger(host, "Status")).toBeDefined();
    expect(host.querySelector('[role="switch"]')).toBeNull();
    expect(host.textContent).not.toContain("Due");
    expect(host.textContent).not.toContain("Budget");
    expect(buttons("Back")).toEqual([]);
    expect(buttons("Create project")).toEqual([]);
    expect(buttons("Next")).toEqual([next()]);
  });

  test("Next names missing required values of the current step only and stays", async () => {
    const host = await renderSteps(async () => undefined);
    await click(next());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Required: Title, Status");
    expect(heading(host)).toBe("Step 1 of 3: Basics");
    await typeInto(inputFor(host, "Title"), "Launch");
    await click(next());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Required: Status");
    expect(heading(host)).toBe("Step 1 of 3: Basics");
  });

  test("Enter advances, and Back keeps text, enum, boolean and date values", async () => {
    const host = await renderSteps(async () => undefined);
    await fillBasics(host);
    // Back is a plain button, so implicit submission (Enter) uses Next.
    host.querySelector("form")!.requestSubmit();
    await settle();
    expect(heading(host)).toBe("Step 2 of 3: Schedule");
    // The step enters forward, and its first field takes focus.
    expect(host.querySelector("h3")!.className).toContain("animate-step-heading-forward");
    expect(switchInput(host).closest(".animate-step-body-forward")).not.toBeNull();
    expect(document.activeElement).toBe(switchInput(host));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button("Back").type).toBe("button");
    switchInput(host).click();
    await settle();
    expect(switchInput(host).checked).toBe(true);
    await pickDate(host);
    const due = dateInput(host).value;
    expect(due).not.toBe("");
    await click(next());
    expect(heading(host)).toBe("Step 3 of 3: Money");
    await click(button("Back"));
    expect(heading(host)).toBe("Step 2 of 3: Schedule");
    expect(host.querySelector("h3")!.className).toContain("animate-step-heading-back");
    expect(switchInput(host).checked).toBe(true);
    expect(dateInput(host).value).toBe(due);
    await click(button("Back"));
    expect(heading(host)).toBe("Step 1 of 3: Basics");
    expect(inputFor(host, "Title").value).toBe("Launch");
    expect(selectTrigger(host, "Status").textContent).toContain("open");
    expect(buttons("Back")).toEqual([]);
  });

  test("submits every step's values on the last step and success resets", async () => {
    const submitted: Array<Readonly<Record<string, unknown>>> = [];
    const host = await renderSteps(async (values) => {
      submitted.push(values);
    });
    await fillBasics(host);
    await click(next());
    switchInput(host).click();
    await settle();
    const iso = await pickDate(host);
    await click(next());
    expect(buttons("Next")).toEqual([]);
    await click(button("Create project"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Required: Budget");
    expect(dialog()).toBeNull();
    await typeInto(inputFor(host, "Budget"), "5");
    await click(button("Back"));
    expect(switchInput(host).checked).toBe(true);
    await click(next());
    expect(inputFor(host, "Budget").value).toBe("5");
    expect(submitted).toEqual([]);

    await click(button("Create project"));
    await waitUntil(() => submitted.length === 1);
    expect(dialog()).toBeNull();
    expect(submitted[0]).toMatchObject({
      title: "Launch",
      status: "open",
      public: true,
      budget: 5,
      tags: ["new"],
    });
    expect((submitted[0]!.due as Date).toISOString()).toBe(`${iso}T00:00:00.000Z`);
    await waitUntil(() => heading(host) === "Step 1 of 3: Basics");
    expect(inputFor(host, "Title").value).toBe("");
    expect(selectTrigger(host, "Status").textContent).not.toContain("open");
  });

  test("the edit dialog loads values into every step and saves them", async () => {
    const submitted: unknown[] = [];
    const editDialog = (): HTMLElement =>
      document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const due = new Date("2026-10-04T00:00:00.000Z");
    await render(() => (
      <CreateRecordForm
        label="Edit"
        fields={fields}
        steps={steps}
        loadInitialValues={async () => ({
          title: "Launch",
          status: "closed",
          public: true,
          due,
          budget: 3,
        })}
        run={async (values) => {
          submitted.push(values);
        }}
      />
    ));
    await click(button("Edit"));
    await waitUntil(() => editDialog()?.querySelector("input") != null);
    expect(heading(editDialog())).toBe("Step 1 of 3: Basics");
    expect(inputFor(editDialog(), "Title").value).toBe("Launch");
    await typeInto(inputFor(editDialog(), "Title"), "Updated");
    await click(next());
    expect(switchInput(editDialog()).checked).toBe(true);
    await click(next());
    expect(inputFor(editDialog(), "Budget").value).toBe("3");
    await click(button("Save"));
    await waitUntil(() => submitted.length === 1);
    expect(submitted).toEqual([
      { title: "Updated", status: "closed", public: true, due, budget: 3, tags: ["new"] },
    ]);
    await waitUntil(() => document.body.querySelector('[role="dialog"]') === null);
    await click(button("Edit"));
    await waitUntil(() => editDialog()?.querySelector("input") != null);
    expect(heading(editDialog())).toBe("Step 1 of 3: Basics");
    expect(inputFor(editDialog(), "Title").value).toBe("Launch");
  });

  test.each([
    [
      "an unknown name",
      [
        ["title", "status", "owner"],
        ["public", "due", "budget"],
      ],
      "unknown owner",
    ],
    [
      "a duplicate name",
      [
        ["title", "status"],
        ["public", "due", "budget", "title"],
      ],
      "duplicate title",
    ],
    [
      "a fixed name",
      [
        ["title", "status", "tags"],
        ["public", "due", "budget"],
      ],
      "fixed tags",
    ],
    [
      "an uncovered input",
      [
        ["title", "status"],
        ["public", "due"],
      ],
      "in no step budget",
    ],
  ] as const)("%s renders an alert and no submit button", async (_case, groups, problem) => {
    const host = await render(() => (
      <CreateRecordForm
        label="Create project"
        fields={fields}
        steps={groups.map((names, index) => ({ label: `Step ${index}`, fields: names }))}
        run={async () => undefined}
      />
    ));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(`Invalid steps: ${problem}`);
    expect(host.querySelector("form")).toBeNull();
    expect(document.body.querySelectorAll('button[type="submit"]')).toHaveLength(0);
  });
});

describe("ActionMenu", () => {
  const items = (): string[] =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
      (item) => item.textContent?.trim() ?? "",
    );
  async function openMenu(host: HTMLElement): Promise<void> {
    const trigger = host.querySelector<HTMLElement>('[data-slot="action-menu"] button')!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitUntil(() => items().length > 0);
    await settle();
  }
  async function choose(text: string): Promise<void> {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent?.trim() === text,
    )!;
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
  }

  test("shows its actions as items, a destructive one last, and renders no buttons of theirs", async () => {
    const host = await render(() => (
      <ActionMenu>
        <ConfirmedAction
          label="Delete"
          variant="destructive"
          confirmation="Delete this record."
          run={async () => undefined}
        />
        <ActionButton onClick={() => undefined}>Open</ActionButton>
      </ActionMenu>
    ));
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.querySelector("button")!.getAttribute("aria-label")).toBe("Actions");
    await openMenu(host);
    expect(items()).toEqual(["Open", "Delete"]);
    const danger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].at(-1)!;
    expect(danger.dataset.variant).toBe("destructive");
    expect(document.querySelector('[role="menu"] hr')).not.toBeNull();
  });

  test("an item's confirm dialog outlives the menu and runs once", async () => {
    let runs = 0;
    const host = await render(() => (
      <ActionMenu>
        <ConfirmedAction
          label="Delete"
          variant="destructive"
          confirmation="Delete this record."
          run={async () => {
            runs += 1;
          }}
        />
      </ActionMenu>
    ));
    await openMenu(host);
    await choose("Delete");
    await waitUntil(() => dialog() !== null);
    await waitUntil(() => document.querySelector('[role="menu"]') === null);
    expect(dialog()!.textContent).toContain("Delete this record.");
    await click(confirmButton());
    await dialogClosed();
    expect(runs).toBe(1);
  });

  test("an item with confirm false runs once on select, with no dialog; its failure shows beside the trigger", async () => {
    let runs = 0;
    const host = await render(() => (
      <ActionMenu>
        <ConfirmedAction
          label="Mark done"
          confirmation="Set status to done"
          confirm={false}
          run={async () => {
            runs += 1;
            throw new Error("KST_EXAMPLE: refused");
          }}
        />
      </ActionMenu>
    ));
    expect(host.querySelectorAll("button")).toHaveLength(1);
    await openMenu(host);
    await choose("Mark done");
    await waitUntil(() => host.querySelector('[role="alert"]') !== null);
    expect(dialog()).toBeNull();
    expect(runs).toBe(1);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("The action failed.");
  });

  test("without actions it renders no trigger", async () => {
    const host = await render(() => <ActionMenu>{undefined}</ActionMenu>);
    expect(host.querySelector("button")).toBeNull();
  });

  const STATUSES = [
    { value: "todo", label: "To do" },
    { value: "doing", label: "Doing" },
    { value: "done", label: "Done" },
  ];
  const radios = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  ];
  async function openSubmenu(text: string): Promise<void> {
    const trigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent?.trim() === text,
    )!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("true");
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await waitUntil(() => radios().length > 0);
    await settle();
  }
  async function pick(text: string): Promise<void> {
    const item = radios().find((element) => element.textContent?.trim() === text)!;
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
  }

  test("a ChoiceAction is a submenu among the plain items: radio items with the current value checked; a pick of another runs once with it and closes the menu", async () => {
    const runs: string[] = [];
    const host = await render(() => (
      <ActionMenu>
        <ConfirmedAction
          label="Delete"
          variant="destructive"
          confirmation="Delete this record."
          run={async () => undefined}
        />
        <ChoiceAction
          label="Status"
          options={STATUSES}
          value="doing"
          run={async (value) => {
            runs.push(actionDepth > 0 ? value : `${value} outside an action`);
          }}
        />
        <ActionButton onClick={() => undefined}>Open</ActionButton>
      </ActionMenu>
    ));
    expect(host.querySelectorAll("button")).toHaveLength(1);
    await openMenu(host);
    expect(items()).toEqual(["Status", "Open", "Delete"]);
    await openSubmenu("Status");
    expect(radios().map((item) => [item.textContent?.trim(), item.ariaChecked])).toEqual([
      ["To do", "false"],
      ["Doing", "true"],
      ["Done", "false"],
    ]);
    // The current value is no change.
    await pick("Doing");
    expect(runs).toEqual([]);
    await openMenu(host);
    await openSubmenu("Status");
    await pick("Done");
    await waitUntil(() => document.querySelector('[role="menu"]') === null);
    expect(runs).toEqual(["done"]);
  });

  test("a ChoiceAction checks its pick from the pick until the value follows: before the row reloads, the old value is a change that runs again", async () => {
    const runs: string[] = [];
    const host = await render(() => (
      <ActionMenu>
        <ChoiceAction
          label="Status"
          options={STATUSES}
          value="doing"
          run={async (value) => {
            runs.push(value);
          }}
        />
      </ActionMenu>
    ));
    await openMenu(host);
    await openSubmenu("Status");
    await pick("Done");
    await waitUntil(() => document.querySelector('[role="menu"]') === null);
    // The run resolved and the value prop still says doing: the pick is the checked one.
    await openMenu(host);
    await openSubmenu("Status");
    expect(radios().map((item) => item.ariaChecked)).toEqual(["false", "false", "true"]);
    await pick("Doing");
    await waitUntil(() => runs.length === 2);
    expect(runs).toEqual(["done", "doing"]);
  });

  test("a change of a ChoiceAction's value ends the hold on its pick", async () => {
    const [value, setValue] = createSignal("doing");
    const host = await render(() => (
      <ActionMenu>
        <ChoiceAction label="Status" options={STATUSES} value={value()} run={async () => {}} />
      </ActionMenu>
    ));
    await openMenu(host);
    await openSubmenu("Status");
    await pick("Done");
    await waitUntil(() => document.querySelector('[role="menu"]') === null);
    // The row reloads with the pick, then another tab sets it to todo.
    setValue("done");
    await settle();
    setValue("todo");
    await settle();
    await openMenu(host);
    await openSubmenu("Status");
    expect(radios().map((item) => item.ariaChecked)).toEqual(["true", "false", "false"]);
  });

  test("a ChoiceAction's failure shows beside the menu's trigger", async () => {
    const host = await render(() => (
      <ActionMenu>
        <ChoiceAction
          label="Status"
          options={STATUSES}
          value={null}
          run={async () => {
            throw new Error("KST_EXAMPLE: refused");
          }}
        />
      </ActionMenu>
    ));
    await openMenu(host);
    await openSubmenu("Status");
    expect(radios().map((item) => item.ariaChecked)).toEqual(["false", "false", "false"]);
    await pick("To do");
    await waitUntil(() => host.querySelector('[role="alert"]') !== null);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("The action failed.");
    // A failed pick checks the row's value again.
    await openMenu(host);
    await openSubmenu("Status");
    expect(radios().map((item) => item.ariaChecked)).toEqual(["false", "false", "false"]);
  });

  test("outside an ActionMenu a ChoiceAction is a button opening the radio items", async () => {
    const runs: string[] = [];
    await render(() => (
      <ChoiceAction
        label="Status"
        options={STATUSES}
        value="todo"
        run={async (value) => {
          runs.push(value);
        }}
      />
    ));
    const trigger = button("Status");
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitUntil(() => radios().length > 0);
    await settle();
    expect(radios().map((item) => item.ariaChecked)).toEqual(["true", "false", "false"]);
    await pick("Doing");
    expect(runs).toEqual(["doing"]);
  });
});
