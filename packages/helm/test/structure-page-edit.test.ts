// @vitest-environment jsdom
// Edit on the page (`structure-page-edit.ts`): the request's hand-over to the Structure tab, when the
// text starts, what it saves through the inspector's content gesture, and the notices. The
// Structure selection is a stand-in; the inspector session is the real one over a fake channel.
import type { AuthoredSiteAddress } from "@karst/atlas";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";

import type {
  ApplicationElementFactsV1,
  ApplicationProjectionWriteOutcomeV1,
  ApplicationProjectionWriteRequestV1,
} from "../src/projection-protocol";
import { requestPageElementEdit, takePageElementEdit } from "../src/panel/helm-shell";
import type { ApplicationReply } from "../src/panel/application-channel";
import type { ProjectionChannel } from "../src/panel/projection-channel";
import type { ProjectionStructureSelectionStateV1 } from "../src/panel/projection-structure-selection";
import { createStructureInspectorSession } from "../src/panel/structure-inspector-session";
import { useStructurePageEdit } from "../src/panel/structure-page-edit";
import { basisOf } from "./projection-fixture";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  takePageElementEdit(document);
  document.body.replaceChildren();
});
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 4; turn += 1) {
    flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  flush();
};

const ADDRESS = {
  rosterId: `b3:${"1".repeat(32)}`,
  ref: {
    container: {
      kind: "declaration",
      declaration: { scope: "module", modulePath: "src/card.tsx", localName: "Card" },
    },
    siteId: "s1",
  },
} as AuthoredSiteAddress;
type State = ProjectionStructureSelectionStateV1<Node>;
const NONE = {
  selection: null,
  reveal: null,
  stopped: null,
  rebase: null,
  cleared: null,
  moved: null,
} as State;

/** A heading on the page and the Structure tab's edit over it. */
function setup(
  options: {
    facts?: Partial<ApplicationElementFactsV1>;
    html?: string;
    loaded?: boolean;
    stop?: boolean;
    /** The selected row rendered another element, of the same text. */
    other?: boolean;
  } = {},
) {
  const main = document.body.appendChild(document.createElement("main"));
  main.innerHTML = options.html ?? "<h1>Your recipes</h1><p>Other</p>";
  const element = main.firstElementChild as HTMLElement;
  const writes: ApplicationProjectionWriteRequestV1[] = [];
  const answers: ((reply: ApplicationReply<ApplicationProjectionWriteOutcomeV1>) => void)[] = [];
  const unavailable = async () => ({ kind: "unavailable" }) as const;
  const facts: ApplicationElementFactsV1 = {
    address: ADDRESS,
    tag: { kind: "intrinsic", tag: "h1" },
    spread: false,
    content: { kind: "text", text: "Your recipes" },
    holder: { kind: "other" },
    attributes: [],
    writable: true,
    executor: "esm",
    renderScope: { scope: "once" },
    slots: [],
    ...options.facts,
  } as ApplicationElementFactsV1;
  const channel: ProjectionChannel = {
    graph: unavailable,
    read: unavailable,
    element: async () => ({
      kind: "served",
      value: { revision: 1, outcome: "element", basis: basisOf(1), element: facts },
    }),
    catalog: unavailable,
    write: (request) => {
      writes.push(request);
      return new Promise((resolve) => answers.push(resolve));
    },
    rebase: unavailable,
    check: unavailable,
  };
  const inspector = createStructureInspectorSession({
    channel,
    refresh: () => undefined,
    graph: () => null,
    memory: { read: () => null, write: () => true },
  });
  const [view, setView] = createSignal<object | null>(options.loaded === false ? null : {});
  const [visible, setVisible] = createSignal(true);
  const [state, setState] = createSignal<State>(NONE);
  const [selecting, setSelecting] = createSignal(true);
  let serial = 0;
  const select = (): void => {
    serial += 1;
    setState({
      ...NONE,
      selection: {
        serial,
        rendered: [options.other === true ? element.cloneNode(true) : element],
      } as never,
    });
    inspector.setTarget({ serial, address: ADDRESS, graph: "g1" });
  };
  const reveal = vi.fn(() => {
    if (options.stop === true) setState({ ...NONE, stopped: { reason: "outside-tree" } });
    else select();
    return true;
  });
  const toggleSelect = vi.fn(() => setSelecting(false));
  const outline = vi.fn();
  let notice!: () => string | null;
  const mount = (): void => {
    createRoot((dispose) => {
      cleanup.push(dispose, () => inspector.dispose());
      ({ notice } = useStructurePageEdit({
        store: { view } as never,
        page: { document, visible, served: () => null, agentEditing: () => false },
        actions: { selection: state, selecting, toggleSelect, reveal } as never,
        inspector,
        outline,
      }));
    });
    flush();
  };
  const type = (text: string): void => {
    element.firstChild!.nodeValue = text;
    element.dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  const key = (name: string): void => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    );
  };
  const answer = async (
    reply: ApplicationReply<ApplicationProjectionWriteOutcomeV1>,
  ): Promise<void> => {
    answers.shift()!(reply);
    await settle();
  };
  return {
    facts,
    element,
    inspector,
    writes,
    answer,
    mount,
    notice: () => notice(),
    reveal,
    toggleSelect,
    outline,
    setView,
    setSelecting,
    setVisible,
    setState,
    select,
    type,
    key,
    editable: () => element.hasAttribute("contenteditable"),
  };
}
const saved = {
  kind: "served",
  value: {
    revision: 1,
    outcome: "saved",
    basis: basisOf(2),
    application: { entries: [] },
    diagnostics: [],
  },
} as ApplicationReply<ApplicationProjectionWriteOutcomeV1>;

test("a request made before the tab and its graph load waits, stops Pick and is selected once", async () => {
  const tab = setup({ loaded: false });
  requestPageElementEdit(tab.element);
  tab.mount();
  await settle();
  expect(tab.reveal).not.toHaveBeenCalled();
  expect(tab.notice()).toBeNull();
  expect(tab.toggleSelect).toHaveBeenCalledOnce();
  expect(tab.outline).toHaveBeenCalledOnce();
  tab.setView({});
  await settle();
  expect(tab.reveal).toHaveBeenCalledExactlyOnceWith(tab.element);
  expect(tab.editable()).toBe(true);
});

test("Enter sends one content write; the page keeps the text while it may save, and the saved text returns on a refusal", async () => {
  const tab = setup();
  tab.mount();
  const edit = async (): Promise<void> => {
    requestPageElementEdit(tab.element);
    await settle();
    expect(tab.editable()).toBe(true);
    tab.type("My recipes");
    tab.key("Enter");
    await settle();
  };
  await edit();
  expect(tab.writes).toHaveLength(1);
  expect(tab.writes[0]!.operations).toEqual([
    {
      kind: "jsx.content.set",
      target: expect.any(String),
      content: { kind: "text", text: "My recipes" },
    },
  ]);
  expect(tab.element.outerHTML).toBe("<h1>My recipes</h1>");
  await tab.answer({
    kind: "refused",
    diagnostics: [{ code: "KST_X", fault: "user", message: "no" }],
  } as never);
  expect(tab.element.textContent).toBe("Your recipes");
  expect(tab.inspector.gesture().phase).toBe("refused");
  await edit();
  await tab.answer(saved);
  expect(tab.element.textContent).toBe("My recipes");
});

test("a save whose selection the person left keeps the typed text; a refusal there restores", async () => {
  for (const [reply, text] of [
    [saved, "My recipes"],
    [
      { kind: "refused", diagnostics: [{ code: "KST_X", fault: "user", message: "no" }] },
      "Your recipes",
    ],
  ] as const) {
    const tab = setup();
    tab.mount();
    requestPageElementEdit(tab.element);
    await settle();
    tab.type("My recipes");
    tab.key("Enter");
    tab.select();
    await settle();
    await tab.answer(reply as never);
    expect(tab.inspector.gesture().phase).toBe("idle");
    expect(tab.element.textContent).toBe(text);
    for (const dispose of cleanup.splice(0).reverse()) dispose();
  }
});

test("an outcome no longer asked for keeps the typed text when the source has it", async () => {
  for (const [source, shown] of [
    ["My recipes", "My recipes"],
    ["Your recipes", "Your recipes"],
    // Not known: the page is left as it is.
    [null, "My recipes"],
  ] as const) {
    const tab = setup();
    tab.mount();
    requestPageElementEdit(tab.element);
    await settle();
    tab.type("My recipes");
    tab.key("Enter");
    await settle();
    await tab.answer({ kind: "unknown", message: "lost" } as never);
    expect(tab.inspector.gesture().phase).toBe("unknown");
    (tab.facts as { content: unknown }).content =
      source === null ? { kind: "other" } : { kind: "text", text: source };
    tab.inspector.discard();
    await settle();
    expect(tab.element.textContent).toBe(shown);
    for (const dispose of cleanup.splice(0).reverse()) dispose();
  }
});

test("Pick started while Edit definition is asked ends the asking", async () => {
  const tab = setup({ facts: { renderScope: { scope: "repeated" } as never } });
  tab.mount();
  requestPageElementEdit(tab.element);
  await settle();
  tab.setSelecting(true);
  await settle();
  tab.inspector.enterMode();
  await settle();
  expect(tab.editable()).toBe(false);
});

test("a release that interrupts the selecting, or drops the clicked rendering before the text starts, selects the element again", async () => {
  const interrupted = setup();
  interrupted.mount();
  interrupted.reveal.mockImplementationOnce(() => {
    interrupted.setState({ ...NONE, stopped: { reason: "basis-changed" } });
    return true;
  });
  requestPageElementEdit(interrupted.element);
  await settle();
  expect(interrupted.reveal).toHaveBeenCalledTimes(2);
  expect(interrupted.editable()).toBe(true);
  for (const dispose of cleanup.splice(0).reverse()) dispose();

  const dropped = setup({ facts: { renderScope: { scope: "repeated" } as never } });
  dropped.mount();
  requestPageElementEdit(dropped.element);
  await settle();
  dropped.setState((now) => ({
    ...now,
    selection: { ...now.selection!, rendered: null, bases: {} as never },
  }));
  await settle();
  expect(dropped.reveal).toHaveBeenCalledOnce();
  dropped.inspector.enterMode();
  await settle();
  expect(dropped.reveal).toHaveBeenCalledTimes(2);
});

test("unchanged, Esc and empty text send nothing; empty says so", async () => {
  const tab = setup();
  tab.mount();
  for (const [text, key, notice] of [
    ["Your recipes", "Enter", null],
    ["My recipes", "Escape", null],
    [" ", "Enter", "Text not saved: it can't be empty."],
  ] as const) {
    requestPageElementEdit(tab.element);
    await settle();
    tab.type(text);
    tab.key(key);
    await settle();
    expect(tab.notice()).toBe(notice);
    expect(tab.element.outerHTML).toBe("<h1>Your recipes</h1>");
  }
  expect(tab.writes).toEqual([]);
});

test("a repeated element waits for Edit definition, and its write takes every scope", async () => {
  const tab = setup({ facts: { renderScope: { scope: "repeated" } as never } });
  tab.mount();
  requestPageElementEdit(tab.element);
  await settle();
  expect(tab.editable()).toBe(false);
  expect(tab.notice()).toMatch(/take Edit definition first/u);
  tab.inspector.enterMode();
  await settle();
  expect(tab.notice()).toBeNull();
  expect(tab.editable()).toBe(true);
  tab.type("My recipes");
  tab.key("Enter");
  expect(tab.writes[0]!.operations[0]).toMatchObject({ scope: "all" });
});

test("text that cannot be typed over says why, and a stop leaves Structure's own reason", async () => {
  for (const [options, notice] of [
    [{ facts: { content: { kind: "other" } } as never }, /not one text/u],
    [{ facts: { writable: false } }, /may not write/u],
    [{ html: "<h1><b>Your recipes</b></h1>" }, /can't be typed over/u],
    [{ other: true }, /can't be typed over/u],
    [{ stop: true }, null],
  ] as const) {
    const tab = setup(options);
    tab.mount();
    requestPageElementEdit(tab.element);
    await settle();
    expect(tab.editable()).toBe(false);
    if (notice === null) expect(tab.notice()).toBeNull();
    else expect(tab.notice()).toMatch(notice);
    for (const dispose of cleanup.splice(0).reverse()) dispose();
  }
});

test("an agent's turn, the element leaving and another selection drop the text with a notice; a hidden tab saves it", async () => {
  const start = async (tab: ReturnType<typeof setup>): Promise<void> => {
    requestPageElementEdit(tab.element);
    await settle();
    tab.type("My recipes");
  };
  const tab = setup();
  tab.mount();
  // Nothing typed yet: no text is said to be lost.
  requestPageElementEdit(tab.element);
  await settle();
  tab.inspector.setLocked(true);
  await settle();
  expect(tab.notice()).toBe("Editing stopped: an agent started editing.");
  tab.inspector.setLocked(false);
  await start(tab);
  tab.inspector.setLocked(true);
  await settle();
  expect(tab.notice()).toBe("Text not saved: an agent started editing.");
  expect(tab.element.outerHTML).toBe("<h1>Your recipes</h1>");
  requestPageElementEdit(tab.element);
  await settle();
  expect(tab.editable()).toBe(false);
  expect(tab.notice()).toMatch(/An agent is editing/u);
  tab.inspector.setLocked(false);
  await start(tab);
  // Another element is selected without a press: its text is never written.
  tab.select();
  await settle();
  tab.key("Enter");
  await settle();
  expect(tab.notice()).toMatch(/^Text not saved/u);
  expect(tab.writes).toEqual([]);
  await start(tab);
  tab.setVisible(false);
  await settle();
  expect(tab.writes).toHaveLength(1);
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  const left = setup();
  left.mount();
  await start(left);
  left.element.remove();
  await settle();
  expect(left.notice()).toBe("Text not saved: the element left the page.");
});
