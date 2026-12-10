// @vitest-environment jsdom
// The drag handle of the element chosen with Edit (`structure-page-handle.tsx`) over the real drag
// binding: when it shows and ends, and that a drop goes through the inspector's `dropMove`. The
// planner is the real one over a tree of `main` › `p` one, `p` two; jsdom has no layout, so boxes and
// hits are given.
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { indexProjectionGraph } from "../src/panel/projection-model";
import {
  buildProjectionStructureV1,
  type ProjectionStructureRowV1,
} from "../src/panel/projection-structure";
import { useStructureDrag } from "../src/panel/structure-drag-binding";
import {
  structureMoveDefinitionModeCoversV1,
  type StructureMoveDefinitionModeV1,
  enterStructureMoveDefinitionModeV1,
} from "../src/panel/structure-edit-plan";
import { planStructureMoveV1, type StructureMoveIntentV1 } from "../src/panel/structure-move-plan";
import {
  StructurePageHandle,
  structurePageHandlePlacesV1,
} from "../src/panel/structure-page-handle";
import { basisOf } from "./projection-fixture";
import { declaration, el, keyOf, tag } from "./projection-structure-fixture";

const PAGE_OBSERVATION = Symbol.for("karst.runtime-observation.page");
const slot = globalThis as Record<PropertyKey, unknown>;
const ROSTER = `b3:${"a".repeat(32)}`;
const APP = declaration("src/app.tsx", "App");
const site = (...args: Parameters<typeof el>) => {
  const made = el(...args);
  return {
    ...made,
    address: { ...made.address, rosterId: ROSTER },
    ...(made.parent === undefined ? {} : { parent: { ...made.parent, rosterId: ROSTER } }),
  };
};
const ROW = { id: "decl:app#App", kind: "screen", name: "App" } as const;
const TREE = buildProjectionStructureV1({
  index: indexProjectionGraph({
    basis: basisOf(1),
    rows: [ROW],
    edges: [],
    modules: { app: "src/app.tsx" },
  }),
  roots: [ROW.id],
  read: () => ({
    phase: "ready",
    detail: {
      outcome: "read",
      node: ROW,
      edges: [],
      elements: [
        site(APP, "s1", tag("main")),
        site(APP, "s2", tag("p"), "s1"),
        site(APP, "s3", tag("p"), "s1"),
      ],
      sites: [],
    } as never,
    more: "idle",
  }),
  expanded: new Set(),
});
const row = (id: string): ProjectionStructureRowV1 =>
  [...TREE.rows.values()].find((candidate) => candidate.siteKey === keyOf(APP, id))!;

const cleanup: (() => void)[] = [];
/** What lies under every point, topmost first. */
let under: Element[] = [];
beforeEach(() => {
  under = [];
  document.elementsFromPoint = () => under;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(100, 100, 200, 20),
  );
  HTMLElement.prototype.setPointerCapture = () => undefined;
});
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  delete slot[PAGE_OBSERVATION];
  document.body.replaceChildren();
  vi.restoreAllMocks();
});
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 4; turn += 1) {
    flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  flush();
};

function setup(options: { readonly source?: string; readonly repeated?: boolean } = {}) {
  const app = document.body.appendChild(document.createElement("div"));
  app.setAttribute("data-project-application", "");
  app.setAttribute("data-project-version", "version-1");
  app.innerHTML = "<main><p>one</p><p>two</p></main>";
  const main = app.firstElementChild!;
  const [one, two] = [...main.children] as [Element, Element];
  const ids = new Map<Element, string>([
    [main, "s1"],
    [one, "s2"],
    [two, "s3"],
  ]);
  slot[PAGE_OBSERVATION] = {
    resolve: (element: Element) => {
      const id = ids.get(element);
      return id === undefined
        ? { kind: "unavailable", reason: "unregistered-node" }
        : {
            kind: "exact",
            occurrence: { site: row(id).site.address.ref, basis: { kind: "project" } },
          };
    },
  };
  const source = row(options.source ?? "s3");
  const element = options.source === undefined ? two : main;
  const factsOf = (at: ProjectionStructureRowV1) =>
    ({
      address: at.site.address,
      tag: { kind: "intrinsic", tag: "p" },
      attributes: [],
      spread: false,
      content: { kind: "none" },
      holder: { kind: "element", parent: at.site.parent },
      writable: true,
      executor: "esm",
      renderScope:
        options.repeated === true ? { scope: "repeated", reason: "item" } : { scope: "once" },
      slots: [],
    }) as never;
  const [chosen, setChosen] = createSignal<{ readonly element: Element } | null>(null);
  const [visible, setVisible] = createSignal(true);
  const [blocked, setBlocked] = createSignal<"pending" | null>(null);
  const [mode, setMode] = createSignal<StructureMoveDefinitionModeV1 | undefined>(undefined);
  const [nodes, setNodes] = createSignal<readonly Element[]>([element]);
  const [serial, setSerial] = createSignal(1);
  const [treeShown, setTreeShown] = createSignal(true);
  const movePlan = (intent: StructureMoveIntentV1) => {
    const taken = mode();
    return planStructureMoveV1({
      source,
      intent,
      rows: TREE.rows,
      facts: (at) => ({ state: "read", facts: factsOf(at) }),
      catalogRoots: {},
      ...(taken === undefined ? {} : { mode: taken }),
    });
  };
  const dropMove = vi.fn(() => "sent" as const);
  const check = vi.fn(async (request: { basis: unknown }) => ({
    kind: "served",
    value: { revision: 1, outcome: "ok", basis: request.basis },
  }));
  const finish = vi.fn();
  const actions = {
    selection: () => ({
      selection: { serial: serial(), row: source, rendered: nodes() },
      reveal: null,
      rebase: null,
    }),
    target: () => ({ serial: serial() }),
    shown: treeShown,
    structure: () => (treeShown() ? TREE : null),
    join: () =>
      new Map(
        [...TREE.rows.keys()].map((key) => {
          const at = [...ids].find(([, id]) => row(id).key === key)!;
          return [key, { kind: "occurrence", renderings: [{ roots: [at[0]] }], unplaced: [] }];
        }),
      ),
  } as never;
  const inspector = {
    channel: { check },
    movePlan,
    moveMode: mode,
    hoverMove: () => undefined,
    dropMove,
    gesture: () => ({ phase: "idle" }),
    dragContext: () => ({ blocked: blocked(), owner: serial(), basis: basisOf(1), graph: "g1" }),
  } as never;
  let drag!: ReturnType<typeof useStructureDrag>;
  const Tab = () => {
    drag = useStructureDrag({ document, actions, inspector, refresh: () => undefined });
    return (
      <StructurePageHandle
        page={{ document, visible, served: () => null, agentEditing: () => false }}
        actions={actions}
        inspector={inspector}
        drag={drag}
        edit={{ chosen, finish, notice: () => null }}
      />
    );
  };
  const host = document.body.appendChild(document.createElement("div"));
  cleanup.push(render(() => <Tab />, host));
  const grip = (): HTMLElement =>
    document.querySelector<HTMLElement>("[data-projection-page-handle]")!;
  const heard: string[] = [];
  for (const type of ["pointerdown", "pointermove", "pointerup", "mousedown", "click"]) {
    const listen = (): void => void heard.push(type);
    document.addEventListener(type, listen, true);
    cleanup.push(() => document.removeEventListener(type, listen, true));
  }
  const pointer = (type: string, x: number, y: number): void => {
    grip().dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        clientX: x,
        clientY: y,
      }),
    );
  };
  const edit = async (): Promise<void> => {
    setChosen({ element });
    await settle();
  };
  return {
    one,
    two,
    grip,
    heard,
    pointer,
    edit,
    finish,
    dropMove,
    check,
    movePlan,
    setVisible,
    setBlocked,
    setMode,
    setNodes,
    setSerial,
    setTreeShown,
    notice: () => drag.notice(),
    shown: () => !grip().hidden,
  };
}

test("shows on Edit's element until Esc, another selection, or a hidden tab, and follows its rendering", async () => {
  const tab = setup();
  await settle();
  // A selection of the person's own has none.
  expect(tab.shown()).toBe(false);
  await tab.edit();
  expect(tab.shown()).toBe(true);
  expect(tab.grip().style.left).toBe("76px");
  // A release replaces the element: nothing while it is away, the new rendering after.
  const next = tab.two.cloneNode(true) as Element;
  tab.two.replaceWith(next);
  tab.setNodes([]);
  tab.setNodes([tab.two]);
  await settle();
  tab.setNodes([next]);
  await settle();
  expect(tab.shown()).toBe(true);
  next.remove();
  tab.setNodes([next]);
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(tab.shown()).toBe(false);
  tab.setNodes([tab.one]);
  await settle();
  expect(tab.shown()).toBe(true);
  // An Esc something else took is not the handle's.
  const taken = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  taken.preventDefault();
  document.body.dispatchEvent(taken);
  await settle();
  expect(tab.shown()).toBe(true);
  // One an app's open dialog kept from its own layer only (catalog `outsideHandler`) is.
  const kept = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  kept.preventDefault();
  (kept as unknown as Record<symbol, unknown>)[Symbol.for("karst.host-input-kept.v1")] = true;
  document.body.dispatchEvent(kept);
  await settle();
  expect(tab.shown()).toBe(false);
  tab.one.after(tab.two);
  tab.setNodes([tab.two]);
  await tab.edit();
  expect(tab.shown()).toBe(true);
  tab.setVisible(false);
  await settle();
  expect(tab.shown()).toBe(false);
  tab.setVisible(true);
  await settle();
  tab.setSerial(2);
  await settle();
  expect(tab.shown()).toBe(false);
});

test("none once the outline is back, on another element's selection, or out of its scroll container", async () => {
  const tab = setup();
  await tab.edit();
  tab.setTreeShown(false);
  await settle();
  expect(tab.shown()).toBe(false);
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  // The person selected another row before Edit's reveal ended.
  const other = setup();
  other.setNodes([other.one]);
  await other.edit();
  expect(other.shown()).toBe(false);
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  // Clipped by a container that scrolled it away; seen again, scrolled sideways or out of a box
  // that does not clip.
  for (const [overflow, box, shown] of [
    ["auto", new DOMRect(100, 200, 200, 80), false],
    ["auto", new DOMRect(-700, 60, 900, 80), true],
    ["visible", new DOMRect(100, 200, 200, 80), true],
    ["paint", new DOMRect(100, 200, 200, 80), false],
  ] as const) {
    const clipped = setup();
    const main = clipped.one.parentElement!;
    // jsdom does not expand the shorthand.
    if (overflow === "paint") main.style.contain = "paint";
    else {
      main.style.overflowX = overflow;
      main.style.overflowY = overflow;
    }
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      return this === main ? box : new DOMRect(100, 100, 200, 20);
    });
    await clipped.edit();
    expect(clipped.shown()).toBe(shown);
    for (const dispose of cleanup.splice(0).reverse()) dispose();
  }
});

test("shows only where the planner offers a move; a repeated element needs its move's consent", async () => {
  const root = setup({ source: "s1" });
  await root.edit();
  expect(root.shown()).toBe(false);
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  const tab = setup({ repeated: true });
  await tab.edit();
  expect(tab.shown()).toBe(false);
  const plan = tab.movePlan({ kind: "up" });
  if (plan.kind !== "needs-mode") throw new Error(plan.kind);
  const mode = enterStructureMoveDefinitionModeV1(plan.ends);
  expect(structureMoveDefinitionModeCoversV1(mode, plan.ends)).toBe(true);
  // A consent for moving it somewhere else is one too.
  tab.setMode({ ...mode, destinationScope: "once" });
  await settle();
  expect(tab.shown()).toBe(true);
  tab.setMode({ ...mode, sourceScope: "once" });
  await settle();
  expect(tab.shown()).toBe(false);
});

test("a drag from it drops through dropMove, and the application hears none of it", async () => {
  const tab = setup();
  await tab.edit();
  under = [tab.one];
  tab.pointer("pointerdown", 80, 110);
  expect(tab.finish).toHaveBeenCalledOnce();
  tab.pointer("pointermove", 120, 101);
  await settle();
  expect(tab.check).toHaveBeenCalledOnce();
  tab.pointer("pointerup", 120, 101);
  tab.grip().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(tab.dropMove).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: "send",
      operation: expect.objectContaining({ kind: "jsx.move" }),
    }),
  );
  expect(tab.heard).toEqual([]);
});

test("Esc, a hidden tab, a pending write and a release over nothing save nothing", async () => {
  const tab = setup();
  await tab.edit();
  under = [tab.one];
  const start = async (): Promise<void> => {
    tab.pointer("pointerdown", 80, 110);
    tab.pointer("pointermove", 120, 101);
    await settle();
  };
  await start();
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  tab.pointer("pointerup", 120, 101);
  await settle();
  expect(tab.notice()).toMatch(/cancelled/u);
  // That Esc was the drag's.
  expect(tab.shown()).toBe(true);
  under = [];
  await start();
  tab.pointer("pointerup", 120, 101);
  await settle();
  expect(tab.notice()).toMatch(/Not over an element/u);
  tab.setBlocked("pending");
  await settle();
  expect(tab.shown()).toBe(true);
  await start();
  tab.pointer("pointerup", 120, 101);
  await settle();
  expect(tab.notice()).not.toBeNull();
  expect(tab.notice()).not.toMatch(/Not over|cancelled/u);
  tab.setBlocked(null);
  under = [tab.one];
  await start();
  tab.setVisible(false);
  await settle();
  tab.pointer("pointerup", 120, 101);
  expect(tab.dropMove).not.toHaveBeenCalled();
});

test("stands left of the element, else right of it, else inside; nowhere out of view", () => {
  const view = { width: 400, height: 300 };
  const places = (left: number, top: number, width: number, height: number) =>
    structurePageHandlePlacesV1(new DOMRect(left, top, width, height), view)[0];
  expect(places(100, 50, 100, 20)).toEqual({ left: 76, top: 50 });
  expect(places(0, 50, 100, 200)).toEqual({ left: 104, top: 54 });
  expect(places(0, 50, 400, 20)).toEqual({ left: 376, top: 50 });
  expect(places(100, -90, 100, 100)).toEqual({ left: 76, top: 0 });
  expect(places(100, 301, 100, 20)).toBeUndefined();
  expect(places(100, 50, 0, 0)).toBeUndefined();
});
