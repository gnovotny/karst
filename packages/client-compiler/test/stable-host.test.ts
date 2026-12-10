// @vitest-environment jsdom
//
// The stable intrinsic-host owner and its `@solidjs/web` wrapper.
//
// WHAT THIS FILE MOUNTS. Every DOM case here is compiled by the REAL `@solidjs/babel-plugin`
// under the client's own `JSX_BACKEND_OPTIONS`, and its backend imports are bound to the client's
// wrapper exports — the same override the library entry installs. `emit()` refuses if the emit does
// not import from `JSX_BACKEND_OPTIONS.moduleName`, or if the wrapper does not export an op the
// emit asked for, so a stand-in cannot pass silently. The declaration under test is mounted through
// `_$at(_$ref(slot), site, "site")` with the production `wrapAt`/`registry.ref`, and patched through
// `beginPatch`. That is the shape #934's false green did not have.
//
// THE ONE THING THE TEST SUPPLIES. `enterHostRender()` / `exitHostRender()` are called around each
// body invocation, mirroring the production call site (`registry.ts`'s `callBody`, beside
// `enterBodyChain` / `exitBodyChain`). They are the production functions, not stand-ins;
// `hostScoped()` is exactly the two lines `callBody` holds.

import { afterEach, describe, expect, it } from "vitest";
import { transformSync, type PluginItem } from "@babel/core";
import { createRequire } from "node:module";
import {
  createComponent,
  createRoot,
  createSignal,
  createSlotNode,
  Errored,
  flush,
  Loading,
  resetErrorHalt,
  runWithOwner,
  Show,
} from "solid-js";
import { render } from "@solidjs/web";
import { createRouter, defineRoutes, memoryHistory } from "@solidjs/router";
import * as web from "@solidjs/web";

import type { CurrentClientApplicationPlanV1, SiteRecord, SlotId } from "@karst/atlas";

import { JSX_BACKEND_OPTIONS } from "../src/compile/contracts";
import { installChain, mountRouteLevel } from "../../client-runtime/src/image/chain";
import { ClientExecutionError } from "../../client-runtime/src/image/faults";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import {
  KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
  KST_ACTIVATION_TRANSACTION_FAILED,
} from "../../client-runtime/src/image/patch-codes";
import { LoaderFailure } from "../../client-runtime/src/image/patch-loader";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import { withoutHostRetention } from "../../client-runtime/src/image/host-retention-scope";
import { createMigrationJournal } from "../../client-runtime/src/image/site-migration";
import * as backend from "../../client-runtime/src/image/web-backend";
import { buildClientLibrary } from "../src/compile/library-bundle";
import { clientLibraryAssemblyFixture } from "./frozen-client-library-fixture";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { throwPermanentReactiveHalt } from "../../solid-kernel/signals/src/wiring/cap.js";
import {
  applyHostMigration,
  clearStableHosts,
  disposedHostCount,
  enterHostRender,
  expireUnclaimedHostMovesAfterReveal,
  exitHostRender,
  hostRenderDepth,
  isManagedHost,
  planHostMigration,
  stableChainCount,
  stableClone,
  stableHostAt,
  stableHostCount,
} from "../../client-runtime/src/image/stable-host";

const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;

const DRAFT: SlotId = "app/main.tsx#MicroDraft";
const LABEL: SlotId = "app/main.tsx#MicroLabel";
const NESTED: SlotId = "app/main.tsx#MicroNested";
const MARKER: SlotId = "app/main.tsx#MicroMarker";
const ROWS: SlotId = "app/main.tsx#MicroRows";

function site(id: string, decl: SlotId = DRAFT): SiteRecord {
  return { id, nfId: `nf-${id}`, decl, span: [1, 0, 40, 0] };
}

// ---------------------------------------------------------------------------
// The authored emit path.
// ---------------------------------------------------------------------------

const ops = backend as unknown as Record<string, unknown>;

/**
 * Compile one authored declaration through the real JSX backend and instantiate it with the client's
 * wrapper bound to every op the emit imports.
 *
 * The two refusals are load-bearing. A specifier that is not `JSX_BACKEND_OPTIONS.moduleName` means
 * this is not the path the served rewrite maps to the library URL; an op the wrapper does not
 * re-export means the library entry's star export would be silently in force instead.
 */
function emit(
  source: string,
  entryName: string,
  scope: Record<string, unknown> = {},
): (props: unknown) => unknown {
  const out = transformSync(source, {
    filename: "app/main.jsx",
    babelrc: false,
    configFile: false,
    sourceMaps: false,
    parserOpts: { sourceType: "module", plugins: ["jsx"] },
    plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
  });
  let code = out?.code;
  if (code == null) throw new Error("emit: the JSX backend produced no code");
  const bound: Array<{ local: string; imported: string }> = [];
  code = code.replace(
    /import\s*\{\s*([\w$]+)\s+as\s+([\w$]+)\s*\}\s*from\s*"([^"]+)";?\n?/g,
    (_match, imported: string, local: string, specifier: string) => {
      if (specifier !== JSX_BACKEND_OPTIONS.moduleName) {
        throw new Error(
          `emit: backend import came from ${specifier}, not the client's module name`,
        );
      }
      bound.push({ local, imported });
      return "";
    },
  );
  if (bound.length === 0)
    throw new Error("emit: no backend imports; this is not the JSX emit path");
  code = code.replace(/^export\s+/gm, "");
  const names = [...bound.map((b) => b.local), ...Object.keys(scope)];
  const values: unknown[] = [
    ...bound.map((b) => {
      const op = ops[b.imported];
      if (typeof op !== "function") {
        throw new Error(`emit: the client backend wrapper does not export ${b.imported}`);
      }
      return op;
    }),
    ...Object.values(scope),
  ];
  const factory = new Function(...names, `${code}\nreturn ${entryName};`) as (
    ...args: unknown[]
  ) => (props: unknown) => unknown;
  return factory(...values);
}

/** Exactly the bracket `registry.ts`'s `callBody` holds. */
function hostScoped(body: (props: unknown) => unknown): (props: unknown) => unknown {
  return (props: unknown) => {
    enterHostRender();
    try {
      return body(props);
    } finally {
      exitHostRender();
    }
  };
}

const disposers: Array<() => void> = [];

/**
 * Record every DOM call that DETACHES an already-parented node.
 *
 * Node identity is not the property under test and never was: `removeChild` followed by a
 * re-insertion leaves `oldNode === newNode` true while focus, selection and an active IME
 * composition are already gone, because the browser saw the node leave the tree. `insertBefore`,
 * `appendChild` and `replaceChild` on a node that already has a parent are specified as a removal
 * followed by an insertion, so they count too. That is what this watches; asserting on identity
 * alone is exactly how the loss got through the first time.
 */
function watchDetaches(label: (node: Node) => string): {
  readonly log: string[];
  stop(): void;
} {
  const log: string[] = [];
  const proto = Node.prototype;
  const removeChild = proto.removeChild;
  const insertBefore = proto.insertBefore;
  const appendChild = proto.appendChild;
  const replaceChild = proto.replaceChild;
  const note = (verb: string, node: Node): void => {
    const name = label(node);
    if (name !== "") log.push(`${verb} ${name}`);
  };
  proto.removeChild = function (this: Node, child: Node) {
    note("detach", child);
    return removeChild.call(this, child) as never;
  } as typeof proto.removeChild;
  proto.insertBefore = function (this: Node, node: Node, ref: Node | null) {
    if (node.parentNode !== null) note("detach", node);
    return insertBefore.call(this, node, ref) as never;
  } as typeof proto.insertBefore;
  proto.appendChild = function (this: Node, node: Node) {
    if (node.parentNode !== null) note("detach", node);
    return appendChild.call(this, node) as never;
  } as typeof proto.appendChild;
  proto.replaceChild = function (this: Node, node: Node, old: Node) {
    if (node.parentNode !== null) note("detach", node);
    note("detach", old);
    return replaceChild.call(this, node, old) as never;
  } as typeof proto.replaceChild;
  const stop = (): void => {
    proto.removeChild = removeChild;
    proto.insertBefore = insertBefore;
    proto.appendChild = appendChild;
    proto.replaceChild = replaceChild;
  };
  disposers.push(stop);
  return { log, stop };
}

/**
 * Give jsdom the platform's state-preserving atomic move, and count the calls.
 *
 * `moveBefore` (Chrome 133+) repositions a node WITHOUT the removal `insertBefore` is specified as,
 * which is the only way to relocate a focused, selected or composing node and keep all three. jsdom
 * has none, so what a test can prove here is which primitive the owner reaches for — not jsdom's
 * semantics for it. The stub captures the pristine `insertBefore` at install time, so a detach
 * watcher installed AFTER it does not see the stub's own work; install this one first.
 */
function withAtomicMove(): { readonly moved: string[] } {
  const target = Element.prototype as unknown as Record<string, unknown>;
  const had = Object.prototype.hasOwnProperty.call(target, "moveBefore");
  const insertBefore = Node.prototype.insertBefore;
  const moved: string[] = [];
  target.moveBefore = function (this: Node, node: Node, ref: Node | null): Node {
    moved.push(node.nodeType === 1 ? ((node as Element).id ?? "") : node.nodeName);
    return insertBefore.call(this, node, ref) as never;
  };
  disposers.push(() => {
    if (!had) delete target.moveBefore;
  });
  return { moved };
}

function mount(fn: () => unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => fn() as never, host);
  disposers.push(() => {
    dispose();
    host.remove();
  });
  return host;
}

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  clearStableHosts();
});

// ---------------------------------------------------------------------------
// The probe's declaration, shrunk to the same shape.
// ---------------------------------------------------------------------------

const DRAFT_V1 = `
export function MicroDraft(props) {
  return (
    <div id="micro-draft">
      <span id="micro-draft-tag">d1</span>
      <MicroLabel />
      <div id="micro-field" tabindex="0" onMouseEnter={props.enter}>micro draft field</div>
      <div id="micro-scroll" tabindex="0">
        <div class="micro-row">r0</div>
        <div class="micro-row">r1</div>
        <div class="micro-row">r2</div>
      </div>
      <MicroNested />
    </div>
  );
}`;

// The probe's owning-declaration patch: static marker text only, no site moves.
const DRAFT_V2 = DRAFT_V1.replace(">d1<", ">d2<");

// The probe's insertion patch. `MicroMarker` is a component tag and only component tags mint site
// ids, so this moves every later raw `SiteId` while the intrinsic hosts must not move.
const DRAFT_V3 = DRAFT_V2.replace(">d2<", ">d3<").replace(
  '      <div id="micro-field"',
  '      <MicroMarker />\n      <div id="micro-field"',
);

const CHILD = `
export function Child(props) {
  return <span id="child-mark">child</span>;
}`;

function childComponent(
  store: ClientExecutionContext,
  slot: SlotId,
  id: string,
  text: string,
): unknown {
  store._$define(
    slot,
    hostScoped(emit(CHILD.replace("child-mark", id).replace(">child<", `>${text}<`), "Child")),
  );
  return store._$at(store._$ref(slot), site(id, slot), "site");
}

interface Fixture {
  readonly store: ClientExecutionContext;
  readonly host: HTMLElement;
  readonly patch: (source: string) => void;
  readonly failedPatch: () => void;
  q(selector: string): HTMLElement;
}

function draftFixture(source = DRAFT_V1): Fixture {
  const store = installClientExecution();
  const scope = {
    MicroLabel: childComponent(store, LABEL, "micro-label", "label-v1"),
    MicroNested: childComponent(store, NESTED, "micro-nested", "nested-v1"),
    MicroMarker: childComponent(store, MARKER, "micro-marker", "marker"),
  };
  store._$define(DRAFT, hostScoped(emit(source, "MicroDraft", scope)));
  const Draft = store._$at(store._$ref(DRAFT), site("s1"), "site");
  const host = mount(() => createComponent(Draft as never, {}));
  flush();
  const fixture: Fixture = {
    store,
    host,
    patch(next: string) {
      const tx = beginPatch(
        { write: [DRAFT], add: [], remove: [] },
        { store, report: () => undefined },
      );
      tx.land(DRAFT, hostScoped(emit(next, "MicroDraft", scope)));
      flush();
    },
    failedPatch() {
      const tx = beginPatch(
        { write: [DRAFT], add: [], remove: [] },
        { store, report: () => undefined },
      );
      // A shape failure: the loader never delivered a body.
      tx.land(DRAFT, null);
      flush();
    },
    q(selector: string) {
      const found = host.querySelector(selector);
      if (found === null) throw new Error(`missing ${selector}`);
      return found as HTMLElement;
    },
  };
  disposers.push(() => store.dispose());
  return fixture;
}

// ---------------------------------------------------------------------------

describe("stable intrinsic hosts", () => {
  it("keeps untouched nested instances live when the full plan retires their ambiguous sites", async () => {
    const store = installClientExecution();
    store._$define(
      MARKER,
      emit(
        `
export function Twin(props) {
  const [text, setText] = createSignal("");
  return <input data-marker={props.marker} data-text={text()} value={text()} onInput={e => setText(e.target.value)} />;
}`,
        "Twin",
        { createSignal },
      ),
    );
    store._$define(
      NESTED,
      emit(
        `
export function TwinGroup() {
  const [left] = createSignal("left");
  const [right] = createSignal("right");
  return <aside><TwinLeft marker={left()} /><TwinRight marker={right()} /></aside>;
}`,
        "TwinGroup",
        {
          createSignal,
          TwinLeft: store._$at(store._$ref(MARKER), site("s5", NESTED), "site"),
          TwinRight: store._$at(store._$ref(MARKER), site("s6", NESTED), "site"),
        },
      ),
    );
    store._$define(
      LABEL,
      emit('export function Editor() { return <div id="editor" />; }', "Editor"),
    );
    store._$define(
      DRAFT,
      emit(
        `
export function App() { return <main><TwinGroup /><Editor /></main>; }
`,
        "App",
        {
          TwinGroup: store._$at(store._$ref(NESTED), site("s4"), "site"),
          Editor: store._$at(store._$ref(LABEL), site("s5"), "site"),
        },
      ),
    );
    const host = mount(() => createComponent(store._$ref(DRAFT) as never, {}));
    disposers.push(() => store.dispose());
    flush();
    expect([...host.querySelectorAll("input")].map((node) => node.dataset.marker)).toEqual([
      "left",
      "right",
    ]);
    const left = host.querySelector<HTMLInputElement>('input[data-marker="left"]')!;
    left.value = "retained";
    left.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(left.dataset.text).toBe("retained");
    const tx = beginPatch(
      { write: [LABEL], add: [], remove: [] },
      {
        store,
        mode: "prepare",
        report: () => undefined,
        applicationPlan: {
          renames: [],
          disposals: [
            {
              declarationSlot: NESTED,
              path: [
                { kind: "site", site: "s4" },
                { kind: "site", site: "s5" },
              ],
            },
            {
              declarationSlot: NESTED,
              path: [
                { kind: "site", site: "s4" },
                { kind: "site", site: "s6" },
              ],
            },
            { declarationSlot: DRAFT, path: [{ kind: "site", site: "s5" }] },
          ],
        },
      },
    );
    tx.land(LABEL, emit('export function Editor() { return <section id="editor" />; }', "Editor"));
    expect(await tx.settled).toEqual({ landed: [LABEL], failed: [] });
    tx.commit();
    expect(host.querySelector("section#editor")).not.toBeNull();
    expect(host.querySelector('input[data-marker="left"]')).toBe(left);
    expect(host.querySelectorAll("input")).toHaveLength(2);
    left.value = "still live";
    left.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(left.dataset.text).toBe("still live");
  });

  it("inserts two new component sites before retained siblings in a hydratable App patch", async () => {
    const store = installClientExecution();
    store._$define(
      LABEL,
      hostScoped(
        emit(
          `
export function Editor() { return <section id="editor"><input /></section>; }
`,
          "Editor",
        ),
      ),
    );
    store._$define(
      NESTED,
      hostScoped(
        emit(
          `
export function Stable() { return <aside id="stable">stable</aside>; }
`,
          "Stable",
        ),
      ),
    );
    store._$define(
      MARKER,
      hostScoped(
        emit(
          `
export function Twin(props) { return <span class="twin">{props.marker}</span>; }
`,
          "Twin",
        ),
      ),
    );
    const scope = {
      Editor: store._$at(store._$ref(LABEL), site("editor", DRAFT), "site"),
      Stable: store._$at(store._$ref(NESTED), site("stable", DRAFT), "site"),
      TwinLeft: store._$at(store._$ref(MARKER), site("twin-left", DRAFT), "site"),
      TwinRight: store._$at(store._$ref(MARKER), site("twin-right", DRAFT), "site"),
      createSignal,
    };
    store._$define(
      DRAFT,
      hostScoped(
        emit(
          `
export function App() {
  return <main><h1>First</h1><Editor /><Stable /></main>;
}
`,
          "App",
          scope,
        ),
      ),
    );
    const host = mount(() => createComponent(store._$ref(DRAFT) as never, {}));
    flush();
    disposers.push(() => store.dispose());
    const editor = host.querySelector("#editor");
    const stable = host.querySelector("#stable");
    expect(editor).not.toBeNull();
    expect(stable).not.toBeNull();

    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, mode: "prepare", report: () => undefined },
    );
    tx.land(
      DRAFT,
      hostScoped(
        emit(
          `
export function App() {
  const [left] = createSignal("left");
  const [right] = createSignal("right");
  return <main><h1>First</h1><TwinLeft marker={left()} /><TwinRight marker={right()} /><Editor /><Stable /></main>;
}
`,
          "App",
          scope,
        ),
      ),
    );
    expect(await tx.settled).toEqual({ landed: [DRAFT], failed: [] });
    tx.commit();
    expect([...host.querySelectorAll(".twin")].map((node) => node.textContent)).toEqual([
      "left",
      "right",
    ]);
    expect(host.querySelector("#editor")).toBe(editor);
    expect(host.querySelector("#stable")).toBe(stable);
  });

  it("selects the client wrapper, not the backend's own ops", () => {
    expect(backend.template).not.toBe(web.template);
    expect(backend.spread).not.toBe(web.spread);
    expect(backend.setAttribute).not.toBe(web.setAttribute);
    // `insert` is wrapped: it is where a body re-run re-places its dynamic children, and its
    // default `current` of `undefined` detaches every preserved one on every patch.
    expect(backend.insert).not.toBe(web.insert);
    // `addEvent` is NOT wrapped, and that is the repair rather than an omission. The plugin only
    // routes a bare-identifier handler through it; the inline arrow the dialect admits emits
    // `_el$._$$click = ...` and `_el$.addEventListener(...)` directly, which no wrapper here can
    // see. Both shapes are handled at the node instead.
    expect(backend.addEvent).toBe(web.addEvent);
    expect(backend.createComponent).toBe(web.createComponent);
    expect(hostRenderDepth()).toBe(0);
  });

  it("retains children inserted by an element props spread", () => {
    const store = installClientExecution();
    store._$define(
      DRAFT,
      hostScoped(
        emit(
          `
export function SpreadChild(props) {
  return <h5 class="title" {...props} />;
}`,
          "SpreadChild",
        ),
      ),
    );
    const SpreadChild = store._$at(store._$ref(DRAFT), site("s1"), "site");
    const host = mount(() =>
      createComponent(SpreadChild as never, {
        children: "Connection restored",
        "aria-label": "Status",
      }),
    );
    flush();
    disposers.push(() => store.dispose());

    const title = host.querySelector("h5")!;
    expect(title.textContent).toBe("Connection restored");
    expect(title.getAttribute("aria-label")).toBe("Status");
  });

  it("does not alias hosts returned by separately invoked compiled callable props", () => {
    const store = installClientExecution();
    const List = (props: {
      readonly items: readonly string[];
      readonly itemComponent: (label: string) => unknown;
    }) => props.items.map(props.itemComponent);
    store._$define(
      LABEL,
      emit(
        `
export function Item(props) {
  return <button>{props.label}</button>;
}`,
        "Item",
      ),
    );
    store._$define(DRAFT, () =>
      createComponent(
        store._$at(List as never, site("s1"), "site") as never,
        {
          items: ["one", "two", "three"],
          itemComponent: (label: string) =>
            createComponent(store._$at(store._$ref(LABEL) as never, site("s2"), "site") as never, {
              label,
            }),
        } as never,
      ),
    );
    const host = mount(() => createComponent(store._$ref(DRAFT) as never, {}));
    flush();
    disposers.push(() => store.dispose());

    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["one", "two", "three"]);
    expect(new Set(buttons).size).toBe(3);
  });

  it("does not alias compiled ecosystem hosts returned by callable props", () => {
    const store = installClientExecution();
    const List = (props: {
      readonly items: readonly string[];
      readonly itemComponent: (label: string) => unknown;
    }) => props.items.map(props.itemComponent);
    const Item = emit(
      `
export function Item(props) {
  return <button>{props.label}</button>;
}`,
      "Item",
    );
    store._$define(DRAFT, () =>
      createComponent(
        store._$at(List as never, site("s1"), "site") as never,
        {
          items: ["one", "two", "three"],
          itemComponent: (label: string) =>
            createComponent(store._$at(Item as never, site("s2"), "site") as never, { label }),
        } as never,
      ),
    );
    const host = mount(() => createComponent(store._$ref(DRAFT) as never, {}));
    flush();
    disposers.push(() => store.dispose());

    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["one", "two", "three"]);
    expect(new Set(buttons).size).toBe(3);
  });

  it("keeps the exact field and scroll nodes through the owning-declaration patch", () => {
    const f = draftFixture();
    const field = f.q("#micro-field");
    const scroll = f.q("#micro-scroll");
    // Browser-owned state, set the way the probe's harness sets it: on the product's own node.
    field.focus();
    field.firstChild!.nodeValue = "micro draft field-typed";
    Object.defineProperty(scroll, "scrollTop", { value: 24, writable: true, configurable: true });
    // The probe's harness sets the scroll geometry through CSSOM because the document CSP has no
    // 'unsafe-inline' style source. That lands on the `style` attribute, which the author never
    // wrote, and it has to survive the patch or the box stops being scrollable.
    scroll.style.maxHeight = "40px";
    scroll.style.overflowY = "auto";
    // And the editability the probe's harness sets on the product's node, because
    // `contenteditable` is denied by `attributeVerdict` and cannot be authored. jsdom does not
    // reflect the `contentEditable` PROPERTY onto the attribute, so this writes the attribute the
    // real property write produces.
    field.setAttribute("contenteditable", "true");

    f.patch(DRAFT_V2);

    expect(f.q("#micro-field")).toBe(field);
    expect(f.q("#micro-scroll")).toBe(scroll);
    expect(document.activeElement).toBe(field);
    expect(scroll.scrollTop).toBe(24);
    expect(scroll.style.maxHeight).toBe("40px");
    expect(field.getAttribute("contenteditable")).toBe("true");
    // Nothing was copied into a replacement node: the user's edit to the STATIC text survives
    // because the author did not change that text, while the tag text the author DID change lands.
    expect(field.textContent).toBe("micro draft field-typed");
    expect(f.q("#micro-draft-tag").textContent).toBe("d2");
  });

  it("keeps the exact field and scroll nodes through the insertion patch", () => {
    const f = draftFixture();
    const field = f.q("#micro-field");
    const scroll = f.q("#micro-scroll");
    const rows = [...scroll.children];
    field.focus();

    f.patch(DRAFT_V3);

    expect(f.q("#micro-field")).toBe(field);
    expect(f.q("#micro-scroll")).toBe(scroll);
    expect([...scroll.children]).toEqual(rows);
    expect(document.activeElement).toBe(field);
    expect(f.q("#micro-draft-tag").textContent).toBe("d3");
    // The inserted declaration rendered, above the preserved field.
    const marker = f.q("#micro-marker");
    expect(marker.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it("writes nothing to an element the successor did not change", () => {
    const f = draftFixture();
    const field = f.q("#micro-field");
    const scroll = f.q("#micro-scroll");
    const writes: string[] = [];
    for (const node of [field, scroll]) {
      const set = node.setAttribute.bind(node);
      const remove = node.removeAttribute.bind(node);
      node.setAttribute = (name: string, value: string) => {
        writes.push(`set ${node.id}.${name}`);
        set(name, value);
      };
      node.removeAttribute = (name: string) => {
        writes.push(`remove ${node.id}.${name}`);
        remove(name);
      };
    }

    f.patch(DRAFT_V2);

    // The author changed only the tag span's text. Re-asserting `id`/`tabindex` at their existing
    // values is not a no-op to the browser - it is an observable mutation on the focused node - so
    // the owner applies the AUTHOR's diff and nothing else.
    expect(writes).toEqual([]);
    expect(f.q("#micro-draft-tag").textContent).toBe("d2");
  });

  it("applies the author's attribute edits and only those", () => {
    const f = draftFixture();
    const scroll = f.q("#micro-scroll");
    const rows = [...scroll.children] as HTMLElement[];
    // Two live changes to an author-written attribute. The author edits the first row's class in
    // the successor and leaves the second row's alone.
    rows[0]!.classList.add("user-marked");
    rows[1]!.classList.add("user-marked");

    f.patch(
      DRAFT_V1.replace(
        '<div id="micro-scroll" tabindex="0">',
        '<div id="micro-scroll" data-mode="list">',
      ).replace('<div class="micro-row">r0</div>', '<div class="micro-row wide">r0</div>'),
    );

    expect(f.q("#micro-scroll")).toBe(scroll);
    expect([...scroll.children]).toEqual(rows);
    // Deleted by the author.
    expect(scroll.hasAttribute("tabindex")).toBe(false);
    // Added by the author.
    expect(scroll.getAttribute("data-mode")).toBe("list");
    // Changed by the author: the successor's value wins over the live one.
    expect(rows[0]!.className).toBe("micro-row wide");
    // NOT changed by the author: the live value stands, because a patch that says nothing about an
    // attribute is not a patch that resets it.
    expect(rows[1]!.className).toBe("micro-row user-marked");
  });

  it("undoes the predecessor body's own attribute and delegated-event writes", () => {
    const store = installClientExecution();
    const v1 = `
export function Dyn(props) {
  return <div id="dyn" class={props.tone} onClick={props.tap}>x</div>;
}`;
    const v2 = `
export function Dyn(props) {
  return <div id="dyn">x</div>;
}`;
    const taps: string[] = [];
    store._$define(DRAFT, hostScoped(emit(v1, "Dyn")));
    const Dyn = store._$at(store._$ref(DRAFT), site("s1"), "site");
    const host = mount(() =>
      createComponent(Dyn as never, { tone: "hot", tap: () => taps.push("tap") } as never),
    );
    flush();
    const node = host.querySelector("#dyn") as HTMLElement;
    expect(node.getAttribute("class")).toBe("hot");
    expect("_$$click" in node).toBe(true);

    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(DRAFT, hostScoped(emit(v2, "Dyn")));
    flush();

    expect(host.querySelector("#dyn")).toBe(node);
    // The successor declares neither, so neither may survive on the reused node.
    expect(node.hasAttribute("class")).toBe(false);
    expect("_$$click" in node).toBe(false);
    expect(taps).toEqual([]);
    disposers.push(() => store.dispose());
  });

  it("keys the host by the persistent instance chain, not a declaration-local ordinal", () => {
    const f = draftFixture();
    const root = f.q("#micro-draft");
    // `_$at(_$ref(MicroDraft), s1, "site")` puts the body at chain ["s1"], and the first template
    // instantiation of that body is ordinal 0.
    expect(stableHostAt(["s1"], 0)).toBe(root);
    expect(stableHostAt(["s2"], 0)).toBeUndefined();

    f.patch(DRAFT_V3);

    // The insertion moved the raw component SiteIds inside the body; the host's own chain did not.
    expect(stableHostAt(["s1"], 0)).toBe(root);
  });

  it("does not duplicate children or listeners across two patches", () => {
    const f = draftFixture();
    const field = f.q("#micro-field");
    const draft = f.q("#micro-draft");
    const before = draft.childNodes.length;

    f.patch(DRAFT_V2);
    f.patch(DRAFT_V1);

    expect(f.q("#micro-field")).toBe(field);
    expect(draft.childNodes.length).toBe(before);
    expect(f.host.querySelectorAll("#micro-label").length).toBe(1);
    expect(f.host.querySelectorAll("#micro-nested").length).toBe(1);
    expect(f.host.querySelectorAll(".micro-row").length).toBe(3);
  });

  it("registers a replaced listener once and drops the predecessor's", () => {
    const store = installClientExecution();
    const calls: string[] = [];
    const v1 = `
export function Listening(props) {
  return <div id="listen" onMouseEnter={props.a}>x</div>;
}`;
    const scope = {};
    const first = (): void => void calls.push("first");
    const second = (): void => void calls.push("second");
    store._$define(DRAFT, hostScoped(emit(v1, "Listening", scope)));
    const Listening = store._$at(store._$ref(DRAFT), site("s1"), "site");
    let handler: () => void = first;
    const host = mount(() =>
      createComponent(
        Listening as never,
        {
          get a() {
            return handler;
          },
        } as never,
      ),
    );
    flush();
    const node = host.querySelector("#listen") as HTMLElement;
    node.dispatchEvent(new Event("mouseenter"));
    expect(calls).toEqual(["first"]);

    handler = second;
    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(DRAFT, hostScoped(emit(v1, "Listening", scope)));
    flush();

    expect(host.querySelector("#listen")).toBe(node);
    calls.length = 0;
    node.dispatchEvent(new Event("mouseenter"));
    // Exactly one, and the successor's: a double registration would show two, and a missing undo
    // would show the predecessor's.
    expect(calls).toEqual(["second"]);
    disposers.push(() => store.dispose());
  });

  it("remounts explicitly on a tag change and disposes the predecessor once", () => {
    const f = draftFixture();
    const field = f.q("#micro-field");
    const scroll = f.q("#micro-scroll");
    const disposedBefore = disposedHostCount();

    f.patch(
      DRAFT_V1.replace(
        '<div id="micro-field" tabindex="0" onMouseEnter={props.enter}>micro draft field</div>',
        '<section id="micro-field" tabindex="0">micro draft field</section>',
      ),
    );

    const next = f.q("#micro-field");
    expect(next).not.toBe(field);
    expect(next.tagName).toBe("SECTION");
    // The root template did not change tag, so the RECORD survives; only the node inside it is
    // rebuilt. A record-level remount is counted separately, below.
    expect(disposedHostCount()).toBe(disposedBefore);
    expect(field.isConnected).toBe(false);
    // The retag must not shift its same-tag siblings onto each other's nodes.
    expect(f.q("#micro-scroll")).toBe(scroll);
  });

  it("remounts the record when the template root's tag changes", () => {
    const f = draftFixture();
    const root = f.q("#micro-draft");
    const disposedBefore = disposedHostCount();

    f.patch(
      DRAFT_V1.replace('<div id="micro-draft">', '<section id="micro-draft">').replace(
        "    </div>\n  );",
        "    </section>\n  );",
      ),
    );

    const next = f.q("#micro-draft");
    expect(next).not.toBe(root);
    expect(next.tagName).toBe("SECTION");
    expect(disposedHostCount()).toBe(disposedBefore + 1);
  });

  it("leaves the last-good host and its browser state intact when the patch fails", () => {
    const f = draftFixture();
    const field = f.q("#micro-field");
    field.focus();
    const hostsBefore = stableHostCount();

    f.failedPatch();

    expect(f.q("#micro-field")).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(f.q("#micro-draft-tag").textContent).toBe("d1");
    expect(stableHostCount()).toBe(hostsBefore);
  });

  it("detaches nothing when a body patch re-renders its rows", () => {
    const store = installClientExecution();
    const source = `
export function Rows(props) {
  return (
    <ul id="rows">
      <For each={props.items}>{(item) => <li class="row" tabindex="0" data-tag="v1">{item.id}</li>}</For>
    </ul>
  );
}`;
    const scope = { For: web.For };
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
    store._$define(ROWS, hostScoped(emit(source, "Rows", scope)));
    const Rows = store._$at(store._$ref(ROWS), site("s1", ROWS), "site");
    const host = mount(() => createComponent(Rows as never, { items } as never));
    flush();
    const rendered = [...host.querySelectorAll("li")];
    expect(rendered.length).toBe(3);
    rendered[1]!.focus();
    expect(document.activeElement).toBe(rendered[1]);

    const watch = watchDetaches((node) =>
      node.nodeType === 1 && (node as Element).classList.contains("row")
        ? `row:${node.textContent}`
        : "",
    );
    const tx = beginPatch(
      { write: [ROWS], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(ROWS, hostScoped(emit(source.replace('"v1"', '"v2"'), "Rows", scope)));
    flush();
    watch.stop();

    expect([...host.querySelectorAll("li")]).toEqual(rendered);
    expect(rendered.map((li) => li.getAttribute("data-tag"))).toEqual(["v2", "v2", "v2"]);
    // The row hosts are DYNAMIC children of the preserved `<ul>` — every one of them was
    // `removeChild`'d and re-inserted by the successor's own `insert`, which is why the focus
    // below was gone while `after).toEqual(rendered)` still passed.
    expect(watch.log).toEqual([]);
    expect(document.activeElement).toBe(rendered[1]);
    disposers.push(() => store.dispose());
  });

  it("relocates a nested declaration's root atomically instead of detaching it", () => {
    // Install the atomic move BEFORE the watcher: the stub holds the pristine `insertBefore`, so
    // the watcher below records only the detaching operations the owner still performs.
    const atomic = withAtomicMove();
    const f = draftFixture();
    const nested = f.q("#micro-nested");
    const label = f.q("#micro-label");
    const field = f.q("#micro-field");
    const watch = watchDetaches((node) =>
      node.nodeType === 1 && (node as Element).id.startsWith("micro-") ? (node as Element).id : "",
    );

    f.patch(DRAFT_V2);
    watch.stop();

    // A nested declaration's preserved root is a dynamic child of the patched parent. It sits
    // between two statics, so the parent's own `firstChild`/`nextSibling` walk needs it out of the
    // way — but "out of the way" must not mean "out of the tree".
    expect(f.q("#micro-nested")).toBe(nested);
    expect(f.q("#micro-label")).toBe(label);
    expect(watch.log).toEqual([]);
    expect(atomic.moved).toContain("micro-nested");
    expect(atomic.moved).toContain("micro-label");
    // And it is back where the author put it, inside Solid's hydratable marker pair between the
    // tag span and the field.
    expect(label.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(nested.previousSibling?.nodeValue).toBe("$");
    expect(nested.previousSibling?.previousSibling).toBe(f.q("#micro-scroll"));
    expect(nested.nextSibling?.nodeValue).toBe("/");
    expect(f.q("#micro-draft-tag").textContent).toBe("d2");
  });

  it("keeps the nested root's position when the platform has no atomic move", () => {
    // The fallback path. jsdom has no `moveBefore`, so this is the tree every case above runs on.
    const f = draftFixture();
    const nested = f.q("#micro-nested");
    const field = f.q("#micro-field");
    field.focus();

    f.patch(DRAFT_V2);

    expect(f.q("#micro-nested")).toBe(nested);
    expect(nested.textContent).toBe("nested-v1");
    expect(f.host.querySelectorAll("#micro-nested").length).toBe(1);
    // A STATIC of the patched record is never relocated at all, atomic move or not.
    expect(document.activeElement).toBe(field);
  });

  it("drops the dynamic content of a slot the successor no longer declares", () => {
    const f = draftFixture();
    expect(f.q("#micro-nested")).toBeDefined();

    f.patch(DRAFT_V1.replace("      <MicroNested />\n", ""));

    // No `insert` claims that anchor any more, so nothing else would ever remove it: retaining
    // dynamic children means owning the case where the author deletes the declaration.
    expect(f.host.querySelector("#micro-nested")).toBeNull();
    expect(f.q("#micro-label")).toBeDefined();
    expect(f.q("#micro-field")).toBeDefined();
  });

  it("undoes an inline delegated handler the successor dropped", () => {
    const store = installClientExecution();
    const taps: string[] = [];
    const v1 = `
export function Tap(props) {
  return <div id="tap" onClick={() => props.hit("v1")}>x</div>;
}`;
    const v2 = `
export function Tap(props) {
  return <div id="tap">x</div>;
}`;
    store._$define(DRAFT, hostScoped(emit(v1, "Tap")));
    const Tap = store._$at(store._$ref(DRAFT), site("s1"), "site");
    const host = mount(() =>
      createComponent(Tap as never, { hit: (tag: string) => taps.push(tag) } as never),
    );
    flush();
    const node = host.querySelector("#tap") as HTMLElement;
    // The plugin emits `_el$._$$click = () => ...` for a function LITERAL, never `addEvent`, so a
    // wrapper on `addEvent` recorded nothing and the undo had nothing to undo.
    expect("_$$click" in node).toBe(true);
    node.dispatchEvent(new Event("click", { bubbles: true }));
    expect(taps).toEqual(["v1"]);

    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(DRAFT, hostScoped(emit(v2, "Tap")));
    flush();

    expect(host.querySelector("#tap")).toBe(node);
    expect("_$$click" in node).toBe(false);
    taps.length = 0;
    node.dispatchEvent(new Event("click", { bubbles: true }));
    expect(taps).toEqual([]);
    disposers.push(() => store.dispose());
  });

  it("registers an inline non-delegated handler exactly once across two patches", () => {
    const store = installClientExecution();
    const ticks: string[] = [];
    const source = `
export function Hover(props) {
  return <div id="hover" onMouseEnter={() => props.tick()}>x</div>;
}`;
    store._$define(DRAFT, hostScoped(emit(source, "Hover")));
    const Hover = store._$at(store._$ref(DRAFT), site("s1"), "site");
    const host = mount(() =>
      createComponent(Hover as never, { tick: () => ticks.push("t") } as never),
    );
    flush();
    const node = host.querySelector("#hover") as HTMLElement;

    for (let i = 0; i < 2; i += 1) {
      const tx = beginPatch(
        { write: [DRAFT], add: [], remove: [] },
        { store, report: () => undefined },
      );
      tx.land(DRAFT, hostScoped(emit(source, "Hover")));
      flush();
    }

    expect(host.querySelector("#hover")).toBe(node);
    ticks.length = 0;
    node.dispatchEvent(new Event("mouseenter"));
    // `mouseenter` is not delegated, so the literal emits a bare `addEventListener` the wrapper
    // never saw: three registrations survived two patches and one dispatch fired three times.
    expect(ticks).toEqual(["t"]);
    disposers.push(() => store.dispose());
  });

  it("renames a container's id without remounting it or its rows", () => {
    const f = draftFixture();
    const scroll = f.q("#micro-scroll");
    const rows = [...scroll.children] as HTMLElement[];
    rows[1]!.setAttribute("data-user", "typed");
    scroll.focus();

    f.patch(DRAFT_V1.replace('id="micro-scroll"', 'id="micro-scroll-2"'));

    // An id edit is an ordinary attribute edit. Making the id part of the node's identity turned
    // it into a remount, and took every id-less descendant's state with it.
    expect(f.q("#micro-scroll-2")).toBe(scroll);
    expect(f.host.querySelector("#micro-scroll")).toBeNull();
    expect([...scroll.children]).toEqual(rows);
    expect(rows[1]!.getAttribute("data-user")).toBe("typed");
    expect(document.activeElement).toBe(scroll);
  });

  it("adds an id to an existing element without remounting it", () => {
    const f = draftFixture();
    const scroll = f.q("#micro-scroll");
    const rows = [...scroll.children] as HTMLElement[];
    rows[1]!.setAttribute("data-user", "typed");

    f.patch(
      DRAFT_V1.replace(
        '<div class="micro-row">r1</div>',
        '<div class="micro-row" id="row-1">r1</div>',
      ),
    );

    expect(f.q("#row-1")).toBe(rows[1]);
    expect([...scroll.children]).toEqual(rows);
    expect(rows[1]!.getAttribute("data-user")).toBe("typed");
  });

  it("never hands one authored element another's node when two ids swap places", () => {
    const store = installClientExecution();
    const v1 = `
export function Pair(props) {
  return (
    <div id="pair">
      <div id="one" tabindex="0">1</div>
      <div id="two" tabindex="0">2</div>
    </div>
  );
}`;
    const v2 = v1
      .replace('      <div id="one" tabindex="0">1</div>\n', "")
      .replace(
        '<div id="two" tabindex="0">2</div>',
        '<div id="two" tabindex="0">2</div>\n      <div id="one" tabindex="0">1</div>',
      );
    store._$define(DRAFT, hostScoped(emit(v1, "Pair")));
    const Pair = store._$at(store._$ref(DRAFT), site("s1"), "site");
    const host = mount(() => createComponent(Pair as never, {}));
    flush();
    const one = host.querySelector("#one") as HTMLElement;
    const two = host.querySelector("#two") as HTMLElement;
    one.setAttribute("data-user", "A");
    two.setAttribute("data-user", "B");

    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(DRAFT, hostScoped(emit(v2, "Pair")));
    flush();

    // Matching siblings by tag alone would pair position 0 with position 0 and hand `#one`'s node
    // the id `two`: two different authored elements silently swapping the user's state. An id is
    // the DOM's own occurrence identity, so it pins the pair before anything positional runs.
    expect(host.querySelector("#two")).toBe(two);
    expect(two.getAttribute("data-user")).toBe("B");
    expect(host.querySelector("#one")!.getAttribute("data-user")).not.toBe("B");
    expect(host.querySelector("#pair")!.firstElementChild).toBe(two);
    disposers.push(() => store.dispose());
  });

  it("forgets every node it managed when the store's hosts are cleared", () => {
    const f = draftFixture();
    const field = f.q("#micro-field");
    expect(isManagedHost(field)).toBe(true);

    clearStableHosts();

    // A `WeakMap` cannot be emptied, so the tables are replaced. A stale entry would leave the
    // wrapper recording writes against a record that no longer exists to undo them.
    expect(isManagedHost(field)).toBe(false);
    expect(stableHostCount()).toBe(0);
    expect(stableChainCount()).toBe(0);
  });

  it("drops a chain's table entry when its last host goes", () => {
    const f = draftFixture();
    const label = f.q("#micro-label");
    const before = stableChainCount();
    const disposedBefore = disposedHostCount();
    expect(before).toBeGreaterThan(1);

    // Dropping the declaration orphans its record; the fork defers the old owner's cleanups past
    // the run that replaced it, so the sweep that acts on the mark is the NEXT pass close.
    f.patch(DRAFT_V1.replace("      <MicroNested />\n", ""));
    f.patch(DRAFT_V2.replace("      <MicroNested />\n", ""));

    // THE COUNT IS A PROXY; THIS IS THE INVARIANT. A patch drives an empty top-level body call
    // before the transaction's real one, and the old owner is already disposed by then. Sweeping
    // orphans at that close disposed the SURVIVING sibling's record too, so the next clone minted a
    // fresh node — `#micro-label` survived one patch and was silently remounted on the second.
    // Asserting only the count would have caught the symptom without naming what was lost.
    expect(f.q("#micro-label")).toBe(label);
    expect(disposedHostCount()).toBe(disposedBefore + 1);
    // The chain the disposed record was the last host of goes with it. Left behind, it is a row
    // `planHostMigration` walks on every patch for the life of the store.
    expect(stableChainCount()).toBe(before - 1);
    expect(stableHostCount()).toBeGreaterThan(0);
    expect(f.q("#micro-draft-tag").textContent).toBe("d2");
  });

  it("partitions bare root hosts by their stable slot instances", () => {
    const store = installClientExecution();
    store._$define(
      DRAFT,
      hostScoped(
        emit(
          `
export function First(props) {
  return <div class="root-host">first</div>;
}`,
          "First",
        ),
      ),
    );
    store._$define(
      LABEL,
      hostScoped(
        emit(
          `
export function Second(props) {
  return <div class="root-host">second</div>;
}`,
          "Second",
        ),
      ),
    );
    const First = store._$ref(DRAFT);
    const Second = store._$ref(LABEL);
    const firstHost = mount(() => createComponent(First as never, {}));
    const secondHost = mount(() => createComponent(Second as never, {}));
    flush();

    const first = firstHost.firstElementChild;
    const second = secondHost.firstElementChild;
    expect(first?.textContent).toBe("first");
    expect(second?.textContent).toBe("second");
    expect(second).not.toBe(first);
    expect(first?.isConnected).toBe(true);
    expect(second?.isConnected).toBe(true);
    expect(stableHostCount()).toBe(2);
    disposers.push(() => store.dispose());
  });

  it("retains a compiled body's hosts inside an interpreted view's entry render", () => {
    const store = installClientExecution();
    const define = (id: string, name: string): unknown => {
      store._$define(
        id,
        hostScoped(
          emit(
            `
export function ${name}(props) {
  return <div class="root-host">${name}</div>;
}`,
            name,
          ),
        ),
      );
      return store._$ref(id);
    };
    const InView = define(DRAFT, "InView");
    const InCallback = define(LABEL, "InCallback");
    disposers.push(() => store.dispose());

    // The interpreter adapter renders a view through the served library's opt-out. It covers the
    // DOM the view itself makes and ends at a compiled body, which opens its own pass: without a
    // record from its first render, the body's first patch would mint every node again.
    // An insert's first compute reads the slot inside the opt-out, as an interpreted view's does.
    const placed = (optOut: <T>(run: () => T) => T, component: unknown) =>
      mount(() => {
        const parent = document.createElement("section");
        optOut(() => backend.insert(parent, () => createComponent(component as never, {})));
        return parent;
      });
    const inView = placed(backend.withoutHostRetention, InView);
    flush();
    expect(inView.textContent).toBe("InView");
    expect(stableHostCount()).toBe(1);

    // The child-owner opt-out (a callback with no invocation identity) reaches nested bodies.
    const inCallback = placed(withoutHostRetention, InCallback);
    flush();
    expect(inCallback.textContent).toBe("InCallback");
    expect(stableHostCount()).toBe(1);
  });

  it("refuses two live SlotNodes claiming one stable host identity without mutating last-good", () => {
    const store = installClientExecution();
    let disposeSlots = (): void => undefined;
    const [firstSlot, secondSlot] = createRoot((dispose) => {
      disposeSlots = dispose;
      return [
        createSlotNode(() => null, { lazy: true, transparent: true }),
        createSlotNode(() => null, { lazy: true, transparent: true }),
      ] as const;
    });

    const claim = (slotNode: typeof firstSlot, text: string): Node =>
      runWithOwner(slotNode, () => {
        installChain(Object.freeze(["s1"]));
        enterHostRender(store, slotNode);
        try {
          return stableClone(() => {
            const node = document.createElement("div");
            node.id = "slot-collision";
            node.textContent = text;
            return node;
          });
        } finally {
          exitHostRender();
        }
      });

    const first = claim(firstSlot, "last-good");
    (first as HTMLElement).dataset.user = "kept";
    expect(stableHostAt(["s1"], 0)).toBe(first);

    let thrown: unknown;
    try {
      claim(secondSlot, "successor");
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_SITE_IDENTITY_CORRESPONDENCE_INVALID);
    expect((thrown as ClientExecutionError).params).toEqual({
      reason: "host-slot-collision",
      count: "1",
    });
    expect(isManagedHost(first)).toBe(true);
    expect(stableHostAt(["s1"], 0)).toBe(first);
    expect((first as HTMLElement).textContent).toBe("last-good");
    expect((first as HTMLElement).dataset.user).toBe("kept");
    expect(stableHostCount()).toBe(1);

    disposeSlots();
    createRoot((dispose) => {
      installChain(Object.freeze(["s2"]));
      enterHostRender(store, secondSlot);
      exitHostRender();
      dispose();
    });
    expect(isManagedHost(first)).toBe(false);
    expect(stableHostAt(["s1"], 0)).toBeUndefined();
    expect(stableHostCount()).toBe(0);
    disposers.push(() => store.dispose());
  });

  it("preserves a bare root body's host, because `callBody` is what opens the pass", () => {
    // THE PROOF THAT THIS SUITE'S GREEN IS NOT A GREEN FROM AN UNWIRED PATH, and it is the only
    // case here that can be. Every other case wraps its body in `hostScoped()`, which was written
    // when the production bracket did not exist; those cases would pass whether or not `callBody`
    // opens a pass, so none of them is evidence about production. This one deliberately does NOT
    // wrap. `enterHostRender`/`exitHostRender` are in `registry.ts`'s `callBody`, so the pass
    // is open anyway and the host survives the patch.
    //
    // It replaces an assertion of the opposite: the same body, the same patch, `not.toBe(first)`
    // and `stableHostCount() === 0`, which recorded the unwired tree. Inverting it is the point —
    // that inversion IS the wiring, and if `callBody`'s bracket is removed this case goes red while
    // every `hostScoped` case stays green.
    const store = installClientExecution();
    const source = `
export function Bare(props) {
  return <div id="bare">x</div>;
}`;
    const body = emit(source, "Bare");
    store._$define(DRAFT, body);
    const Bare = store._$ref(DRAFT);
    const host = mount(() => createComponent(Bare as never, {}));
    flush();
    const first = host.querySelector("#bare");
    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(DRAFT, emit(source, "Bare"));
    flush();
    expect(host.querySelector("#bare")).toBe(first);
    expect(stableHostCount()).toBeGreaterThan(0);
    disposers.push(() => store.dispose());
  });

  it("does not hand a fresh bare root mount the disposed mount's host", () => {
    const store = installClientExecution();
    store._$define(
      DRAFT,
      emit(
        `
export function Bare(props) {
  return <div id="bare-remount">root</div>;
}`,
        "Bare",
      ),
    );
    const Bare = store._$ref(DRAFT);
    const firstHost = document.createElement("div");
    document.body.appendChild(firstHost);
    const disposeFirst = render(() => createComponent(Bare as never, {}), firstHost);
    flush();
    const first = firstHost.firstElementChild;
    disposeFirst();
    firstHost.remove();
    flush();

    const secondHost = mount(() => createComponent(Bare as never, {}));
    flush();
    const second = secondHost.firstElementChild;
    expect(second).not.toBe(first);
    expect(second?.textContent).toBe("root");
    expect(second?.isConnected).toBe(true);
    expect(first?.isConnected).toBe(false);
    disposers.push(() => store.dispose());
  });

  it("does not let an unrelated pending patch authorize a same-turn remount carry", async () => {
    const store = installClientExecution();
    const [visible, setVisible] = createSignal(true);
    store._$define(
      DRAFT,
      hostScoped(
        emit(
          `
export function Conditional(props) {
  return <input id="conditional-remount" />;
}`,
          "Conditional",
        ),
      ),
    );
    const Conditional = store._$at(store._$ref(DRAFT), site("s1", DRAFT), "site");
    store._$define(
      MARKER,
      hostScoped(
        emit(
          `
export function Parent(props) {
  return <Show when={props.visible()}><Conditional /></Show>;
}`,
          "Parent",
          { Show, Conditional },
        ),
      ),
    );
    store._$define(NESTED, () => null);
    const host = mount(() => createComponent(store._$ref(MARKER) as never, { visible }));
    flush();
    const first = host.querySelector("#conditional-remount") as HTMLInputElement;
    first.value = "typed";

    // NESTED's unresolved patch owns the store's deferred sweep, but it has no correspondence
    // relationship to Conditional's ordinary control-flow remount.
    const unrelated = beginPatch(
      { write: [NESTED], add: [], remove: [] },
      { store, report: () => undefined },
    );
    setVisible(false);
    flush();
    setVisible(true);
    flush();

    const second = host.querySelector("#conditional-remount") as HTMLInputElement;
    expect(second).not.toBe(first);
    expect(second.value).toBe("");
    unrelated.fail(NESTED, new LoaderFailure(NESTED, "<delta>", "<delta>", "shape"));
    await unrelated.settled;
    disposers.push(() => store.dispose());
  });

  it("restores a bare root host when a sibling failure rolls its patch back", async () => {
    const source = (text: string) => `
export function Bare(props) {
  return <div id="bare-rollback">${text}</div>;
}`;
    const store = installClientExecution();
    store._$define(DRAFT, emit(source("before"), "Bare"));
    store._$define(NESTED, () => null);
    const Bare = store._$ref(DRAFT);
    const host = mount(() => createComponent(Bare as never, {}));
    flush();
    const first = host.firstElementChild;

    const tx = beginPatch(
      { write: [DRAFT, NESTED], add: [], remove: [] },
      {
        store,
        applicationPlan: { renames: [], disposals: [] },
        report: () => undefined,
      },
    );
    tx.land(DRAFT, emit(source("successor"), "Bare"));
    flush();
    tx.fail(NESTED, new LoaderFailure(NESTED, "<delta>", "<delta>", "shape"));
    await tx.settled;
    flush();

    expect(host.firstElementChild).toBe(first);
    expect(first?.textContent).toBe("before");
    expect(first?.isConnected).toBe(true);
    disposers.push(() => store.dispose());
  });

  it("is still exactly the backend's clone where no pass is open at all", () => {
    // The inert branch did not go away with the wiring; it moved to where it belongs. Outside any
    // body render - which is every `template()` call the client does not own - `stableClone` must be
    // `make()` and must record nothing, because a wrapper with no body boundary cannot tell one
    // render from the next and would hand the second a node the first still owns.
    clearStableHosts();
    expect(hostRenderDepth()).toBe(0);
    const made = document.createElement("div");
    expect(stableClone(() => made)).toBe(made);
    expect(stableHostCount()).toBe(0);
    expect(disposedHostCount()).toBe(0);
  });

  // `d5aee5124` gated the orphan sweep on a module-global `rendered` flag. A patch still drives an
  // empty top-level body call before the transaction's real one, so a close that claimed no host
  // was treated as evidence about nothing. An authoritative successor that returns `null` is the
  // same shape from inside `exitHostRender`, and the records were never swept. Restoring the JSX
  // then handed back the exact detached node — resurrection, not a leak.
  const GONE = `
export function MicroDraft(props) {
  return props.gone ? <div id="micro-draft"/> : null;
}`;

  it("does not resurrect a detached host after an authoritative successor returns null", () => {
    const f = draftFixture();
    const root = f.q("#micro-draft");
    const field = f.q("#micro-field");
    const beforeHosts = stableHostCount();
    const beforeChains = stableChainCount();
    expect(beforeHosts).toBeGreaterThan(0);
    expect(beforeChains).toBeGreaterThan(0);

    f.patch(GONE);
    f.patch(GONE);

    expect(f.host.querySelector("#micro-draft")).toBeNull();
    expect(stableHostAt(["s1"], 0)).toBeUndefined();
    expect(stableHostCount()).toBe(0);
    expect(stableChainCount()).toBe(0);

    f.patch(DRAFT_V1);
    const restored = f.q("#micro-draft");
    // Exact native identity only when the site survives. Returning null vacated it.
    expect(restored).not.toBe(root);
    expect(f.q("#micro-field")).not.toBe(field);
  });

  it("remounts on each null-to-live restoration rather than handing back the vacated node", () => {
    const f = draftFixture();
    f.patch(GONE);
    f.patch(DRAFT_V1);
    const first = f.q("#micro-draft");
    f.patch(GONE);
    f.patch(DRAFT_V1);
    const second = f.q("#micro-draft");
    expect(second).not.toBe(first);
    expect(second.isConnected).toBe(true);
    expect(first.isConnected).toBe(false);
  });

  it("does not retain a host per instance after an authoritative null", () => {
    const store = installClientExecution();
    const live = `
export function Item(props) {
  return <div class="item" id={props.id}>x</div>;
}`;
    const gone = `
export function Item(props) {
  return props.gone ? <div class="item" id={props.id}>x</div> : null;
}`;
    store._$define(DRAFT, hostScoped(emit(live, "Item")));
    const Item = store._$ref(DRAFT);
    const instances = ["s1", "s2", "s3"].map((id) => store._$at(Item, site(id), "site"));
    const hosts = instances.map((Comp, i) =>
      mount(() => createComponent(Comp as never, { id: `item-${i}` } as never)),
    );
    flush();
    expect(hosts.map((host) => host.querySelector(".item")).every((node) => node !== null)).toBe(
      true,
    );
    expect(stableHostCount()).toBe(3);
    expect(stableChainCount()).toBe(3);

    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(DRAFT, hostScoped(emit(gone, "Item")));
    flush();

    expect(hosts.every((host) => host.querySelector(".item") === null)).toBe(true);
    expect(stableHostCount()).toBe(0);
    expect(stableChainCount()).toBe(0);
    disposers.push(() => store.dispose());
  });

  it("keeps exact node identity through a failed patch then a successor that still has the site", () => {
    const f = draftFixture();
    const field = f.q("#micro-field");
    const hostsBefore = stableHostCount();
    f.failedPatch();
    expect(f.q("#micro-field")).toBe(field);
    expect(stableHostCount()).toBe(hostsBefore);
    f.patch(DRAFT_V2);
    expect(f.q("#micro-field")).toBe(field);
    expect(f.q("#micro-draft-tag").textContent).toBe("d2");
  });

  it("scopes host tables per client store so a second store cannot resurrect the first's node", () => {
    const storeA = installClientExecution();
    storeA._$define(
      DRAFT,
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="one">a</div>;
}`,
          "One",
        ),
      ),
    );
    const A = storeA._$at(storeA._$ref(DRAFT), site("s1"), "site");
    const hostA = mount(() => createComponent(A as never, {}));
    flush();
    const nodeA = hostA.firstElementChild as HTMLElement;
    expect(nodeA.id).toBe("one");
    expect(isManagedHost(nodeA)).toBe(true);
    const hostsA = stableHostCount();
    expect(hostsA).toBe(1);

    const storeB = installClientExecution();
    storeB._$define(
      DRAFT,
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="one">b</div>;
}`,
          "One",
        ),
      ),
    );
    const B = storeB._$at(storeB._$ref(DRAFT), site("s1"), "site");
    const hostB = mount(() => createComponent(B as never, {}));
    flush();
    // Duplicate ids across two documents-in-one-body: `querySelector("#one")` is getElementById
    // and returns the first in the document, which is A's. Identity is the first child.
    const nodeB = hostB.firstElementChild as HTMLElement;
    expect(nodeB).not.toBe(nodeA);
    expect(nodeB.id).toBe("one");
    expect(nodeB.textContent).toBe("b");
    expect(isManagedHost(nodeA)).toBe(true);
    expect(isManagedHost(nodeB)).toBe(true);

    storeA.dispose();
    expect(isManagedHost(nodeA)).toBe(false);
    expect(isManagedHost(nodeB)).toBe(true);
    expect(hostB.firstElementChild).toBe(nodeB);

    storeB.dispose();
    expect(isManagedHost(nodeB)).toBe(false);
  });

  it("patches an earlier store through its own host book after a second store installs", () => {
    const source = (text: string) => `
export function One(props) {
  return <div class="interleaved-one">${text}</div>;
}`;
    const storeA = installClientExecution();
    storeA._$define(DRAFT, emit(source("a1"), "One"));
    const A = storeA._$at(storeA._$ref(DRAFT), site("s1"), "site");
    const hostA = mount(() => createComponent(A as never, {}));
    flush();
    const nodeA = hostA.firstElementChild as HTMLElement;

    const storeB = installClientExecution();
    storeB._$define(DRAFT, emit(source("b1"), "One"));
    const B = storeB._$at(storeB._$ref(DRAFT), site("s1"), "site");
    const hostB = mount(() => createComponent(B as never, {}));
    flush();
    const nodeB = hostB.firstElementChild as HTMLElement;

    const txA = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store: storeA, report: () => undefined },
    );
    txA.land(DRAFT, emit(source("a2"), "One"));
    flush();

    expect(hostA.firstElementChild).toBe(nodeA);
    expect(nodeA.textContent).toBe("a2");
    expect(hostB.firstElementChild).toBe(nodeB);
    expect(nodeB.textContent).toBe("b1");
    expect(isManagedHost(nodeA)).toBe(true);
    expect(isManagedHost(nodeB)).toBe(true);

    storeA.dispose();
    storeB.dispose();
  });
});

// Chain text is identity only within the root instance that started it (`chain.ts` "Root
// instances"). Site ids are numbered per declaration, so two declarations mounted without `_$at`
// both have an `s1`. Keyed by text alone, their hosts under a site claimed one identity: KST_SITE_IDENTITY_CORRESPONDENCE_INVALID
// `host-slot-collision`, then REACTIVITY_HALTED with nothing rendered.
describe("root instances", () => {
  const SHELL: SlotId = "app/main.tsx#Shell";
  // The collision halts the reactive system; do not let a red case take the rest of the file.
  afterEach(() => resetErrorHalt());

  /** Render `App`, a bare `_$ref` like every production entry, and collect halts. */
  function mountApp(store: ClientExecutionContext): { host: HTMLElement; halts: unknown[] } {
    const halts: unknown[] = [];
    const host = mount(() => createComponent(store._$ref(SHELL) as never, {}));
    try {
      flush();
    } catch (error) {
      halts.push(error);
    }
    disposers.push(() => store.dispose());
    return { host, halts };
  }

  for (const kind of ["Show", "Loading"] as const) {
    it(`gives two root declarations' hosts under a ${kind} at s1 their own identities`, () => {
      const store = installClientExecution();
      const boundary = (decl: SlotId) =>
        kind === "Show"
          ? store._$at(Show as never, site("s1", decl), "show")
          : store._$at(Loading as never, site("s1", decl), "site");
      const source = (name: string) => `
export function ${name}(props) {
  return <div data-decl="${name}"><Boundary when={true}><b data-inner="${name}">in</b></Boundary></div>;
}`;
      store._$define(DRAFT, emit(source("A"), "A", { Boundary: boundary(DRAFT) }));
      store._$define(LABEL, emit(source("B"), "B", { Boundary: boundary(LABEL) }));
      store._$define(
        SHELL,
        emit(
          `
export function Shell(props) {
  return <main><A /><B /></main>;
}`,
          "Shell",
          { A: store._$ref(DRAFT), B: store._$ref(LABEL) },
        ),
      );
      const { host, halts } = mountApp(store);

      expect(halts).toEqual([]);
      expect(host.querySelector('[data-decl="A"] > [data-inner="A"]')).not.toBeNull();
      expect(host.querySelector('[data-decl="B"] > [data-inner="B"]')).not.toBeNull();
    });
  }

  it("keeps a root's nested host across its own patch and leaves the other root's alone", async () => {
    const store = installClientExecution();
    const source = (name: string, text: string) => `
export function ${name}(props) {
  return <div><Show when={true}><b id="${name}-inner">${text}</b></Show></div>;
}`;
    store._$define(
      DRAFT,
      emit(source("a", "a1"), "a", { Show: store._$at(Show as never, site("s1", DRAFT), "show") }),
    );
    store._$define(
      LABEL,
      emit(source("b", "b1"), "b", { Show: store._$at(Show as never, site("s1", LABEL), "show") }),
    );
    store._$define(
      SHELL,
      emit(
        `
export function Shell(props) {
  return <main><A /><B /></main>;
}`,
        "Shell",
        { A: store._$ref(DRAFT), B: store._$ref(LABEL) },
      ),
    );
    const { host, halts } = mountApp(store);
    expect(halts).toEqual([]);
    const a = host.querySelector("#a-inner")!;
    const b = host.querySelector("#b-inner")!;
    (a as HTMLElement).dataset.user = "kept";

    // The body swap keeps A's slot node, so its root and the host under its `<Show>` correspond.
    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(
      DRAFT,
      emit(source("a", "a2"), "a", { Show: store._$at(Show as never, site("s1", DRAFT), "show") }),
    );
    expect(await tx.settled).toEqual({ landed: [DRAFT], failed: [] });
    flush();

    expect(host.querySelector("#a-inner")).toBe(a);
    expect(a.textContent).toBe("a2");
    expect((a as HTMLElement).dataset.user).toBe("kept");
    expect(host.querySelector("#b-inner")).toBe(b);
    expect(b.textContent).toBe("b1");
  });

  /**
   * Client entry: Router places route components without `_$at`. The layout's outlet sits in
   * `<Loading>` (site s2) and/or the whole placement in the entry's `<Errored>` (site s1), so the
   * leaf inherited a site-linked chain and its first host claimed the layout's outlet host.
   */
  for (const outerLink of [false, true])
    for (const innerLoading of [false, true]) {
      it(`mounts a bare route leaf as its own root (Errored above: ${outerLink}, Loading outlet: ${innerLoading})`, () => {
        const store = installClientExecution();
        const errors: unknown[] = [];
        const layoutTemplate = backend.template(`<div data-layout></div>`);
        const outletTemplate = backend.template(`<div data-outlet></div>`);
        const leafTemplate = backend.template(`<p data-leaf></p>`);
        store._$define(DRAFT, (props: { children?: unknown }) => {
          const root = layoutTemplate() as HTMLElement;
          const outlet = () => {
            const node = outletTemplate();
            backend.insert(node, () => props.children);
            return node;
          };
          backend.insert(
            root,
            innerLoading
              ? createComponent(
                  store._$at(Loading as never, site("s2", DRAFT), "site") as never,
                  {
                    get children() {
                      return outlet();
                    },
                  } as never,
                )
              : outlet(),
          );
          return root;
        });
        store._$define(LABEL, () => {
          const node = leafTemplate();
          backend.insert(node, "leaf");
          return node;
        });
        const Layout = store._$ref(DRAFT);
        const Leaf = store._$ref(LABEL);
        const placed = () =>
          createComponent(
            Layout as never,
            {
              get children() {
                return createComponent(Leaf as never, {});
              },
            } as never,
          );
        store._$define(SHELL, () =>
          outerLink
            ? createComponent(
                store._$at(Errored as never, site("s1", SHELL), "site") as never,
                {
                  fallback: (error: () => unknown) => {
                    errors.push(error());
                    return "fallback";
                  },
                  get children() {
                    return placed();
                  },
                } as never,
              )
            : placed(),
        );
        const { host, halts } = mountApp(store);

        expect(halts).toEqual([]);
        expect(errors).toEqual([]);
        expect(host.querySelector("[data-layout] [data-outlet] > [data-leaf]")?.textContent).toBe(
          "leaf",
        );
      });
    }

  /**
   * Plan rows are anchored at the entry's root (the compiler walks only literal `_$at(_$ref(X))`
   * from the entry). A Router-placed panel with its own `<Show>` at the same text is another root.
   * Applied there by text, removing App's `<Show>` removed the panel's `<i>` and the patch reported
   * `landed`; inserting one renamed it away and it expired unclaimed.
   */
  for (const edit of ["remove the entry's Show", "insert a Show before it"] as const) {
    it(`does not apply the entry's rows to a Router-placed root with equal text (${edit})`, async () => {
      const store = installClientExecution();
      store._$define(
        LABEL,
        emit(
          `
export function Panel() {
  return <div><Show when={true}><i id="panel-i">p</i></Show></div>;
}`,
          "Panel",
          { Show: store._$at(Show as never, site("s1", LABEL), "show") },
        ),
      );
      const history = memoryHistory();
      history.set({ value: "/" } as never);
      const Router = createRouter({
        routes: defineRoutes([{ path: "/", component: store._$ref(LABEL) as never }]) as never,
        history,
      } as never);
      const show = (id: string) => store._$at(Show as never, site(id, SHELL), "show");
      const router = (id: string) => store._$at(Router as never, site(id, SHELL), "site");
      store._$define(
        SHELL,
        emit(
          `
export function Shell() {
  return <main><Show when={true}><p id="app-p">a</p></Show><R /></main>;
}`,
          "Shell",
          { Show: show("s1"), R: router("s2") },
        ),
      );
      const { host, halts } = mountApp(store);
      expect(halts).toEqual([]);
      const panel = host.querySelector<HTMLElement>("#panel-i")!;
      panel.dataset.user = "kept";

      const showRows = (from: string, to: string | null) =>
        [true, false].map((branch) =>
          to === null
            ? { path: [{ kind: "show" as const, site: from, branch }], declarationSlot: SHELL }
            : {
                from: [{ kind: "show" as const, site: from, branch }],
                to: [{ kind: "show" as const, site: to, branch }],
                declarationSlot: SHELL,
              },
        );
      const removing = edit === "remove the entry's Show";
      const applicationPlan = removing
        ? {
            renames: [
              {
                from: [{ kind: "site" as const, site: "s2" }],
                to: [{ kind: "site" as const, site: "s1" }],
                declarationSlot: SHELL,
              },
            ],
            disposals: showRows("s1", null) as never,
          }
        : {
            renames: [
              ...showRows("s1", "s2"),
              {
                from: [{ kind: "site" as const, site: "s2" }],
                to: [{ kind: "site" as const, site: "s3" }],
                declarationSlot: SHELL,
              },
            ] as never,
            disposals: [],
          };
      const reports: unknown[] = [];
      const tx = beginPatch(
        { write: [SHELL], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), applicationPlan },
      );
      tx.land(
        SHELL,
        removing
          ? emit(`export function Shell() { return <main><R /></main>; }`, "Shell", {
              R: router("s1"),
            })
          : emit(
              `
export function Shell() {
  return <main><S0 when={true}><em /></S0><Show when={true}><p id="app-p">a</p></Show><R /></main>;
}`,
              "Shell",
              { S0: show("s1"), Show: show("s2"), R: router("s3") },
            ),
      );
      expect(await tx.settled).toEqual({ landed: [SHELL], failed: [] });
      flush();

      expect(reports).toEqual([]);
      expect(host.querySelector("#panel-i")).toBe(panel);
      expect(panel.dataset.user).toBe("kept");
      expect(host.querySelector("#app-p") === null).toBe(removing);
    });
  }

  it("resets an authored Router leaf's nested host when its layout is patched and re-creates it", async () => {
    // Authored Router: its outlet re-creates the leaf when the layout body re-runs. The runtime
    // has no exact route identity for an authored route component (only its position), so the
    // re-created leaf is a fresh root: the patch lands and the leaf's nested state resets. Levelled
    // client route levels carry their match and keep it (`ui-route-navigation.test.tsx`).
    const store = installClientExecution();
    store._$define(
      LABEL,
      emit(
        `
export function Panel() {
  return <div><Show when={true}><input id="panel-i" /></Show></div>;
}`,
        "Panel",
        { Show: store._$at(Show as never, site("s1", LABEL), "show") },
      ),
    );
    const layout = (heading: string) =>
      emit(
        `
export function Layout(props) {
  return <section><h1>${heading}</h1>{props.children}</section>;
}`,
        "Layout",
      );
    store._$define(DRAFT, layout("v1"));
    const history = memoryHistory();
    history.set({ value: "/a/b" } as never);
    const Router = createRouter({
      routes: defineRoutes([
        {
          path: "/a",
          component: store._$ref(DRAFT) as never,
          children: [{ path: "/b", component: store._$ref(LABEL) as never }],
        },
      ]) as never,
      history,
    } as never);
    store._$define(SHELL, () =>
      createComponent(store._$at(Router as never, site("s1", SHELL), "site") as never, {} as never),
    );
    const { host, halts } = mountApp(store);
    expect(halts).toEqual([]);
    const input = host.querySelector<HTMLInputElement>("#panel-i")!;
    input.value = "typed";

    const tx = beginPatch(
      { write: [DRAFT], add: [], remove: [] },
      { store, report: () => undefined, applicationPlan: { renames: [], disposals: [] } },
    );
    tx.land(DRAFT, layout("v2"));
    expect(await tx.settled).toEqual({ landed: [DRAFT], failed: [] });
    flush();

    expect(host.querySelector("h1")?.textContent).toBe("v2");
    const successor = host.querySelector<HTMLInputElement>("#panel-i")!;
    expect(successor).not.toBe(input);
    expect(successor.value).toBe("");
  });

  it("gives simultaneously live bare mounts at one position distinct roots", () => {
    // A layout that renders its children twice, and a list of bare mounts: one position, several
    // live instances. Each is its own root, so none claims another's host.
    const store = installClientExecution();
    store._$define(
      LABEL,
      emit(
        `
export function Panel(props) {
  return <div class="panel"><Show when={true}><i class="inner">{props.label}</i></Show></div>;
}`,
        "Panel",
        { Show: store._$at(Show as never, site("s1", LABEL), "show") },
      ),
    );
    const Panel = store._$ref(LABEL);
    store._$define(
      DRAFT,
      emit(
        `
export function Twice(props) {
  return <section>{props.children}{props.children}</section>;
}`,
        "Twice",
      ),
    );
    store._$define(SHELL, () => [
      createComponent(
        store._$ref(DRAFT) as never,
        {
          get children() {
            return createComponent(Panel as never, { label: "twice" });
          },
        } as never,
      ),
      ["a", "b", "c"].map((label) => createComponent(Panel as never, { label })),
    ]);
    const { host, halts } = mountApp(store);

    expect(halts).toEqual([]);
    expect([...host.querySelectorAll(".panel > .inner")].map((node) => node.textContent)).toEqual([
      "twice",
      "twice",
      "a",
      "b",
      "c",
    ]);
    expect(new Set(host.querySelectorAll(".inner")).size).toBe(5);
  });

  /**
   * A bare mount's root key is fresh per mount, not its position (enclosing chain, declaration,
   * occurrence). Keyed by position, these patches landed with no diagnostic and moved one mount's
   * typed input into another: dropping the first of several calls handed the second the first's
   * input, and a rename of the enclosing `<Show>` was ignored, so the new content took the old
   * content's DOM. A re-created bare mount resets; it never inherits another mount's state.
   */
  describe("re-created bare mounts reset", () => {
    const LIST: SlotId = "app/main.tsx#List";
    const PANEL_SOURCE = `export function Panel(props) { return <div class="panel"><input /><i>{props.label}</i></div>; }`;
    const snapshot = (host: HTMLElement) =>
      [...host.querySelectorAll<HTMLElement>(".panel")].map((panel) => [
        panel.querySelector("i")!.textContent,
        panel.querySelector("input")!.value,
      ]);
    const typeAll = (host: HTMLElement) => {
      for (const panel of host.querySelectorAll<HTMLElement>(".panel")) {
        panel.querySelector("input")!.value = `typed-${panel.querySelector("i")!.textContent}`;
      }
    };
    const showRename = (from: string, to: string) =>
      [true, false].map((branch) => ({
        from: [{ kind: "show" as const, site: from, branch }],
        to: [{ kind: "show" as const, site: to, branch }],
        declarationSlot: SHELL,
      }));
    type Plan = Pick<CurrentClientApplicationPlanV1, "renames" | "disposals">;
    interface Case {
      readonly name: string;
      /** Declares the panel and the entry (and any list) on `store`; returns the patch. */
      readonly setup: (
        store: ClientExecutionContext,
        Panel: unknown,
      ) => {
        readonly slot: SlotId;
        readonly successor: (props: unknown) => unknown;
        readonly plan?: Plan;
      };
      readonly before: readonly (readonly [string, string])[];
      readonly after: readonly (readonly [string, string])[];
    }
    const calls = (labels: string) =>
      `export function Shell() { return <main>{${labels}.map((label) => P({ label }))}</main>; }`;
    const cases: readonly Case[] = [
      {
        name: "direct calls, the first dropped",
        setup: (store, P) => {
          store._$define(SHELL, emit(calls(`["a", "b", "c"]`), "Shell", { P }));
          return { slot: SHELL, successor: emit(calls(`["b", "c"]`), "Shell", { P }) };
        },
        before: [
          ["a", "typed-a"],
          ["b", "typed-b"],
          ["c", "typed-c"],
        ],
        after: [
          ["b", ""],
          ["c", ""],
        ],
      },
      {
        name: "two direct calls, the head dropped",
        setup: (store, P) => {
          const shell = (head: boolean) =>
            emit(
              `export function Shell() {
  return <main>${head ? `{P({ label: "head" })}` : ""}{P({ label: "tail" })}</main>;
}`,
              "Shell",
              { P },
            );
          store._$define(SHELL, shell(true));
          return { slot: SHELL, successor: shell(false) };
        },
        before: [
          ["head", "typed-head"],
          ["tail", "typed-tail"],
        ],
        after: [["tail", ""]],
      },
      {
        name: "bare `_$ref` JSX in Array.map, the first dropped",
        setup: (store, P) => {
          const shell = (labels: string) =>
            emit(
              `export function Shell() { return <main>{${labels}.map((label) => <P label={label} />)}</main>; }`,
              "Shell",
              { P },
            );
          store._$define(SHELL, shell(`["a", "b", "c"]`));
          return { slot: SHELL, successor: shell(`["b", "c"]`) };
        },
        before: [
          ["a", "typed-a"],
          ["b", "typed-b"],
          ["c", "typed-c"],
        ],
        after: [
          ["b", ""],
          ["c", ""],
        ],
      },
      {
        name: "a prop-invoked item per row, the list patched to drop the first",
        setup: (store, P) => {
          const list = (drop: string) =>
            emit(
              `export function List(props) {
  return <ul>{props.items.filter((x) => x !== "${drop}").map((label) => props.item({ label }))}</ul>;
}`,
              "List",
            );
          store._$define(LIST, list("none"));
          store._$define(
            SHELL,
            emit(
              `export function Shell() { return <main><L items={["a", "b", "c"]} item={P} /></main>; }`,
              "Shell",
              { L: store._$at(store._$ref(LIST) as never, site("s1", SHELL), "site"), P },
            ),
          );
          return { slot: LIST, successor: list("a") };
        },
        before: [
          ["a", "typed-a"],
          ["b", "typed-b"],
          ["c", "typed-c"],
        ],
        after: [
          ["b", ""],
          ["c", ""],
        ],
      },
      {
        name: "calls in two `<Show>`s swapped with the swap's renames",
        setup: (store, P) => {
          const show = (id: string) => store._$at(Show as never, site(id, SHELL), "show");
          const shell = (first: string, second: string) =>
            emit(
              `export function Shell() {
  return <main><S1 when={true}>{P({ label: "${first}" })}</S1><S2 when={true}>{P({ label: "${second}" })}</S2></main>;
}`,
              "Shell",
              { P, S1: show("s1"), S2: show("s2") },
            );
          store._$define(SHELL, shell("x", "y"));
          return {
            slot: SHELL,
            successor: shell("y", "x"),
            plan: {
              renames: [...showRename("s1", "s2"), ...showRename("s2", "s1")],
              disposals: [],
            },
          };
        },
        before: [
          ["x", "typed-x"],
          ["y", "typed-y"],
        ],
        after: [
          ["y", ""],
          ["x", ""],
        ],
      },
      {
        name: "a `<Show>` inserted before a call's `<Show>` (renamed s1 -> s2)",
        setup: (store, P) => {
          const show = (id: string) => store._$at(Show as never, site(id, SHELL), "show");
          store._$define(
            SHELL,
            emit(
              `export function Shell() {
  return <main><S1 when={true}>{P({ label: "old" })}</S1></main>;
}`,
              "Shell",
              { P, S1: show("s1") },
            ),
          );
          return {
            slot: SHELL,
            successor: emit(
              `export function Shell() {
  return <main><S1 when={true}>{P({ label: "new" })}</S1><S2 when={true}>{P({ label: "old" })}</S2></main>;
}`,
              "Shell",
              { P, S1: show("s1"), S2: show("s2") },
            ),
            plan: { renames: showRename("s1", "s2"), disposals: [] },
          };
        },
        before: [["old", "typed-old"]],
        after: [
          ["new", ""],
          ["old", ""],
        ],
      },
    ];

    for (const testCase of cases) {
      it(testCase.name, async () => {
        const store = installClientExecution();
        store._$define(LABEL, emit(PANEL_SOURCE, "Panel"));
        const patch = testCase.setup(store, store._$ref(LABEL));
        const { host, halts } = mountApp(store);
        expect(halts).toEqual([]);
        typeAll(host);
        expect(snapshot(host)).toEqual(testCase.before);
        const inputs = new Set(host.querySelectorAll("input"));

        const reports: unknown[] = [];
        const tx = beginPatch(
          { write: [patch.slot], add: [], remove: [] },
          {
            store,
            report: (diagnostic) => reports.push(diagnostic),
            applicationPlan: patch.plan ?? { renames: [], disposals: [] },
          },
        );
        tx.land(patch.slot, patch.successor);
        expect(await tx.settled).toEqual({ landed: [patch.slot], failed: [] });
        flush();

        expect(reports).toEqual([]);
        expect(snapshot(host)).toEqual(testCase.after);
        for (const input of host.querySelectorAll("input")) expect(inputs.has(input)).toBe(false);
      });
    }
  });

  /**
   * A client route level (`ui-route-navigation.ts`) mounts through `mountRouteLevel` with its exact
   * route match, and its root is keyed by that match instead of a fresh counter. The successor its
   * re-run parent creates in a patch reclaims the level's hosts only when it carries the same
   * match, and only one live mount may hold a match.
   */
  describe("route level roots", () => {
    const PANEL_SOURCE = `export function Panel() { return <div class="panel"><input /></div>; }`;
    const shell = (P: unknown, heading: string, matches: readonly string[]) =>
      emit(
        `export function Shell() {
  return <main><h1>${heading}</h1>{matches.map((match) => level(match))}</main>;
}`,
        "Shell",
        {
          matches,
          level: (match: string) =>
            mountRouteLevel(P as object, match, () => createComponent(P as never, {})),
        },
      );

    for (const [name, successorMatch, kept] of [
      [
        "keeps a route level's nested host when its parent is patched and the match is unchanged",
        `["leaf",{"id":"7"}]`,
        true,
      ],
      [
        "resets a route level's nested host when the successor carries a different match",
        `["leaf",{"id":"8"}]`,
        false,
      ],
    ] as const) {
      it(name, async () => {
        const store = installClientExecution();
        store._$define(LABEL, emit(PANEL_SOURCE, "Panel"));
        const P = store._$ref(LABEL);
        store._$define(SHELL, shell(P, "v1", [`["leaf",{"id":"7"}]`]));
        const { host, halts } = mountApp(store);
        expect(halts).toEqual([]);
        const input = host.querySelector("input")!;
        input.value = "typed";

        const reports: unknown[] = [];
        const tx = beginPatch(
          { write: [SHELL], add: [], remove: [] },
          {
            store,
            report: (diagnostic) => reports.push(diagnostic),
            applicationPlan: { renames: [], disposals: [] },
          },
        );
        tx.land(SHELL, shell(P, "v2", [successorMatch]));
        expect(await tx.settled).toEqual({ landed: [SHELL], failed: [] });
        flush();

        expect(reports).toEqual([]);
        expect(host.querySelector("h1")?.textContent).toBe("v2");
        expect(host.querySelector("input") === input).toBe(kept);
        expect(host.querySelector("input")!.value).toBe(kept ? "typed" : "");
      });
    }

    it("fails a second live mount of one route match closed with KST_SITE_IDENTITY_CORRESPONDENCE_INVALID", () => {
      // A level with no host of its own: no host claim collides, so the registry's live claim is
      // what refuses the second mount.
      const store = installClientExecution();
      store._$define(LABEL, () => "level");
      const P = store._$ref(LABEL);
      store._$define(SHELL, shell(P, "v1", [`["leaf",{"id":"7"}]`, `["leaf",{"id":"7"}]`]));
      let thrown: unknown;
      try {
        thrown = mountApp(store).halts[0];
      } catch (error) {
        thrown = error;
      }

      // The halt wraps the coded error as its cause.
      const coded = thrown instanceof ClientExecutionError ? thrown : (thrown as Error).cause;
      expect(coded).toBeInstanceOf(ClientExecutionError);
      expect((coded as ClientExecutionError).code).toBe(KST_SITE_IDENTITY_CORRESPONDENCE_INVALID);
      expect((coded as ClientExecutionError).params).toEqual({
        reason: "host-slot-collision",
        count: "1",
      });
    });

    it("gives two live mounts of different matches their own roots", () => {
      const store = installClientExecution();
      store._$define(LABEL, emit(PANEL_SOURCE, "Panel"));
      const P = store._$ref(LABEL);
      store._$define(SHELL, shell(P, "v1", [`["leaf",{"id":"7"}]`, `["leaf",{"id":"8"}]`]));
      const { host, halts } = mountApp(store);

      expect(halts).toEqual([]);
      expect(new Set(host.querySelectorAll("input")).size).toBe(2);
    });
  });

  it("mounts the nested route components of an authored Router placed through `_$at` as roots", () => {
    const store = installClientExecution();
    const layoutTemplate = backend.template(`<div data-layout></div>`);
    const leafTemplate = backend.template(`<p data-leaf></p>`);
    store._$define(DRAFT, (props: { children?: unknown }) => {
      const root = layoutTemplate() as HTMLElement;
      backend.insert(root, () => props.children);
      return root;
    });
    store._$define(LABEL, () => {
      const node = leafTemplate();
      backend.insert(node, "leaf");
      return node;
    });
    const history = memoryHistory();
    history.set({ value: "/a/b" } as never);
    const Router = createRouter({
      routes: defineRoutes([
        {
          path: "/a",
          component: store._$ref(DRAFT) as never,
          children: [{ path: "/b", component: store._$ref(LABEL) as never }],
        },
      ]) as never,
      history,
    } as never);
    store._$define(SHELL, () =>
      createComponent(store._$at(Router as never, site("s1", SHELL), "site") as never, {} as never),
    );
    const { host, halts } = mountApp(store);

    expect(halts).toEqual([]);
    expect(host.querySelector("[data-layout] > [data-leaf]")?.textContent).toBe("leaf");
  });
});

describe("library selection", () => {
  it("puts the client wrapper on the library's own template export", async () => {
    // Same encoder swap `runtime-shim.test.tsx` uses: the bundle is built with node bytes while the
    // suite runs under jsdom.
    const nodeEncoding = await import("node:util");
    const browserEncoder = globalThis.TextEncoder;
    const browserDecoder = globalThis.TextDecoder;
    const browserBytes = globalThis.Uint8Array;
    let source: string;
    try {
      globalThis.TextEncoder = nodeEncoding.TextEncoder;
      globalThis.TextDecoder = nodeEncoding.TextDecoder as typeof TextDecoder;
      globalThis.Uint8Array = new nodeEncoding.TextEncoder().encode("")
        .constructor as typeof Uint8Array;
      const library = await buildClientLibrary({
        dev: true,
        inputs: await clientLibraryAssemblyFixture(),
      });
      source = new nodeEncoding.TextDecoder().decode(library.bytes);
    } finally {
      globalThis.TextEncoder = browserEncoder;
      globalThis.TextDecoder = browserDecoder;
      globalThis.Uint8Array = browserBytes;
    }
    // The owner is in the bundle, and the exported `template` is the wrapper's, not the star
    // export's — an explicit named export overrides `export * from "@solidjs/web"`.
    const exported = /export\s*\{[\s\S]*?\};?\s*$/.exec(source.trimEnd());
    expect(exported, "library bundle has no export list").not.toBeNull();
    // Resolve each wrapped name to the local the bundle actually exports, then prove that local is
    // the WRAPPER's declaration. Matching `template as template` would pass on the star export.
    const localOf = (name: string): string => {
      const bound = new RegExp(`([A-Za-z0-9_$]+)\\s+as\\s+${name}\\b`).exec(exported![0]);
      expect(bound, `library does not export ${name} under a distinct local`).not.toBeNull();
      return bound![1]!;
    };
    const body = (local: string): string => {
      const decl = new RegExp(`function ${local}\\([\\s\\S]{0,600}?\\n\\}`).exec(source);
      expect(decl, `no declaration for ${local}`).not.toBeNull();
      return decl![0];
    };
    expect(body(localOf("template"))).toMatch(/stableClone/);
    for (const op of ["className", "setAttribute", "setAttributeNS", "setProperty", "style"]) {
      expect(body(localOf(op)), op).toMatch(/isManagedHost/);
    }
    expect(body(localOf("spread"))).toMatch(/insert/);
    // Both composition helpers must resolve to the wrappers. The upstream `spread` closes over
    // its own `insert`, so selecting only the explicit insert export still loses spread children.
    const insertBound = /([A-Za-z0-9_$]+)\s+as\s+insert\b/.exec(exported![0]);
    expect(insertBound, "library does not explicitly bind insert").not.toBeNull();
    expect(body(insertBound![1]!)).toMatch(/noteInsert/);
  }, 60_000);
});

type PlanOps = Pick<CurrentClientApplicationPlanV1, "renames" | "disposals">;

describe("stable host site migration", () => {
  function roster(over: Partial<PlanOps> = {}): PlanOps {
    return { renames: [], disposals: [], ...over };
  }

  function inner(id: string): (props: unknown) => unknown {
    return hostScoped(
      emit(
        `
export function One(props) {
  return <div id="${id}">x</div>;
}`,
        "One",
      ),
    );
  }

  function liveAt(
    chain: readonly string[],
    store = installClientExecution(),
    slot: SlotId = DRAFT,
  ): ClientExecutionContext {
    // Mount one host at an exact chain by rendering a declaration wrapped at that site.
    store._$define(
      slot,
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="one">x</div>;
}`,
          "One",
        ),
      ),
    );
    let component = store._$at(
      store._$ref(slot),
      site(chain[chain.length - 1]!, slot),
      "site",
    ) as never;
    for (let i = chain.length - 2; i >= 0; i -= 1) {
      const inner = component;
      const outer = store._$at(
        ((props: unknown) => createComponent(inner, props as never)) as never,
        site(chain[i]!, slot),
        "site",
      );
      component = outer as never;
    }
    mount(() => createComponent(component, {}));
    flush();
    disposers.push(() => store.dispose());
    return store;
  }

  it("renames a host chain through the same rewriteChain occupancy keys use", () => {
    liveAt(["s2"]);
    expect(stableHostCount()).toBe(1);
    const target = roster({
      renames: [
        {
          declarationSlot: DRAFT,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s3" }],
        },
      ],
    });
    const plan = planHostMigration(target);
    expect(plan.moves).toEqual([{ from: "s2", to: "s3" }]);
    expect(plan.refusals).toEqual([]);
    expect(plan.collisions).toEqual([]);

    const node = stableHostAt(["s2"], 0);
    expect(node).toBeDefined();
    expect(applyHostMigration(target, plan)).toBe(true);
    // The host moved with its site, and moved WITHOUT touching the node.
    expect(stableHostAt(["s2"], 0)).toBeUndefined();
    expect(stableHostAt(["s3"], 0)).toBe(node);
    expect(stableHostCount()).toBe(1);
  });

  it("refuses a collision and installs nothing", () => {
    const store = installClientExecution();
    liveAt(["s2"], store, DRAFT);
    liveAt(["s3"], store, LABEL);
    expect(stableHostCount()).toBe(2);
    const target = roster({
      renames: [
        {
          declarationSlot: DRAFT,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s3" }],
        },
      ],
    });
    const plan = planHostMigration(target);
    expect(plan.collisions).toEqual([{ from: "s2", to: "s3" }]);
    expect(applyHostMigration(target, plan)).toBe(false);
    // Last-good is untouched: both chains still own their host.
    expect(stableHostCount()).toBe(2);
    expect(planHostMigration(roster()).moves).toEqual([]);
  });

  it("disposes a removed site's hosts exactly once", () => {
    liveAt(["s2"]);
    const before = disposedHostCount();
    const target = roster({
      disposals: [{ declarationSlot: DRAFT, path: [{ kind: "site", site: "s2" }] }],
    });
    const plan = planHostMigration(target);
    expect(plan.disposed).toEqual(["s2"]);
    expect(applyHostMigration(target, plan)).toBe(true);
    expect(disposedHostCount()).toBe(before + 1);
    expect(stableHostCount()).toBe(0);
    // Applying the same plan again is not a second disposal.
    expect(applyHostMigration(target, planHostMigration(target))).toBe(true);
    expect(disposedHostCount()).toBe(before + 1);
  });

  it("disposes a chain and renames another onto that target without overwriting", () => {
    const store = installClientExecution();
    liveAt(["s1"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    const nodeA = stableHostAt(["s1"], 0);
    const nodeB = stableHostAt(["s2"], 0);
    expect(nodeA).toBeDefined();
    expect(nodeB).toBeDefined();
    const before = disposedHostCount();
    const target = roster({
      disposals: [{ declarationSlot: DRAFT, path: [{ kind: "site", site: "s1" }] }],
      renames: [
        {
          declarationSlot: LABEL,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    const plan = planHostMigration(target, store);
    expect(plan.collisions).toEqual([]);
    expect(plan.disposed).toEqual(["s1"]);
    expect(plan.moves).toEqual([{ from: "s2", to: "s1" }]);
    expect(applyHostMigration(target, plan, store)).toBe(true);
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(stableHostAt(["s2"], 0)).toBeUndefined();
    expect(disposedHostCount()).toBe(before + 1);
  });

  it("inverts a host dispose+rename on journal rollback and commits parked disposal", () => {
    const store = installClientExecution();
    liveAt(["s1"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    const nodeA = stableHostAt(["s1"], 0);
    const nodeB = stableHostAt(["s2"], 0);
    const before = disposedHostCount();
    const target = roster({
      disposals: [{ declarationSlot: DRAFT, path: [{ kind: "site", site: "s1" }] }],
      renames: [
        {
          declarationSlot: LABEL,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    const journal = createMigrationJournal();
    const plan = planHostMigration(target, store);
    expect(applyHostMigration(target, plan, store, journal)).toBe(true);
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(stableHostAt(["s2"], 0)).toBeUndefined();
    expect(disposedHostCount()).toBe(before);
    journal.rollback();
    expect(stableHostAt(["s1"], 0)).toBe(nodeA);
    expect(stableHostAt(["s2"], 0)).toBe(nodeB);
    expect(disposedHostCount()).toBe(before);

    const commitJournal = createMigrationJournal();
    expect(applyHostMigration(target, planHostMigration(target, store), store, commitJournal)).toBe(
      true,
    );
    commitJournal.commit();
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(disposedHostCount()).toBe(before + 1);
    commitJournal.rollback();
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(disposedHostCount()).toBe(before + 1);
  });

  it("keeps the shifted host through beginPatch dispose+rename", async () => {
    const store = installClientExecution();
    const inner = (id: string) =>
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="${id}">x</div>;
}`,
          "One",
        ),
      );
    store._$define(DRAFT, inner("a"));
    store._$define(LABEL, inner("b"));
    store._$define(MARKER, () => [
      createComponent(store._$at(store._$ref(DRAFT), site("s1", MARKER), "site") as never, {}),
      createComponent(store._$at(store._$ref(LABEL), site("s2", MARKER), "site") as never, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(MARKER) as never, {}));
    flush();
    const nodeA = host.querySelector("#a");
    const nodeB = host.querySelector("#b");
    expect(stableHostAt(["s1"], 0)).toBe(nodeA);
    expect(stableHostAt(["s2"], 0)).toBe(nodeB);
    const before = disposedHostCount();
    const sites = roster({
      disposals: [{ declarationSlot: MARKER, path: [{ kind: "site", site: "s1" }] }],
      renames: [
        {
          declarationSlot: MARKER,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    const tx = beginPatch(
      { write: [MARKER], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    tx.land(MARKER, () =>
      createComponent(store._$at(store._$ref(LABEL), site("s1", MARKER), "site") as never, {}),
    );
    await tx.settled;
    flush();
    expect(host.querySelector("#b")).toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(Object.is(stableHostAt(["s1"], 0), nodeB)).toBe(true);
    expect(stableHostAt(["s2"], 0)).toBeUndefined();
    expect(disposedHostCount()).toBe(before + 1);
    expect(host.querySelector("#a")).toBeNull();
  });

  it("does not resurrect a never-reclaimed migrate after an authoritative successor returns null", async () => {
    const store = installClientExecution();
    const inner = (id: string) =>
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="${id}">x</div>;
}`,
          "One",
        ),
      );
    store._$define(DRAFT, inner("a"));
    store._$define(LABEL, inner("b"));
    store._$define(MARKER, () => [
      createComponent(store._$at(store._$ref(DRAFT), site("s1", MARKER), "site") as never, {}),
      createComponent(store._$at(store._$ref(LABEL), site("s2", MARKER), "site") as never, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(MARKER) as never, {}));
    flush();
    const nodeB = host.querySelector("#b");
    expect(stableHostAt(["s2"], 0)).toBe(nodeB);
    const sites = roster({
      disposals: [{ declarationSlot: MARKER, path: [{ kind: "site", site: "s1" }] }],
      renames: [
        {
          declarationSlot: MARKER,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    const gone = beginPatch(
      { write: [MARKER], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    gone.land(MARKER, () => null);
    await gone.settled;
    flush();
    expect(host.querySelector("#b")).toBeNull();
    expect(host.querySelector("#a")).toBeNull();

    const restore = beginPatch(
      { write: [MARKER], add: [], remove: [] },
      { store, report: () => undefined },
    );
    restore.land(MARKER, () =>
      createComponent(store._$at(store._$ref(LABEL), site("s1", MARKER), "site") as never, {}),
    );
    await restore.settled;
    flush();
    const restored = host.querySelector("#b");
    expect(restored).not.toBeNull();
    expect(restored).not.toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(restored);
    expect(restored!.isConnected).toBe(true);
    expect(nodeB!.isConnected).toBe(false);
  });

  it("does not let an unrelated close consume a migrate reclaim or remount its identity", async () => {
    const store = installClientExecution();
    const inner = (id: string) =>
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="${id}">x</div>;
}`,
          "One",
        ),
      );
    store._$define(DRAFT, inner("a"));
    store._$define(LABEL, inner("b"));
    store._$define(NESTED, inner("side"));
    store._$define(MARKER, () => [
      createComponent(store._$at(store._$ref(DRAFT), site("s1", MARKER), "site") as never, {}),
      createComponent(store._$at(store._$ref(LABEL), site("s2", MARKER), "site") as never, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(MARKER) as never, {}));
    const Side = store._$at(store._$ref(NESTED), site("s9", NESTED), "site");
    const sideHost = mount(() => createComponent(Side as never, {}));
    flush();
    const nodeB = host.querySelector("#b");
    const sideNode = sideHost.querySelector("#side");
    expect(sideNode).not.toBeNull();
    const sites = roster({
      disposals: [{ declarationSlot: MARKER, path: [{ kind: "site", site: "s1" }] }],
      renames: [
        {
          declarationSlot: MARKER,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    const gone = beginPatch(
      { write: [MARKER], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    gone.land(MARKER, () => null);
    await gone.settled;
    flush();

    enterHostRender();
    exitHostRender();
    enterHostRender();
    exitHostRender();
    expect(sideHost.querySelector("#side")).toBe(sideNode);
    expect(stableHostAt(["s9"], 0)).toBe(sideNode);

    const sidePatch = beginPatch(
      { write: [NESTED], add: [], remove: [] },
      { store, report: () => undefined },
    );
    sidePatch.land(NESTED, inner("side"));
    await sidePatch.settled;
    flush();
    expect(sideHost.querySelector("#side")).toBe(sideNode);
    expect(stableHostAt(["s9"], 0)).toBe(sideNode);

    const restore = beginPatch(
      { write: [MARKER], add: [], remove: [] },
      { store, report: () => undefined },
    );
    restore.land(MARKER, () =>
      createComponent(store._$at(store._$ref(LABEL), site("s1", MARKER), "site") as never, {}),
    );
    await restore.settled;
    flush();
    const restored = host.querySelector("#b");
    expect(restored).not.toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(restored);
    expect(sideHost.querySelector("#side")).toBe(sideNode);
  });

  it("restores the exact predecessor host node after a generic dispose+rename apply throw", () => {
    const store = installClientExecution();
    liveAt(["s1"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    const nodeA = stableHostAt(["s1"], 0);
    const nodeB = stableHostAt(["s2"], 0);
    const before = disposedHostCount();
    let reads = 0;
    const sites = {
      version: 1 as const,
      disposals: [{ declarationSlot: DRAFT, path: [{ kind: "site" as const, site: "s1" }] }],
      renames: [
        {
          declarationSlot: LABEL,
          from: [{ kind: "site" as const, site: "s2" }],
          get to() {
            reads += 1;
            if (reads >= 2) throw new Error("hostile to");
            return [{ kind: "site" as const, site: "s1" }];
          },
        },
      ],
    };
    let thrown: unknown;
    try {
      beginPatch(
        { write: [DRAFT, LABEL], add: [], remove: [] },
        {
          store,
          applicationPlan: sites,
          report: () => undefined,
        },
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect(stableHostAt(["s1"], 0)).toBe(nodeA);
    expect(stableHostAt(["s2"], 0)).toBe(nodeB);
    expect(Object.is(stableHostAt(["s1"], 0), nodeA)).toBe(true);
    expect(disposedHostCount()).toBe(before);
  });

  it("restores exact host identity after a mid-apply throw", () => {
    const store = installClientExecution();
    liveAt(["s0"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    liveAt(["s4"], store, MARKER);
    const n0 = stableHostAt(["s0"], 0);
    const n2 = stableHostAt(["s2"], 0);
    const n4 = stableHostAt(["s4"], 0);
    let reads = 0;
    const sites = {
      version: 1 as const,
      renames: [
        {
          declarationSlot: LABEL,
          from: [{ kind: "site" as const, site: "s2" }],
          to: [{ kind: "site" as const, site: "s3" }],
        },
        {
          declarationSlot: MARKER,
          from: [{ kind: "site" as const, site: "s4" }],
          get to() {
            reads += 1;
            if (reads >= 2) throw new Error("hostile to");
            return [{ kind: "site" as const, site: "s5" }];
          },
        },
      ],
      disposals: [],
    };
    let thrown: unknown;
    try {
      beginPatch(
        { write: [LABEL, MARKER], add: [], remove: [] },
        { store, applicationPlan: sites, report: () => undefined },
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect(stableHostAt(["s0"], 0)).toBe(n0);
    expect(stableHostAt(["s2"], 0)).toBe(n2);
    expect(stableHostAt(["s4"], 0)).toBe(n4);
    expect(Object.is(stableHostAt(["s4"], 0), n4)).toBe(true);
    expect(stableHostAt(["s3"], 0)).toBeUndefined();
    expect(stableHostAt(["s5"], 0)).toBeUndefined();
  });

  it("refuses a non-disposal host collision with KST_SITE_IDENTITY_CORRESPONDENCE_INVALID before mutation", () => {
    const store = installClientExecution();
    liveAt(["s1"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    const nodeA = stableHostAt(["s1"], 0);
    const nodeB = stableHostAt(["s2"], 0);
    const sites = roster({
      renames: [
        {
          declarationSlot: LABEL,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    let thrown: unknown;
    try {
      beginPatch(
        { write: [LABEL], add: [], remove: [] },
        { store, applicationPlan: sites, report: () => undefined },
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_SITE_IDENTITY_CORRESPONDENCE_INVALID);
    expect((thrown as ClientExecutionError).params.reason).toBe("site-rename-collision");
    expect(stableHostAt(["s1"], 0)).toBe(nodeA);
    expect(stableHostAt(["s2"], 0)).toBe(nodeB);
  });

  it("expires a never-claimed migrate at this patch's settle, not a later beginPatch", async () => {
    const store = installClientExecution();
    const inner = (id: string) =>
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="${id}">x</div>;
}`,
          "One",
        ),
      );
    store._$define(DRAFT, inner("a"));
    store._$define(LABEL, inner("b"));
    store._$define(MARKER, () => [
      createComponent(store._$at(store._$ref(DRAFT), site("s1", MARKER), "site") as never, {}),
      createComponent(store._$at(store._$ref(LABEL), site("s2", MARKER), "site") as never, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(MARKER) as never, {}));
    flush();
    const nodeB = host.querySelector("#b");
    const sites = roster({
      disposals: [{ declarationSlot: MARKER, path: [{ kind: "site", site: "s1" }] }],
      renames: [
        {
          declarationSlot: MARKER,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    const gone = beginPatch(
      { write: [MARKER], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    gone.land(MARKER, () => null);
    await gone.settled;
    flush();
    expect(host.querySelector("#b")).toBeNull();
    expect(stableHostAt(["s1"], 0)).toBeUndefined();
    expect(stableHostAt(["s2"], 0)).toBeUndefined();

    const restoredHost = mount(() =>
      createComponent(store._$at(store._$ref(LABEL), site("s1", MARKER), "site") as never, {}),
    );
    flush();
    const restored = restoredHost.querySelector("#b");
    expect(restored).not.toBeNull();
    expect(restored).not.toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(restored);
    expect(nodeB!.isConnected).toBe(false);
  });

  it("does not let an overlapping beginPatch expire another patch's migrate reclaim", async () => {
    const store = installClientExecution();
    const inner = (id: string) =>
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="${id}">x</div>;
}`,
          "One",
        ),
      );
    store._$define(DRAFT, inner("a"));
    store._$define(LABEL, inner("b"));
    store._$define(NESTED, inner("side"));
    store._$define(MARKER, () => [
      createComponent(store._$at(store._$ref(DRAFT), site("s1", MARKER), "site") as never, {}),
      createComponent(store._$at(store._$ref(LABEL), site("s2", MARKER), "site") as never, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(MARKER) as never, {}));
    const sideHost = mount(() =>
      createComponent(store._$at(store._$ref(NESTED), site("s9", NESTED), "site") as never, {}),
    );
    flush();
    const nodeB = host.querySelector("#b");
    const sideNode = sideHost.querySelector("#side");
    const sites = roster({
      disposals: [{ declarationSlot: MARKER, path: [{ kind: "site", site: "s1" }] }],
      renames: [
        {
          declarationSlot: MARKER,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    const migrate = beginPatch(
      { write: [MARKER], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    const side = beginPatch(
      { write: [NESTED], add: [], remove: [] },
      { store, report: () => undefined },
    );
    side.land(NESTED, inner("side"));
    await side.settled;
    flush();
    expect(sideHost.querySelector("#side")).toBe(sideNode);

    migrate.land(MARKER, () =>
      createComponent(store._$at(store._$ref(LABEL), site("s1", MARKER), "site") as never, {}),
    );
    await migrate.settled;
    flush();
    expect(host.querySelector("#b")).toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(sideHost.querySelector("#side")).toBe(sideNode);
  });

  it("does not let a later overlapping settle expire a committed migrate before its successor claims", async () => {
    const store = installClientExecution();
    const inner = (id: string) =>
      hostScoped(
        emit(
          `
export function One(props) {
  return <div id="${id}">x</div>;
}`,
          "One",
        ),
      );
    store._$define(DRAFT, inner("a"));
    store._$define(LABEL, inner("b"));
    store._$define(NESTED, inner("side"));
    store._$define(MARKER, () => [
      createComponent(store._$at(store._$ref(DRAFT), site("s1", MARKER), "site") as never, {}),
      createComponent(store._$at(store._$ref(LABEL), site("s2", MARKER), "site") as never, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(MARKER) as never, {}));
    const sideHost = mount(() =>
      createComponent(store._$at(store._$ref(NESTED), site("s9", NESTED), "site") as never, {}),
    );
    flush();
    const nodeB = host.querySelector("#b");
    const sideNode = sideHost.querySelector("#side");
    const sites = roster({
      disposals: [{ declarationSlot: MARKER, path: [{ kind: "site", site: "s1" }] }],
      renames: [
        {
          declarationSlot: MARKER,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
    });
    const migrate = beginPatch(
      { write: [MARKER], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    migrate.land(MARKER, () =>
      createComponent(store._$at(store._$ref(LABEL), site("s1", MARKER), "site") as never, {}),
    );
    const side = beginPatch(
      { write: [NESTED], add: [], remove: [] },
      { store, report: () => undefined },
    );
    side.land(NESTED, inner("side"));
    await side.settled;
    flush();
    await migrate.settled;
    flush();
    expect(host.querySelector("#b")).toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(sideHost.querySelector("#side")).toBe(sideNode);
  });

  it("restores the exact predecessor host when rollback hits a reminted vacated source", async () => {
    const store = installClientExecution();
    store._$define(DRAFT, inner("a"));
    store._$define(NESTED, inner("side"));
    store._$define(MARKER, () =>
      createComponent(store._$at(store._$ref(DRAFT), site("s1", MARKER), "site") as never, {}),
    );
    const host = mount(() => createComponent(store._$ref(MARKER) as never, {}));
    const sideHost = mount(() =>
      createComponent(store._$at(store._$ref(NESTED), site("s9", NESTED), "site") as never, {}),
    );
    flush();
    const original = host.querySelector("#a");
    const sideNode = sideHost.querySelector("#side");
    expect(original).not.toBeNull();
    expect(stableHostAt(["s1"], 0)).toBe(original);

    const sites = roster({
      renames: [
        {
          declarationSlot: MARKER,
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s2" }],
        },
      ],
    });
    const tx = beginPatch(
      { write: [MARKER, NESTED], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    tx.land(MARKER, () => [
      createComponent(store._$at(store._$ref(DRAFT), site("s1", MARKER), "site") as never, {}),
      createComponent(store._$at(store._$ref(DRAFT), site("s2", MARKER), "site") as never, {}),
    ]);
    flush();
    const remint = stableHostAt(["s1"], 0);
    tx.fail(NESTED, new LoaderFailure(NESTED, "<delta>", "<delta>", "shape"));
    await tx.settled;
    flush();

    expect(stableHostAt(["s1"], 0)).toBe(original);
    expect(stableHostAt(["s2"], 0)).toBeUndefined();
    expect(host.querySelector("#a")).toBe(original);
    expect(sideHost.querySelector("#side")).toBe(sideNode);
    expect(original?.isConnected).toBe(true);
    expect(remint === original || remint?.isConnected !== true).toBe(true);
    expect([...host.querySelectorAll("#a")]).toEqual([original]);
  });

  it("keeps an unlanded write-set sibling's host through land-flush-fail", async () => {
    const store = installClientExecution();
    store._$define(DRAFT, inner("a"));
    store._$define(NESTED, inner("side"));
    const hostA = mount(() =>
      createComponent(store._$at(store._$ref(DRAFT), site("s1", DRAFT), "site") as never, {}),
    );
    const hostB = mount(() =>
      createComponent(store._$at(store._$ref(NESTED), site("s9", NESTED), "site") as never, {}),
    );
    flush();
    const nodeA = hostA.querySelector("#a");
    const nodeB = hostB.querySelector("#side");
    const tx = beginPatch(
      { write: [DRAFT, NESTED], add: [], remove: [] },
      { store, report: () => undefined },
    );
    expect(hostB.querySelector("#side")).toBe(nodeB);
    expect(stableHostAt(["s9"], 0)).toBe(nodeB);
    tx.land(DRAFT, inner("a"));
    expect(hostB.querySelector("#side")).toBe(nodeB);
    flush();
    expect(hostB.querySelector("#side")).toBe(nodeB);
    expect(stableHostAt(["s9"], 0)).toBe(nodeB);
    tx.fail(NESTED, new LoaderFailure(NESTED, "<delta>", "<delta>", "shape"));
    expect(hostB.querySelector("#side")).toBe(nodeB);
    await tx.settled;
    expect(hostB.querySelector("#side")).toBe(nodeB);
    flush();
    expect(hostA.querySelector("#a")).toBe(nodeA);
    expect(hostB.querySelector("#side")).toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(nodeA);
    expect(stableHostAt(["s9"], 0)).toBe(nodeB);
  });

  function throwOnRemove(target: Node, fail: () => void): void {
    const proto = Node.prototype;
    const original = proto.removeChild;
    let fired = false;
    proto.removeChild = function (this: Node, child: Node) {
      if (!fired && child === target) {
        fired = true;
        fail();
      }
      return original.call(this, child);
    } as typeof proto.removeChild;
    disposers.push(() => {
      proto.removeChild = original;
    });
  }

  it("early parked-dispose throw still disposes later parked host records", () => {
    const store = installClientExecution();
    liveAt(["s1"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    const nodeA = stableHostAt(["s1"], 0)!;
    const nodeB = stableHostAt(["s2"], 0)!;
    const before = disposedHostCount();
    const target = roster({
      disposals: [
        { declarationSlot: DRAFT, path: [{ kind: "site", site: "s1" }] },
        { declarationSlot: LABEL, path: [{ kind: "site", site: "s2" }] },
      ],
    });
    const journal = createMigrationJournal();
    expect(applyHostMigration(target, planHostMigration(target, store), store, journal)).toBe(true);
    throwOnRemove(nodeA, () => {
      throw new Error("early-host-dispose");
    });
    let thrown: unknown;
    try {
      journal.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("early-host-dispose");
    expect(stableHostAt(["s1"], 0)).toBeUndefined();
    expect(stableHostAt(["s2"], 0)).toBeUndefined();
    expect(disposedHostCount()).toBe(before + 2);
    expect(nodeB.isConnected).toBe(false);
  });

  it("early restore throw still restores later parked host states", () => {
    const store = installClientExecution();
    liveAt(["s1"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    const origA = stableHostAt(["s1"], 0)!;
    const origB = stableHostAt(["s2"], 0)!;
    const target = roster({
      disposals: [
        { declarationSlot: DRAFT, path: [{ kind: "site", site: "s1" }] },
        { declarationSlot: LABEL, path: [{ kind: "site", site: "s2" }] },
      ],
    });
    const journal = createMigrationJournal();
    expect(applyHostMigration(target, planHostMigration(target, store), store, journal)).toBe(true);
    liveAt(["s1"], store, NESTED);
    liveAt(["s2"], store, MARKER);
    const remintA = stableHostAt(["s1"], 0)!;
    expect(remintA).not.toBe(origA);
    throwOnRemove(remintA, () => {
      throw new Error("early-host-restore");
    });
    let thrown: unknown;
    try {
      journal.rollback();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("early-host-restore");
    expect(stableHostAt(["s1"], 0)).toBe(origA);
    expect(stableHostAt(["s2"], 0)).toBe(origB);
    expect(origA.isConnected).toBe(true);
    expect(origB.isConnected).toBe(true);
  });

  it("early expire throw still expires later awaiting-reclaim host records", () => {
    const store = installClientExecution();
    liveAt(["s1"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    const nodeA = stableHostAt(["s1"], 0)!;
    const nodeB = stableHostAt(["s2"], 0)!;
    const before = disposedHostCount();
    const target = roster({
      renames: [
        {
          declarationSlot: DRAFT,
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s3" }],
        },
        {
          declarationSlot: LABEL,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s4" }],
        },
      ],
    });
    const journal = createMigrationJournal();
    expect(applyHostMigration(target, planHostMigration(target, store), store, journal)).toBe(true);
    journal.commit();
    throwOnRemove(nodeA, () => {
      throw new Error("early-host-expire");
    });
    let thrown: unknown;
    try {
      expireUnclaimedHostMovesAfterReveal(store, journal);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("early-host-expire");
    expect(stableHostAt(["s3"], 0)).toBeUndefined();
    expect(stableHostAt(["s4"], 0)).toBeUndefined();
    expect(disposedHostCount()).toBe(before + 2);
    expect(nodeB.isConnected).toBe(false);
  });

  it("permanent halt during parked host dispose aborts without disposing later records", () => {
    const store = installClientExecution();
    liveAt(["s1"], store, DRAFT);
    liveAt(["s2"], store, LABEL);
    const nodeA = stableHostAt(["s1"], 0)!;
    const nodeB = stableHostAt(["s2"], 0)!;
    const before = disposedHostCount();
    const target = roster({
      disposals: [
        { declarationSlot: DRAFT, path: [{ kind: "site", site: "s1" }] },
        { declarationSlot: LABEL, path: [{ kind: "site", site: "s2" }] },
      ],
    });
    const journal = createMigrationJournal();
    expect(applyHostMigration(target, planHostMigration(target, store), store, journal)).toBe(true);
    throwOnRemove(nodeA, () => {
      throwPermanentReactiveHalt();
    });
    let thrown: unknown;
    try {
      journal.commit();
    } catch (error) {
      thrown = error;
    }
    expect(isPermanentReactiveHalt(thrown)).toBe(true);
    expect(disposedHostCount()).toBe(before + 1);
    expect(nodeB.isConnected).toBe(true);
  });
});
