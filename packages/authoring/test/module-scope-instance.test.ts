// @vitest-environment jsdom
//
// Prove, on the real pipeline, how the compiled client runs module-level state and JavaScript
// forms. Every case compiles authored TSX through the real normalizer, roster producer and
// compiler, runs the cold module on the production store, and drives the rendered DOM.
//
// One bounded substitution, the same one `runtime-signal-seam.test.ts` documents: emitted backend
// names bind to the vendored browser build `packages/solid-kernel/web/web.js`.
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "node:util";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createComponent,
  createContext,
  createSignal,
  flush,
  resetErrorHalt,
  useContext,
  type Component,
} from "solid-js";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules, type ProjectSource } from "@karst/nf-transform";
import type { SlotId } from "@karst/atlas";

import { clientInputForRevision } from "../../client-compiler/src/compile/client-input";
import { emitRevision } from "../../client-compiler/src/compile/emit-revision";
import { materializeClientLinkCompositionV1 } from "../../client-compiler/src/compile/emit-revision-core";
import * as webBackend from "../../solid-kernel/web/web.js";
import { resetChildOwners } from "../../client-runtime/src/image/child-owner";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import { clearSiteTables, setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import { clearStableHosts } from "../../client-runtime/src/image/stable-host";

import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { deriveProject } from "../src/project-derive";
import { scheduleInvalidationV1 } from "../src/project-revision-preparer";
import {
  constructResolutionQueryV1,
  edgesForResolutionQuery,
} from "../src/project-resolution-index";
import { clientEcosystemBuilderFixture } from "./fixtures";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

// jsdom installs realm-local typed-array constructors while esbuild's native TextEncoder returns
// Node-realm bytes; keep the compile lane on Node's pair (as the seam test does).
Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: NodeTextEncoder });
Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: NodeTextDecoder });
Object.defineProperty(globalThis, "Uint8Array", {
  configurable: true,
  value: new NodeTextEncoder().encode("").constructor,
});

const backendOps = webBackend as unknown as Record<string, unknown>;
const libraryOps: Record<string, unknown> = { createSignal, createContext, useContext };

/** Evaluate one emitted ESM module (cold image or delta) and return its default initializer. */
function loadModule(bytes: Uint8Array): (client: ClientExecutionContext) => void {
  let code = new NodeTextDecoder().decode(bytes);
  const imports = [...code.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";?\n/gmu)];
  if (imports.length > 1) {
    throw new Error(`emitted module has ${imports.length} import lines, expected at most one`);
  }
  const names: string[] = [];
  const values: unknown[] = [];
  for (const clause of (imports[0]?.[1] ?? "").split(",").filter(Boolean)) {
    const [imported, local] = clause.trim().split(/\s+as\s+/u);
    const op = backendOps[imported!] ?? libraryOps[imported!];
    if (typeof op !== "function") {
      throw new Error(`emitted module imports ${imported}, which the backend does not export`);
    }
    names.push(local ?? imported!);
    values.push(op);
  }
  code = code
    .replace(imports[0]?.[0] ?? "", "")
    .replace(/^export default /mu, "const _$moduleInit = ")
    // Some exported bindings remain lexical in the emitted module.
    .replace(/^export (const|let|var|function) /gmu, "$1 ")
    // An emitted module may carry an empty ESM export marker.
    .replace(/^export \{\};$/gmu, "");
  return new Function(...names, `${code}\nreturn _$moduleInit;`)(...values) as (
    client: ClientExecutionContext,
  ) => void;
}

const render = (
  webBackend as unknown as {
    render: (fn: () => unknown, el: Element) => () => void;
  }
).render;

interface ColdImage {
  readonly coldBytes: Uint8Array;
  readonly coldUrl: string;
}

const head = (seq: number, digit: string) =>
  Object.freeze({
    sessionId: "module-scope",
    walEpoch: "module-scope-v1",
    seq,
    projectId: `npr2_b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
  });

/**
 * Build the client input exactly as the daemon compile does (`clientInputForRevision` over the real
 * normalized project and the authenticated roster) and emit its cold module.
 */
async function coldImage(source: ProjectSource): Promise<ColdImage> {
  const builder = await clientEcosystemBuilderFixture();
  const [project, derived] = await Promise.all([
    normalizeProjectModules([...source], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    }),
    deriveProject([...source]),
  ]);
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: "module-scope",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, head(0, "a")),
  });
  const { cold } = await emitRevision(input, builder);
  return { coldBytes: cold.bytes, coldUrl: cold.url };
}

const teardown: Array<() => void> = [];

function mount(
  image: ColdImage,
  entry: SlotId,
): { store: ClientExecutionContext; host: HTMLElement } {
  const store = installClientExecution();
  setSiteModuleUrl(image.coldUrl);
  loadModule(image.coldBytes)(store);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(store._$ref(entry) as Component, {}), host);
  flush();
  teardown.push(() => {
    dispose();
    host.remove();
    store.dispose();
  });
  return { store, host };
}

const click = (host: HTMLElement, role: string): void => {
  (host.querySelector(`[data-role="${role}"]`) as HTMLElement).click();
  flush();
};
const text = (host: HTMLElement, role: string): string =>
  (host.querySelector(`[data-role="${role}"]`) as HTMLElement).textContent ?? "";

afterEach(() => {
  while (teardown.length > 0) teardown.pop()!();
  document.body.replaceChildren();
  clearSiteTables();
  clearStableHosts();
  resetChildOwners();
  resetErrorHalt();
});

// ---------------------------------------------------------------------------
// Fixtures.
// ---------------------------------------------------------------------------

const MAIN = "app/main.tsx";
const slot = (path: string, name: string) => `${path}#${name}` as SlotId;

const crossFilePair: ProjectSource = [
  {
    path: "app/store.tsx",
    source: `import { createSignal } from "solid-js";

export const [count, setCount] = createSignal(0);
`,
  },
  {
    path: MAIN,
    source: `import { count, setCount } from "./store";

export function App(props: {}) {
  return <button data-role="inc" onClick={() => setCount(count() + 1)}>{count()}</button>;
}
`,
  },
];

const localContext = (alias: boolean): ProjectSource => [
  {
    path: MAIN,
    source: `import { createContext, useContext } from "solid-js";

const themeContext = createContext("light");
export function App(props: {}) {
  ${alias ? "const Theme = themeContext;" : 'const Ctx = createContext("light");'}
  function Label(props: {}) {
    return <span data-role="label">{useContext(${alias ? "Theme" : "Ctx"})}</span>;
  }
  return <${alias ? "Theme" : "Ctx"} value="dark"><Label /></${alias ? "Theme" : "Ctx"}>;
}
`,
  },
];

const moduleContextProvider: ProjectSource = [
  {
    path: MAIN,
    source: `import { createContext, useContext } from "solid-js";

const ThemeContext = createContext("light");
function Label(props: {}) {
  return <span data-role="label">{useContext(ThemeContext)}</span>;
}
export function App(props: {}) {
  return <ThemeContext value="dark"><Label /></ThemeContext>;
}
`,
  },
];

let crossFilePairImage: ColdImage;
let localAliasImage: ColdImage;
let localCreationImage: ColdImage;
let moduleContextImage: ColdImage;

beforeAll(async () => {
  [crossFilePairImage, localAliasImage, localCreationImage, moduleContextImage] = await Promise.all(
    [
      coldImage(crossFilePair),
      coldImage(localContext(true)),
      coldImage(localContext(false)),
      coldImage(moduleContextProvider),
    ],
  );
}, 900_000);

describe("the cross-file store trace", () => {
  it("the existing gate radius includes importers of an edited scope file", () => {
    const query = constructResolutionQueryV1(
      {
        sourcePath: MAIN,
        specifier: "./store",
        imported: "read",
        local: "read",
        exists: (path) => path === "app/store.tsx",
        exportNames: () => ["read", "bump"],
        targetIdentity: () => "store-v1",
      },
      () => undefined,
    );
    const edges = edgesForResolutionQuery(query);
    expect(edges).toEqual([{ from: MAIN, to: "app/store.tsx", kind: "module" }]);
    const affected = scheduleInvalidationV1(["app/store.tsx"], [], edges);
    expect(affected.map((item) => item.owner)).toEqual([MAIN, "app/store.tsx"]);
    expect(affected.find((item) => item.owner === MAIN)?.reasons).toContainEqual({
      kind: "dependency",
      owner: MAIN,
      dependency: "app/store.tsx",
      dependencyKind: "module",
    });
  });

  it("a cross-file import of a destructured pair's second binder resolves to that binder", () => {
    const handler =
      /\$\$click = \(\) => ([\w$]*setCount\$[0-9a-f]+)\(([\w$]*count\$[0-9a-f]+)\(\) \+ 1\)/u.exec(
        new NodeTextDecoder().decode(crossFilePairImage.coldBytes),
      );
    expect(handler).not.toBeNull();
    expect(handler![1]).not.toBe(handler![2]);

    const { host } = mount(crossFilePairImage, slot(MAIN, "App"));
    click(host, "inc");
    expect(text(host, "inc")).toBe("1");
  });
});

describe("context identity", () => {
  it.each([
    ["module context alias", () => localAliasImage],
    ["component-local context", () => localCreationImage],
    ["same-file module context", () => moduleContextImage],
  ])("a %s used as a JSX head provides its value", (_label, image) => {
    const { host } = mount(image(), slot(MAIN, "App"));
    expect(text(host, "label")).toBe("dark");
  });
});

describe("generic declarations in the compiled client", () => {
  const generic = (label: string): ProjectSource => [
    {
      path: "app/helpers.tsx",
      source: `export function first<T>(xs: readonly T[]): T | undefined { return xs[0]; }
export const wrap = <const T extends string,>(value: T): string => \`[\${value}]\`;
`,
    },
    {
      path: "app/collection.tsx",
      source: `export type RecordCollectionProps<Row extends object, Label extends string = string> = {
  rows: readonly Row[];
  title: Label;
  cell: (row: Row) => string;
};
export function RecordCollection<Row>(props: RecordCollectionProps<Row>) {
  return <b data-role="collection">{props.title}:{props.rows.map((row) => props.cell(row)).join(",")}</b>;
}
`,
    },
    {
      path: MAIN,
      source: `import { first, wrap } from "./helpers";
import { RecordCollection } from "./collection";

type ProjectRow = { name: string };
const projects: ProjectRow[] = [{ name: "p1" }, { name: "p2" }];

function Pick<Row>(props: { rows: readonly Row[] }) {
  const shown = <U,>(value: U): string => String(value);
  return <span data-role="pick">{shown(first(props.rows))}</span>;
}
export function App(props: {}) {
  return <div title="${label}">
    <Pick<number> rows={[3, 4]} />
    <b data-role="wrap">{wrap("a")}</b>
    <RecordCollection rows={projects} title="Projects" cell={(row) => row.name} />
  </div>;
}
`,
    },
  ];

  it("emits erased generic functions and components that run with their ordinary JS behavior", async () => {
    const image = await coldImage(generic("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    expect(text(host, "pick")).toBe("3");
    expect(text(host, "wrap")).toBe("[a]");
    expect(text(host, "collection")).toBe("Projects:p1,p2");
  }, 300_000);
});

describe("interface declarations in the compiled client", () => {
  const interfaces = (label: string): ProjectSource => [
    { path: "app/types.ts", source: "export interface ProjectRow { name: string }\n" },
    {
      path: "app/card.tsx",
      source: `import type { ProjectRow } from "./types";
export interface CardProps {
  row: ProjectRow;
  format: (name: string) => string;
}
export function Card(props: CardProps) {
  return <b data-role="card">{props.format(props.row.name)}</b>;
}
`,
    },
    {
      path: MAIN,
      source: `import type { ProjectRow } from "./types";
import { Card } from "./card";

interface Labelled { label: string }
const row: ProjectRow = { name: "p1" };
const tag: Labelled = { label: "${label}" };

export function App(props: {}) {
  return <div title={tag.label}><Card row={row} format={(name) => name.toUpperCase()} /></div>;
}
`,
    },
  ];

  const heritage = (label: string): ProjectSource => [
    {
      path: "app/types.ts",
      source: `export interface Row { name: string }
export interface Formatting { format: (name: string) => string }
`,
    },
    {
      path: "app/card.tsx",
      source: `import type { Formatting, Row } from "./types";
interface Labelled { label: string }
export interface CardProps extends Formatting, Labelled { row: Row }
export function Card(props: CardProps) {
  return <b data-role="card" title={props.label}>{props.format(props.row.name)}</b>;
}
`,
    },
    {
      path: MAIN,
      source: `import { Card } from "./card";

export function App(props: {}) {
  return <div><Card row={{ name: "p1" }} label="${label}" format={(name) => name.toUpperCase()} /></div>;
}
`,
    },
  ];

  it("resolves inherited members of a props interface declared with extends", async () => {
    const image = await coldImage(heritage("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    expect(text(host, "card")).toBe("P1");
    expect((host.querySelector('[data-role="card"]') as HTMLElement).title).toBe("a");
  }, 300_000);

  it("erases interfaces declared and imported across modules, including a props contract", async () => {
    const image = await coldImage(interfaces("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    expect(text(host, "card")).toBe("P1");
    expect((host.firstElementChild as HTMLElement).title).toBe("a");
  }, 300_000);
});

describe("re-exports in the compiled client", () => {
  const barrel = (label: string): ProjectSource => [
    {
      path: "app/state.ts",
      source: `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
function format(n: number) { return \`n=\${n}\`; }
export { count, setCount, format };
`,
    },
    {
      path: "app/card.tsx",
      source: `export function Card(props: { text: string }) {
  return <b data-role="card">{props.text}</b>;
}
`,
    },
    {
      path: "app/index.ts",
      source:
        'export { count, format, setCount } from "./state";\nexport { Card } from "./card";\n',
    },
    {
      path: MAIN,
      source: `import { Card, count, format, setCount } from "./index";

export function App(props: {}) {
  return <div title="${label}">
    <button data-role="inc" onClick={() => setCount(count() + 1)}>+</button>
    <Card text={format(count())} />
  </div>;
}
`,
    },
  ];

  it("reads module state, helpers and components through a re-exporting module", async () => {
    const image = await coldImage(barrel("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    expect(text(host, "card")).toBe("n=0");
    click(host, "inc");
    expect(text(host, "card")).toBe("n=1");
  }, 300_000);
});

describe("update expressions in the compiled client", () => {
  const counter = (label: string): ProjectSource => [
    {
      path: MAIN,
      source: `import { createSignal } from "solid-js";

function bump(box: { n: number }) {
  return box.n++;
}

export function App(props: {}) {
  const [ids, setIds] = createSignal<number[]>([]);
  let nextId = 0;
  let remaining = 3;
  const box = { n: 10 };
  return <div title="${label}">
    <button data-role="add" onClick={() => setIds([...ids(), nextId++])}>add</button>
    <button data-role="take" onClick={() => setIds([...ids(), --remaining])}>take</button>
    <button data-role="bump" onClick={() => setIds([...ids(), bump(box), box.n])}>bump</button>
    <span data-role="ids">{ids().join(",")}</span>
  </div>;
}
`,
    },
  ];

  it("component-local and member updates yield postfix and prefix values", async () => {
    const image = await coldImage(counter("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    click(host, "add");
    click(host, "add");
    click(host, "take");
    click(host, "add");
    click(host, "bump");
    expect(text(host, "ids")).toBe("0,1,2,2,10,11");
  }, 300_000);
});

describe("destructured <For> template parameters in the compiled client", () => {
  const filters = (label: string): ProjectSource => [
    {
      path: MAIN,
      source: `import { createSignal, For } from "solid-js";

export function App(props: {}) {
  const [rows, setRows] = createSignal([{ id: "r1", title: "One" }, { id: "r2" }]);
  const [picked, setPicked] = createSignal("none");
  return <div title="${label}">
    <For each={[["all", "All"], ["done", "Done"]]}>
      {([key, label], i) => <button data-role={"f-" + key} onClick={() => setPicked(key + i())}>{label}</button>}
    </For>
    <ul data-role="rows">
      <For each={rows()}>{({ id, title = "untitled" }) => <li id={id}>{title}</li>}</For>
    </ul>
    <button data-role="add" onClick={() => setRows([...rows(), { id: "r3", title: "Three" }])}>add</button>
    <span data-role="picked">{picked()}</span>
  </div>;
}
`,
    },
  ];

  it("binds array and object patterns with defaults, the index accessor and handler captures", async () => {
    const image = await coldImage(filters("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    expect(text(host, "f-all")).toBe("All");
    expect(text(host, "f-done")).toBe("Done");
    expect(text(host, "rows")).toBe("Oneuntitled");
    click(host, "f-done");
    expect(text(host, "picked")).toBe("done1");
    click(host, "add");
    expect(text(host, "rows")).toBe("OneuntitledThree");
    expect(host.querySelector("#r3")?.textContent).toBe("Three");
  }, 300_000);
});

describe("conventional for loops in the compiled client", () => {
  const loops = (label: string): ProjectSource => [
    {
      path: MAIN,
      source: `import { createSignal } from "solid-js";

function range(n: number) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 1) continue;
    out.push(i);
  }
  return out;
}

export function App(props: {}) {
  const [picks, setPicks] = createSignal<number[]>([]);
  const readers: (() => number)[] = [];
  for (let i = 0; i < 3; i++) readers.push(() => i * 10);
  return <div title="${label}">
    <span data-role="range">{range(4).join(",")}</span>
    <button data-role="pick" onClick={() => {
      const next: number[] = [];
      for (let k = readers.length - 1; k >= 0; k--) next.push(readers[k]());
      setPicks(next);
    }}>pick</button>
    <span data-role="picks">{picks().join(",")}</span>
  </div>;
}
`,
    },
  ];

  it("a helper, a component body and a handler run for loops with per-iteration bindings", async () => {
    const image = await coldImage(loops("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    expect(text(host, "range")).toBe("0,2,3");
    click(host, "pick");
    expect(text(host, "picks")).toBe("20,10,0");
  }, 300_000);
});

describe("module let bindings written after startup", () => {
  const sameFileLet = (label: string): ProjectSource => [
    {
      path: MAIN,
      source: `import { createSignal } from "solid-js";

let nextId = 0;
let total = 0;
const [ids, setIds] = createSignal<number[]>([]);

function resetIds() {
  nextId = 100;
}

function Adder(props: {}) {
  return <button data-role="add" onClick={() => setIds([...ids(), nextId++])}>add</button>;
}
export function App(props: {}) {
  return <div title="${label}">
    <Adder />
    <button data-role="sum" onClick={() => { total += 2; nextId += 10; setIds([...ids(), total]); }}>sum</button>
    <button data-role="reset" onClick={() => { resetIds(); setIds([...ids(), nextId]); }}>reset</button>
    <span data-role="ids">{ids().join(",")}</span>
  </div>;
}
`,
    },
  ];

  const crossFileLet: ProjectSource = [
    {
      path: "app/store.tsx",
      source: `export let total = 0;
export function addTotal(n: number) {
  total += n;
}
`,
    },
    {
      path: MAIN,
      source: `import { createSignal } from "solid-js";
import { total, addTotal } from "./store";

export function App(props: {}) {
  const [seen, setSeen] = createSignal("");
  return <button data-role="add" onClick={() => { addTotal(3); setSeen(seen() + "," + total); }}>{seen()}</button>;
}
`,
    },
  ];

  it("a component write and a module-function write reach the one module binding", async () => {
    const image = await coldImage(sameFileLet("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    click(host, "add");
    click(host, "add");
    click(host, "sum");
    click(host, "add");
    click(host, "reset");
    click(host, "add");
    expect(text(host, "ids")).toBe("0,1,2,12,100,100");
  }, 300_000);

  it("an imported module let reads the value its own module wrote", async () => {
    const image = await coldImage(crossFileLet);
    const { host } = mount(image, slot(MAIN, "App"));
    click(host, "add");
    click(host, "add");
    expect(text(host, "add")).toBe(",3,6");
  }, 300_000);
});

describe("module statements no value read reaches", () => {
  const log = (name: string) => `(globalThis as any).__scopeLog.push("${name}");\n`;
  const runs = (): string[] => (globalThis as unknown as { __scopeLog: string[] }).__scopeLog;
  const APP = slot(MAIN, "App");
  const MAIN_SCOPE = `${MAIN}#<module-scope>` as SlotId;
  const SETUP = "app/setup.ts";
  const SETUP_SCOPE = `${SETUP}#<module-scope>` as SlotId;
  const app = (head: string) =>
    Object.freeze({
      path: MAIN,
      source: `${head}export function App(props: {}) {\n  return <main data-role="app">app</main>;\n}\n`,
    });
  const setup = (body: string) => Object.freeze({ path: SETUP, source: `${body}export {};\n` });

  /** A revision's cold image and the delta modules the production link publishes. */
  async function emitted(source: ProjectSource) {
    const builder = await clientEcosystemBuilderFixture();
    const [project, derived] = await Promise.all([
      normalizeProjectModules([...source], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      }),
      deriveProject([...source]),
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "module-scope",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, head(0, "a")),
    });
    const revision = await emitRevision(input, builder);
    const linked = await materializeClientLinkCompositionV1({
      owners: revision.linkOwners,
      entry: input.entry,
      ...(input.entryCarrier === undefined ? {} : { entryCarrier: input.entryCarrier }),
      libraryUrl: revision.library.url,
    });
    return {
      image: { coldBytes: revision.cold.bytes, coldUrl: revision.cold.url },
      deltas: linked.deltas,
    };
  }
  type Emitted = Awaited<ReturnType<typeof emitted>>;

  /** Land the slots whose delta moved from `before` to `after` through the real transaction. */
  function patch(store: ClientExecutionContext, before: Emitted, after: Emitted): SlotId[] {
    const moved = [...after.deltas]
      .filter(([id, delta]) => before.deltas.get(id)?.hash !== delta.hash)
      .map(([id]) => id);
    const tx = beginPatch(
      {
        write: moved.filter((id) => before.deltas.has(id)),
        add: moved.filter((id) => !before.deltas.has(id)),
        remove: [],
      },
      { store, report: () => undefined },
    );
    for (const id of moved) tx.land(id, { default: loadModule(after.deltas.get(id)!.bytes) });
    flush();
    return moved;
  }

  beforeEach(() => {
    (globalThis as unknown as { __scopeLog: string[] }).__scopeLog = [];
  });

  it("a fresh load runs them once, imports first and before the render, and leaves the rest lazy", async () => {
    const source: ProjectSource = [
      { path: "app/first.ts", source: `${log("first")}export {};\n` },
      { path: "app/second.ts", source: `${log("second")}export {};\n` },
      {
        path: SETUP,
        source: `import "./second";\nimport "./first";\n${log("setup")}export {};\n`,
      },
      {
        path: "app/row.tsx",
        source: `${log("row")}export function Row(props: {}) {\n  return <span>row</span>;\n}\n`,
      },
      // Nothing imports this file, and nothing reads this declaration's value.
      { path: "app/unimported.ts", source: `${log("unimported")}export const unimported = 1;\n` },
      {
        path: "app/unread.ts",
        source: `export const unread = (globalThis as any).__scopeLog.push("unread");\n`,
      },
      {
        path: MAIN,
        source: `import "./setup";\nimport { Row } from "./row";\n${log("main")}export function App(props: {}) {\n  (globalThis as any).__scopeLog.push("render");\n  return <main data-role="app"><Row /></main>;\n}\n`,
      },
    ];
    const { image } = await emitted(source);
    const { host } = mount(image, APP);
    expect(text(host, "app")).toBe("row");
    expect(runs()).toEqual(["second", "first", "setup", "main", "render", "row"]);

    // A reload is a new store over the same module.
    runs().length = 0;
    mount(image, APP);
    expect(runs()).toEqual(["second", "first", "setup", "main", "render", "row"]);
  }, 120_000);

  it("a file of declarations alone gains no load read", async () => {
    const { image } = await emitted([
      {
        path: MAIN,
        source: `type Label = string;
interface Props { label?: Label }
class Box {}
function helper() { return new Box(); }
const value = helper();
export function App(props: Props) {
  return <main data-role="app">{String(value instanceof Box)}</main>;
}
`,
      },
    ]);
    expect(new TextDecoder().decode(image.coldBytes)).not.toContain('"load"');
  }, 120_000);

  it("a type declaration gains no load read, so an unread initializer stays unrun", async () => {
    const component = `export function App() { return <main data-role="app">app</main>; }\n`;
    const coldOf = async (head: string) => {
      const { image } = await emitted([{ path: MAIN, source: `${head}\n${component}` }]);
      return image;
    };
    const unread = `const timer = (${log("unread").trim().replace(/;$/, "")});`;
    for (const head of ["type Props = { a: number };", "interface Props { a: number }"]) {
      expect(new TextDecoder().decode((await coldOf(head)).coldBytes)).not.toContain('"load"');
      runs().length = 0;
      mount(await coldOf(`${head}\n${unread}`), APP);
      expect(runs()).toEqual([]);
    }
  }, 120_000);

  it("a patch of a statement re-runs its scope and leaves the component's instance", async () => {
    const before = await emitted([app(log("one"))]);
    const after = await emitted([app(log("two"))]);
    const { store, host } = mount(before.image, APP);
    const shown = host.querySelector('[data-role="app"]');
    expect(runs()).toEqual(["one"]);

    expect(patch(store, before, after)).toEqual([MAIN_SCOPE]);
    expect(runs()).toEqual(["one", "two"]);
    expect(host.querySelector('[data-role="app"]')).toBe(shown);
  }, 120_000);

  it("a patch that adds the file's first statement runs it", async () => {
    const before = await emitted([app("")]);
    const after = await emitted([app(log("added"))]);
    const { store } = mount(before.image, APP);
    expect(runs()).toEqual([]);

    patch(store, before, after);
    expect(runs()).toEqual(["added"]);
  }, 120_000);

  it("a patch that imports a file already in the image runs that file", async () => {
    const before = await emitted([app(""), setup(log("setup"))]);
    const after = await emitted([app('import "./setup";\n'), setup(log("setup"))]);
    const { store } = mount(before.image, APP);
    expect(runs()).toEqual([]);

    const moved = patch(store, before, after);
    expect(moved).not.toContain(SETUP_SCOPE);
    expect(runs()).toEqual(["setup"]);
  }, 120_000);

  it("a patch that gives an imported file its first statement runs it", async () => {
    const before = await emitted([app('import "./setup";\n'), setup("")]);
    const after = await emitted([app('import "./setup";\n'), setup(log("setup"))]);
    const { store } = mount(before.image, APP);
    expect(runs()).toEqual([]);

    expect(patch(store, before, after)).toEqual([SETUP_SCOPE]);
    expect(runs()).toEqual(["setup"]);
  }, 120_000);

  it("a patch of a file a fresh load would not run leaves it unrun", async () => {
    const before = await emitted([app(""), setup(log("one"))]);
    const after = await emitted([app(""), setup(log("two"))]);
    const { store } = mount(before.image, APP);

    expect(patch(store, before, after)).toEqual([SETUP_SCOPE]);
    expect(runs()).toEqual([]);
  }, 120_000);

  it("a declaration nothing reads stays lazy", async () => {
    const { image } = await emitted([
      {
        path: MAIN,
        source: `export const unread = (globalThis as any).__scopeLog.push("unread");\nexport function App(props: {}) {\n  return <main data-role="app">app</main>;\n}\n`,
      },
    ]);
    mount(image, APP);
    expect(runs()).toEqual([]);
  }, 120_000);

  it("an effect import runs before a declaration's named reads", async () => {
    const { image } = await emitted([
      setup(log("setup")),
      { path: "app/alpha.ts", source: `${log("alpha")}export const alpha = 1;\n` },
      {
        path: MAIN,
        source: `import { alpha } from "./alpha";\nimport "./setup";\nconst value = alpha;\nexport function App(props: {}) {\n  return <main data-role="app">{value}</main>;\n}\n`,
      },
    ]);
    mount(image, APP);
    expect(runs()).toEqual(["setup", "alpha"]);
  }, 120_000);

  it("a file holding only an effect import passes it on", async () => {
    const { image } = await emitted([
      setup(log("setup")),
      { path: "app/relay.ts", source: 'import "./setup";\nexport {};\n' },
      app('import "./relay";\n'),
    ]);
    mount(image, APP);
    expect(runs()).toEqual(["setup"]);
  }, 120_000);

  it("a CSS import gains no load read", async () => {
    const { image } = await emitted([app('import "./app.css";\n')]);
    expect(new TextDecoder().decode(image.coldBytes)).not.toContain("#<module-scope>");
  }, 120_000);

  it("a load read reaches its scope through the hydration lowering", async () => {
    const { image } = await emitted([
      app('import "./comp";\nimport "./setup";\n'),
      { path: "app/comp.tsx", source: "export function Comp(props: {}) { return <i>c</i>; }\n" },
      setup(log("setup")),
    ]);
    (globalThis as { _$HY?: unknown })._$HY = { r: {} };
    const { openHydrationSession } = await import("../../client-runtime/src/image/hydration");
    const store = installClientExecution();
    setSiteModuleUrl(image.coldUrl);
    const session = openHydrationSession({
      renderId: "r",
      clientOnlySlots: [],
      derivedRegions: [],
    } as never);
    loadModule(image.coldBytes)(session.lower(store as never));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = render(() => createComponent(store._$ref(APP) as Component, {}), host);
    flush();
    delete (globalThis as { _$HY?: unknown })._$HY;
    teardown.push(() => {
      dispose();
      host.remove();
      store.dispose();
    });
    expect(text(host, "app")).toBe("app");
    expect(runs()).toEqual(["setup"]);
  }, 120_000);

  it("editing a file's effect imports re-runs what reads its record", async () => {
    const lib = (head: string) =>
      Object.freeze({
        path: "app/lib.ts",
        source: `import { createSignal } from "solid-js";\n${head}export const [count, setCount] = createSignal(0);\n`,
      });
    const main = Object.freeze({
      path: MAIN,
      source: `import { count, setCount } from "./lib";
import { Show, createSignal } from "solid-js";
export function Late(props: {}) { return <i data-role="late">{count()}</i>; }
export function App(props: {}) {
  const [open, setOpen] = createSignal(false);
  return <main data-role="app"><b data-role="n">{count()}</b><button data-role="inc" onClick={() => setCount(count() + 1)}>+</button><button data-role="open" onClick={() => setOpen(true)}>o</button><Show when={open()}><Late /></Show></main>;
}
`,
    });
    const fx = setup(log("fx"));
    const before = await emitted([main, lib(""), fx]);
    const after = await emitted([main, lib('import "./setup";\n'), fx]);
    const { store, host } = mount(before.image, APP);
    click(host, "inc");
    const moved = patch(store, before, after);
    expect(moved).toContain(APP);
    expect(runs()).toEqual(["fx"]);
    click(host, "inc");
    click(host, "open");
    expect(text(host, "late")).toBe(text(host, "n"));
  }, 120_000);

  it("a scope with no effect import keeps its readers' salts", async () => {
    const main = (head: string) =>
      Object.freeze({
        path: MAIN,
        source: `${head}import { value } from "./lib";\nexport function App(props: {}) {\n  return <main data-role="app">{value}</main>;\n}\n`,
      });
    const lib = Object.freeze({ path: "app/lib.ts", source: "export const value = 1;\n" });
    const reader = (await emitted([main(""), lib])).deltas.get(APP)!.hash;
    // Only an effect import moves the salt: an import with no value and no statement of its own
    // moves it, and a sibling file's edit does not.
    expect(
      (
        await emitted([main(""), lib, { path: "app/other.ts", source: "export const o = 2;\n" }])
      ).deltas.get(APP)!.hash,
    ).toBe(reader);
    expect(
      (
        await emitted([
          main(""),
          { ...lib, source: 'import "./fx";\nexport const value = 1;\n' },
          { path: "app/fx.ts", source: "export {};\n" },
        ])
      ).deltas.get(APP)!.hash,
    ).not.toBe(reader);
  }, 120_000);

  // A fixing edit of a statement that threw here loops until the settling cap halts with KST_SETTLING_ROUND_LIMIT_EXCEEDED.
  // This file installs no cap, so module-statement-repair-browser pins that case in Chrome.
  describe("under an authored Errored", () => {
    const shell = Object.freeze({
      path: MAIN,
      source: `import { Errored } from "solid-js";
import { Row } from "./row";
export function App(props: {}) {
  return <main data-role="app"><Errored fallback={(e) => <b>caught</b>}><Row /></Errored></main>;
}
`,
    });
    const row = (head: string) =>
      Object.freeze({
        path: "app/row.tsx",
        source: `${head}export function Row(props: {}) {\n  return <span>row</span>;\n}\n`,
      });

    it("a statement that throws again keeps the fallback", async () => {
      const before = await emitted([shell, row('throw new Error("boom");\n')]);
      const after = await emitted([shell, row('throw new Error("still");\n')]);
      const { store, host } = mount(before.image, APP);
      patch(store, before, after);
      expect(host.innerHTML).toContain("caught");
    }, 120_000);

    it("a statement that did not throw re-runs on its edit and leaves the component", async () => {
      const before = await emitted([shell, row(log("one"))]);
      const after = await emitted([shell, row(log("two"))]);
      const { store, host } = mount(before.image, APP);
      expect(patch(store, before, after)).toEqual(["app/row.tsx#<module-scope>"]);
      expect(runs()).toEqual(["one", "two"]);
      expect(text(host, "app")).toBe("row");
    }, 120_000);

    it("a component that threw heals on its fixing edit", async () => {
      const before = await emitted([
        shell,
        {
          path: "app/row.tsx",
          source: `export function Row(props: {}) {\n  throw new Error("boom");\n  return <span>row</span>;\n}\n`,
        },
      ]);
      const after = await emitted([shell, row("")]);
      const { store, host } = mount(before.image, APP);
      expect(host.innerHTML).toContain("caught");
      patch(store, before, after);
      expect(text(host, "app")).toBe("row");
    }, 120_000);
  });
});

describe("member-expression component heads", () => {
  it("compiles installed named and namespace member heads with a retained type sibling", async () => {
    const source = (label: string): ProjectSource => [
      {
        path: MAIN,
        source: `
import { Dialog } from "@kobalte/core/dialog";
import * as K from "@kobalte/core/button";
import { Button, type ButtonRootProps } from "@kobalte/core/button";
export function App() {
  return <section title="${label}"><Dialog><Dialog.Trigger>open</Dialog.Trigger></Dialog><K.Button>namespace</K.Button><Button>named</Button></section>;
}`,
      },
    ];
    const image = await coldImage(source("a"));
    const code = new NodeTextDecoder().decode(image.coldBytes);
    expect(code).toContain("Trigger");
    expect(code).not.toContain("ButtonRootProps");
  }, 300_000);

  it("renders module and component-local member heads with distinct member behavior", async () => {
    const source = (label: string): ProjectSource => [
      {
        path: MAIN,
        source: `
const Dialog = {
  Trigger: () => <button data-role="trigger">trigger</button>,
  Content: () => <p data-role="content">content</p>,
};
export function App(props: {}) {
  const local = { Nested: Dialog };
  return <section title="${label}"><Dialog.Trigger /><Dialog.Content /><local.Nested.Content /></section>;
}`,
      },
    ];
    const image = await coldImage(source("a"));
    const { host } = mount(image, slot(MAIN, "App"));
    expect(text(host, "trigger")).toBe("trigger");
    expect(host.querySelectorAll('[data-role="content"]')).toHaveLength(2);
  }, 300_000);
});
