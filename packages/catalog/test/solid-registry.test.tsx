// @vitest-environment jsdom
/** Runtime behavior of converted components and their exact teaching examples. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { toaster } from "@kobalte/core/toast";

import {
  solidCatalogFamilyExamples,
  solidCatalogFamilyProbes,
} from "../src/solid-roster/guidance-examples";
import { solidCatalogGuidance } from "../src/solid-roster/guidance";
import { Button } from "../src/solid/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../src/solid/ui/command";
import { TextField, TextFieldInput } from "../src/solid/ui/text-field";
import {
  loadCatalogExamples,
  loadedCatalogExample,
  installCatalogDomShims,
  mount,
  tick,
  waitUntil,
  type CatalogExampleModule,
} from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];

afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

/** Mount, drain the reactive queue, and yield a macrotask — the pilot's settle shape. */
async function settled(fn: () => import("@solidjs/web").JSX.Element) {
  const m = mount(fn);
  mounted.push(m);
  flush();
  await tick();
  return m;
}

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(PACKAGE_ROOT, "src", "solid", "ui");
const BARREL = path.join(PACKAGE_ROOT, "src", "solid", "index.ts");

const FAMILY_INTERACTION_PROBES = Object.freeze([
  ["family/accordion", "Details", "click", "Additional information."],
  ["family/alert-dialog", "Read notice", "click", "Review this information before continuing."],
  ["family/collapsible", "Show details", "click", "Additional information."],
  ["family/context-menu", "Right-click here", "contextmenu", "Details"],
  ["family/dialog", "Open details", "click", "Additional information."],
  ["family/drawer", "Open details", "click", "Additional information."],
  ["family/dropdown-menu", "Options", "pointerdown", "Details"],
  ["family/hover-card", "More information", "pointerenter", "Additional information."],
  ["family/menubar", "File", "pointerdown", "Details"],
  ["family/navigation-menu", "Explore", "pointerenter", "Home"],
  ["family/popover", "Details", "click", "Additional information."],
  ["family/sheet", "Open details", "click", "Additional information."],
  ["family/tooltip", "Help", "pointerenter", "Additional information."],
] as const);

function exactTextElement(text: string): HTMLElement | undefined {
  return [...document.body.querySelectorAll<HTMLElement>("*")]
    .reverse()
    .find((element) => element.textContent?.trim() === text);
}

async function activateText(text: string, event: string): Promise<void> {
  const target = exactTextElement(text);
  expect(target, `${event} target ${text}`).toBeDefined();
  if (event === "click") target!.click();
  else
    target!.dispatchEvent(
      new MouseEvent(event, {
        bubbles: true,
        cancelable: true,
        button: event === "contextmenu" ? 2 : 0,
      }),
    );
  flush();
  await tick();
}

function replaceOnce(source: string, needle: string, replacement: string): string {
  const occurrences = source.split(needle).length - 1;
  if (occurrences !== 1) {
    throw new Error(`expected one source occurrence, found ${occurrences}: ${needle}`);
  }
  return source.replace(needle, replacement);
}

async function assertComboboxRuntime(
  renderExample: () => import("@solidjs/web").JSX.Element,
): Promise<void> {
  const mountedExample = await settled(renderExample);
  const control = mountedExample.host.querySelector<HTMLElement>('[aria-label="Fruit"]');
  const trigger =
    control?.matches("button") === true ? control : control?.querySelector<HTMLElement>("button");
  const input = control?.querySelector<HTMLInputElement>("input");
  expect(trigger, "family/combobox trigger").not.toBeNull();
  expect(input, "family/combobox input").not.toBeNull();
  trigger!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  trigger!.click();
  flush();
  await tick();
  await waitUntil(() => document.body.querySelector('[role="option"]') !== null);
  expect(
    [...document.body.querySelectorAll('[role="option"]')].map((option) =>
      option.textContent?.trim(),
    ),
    "combobox supplied item labels",
  ).toEqual(["Apple", "Banana"]);

  input!.value = "Ban";
  input!.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
  await tick();
  await waitUntil(() => {
    const options = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];
    return options.length === 1 && options[0]?.textContent?.trim() === "Banana";
  });
  exactTextElement("Banana")!.click();
  flush();
  await tick();
  await waitUntil(() => input!.value === "Banana");
  expect(input!.value).toBe("Banana");
}

async function assertPaginationRuntime(
  renderExample: () => import("@solidjs/web").JSX.Element,
): Promise<void> {
  const mountedExample = await settled(renderExample);
  const nav = mountedExample.host.querySelector<HTMLElement>("nav");
  expect(nav, "family/pagination nav").not.toBeNull();
  const current = () => nav!.querySelector<HTMLButtonElement>('button[aria-current="page"]');
  expect(current()?.textContent?.trim()).toBe("1");

  const pageThree = [...nav!.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "3",
  );
  expect(pageThree, "family/pagination page 3").toBeDefined();
  pageThree!.click();
  flush();
  await tick();
  await waitUntil(() => current()?.textContent?.trim() === "3");
  expect(current()?.textContent?.trim()).toBe("3");

  const next = [...nav!.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Next",
  );
  expect(next, "family/pagination next").toBeDefined();
  next!.click();
  flush();
  await tick();
  await waitUntil(() => current()?.textContent?.trim() === "4");
  expect(current()?.textContent?.trim()).toBe("4");
}

function converted(): string[] {
  return (
    readdirSync(UI_DIR)
      // A `-impl` module is the private implementation behind a lazy facade of the same family; a
      // `.stories` module is a Storybook story.
      .filter(
        (file) =>
          file.endsWith(".tsx") && !file.endsWith("-impl.tsx") && !file.endsWith(".stories.tsx"),
      )
      .map((file) => file.slice(0, -".tsx".length))
      .sort()
  );
}

describe("the exact catalog family examples", () => {
  let exampleModule: CatalogExampleModule;
  let disposeExampleModule: (() => void) | undefined;
  let disposeDomShims: (() => void) | undefined;

  beforeAll(async () => {
    disposeDomShims = installCatalogDomShims();
    const loaded = await loadCatalogExamples(solidCatalogFamilyExamples);
    exampleModule = loaded.module;
    disposeExampleModule = loaded.dispose;
    // Bundling every family example passed the package's 20 s hook budget in loaded full lanes.
  }, 60_000);

  afterAll(() => {
    disposeExampleModule?.();
    disposeDomShims?.();
  });

  test("correspond exactly to the selected family roster", () => {
    const familyIds = solidCatalogGuidance.entries
      .filter((entry) => entry.kind === "family")
      .map((entry) => entry.id)
      .sort();
    expect(Object.keys(solidCatalogFamilyExamples).sort()).toEqual(familyIds);
  });

  test.for(Object.entries(solidCatalogFamilyProbes))(
    "renders the exact %s teaching source",
    async ([familyId, probe]) => {
      const { host } = await settled(loadedCatalogExample(exampleModule, familyId));
      if ("text" in probe) {
        expect(host.textContent, familyId).toContain(probe.text);
      } else {
        expect(host.querySelector(probe.selector), familyId).not.toBeNull();
      }
    },
  );

  test.for(FAMILY_INTERACTION_PROBES)(
    "executes the substantial %s composition",
    async ([familyId, trigger, event, expected]) => {
      await settled(loadedCatalogExample(exampleModule, familyId));
      await activateText(trigger, event);
      await waitUntil(() => document.body.textContent?.includes(expected) === true);
    },
  );

  test("filters and selects combobox options", async () => {
    await assertComboboxRuntime(loadedCatalogExample(exampleModule, "family/combobox"));
  });

  test("selects Select options through the selectedOption child callback", async () => {
    const mountedExample = await settled(loadedCatalogExample(exampleModule, "family/select"));
    const control = mountedExample.host.querySelector<HTMLElement>('[aria-label="Fruit"]');
    const trigger =
      control?.matches("button") === true ? control : control?.querySelector<HTMLElement>("button");
    expect(trigger, "family/select trigger").not.toBeNull();
    trigger!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    trigger!.click();
    flush();
    await tick();
    await waitUntil(() => document.body.textContent?.includes("Banana") === true);
    exactTextElement("Banana")!.click();
    flush();
    await tick();
    await waitUntil(() => trigger!.textContent?.includes("Banana") === true);
    expect(trigger!.textContent).toContain("Banana");

    trigger!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    trigger!.click();
    flush();
    await tick();
    await waitUntil(() => document.body.textContent?.includes("Apple") === true);
    exactTextElement("Apple")!.click();
    flush();
    await tick();
    await waitUntil(() => trigger!.textContent?.includes("Apple") === true);
    expect(trigger!.textContent).toContain("Apple");
  });

  test("isolates Select owners and disposes only the selected owner", async () => {
    const Example = loadedCatalogExample(exampleModule, "family/select");
    const first = await settled(Example);
    const second = await settled(Example);
    const triggerFor = (host: HTMLElement): HTMLElement => {
      const control = host.querySelector<HTMLElement>('[aria-label="Fruit"]');
      const trigger =
        control?.matches("button") === true
          ? control
          : control?.querySelector<HTMLElement>("button");
      expect(trigger).not.toBeNull();
      return trigger!;
    };
    const firstTrigger = triggerFor(first.host);
    const secondTrigger = triggerFor(second.host);
    expect(firstTrigger.textContent).toContain("Choose a fruit");
    expect(secondTrigger.textContent).toContain("Choose a fruit");

    const openSelect = async (trigger: HTMLElement): Promise<string> => {
      trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
      trigger.click();
      flush();
      await tick();
      const popupId = trigger.getAttribute("aria-controls");
      expect(popupId).toBeTruthy();
      await waitUntil(() => document.getElementById(popupId!)?.isConnected === true);
      return popupId!;
    };
    const choose = async (popupId: string, value: string): Promise<void> => {
      const popup = document.getElementById(popupId);
      expect(popup).not.toBeNull();
      const option = [...popup!.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (candidate) => candidate.textContent?.trim() === value,
      );
      expect(option, `${value} option`).toBeDefined();
      option!.click();
      flush();
      await tick();
    };

    const firstPopupId = await openSelect(firstTrigger);
    await choose(firstPopupId, "Banana");
    await waitUntil(() => firstTrigger.textContent?.includes("Banana") === true);
    expect(firstTrigger.textContent).toContain("Banana");
    expect(secondTrigger.textContent).toContain("Choose a fruit");

    const secondPopupId = await openSelect(secondTrigger);
    await choose(secondPopupId, "Apple");
    await waitUntil(() => secondTrigger.textContent?.includes("Apple") === true);
    expect(secondTrigger.textContent).toContain("Apple");
    expect(firstTrigger.textContent).toContain("Banana");

    const reopenedFirstPopupId = await openSelect(firstTrigger);
    expect(reopenedFirstPopupId).toBe(firstPopupId);
    const firstIndex = mounted.indexOf(first);
    if (firstIndex < 0) throw new Error("first Select owner was not mounted");
    mounted.splice(firstIndex, 1);
    first.dispose();
    flush();
    await tick();
    await waitUntil(() => document.getElementById(reopenedFirstPopupId)?.isConnected !== true);
    expect(document.getElementById(reopenedFirstPopupId)).toBeNull();
    expect(secondTrigger.isConnected).toBe(true);
    expect(secondTrigger.textContent).toContain("Apple");

    const liveSecondPopupId = await openSelect(secondTrigger);
    expect(liveSecondPopupId).toBe(secondPopupId);
    await choose(liveSecondPopupId, "Banana");
    await waitUntil(() => secondTrigger.textContent?.includes("Banana") === true);
    expect(secondTrigger.textContent).toContain("Banana");
  });

  test("selects pagination pages and advances with Next", async () => {
    await assertPaginationRuntime(loadedCatalogExample(exampleModule, "family/pagination"));
  });

  test.each([
    [
      "family/combobox",
      "{props.item.rawValue}",
      '{"Wrong"}',
      assertComboboxRuntime,
      /combobox supplied item labels/u,
    ],
    [
      "family/pagination",
      "page={props.page}>{props.page}",
      "page={1}>{1}",
      assertPaginationRuntime,
      /family\/pagination page 3/u,
    ],
  ] as const)(
    "rejects wrong callback values in %s through the native oracle",
    async (family, before, after, oracle, failure) => {
      const source = replaceOnce(solidCatalogFamilyExamples[family]!, before, after);
      const loaded = await loadCatalogExamples({ [family]: source });
      try {
        await expect(oracle(loadedCatalogExample(loaded.module, family))).rejects.toThrow(failure);
      } finally {
        while (mounted.length > 0) mounted.pop()!.dispose();
        loaded.dispose();
      }
    },
  );

  test("executes the toast action", async () => {
    await settled(loadedCatalogExample(exampleModule, "family/toast"));
    try {
      await activateText("Show reminder", "click");
      await waitUntil(() => document.body.textContent?.includes("Review your draft.") === true);
    } finally {
      // Kobalte's toast store is module state: an open toast outlives its Toaster, and a later file
      // in this shared worker would mount it again.
      toaster.clear();
      flush();
    }
  });

  test.for([
    ["family/tabs", "Details", '[role="tabpanel"]', "Details content"],
    ["family/toggle-group", "Right", "button[data-pressed]", "Right"],
    ["family/switch", "Notifications", '[role="switch"][data-checked]', ""],
    ["family/radio-group", "Banana", 'input[value="banana"][data-checked]', ""],
  ] as const)("executes a %s state change", async ([familyId, trigger, selector, text]) => {
    await settled(loadedCatalogExample(exampleModule, familyId));
    await activateText(trigger, "click");
    await waitUntil(() => {
      const result = document.body.querySelector(selector);
      return result !== null && (text === "" || result.textContent?.includes(text) === true);
    });
  });

  test("executes a number-field value change", async () => {
    const number = await settled(loadedCatalogExample(exampleModule, "family/number-field"));
    const input = number.host.querySelector<HTMLInputElement>('[aria-label="Quantity"]');
    expect(input?.value).toBe("1");
    const increment = number.host.querySelector<HTMLElement>("button");
    expect(increment).not.toBeNull();
    increment!.click();
    flush();
    await tick();
    expect(input?.value).toBe("2");
  });

  // Terra bike-shop #22: Kobalte's value sync moved the caret with `setSelectionRange`, which a
  // number input refuses with an InvalidStateError, so the page's boundary caught it.
  test("a number TextField takes a changed value", async () => {
    const [quantity, setQuantity] = createSignal("1");
    const { host } = await settled(() => (
      <TextField>
        <TextFieldInput type="number" value={quantity()} />
      </TextField>
    ));
    const input = host.querySelector("input")!;
    setQuantity("3");
    flush();
    await tick();
    expect(input.value).toBe("3");
  });

  // Terra bike-shop: `<TextFieldInput value={quantity()}>` showed blank, since the root's value sync
  // wrote the root's empty value over it. A value on the Input wins; without one, the root's applies.
  test.for(["text", "number"] as const)(
    "a %s TextFieldInput shows its own value, at mount and after a change",
    async (type) => {
      const [own, setOwn] = createSignal("1");
      const [root, setRoot] = createSignal("7");
      const { host } = await settled(() => (
        <>
          <TextField>
            <TextFieldInput type={type} value={own()} />
          </TextField>
          <TextField value={root()}>
            <TextFieldInput type={type} />
          </TextField>
          <TextField value={root()}>
            <TextFieldInput type={type} value={own()} />
          </TextField>
        </>
      ));
      const [input, rooted, both] = [...host.querySelectorAll("input")];
      expect([input!.value, rooted!.value, both!.value]).toEqual(["1", "7", "1"]);
      setOwn("3");
      setRoot("8");
      flush();
      await tick();
      expect([input!.value, rooted!.value, both!.value]).toEqual(["3", "8", "3"]);
    },
  );

  /**
   * Types `text` one character at a time into each input, each step an input event with the text so
   * far, and returns each step's values. jsdom sanitizes a number input's partial text as a browser
   * does (`1.` reads as "").
   */
  async function typeInto(inputs: readonly HTMLInputElement[], text: string) {
    const steps: string[][] = [];
    for (const input of inputs) input.value = "";
    for (let end = 1; end <= text.length; end += 1) {
      for (const input of inputs) {
        input.value = text.slice(0, end);
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      }
      flush();
      await tick();
      steps.push(inputs.map((input) => input.value));
    }
    return steps;
  }

  // An Input with its own value types as a plain input does: the root does not write the app's
  // value back over the typed text ("0.0" stays "0.0" while the stored number is still 0).
  test.for(["1.0", "01", "0.05", "1.50"] as const)(
    "typing %s into a number TextFieldInput with its own value matches a plain input",
    async (text) => {
      const [field, setField] = createSignal(0);
      const [plain, setPlain] = createSignal(0);
      const { host } = await settled(() => (
        <>
          <TextField>
            <TextFieldInput
              type="number"
              value={field()}
              onInput={(event) => setField(Number(event.currentTarget.value))}
            />
          </TextField>
          <input
            type="number"
            value={plain()}
            onInput={(event) => setPlain(Number(event.currentTarget.value))}
          />
        </>
      ));
      const [kobalte, native] = [...host.querySelectorAll("input")];
      const steps = await typeInto([kobalte!, native!], text);
      expect(steps.map(([typed]) => typed)).toEqual(steps.map(([, plainText]) => plainText));
      expect(field()).toBe(plain());
    },
  );

  test("a text TextFieldInput whose value commits on blur keeps the typed text", async () => {
    const [saved, setSaved] = createSignal("");
    const { host } = await settled(() => (
      <TextField>
        <TextFieldInput value={saved()} onBlur={(event) => setSaved(event.currentTarget.value)} />
      </TextField>
    ));
    const input = host.querySelector("input")!;
    expect(await typeInto([input], "xy")).toEqual([["x"], ["xy"]]);
    input.dispatchEvent(new FocusEvent("blur"));
    flush();
    await tick();
    expect([input.value, saved()]).toEqual(["xy", "xy"]);
  });
});

describe("the converted solid registry", () => {
  test("the barrel re-exports every converted module", () => {
    const barrel = readFileSync(BARREL, "utf8");
    const missing = converted().filter((name) => !barrel.includes(`from "./ui/${name}"`));
    expect(missing).toEqual([]);
  });

  // Backlog #865. The worry: `omit(props, …)` + `{...rest}` might hand kobalte a SNAPSHOT, so a
  // signal-driven extra attribute would render once and then stop updating. It does not — a
  // `$PROXY` props object yields a lazy proxy, and the plain-object fallback copies property
  // DESCRIPTORS, so a getter is re-defined rather than evaluated. This holds that to the DOM, and
  // it is the property the whole 223-site splitProps -> omit rewrite depends on.
  test("omit's rest spread stays reactive on a converted component", async () => {
    const [probe, setProbe] = createSignal("one");
    const ButtonWithExtra = Button as unknown as (props: {
      readonly "data-probe"?: string;
      readonly children?: unknown;
    }) => import("@solidjs/web").JSX.Element;

    const { host } = await settled(() => (
      <ButtonWithExtra data-probe={probe()}>Go</ButtonWithExtra>
    ));
    expect(host.querySelector("button")!.getAttribute("data-probe")).toBe("one");

    setProbe("two");
    flush();
    await tick();
    expect(host.querySelector("button")!.getAttribute("data-probe")).toBe("two");
  });

  test("a converted component renders and merges an authored class over its own", async () => {
    const { host } = await settled(() => <Button class="px-8">Go</Button>);
    const el = host.querySelector("button")!;
    expect(el).not.toBeNull();
    // tailwind-merge keeps the component's own utilities and lets the authored px-8 win.
    expect(el.className).toContain("px-8");
    expect(el.className).not.toContain("px-4");
  });

  // cmdk-solid 2.0.0-rc.0 is a published dependency, not converted source: this runs it on the fork.
  test("Command filters its items from the input", async () => {
    const disposeDomShims = installCatalogDomShims();
    try {
      await assertCommandFilters();
    } finally {
      disposeDomShims();
    }
  });

  async function assertCommandFilters() {
    const { host } = await settled(() => (
      <Command>
        <CommandInput placeholder="Search" />
        <CommandList>
          <CommandEmpty>No results found.</CommandEmpty>
          <CommandGroup heading="Suggestions">
            <CommandItem>Calendar</CommandItem>
            <CommandItem>Launch</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    ));
    const items = () => [...host.querySelectorAll("[cmdk-item]")].map((item) => item.textContent);
    expect(items()).toEqual(["Calendar", "Launch"]);

    const input = host.querySelector<HTMLInputElement>("[cmdk-input]")!;
    input.value = "laun";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    await tick();
    await waitUntil(() => items().length === 1);
    expect(items()).toEqual(["Launch"]);

    input.value = "zzz";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    await tick();
    await waitUntil(() => host.textContent?.includes("No results found.") === true);
    expect(items()).toEqual([]);
  }
});
