// @vitest-environment jsdom
import { transformSync, types as t, type NodePath } from "@babel/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import { createComponent, createSignal, flush, resetErrorHalt, type Component } from "solid-js";
import { render } from "@solidjs/web";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import { resolveSpecifier, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type { SlotId } from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { clientInputForRevision } from "../src";
import {
  clientClaimPartitionInputForCurrentFileV1,
  clientOwnerCompilationFactsV1,
} from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import { materializeClientLinkCompositionV1 } from "../src/compile/emit-revision-core";
import { openHydrationSession } from "../../client-runtime/src/image/hydration";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { projectNamespacesInstalled } from "../../client-runtime/src/image/patch-loader";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import * as backend from "../../client-runtime/src/image/web-backend";
import type { EmittedModule } from "../src/compile/contracts";

type Files = readonly { readonly path: string; readonly source: string }[];
const APP: SlotId = "src/App.tsx#App";
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  resetErrorHalt();
  setSiteModuleUrl(undefined);
  vi.unstubAllGlobals();
});

// These projects import only Solid, so emission needs the library's address, not its bytes. The
// test delivers the installed Solid modules for that address itself (see `evaluate`).
const LIBRARY_HASH = `b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const LIBRARY: EmittedModule = Object.freeze({
  bytes: new Uint8Array(),
  hash: LIBRARY_HASH,
  url: `/m/${LIBRARY_HASH.replace(":", "-")}.js`,
  map: new Uint8Array(),
});
const authority = Object.assign(
  async (): Promise<EmittedModule> => {
    throw new Error("unexpected ecosystem build");
  },
  { library: LIBRARY },
);

/** Source through the real roster, client input and emission. */
async function emit(files: Files) {
  const [project, derived] = await Promise.all([
    normalizeProjectModules([...files], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    }),
    deriveProject(files),
  ]);
  const input = clientInputForRevision({
    routing: undefined,
    preferredModule: "src/App.tsx",
    project,
    projectId: "cross-chunk-bindings",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      derived,
      Object.freeze({
        sessionId: "cross-chunk-bindings",
        walEpoch: "test",
        seq: 0,
        projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ),
  });
  const emitted = await emitRevision(input, authority);
  // The delta modules the production link publishes: a patch loader lands those whose hash changed.
  const linked = await materializeClientLinkCompositionV1({
    owners: emitted.linkOwners,
    entry: input.entry,
    ...(input.entryCarrier === undefined ? {} : { entryCarrier: input.entryCarrier }),
    libraryUrl: emitted.library.url,
  });
  return {
    input,
    cold: new TextDecoder().decode(emitted.cold.bytes),
    deltas: linked.deltas,
    classScopes: linked.classScopes,
    imports: emitted.authoredImportTables,
    namespaces: emitted.projectNamespaces,
  };
}

/** One slot's delta module of `compiled`, as the patch loader would import it. */
function deltaOf(compiled: Awaited<ReturnType<typeof emit>>, slot: SlotId): string {
  const delta = compiled.deltas.get(slot);
  if (delta === undefined) throw new Error(`no delta for ${slot}`);
  return new TextDecoder().decode(delta.bytes);
}

/**
 * Evaluate an emitted module as real ESM. Only library import delivery is test-local; it links
 * as ESM does, so a library import of a name the library does not export fails.
 */
async function evaluate(code: string): Promise<(client: ClientExecutionContext) => void> {
  const library: Record<string, unknown> = { ...solid, ...backend };
  vi.stubGlobal("__crossChunkBindings", library);
  const delivered = transformSync(code, {
    babelrc: false,
    configFile: false,
    plugins: [
      () => ({
        visitor: {
          ImportDeclaration(path: NodePath<t.ImportDeclaration>) {
            path.replaceWith(
              t.variableDeclaration(
                "const",
                path.node.specifiers.map((spec) => {
                  if (!t.isImportSpecifier(spec))
                    throw new Error("expected a named library import");
                  const imported = t.isIdentifier(spec.imported)
                    ? spec.imported.name
                    : spec.imported.value;
                  if (!(imported in library))
                    throw new SyntaxError(
                      `The requested module does not provide an export named '${imported}'`,
                    );
                  return t.variableDeclarator(
                    spec.local,
                    t.memberExpression(
                      t.memberExpression(
                        t.identifier("globalThis"),
                        t.identifier("__crossChunkBindings"),
                      ),
                      t.stringLiteral(imported),
                      true,
                    ),
                  );
                }),
              ),
            );
          },
        },
      }),
    ],
  })!.code!;
  const module = (await import(`data:text/javascript,${encodeURIComponent(delivered)}`)) as {
    default: (client: ClientExecutionContext) => void;
  };
  return module.default;
}

type ImportTables = Awaited<ReturnType<typeof emit>>["imports"];
/** The import tables admitted for each mounted client: the cold revision's, then each patch's. */
const admittedTables = new WeakMap<ClientExecutionContext, ImportTables[number][]>();

/**
 * Run the emitted cold module on the production runtime and render its entry. With `imports`, an
 * authored `import()` resolves as the browser's module broker resolves it: the request's table
 * (admitted at boot or with a patch) names the project namespace, and the namespace thunk the
 * cold module installed produces the module. A patch installs no namespace.
 */
async function mount(cold: string, props: object = {}, imports: ImportTables = []) {
  const initialize = await evaluate(cold);
  const tables = [...imports];
  const store: ClientExecutionContext = installClientExecution((request) => {
    const target = tables
      .find((table) => table.tableId === request.tableId)
      ?.entries.find((entry) => entry.authoredSpecifier === request.authoredSpecifier)?.target;
    if (target?.kind !== "project-namespace")
      return Promise.reject(new Error("import target is not a project module"));
    const namespace = store.projectNamespace(target.namespaceId);
    if (namespace === undefined)
      return Promise.reject(new Error("project namespace is not installed"));
    return Promise.resolve().then(namespace);
  });
  admittedTables.set(store, tables);
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("src/App.tsx");
  initialize(store);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(store._$ref(APP) as Component, props), host);
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return { store, host };
}

/**
 * Land the successor's delta modules of `slots` as the patch loader does: each module is
 * prepared, then one commit reveals them all. The reveal runs bodies in delivery order, and a
 * reader that runs before the module scope it reads fails the reveal, so scopes go first here.
 */
async function patch(
  store: ClientExecutionContext,
  successor: Awaited<ReturnType<typeof emit>>,
  slots: readonly SlotId[],
) {
  const scope = (slot: SlotId): boolean => slot.endsWith("#<module-scope>");
  const ordered = [...slots.filter(scope), ...slots.filter((slot) => !scope(slot))];
  const modules = await Promise.all(
    ordered.map(async (slot) => evaluate(deltaOf(successor, slot))),
  );
  admittedTables.get(store)!.push(...successor.imports);
  const tx = beginPatch(
    { write: ordered, add: [], remove: [] },
    { store, report: () => undefined, mode: "prepare" },
  );
  for (const initialize of modules) {
    // The patch loader names each delta module while it registers.
    setSiteModuleUrl("src/App.tsx");
    initialize(tx.view);
  }
  expect(await tx.settled).toEqual({ landed: ordered, failed: [] });
  tx.commit();
  flush();
}

/**
 * The slots whose delta module differs between two revisions: what the patch loader selects. A
 * reader of a recreated module scope is selected with it.
 */
function changedSlots(
  before: Awaited<ReturnType<typeof emit>>,
  after: Awaited<ReturnType<typeof emit>>,
): SlotId[] {
  return [...after.deltas]
    .filter(([slot, delta]) => before.deltas.get(slot)?.hash !== delta.hash)
    .map(([slot]) => slot)
    .sort();
}

const html = (host: HTMLElement): string => host.innerHTML.replace(/<!--[^>]*-->/gu, "");

const DOT = "function Dot() {\n  return <span>.</span>;\n}\n";
const TABLE_APP = (declarations: string) =>
  'import { Dynamic } from "@solidjs/web";\nimport { For, Show } from "solid-js";\n' +
  declarations +
  "export default function App(props: { more: () => boolean }) {\n" +
  "  return (\n    <main>\n      <For each={items}>{(item) => <Dynamic component={item.icon} />}</For>\n" +
  "      <Show when={props.more()}><Dynamic component={items[0].icon} /></Show>\n    </main>\n  );\n}\n";

describe("a project component held as a value", () => {
  it.each([
    [
      "declared in the same file",
      [
        {
          path: "src/App.tsx",
          source: TABLE_APP(DOT + 'const items = [{ label: "a", icon: Dot }];\n'),
        },
      ],
      "src/App.tsx",
      "src/App.tsx#Dot",
    ],
    [
      "imported from another file",
      [
        { path: "src/dot.tsx", source: `export ${DOT}` },
        {
          path: "src/App.tsx",
          source: TABLE_APP(
            'import { Dot } from "./dot";\nconst items = [{ label: "a", icon: Dot }];\n',
          ),
        },
      ],
      "src/App.tsx",
      "src/dot.tsx#Dot",
    ],
    [
      "held by a table in a third file",
      [
        { path: "src/dot.tsx", source: `export ${DOT}` },
        {
          path: "src/data.tsx",
          source:
            'import { Dot } from "./dot";\nexport const items = [{ label: "a", icon: Dot }];\n',
        },
        { path: "src/App.tsx", source: TABLE_APP('import { items } from "./data";\n') },
      ],
      "src/data.tsx",
      "src/dot.tsx#Dot",
    ],
  ] as const)(
    "renders from a module-scope table: %s",
    async (_name, files, tablePath, dotSlot) => {
      const compiled = await emit(files);
      // The module-scope unit binds no component function: it reads the component's slot.
      const scope = deltaOf(compiled, `${tablePath}#<module-scope>` as SlotId);
      expect(scope).toContain(`= _$ref(${JSON.stringify(dotSlot)});`);
      expect(scope).not.toMatch(/\bDot\$[0-9a-f]{32}\b/u);
      const { host } = await mount(compiled.cold, { more: () => false });
      expect(html(host)).toBe("<main><span>.</span></main>");
    },
    60_000,
  );

  it("follows the component across a patch without re-evaluating the module scope", async () => {
    const files = (dot: string): Files => [
      {
        path: "src/App.tsx",
        source: TABLE_APP(
          `function Dot() {\n  return <span>${dot}</span>;\n}\n` +
            'const items = [{ label: "a", icon: Dot }];\n',
        ),
      },
    ];
    const before = await emit(files("."));
    const [more, setMore] = createSignal(false);
    const { store, host } = await mount(before.cold, { more });
    expect(html(host)).toBe("<main><span>.</span></main>");
    const scopeRecord = () =>
      (store._$ref("src/App.tsx#<module-scope>" as SlotId)({}) as () => object)();
    const record = scopeRecord();

    // Only `Dot` changed, so only its slot lands. The table is the predecessor's object.
    await patch(store, await emit(files("!")), ["src/App.tsx#Dot" as SlotId]);
    expect(scopeRecord()).toBe(record);
    // The instance mounted before the patch runs the successor body, and so does a later mount.
    expect(html(host)).toBe("<main><span>!</span></main>");
    setMore(true);
    flush();
    expect(html(host)).toBe("<main><span>!</span><span>!</span></main>");
  }, 60_000);

  it("re-evaluates an edited module scope against the current components", async () => {
    const files = (icon: string): Files => [
      {
        path: "src/App.tsx",
        source: TABLE_APP(
          DOT +
            "function Dash() {\n  return <b>-</b>;\n}\n" +
            `const items = [{ label: "a", icon: ${icon} }];\n`,
        ),
      },
    ];
    const { store, host } = await mount((await emit(files("Dot"))).cold, { more: () => true });
    expect(html(host)).toBe("<main><span>.</span><span>.</span></main>");
    // The scope's delta is its own module: it binds `Dash` through the slot, not a cold-module name.
    await patch(store, await emit(files("Dash")), ["src/App.tsx#<module-scope>" as SlotId, APP]);
    expect(html(host)).toBe("<main><b>-</b><b>-</b></main>");
  }, 60_000);

  it("stays bound in a component body's own delta module", async () => {
    const files = (label: string): Files => [
      {
        path: "src/App.tsx",
        source:
          DOT +
          `export default function App() {\n  const Icon = Dot;\n  return <main>${label}<Icon /></main>;\n}\n`,
      },
    ];
    const before = await emit(files("a"));
    const { store, host } = await mount(before.cold);
    expect(html(host)).toBe("<main>a<span>.</span></main>");
    const successor = await emit(files("b"));
    // `Dot`'s function is declared in another chunk; the delta of `App` cannot name it.
    expect(deltaOf(successor, APP)).not.toMatch(/\bDot\$[0-9a-f]{32}\b/u);
    await patch(store, successor, [APP]);
    expect(html(host)).toBe("<main>b<span>.</span></main>");
  }, 60_000);
});

describe("a project component's value is one object per revision", () => {
  const ONE_FILE = (dot: string, items: string): Files => [
    {
      path: "src/App.tsx",
      source:
        "function Dot(props: { self?: unknown }) {\n" +
        `  return <span>${dot}{props.self === Dot ? "self" : "other"}</span>;\n}\n` +
        `const items = ${items};\n` +
        "export default function App() {\n  return (\n    <main>\n" +
        '      {items[0].icon === Dot ? "eq" : "ne"}{[items[0].icon].includes(Dot) ? "in" : "out"}\n' +
        "      <Dot self={Dot} />\n    </main>\n  );\n}\n",
    },
  ];

  it("compares equal in module scope, another component and the component itself", async () => {
    const { host } = await mount((await emit(ONE_FILE("", "[{ icon: Dot }]"))).cold);
    expect(html(host)).toBe("<main>eqin<span>self</span></main>");
  }, 60_000);

  it("compares equal to a value passed through props and across files", async () => {
    const { host } = await mount(
      (
        await emit([
          { path: "src/link.tsx", source: "export function Link() {\n  return <a>l</a>;\n}\n" },
          {
            path: "src/routes.tsx",
            source:
              'import { Link } from "./link";\nexport const routes = [{ component: Link }];\n',
          },
          {
            path: "src/box.tsx",
            source:
              'import { Link } from "./link";\n' +
              "export function Box(props: { as: unknown }) {\n" +
              '  return <i>{props.as === Link ? "is-link" : "not-link"}</i>;\n}\n',
          },
          {
            path: "src/App.tsx",
            source:
              'import { Box } from "./box";\nimport { Link } from "./link";\nimport { routes } from "./routes";\n' +
              "export default function App() {\n" +
              "  return <main><Box as={Link} /><Box as={routes[0].component} /></main>;\n}\n",
          },
        ])
      ).cold,
    );
    expect(html(host)).toBe("<main><i>is-link</i><i>is-link</i></main>");
  }, 60_000);

  it("stays the same object across a patch of the component and of the module scope", async () => {
    const before = await emit(ONE_FILE("", "[{ icon: Dot }]"));
    const { store, host } = await mount(before.cold);
    const handle = store._$ref("src/App.tsx#Dot" as SlotId);
    expect(store._$ref("src/App.tsx#Dot" as SlotId)).toBe(handle);

    // The component is edited: the same handle renders the successor body.
    const edited = await emit(ONE_FILE("!", "[{ icon: Dot }]"));
    expect(changedSlots(before, edited)).toEqual(["src/App.tsx#Dot"]);
    await patch(store, edited, ["src/App.tsx#Dot" as SlotId]);
    expect(store._$ref("src/App.tsx#Dot" as SlotId)).toBe(handle);
    expect(html(host)).toBe("<main>eqin<span>!self</span></main>");

    // The module scope is edited: its new table holds the same handle.
    const retabled = await emit(ONE_FILE("!", "[{ icon: Dot }, { icon: Dot }]"));
    const selected = changedSlots(edited, retabled);
    expect(selected).toEqual(["src/App.tsx#<module-scope>", "src/App.tsx#App"]);
    await patch(store, retabled, selected);
    expect(store._$ref("src/App.tsx#Dot" as SlotId)).toBe(handle);
    expect(html(host)).toBe("<main>eqin<span>!self</span></main>");
  }, 60_000);
});

describe("a member assigned onto a component at module scope", () => {
  const TABS = (root: string, list: string, member: string): Files => [
    {
      path: "src/tabs.tsx",
      source:
        `function TabsList() {\n  return <ul>${list}</ul>;\n}\n` +
        "function TabsPanel() {\n  return <ol>panel</ol>;\n}\n" +
        `export function Tabs(props: { children?: unknown }) {\n  return <div>${root}{props.children as never}</div>;\n}\n` +
        `Tabs.List = ${member};\n`,
    },
    {
      path: "src/App.tsx",
      source:
        'import { Tabs } from "./tabs";\n' +
        "export default function App() {\n  return <main><Tabs><Tabs.List /></Tabs></main>;\n}\n",
    },
  ];

  it("is the member a tag in another file renders, across patches of each part", async () => {
    const before = await emit(TABS("", "list", "TabsList"));
    const { store, host } = await mount(before.cold);
    expect(html(host)).toBe("<main><div><ul>list</ul></div></main>");

    const root = await emit(TABS("root:", "list", "TabsList"));
    expect(changedSlots(before, root)).toEqual(["src/tabs.tsx#Tabs"]);
    await patch(store, root, ["src/tabs.tsx#Tabs" as SlotId]);
    expect(html(host)).toBe("<main><div>root:<ul>list</ul></div></main>");

    const list = await emit(TABS("root:", "items", "TabsList"));
    expect(changedSlots(root, list)).toEqual(["src/tabs.tsx#TabsList"]);
    await patch(store, list, ["src/tabs.tsx#TabsList" as SlotId]);
    expect(html(host)).toBe("<main><div>root:<ul>items</ul></div></main>");

    // The assignment is edited: its reader is selected with the module scope and reads the new member.
    const member = await emit(TABS("root:", "items", "TabsPanel"));
    const selected = changedSlots(list, member);
    expect(selected).toEqual(["src/App.tsx#App", "src/tabs.tsx#<module-scope>"]);
    await patch(store, member, selected);
    expect(html(host)).toBe("<main><div>root:<ol>panel</ol></div></main>");
  }, 60_000);

  it("is read by a tag in the file that assigned it", async () => {
    const { host } = await mount(
      (
        await emit([
          {
            path: "src/App.tsx",
            source:
              "function TabsList() {\n  return <ul>list</ul>;\n}\n" +
              "function Tabs(props: { children?: unknown }) {\n  return <div>{props.children as never}</div>;\n}\n" +
              "Tabs.List = TabsList;\n" +
              "export default function App() {\n  return <main><Tabs><Tabs.List /></Tabs></main>;\n}\n",
          },
        ])
      ).cold,
    );
    expect(html(host)).toBe("<main><div><ul>list</ul></div></main>");
  }, 60_000);

  it("is also reachable from Object.assign and from the component's own file", async () => {
    const { host } = await mount(
      (
        await emit([
          {
            path: "src/tabs.tsx",
            source:
              "function TabsList() {\n  return <ul>list</ul>;\n}\n" +
              "function TabsRoot(props: { children?: unknown }) {\n  return <div>{props.children as never}</div>;\n}\n" +
              "export const Tabs = Object.assign(TabsRoot, { List: TabsList });\n" +
              "export function Both() {\n  return <TabsRoot><Tabs.List /></TabsRoot>;\n}\n",
          },
          {
            path: "src/App.tsx",
            source:
              'import { Both, Tabs } from "./tabs";\n' +
              "export default function App() {\n  return <main><Tabs><Tabs.List /></Tabs><Both /></main>;\n}\n",
          },
        ])
      ).cold,
    );
    expect(html(host)).toBe("<main><div><ul>list</ul></div><div><ul>list</ul></div></main>");
  }, 60_000);
});

describe("two files that each assign a member onto the other's component", () => {
  const files = (panel: string, extra: string): Files => [
    {
      path: "src/tabs.tsx",
      source:
        'import { Panel } from "./panel";\n' +
        "export function Tabs(props: { children?: unknown }) {\n  return <div>{props.children as never}</div>;\n}\n" +
        `Tabs.Panel = Panel;\n${extra}`,
    },
    {
      path: "src/panel.tsx",
      source:
        'import { Tabs } from "./tabs";\n' +
        `export function Panel() {\n  return <p>${panel}</p>;\n}\nPanel.Tabs = Tabs;\n`,
    },
    {
      path: "src/App.tsx",
      source:
        'import { Panel } from "./panel";\nimport { Tabs } from "./tabs";\n' +
        "export default function App() {\n" +
        "  return <main><Tabs><Tabs.Panel /></Tabs><Panel.Tabs><i>{String(Tabs.Panel === Panel)}</i></Panel.Tabs></main>;\n}\n",
    },
  ];

  it("evaluates each scope once: both members are set, across patches of either file", async () => {
    const before = await emit(files("panel", ""));
    // Each scope reads the other: it names a component the other one extends.
    expect(deltaOf(before, "src/tabs.tsx#<module-scope>" as SlotId)).toContain(
      '= _$ref("src/panel.tsx#<module-scope>")({})();',
    );
    expect(deltaOf(before, "src/panel.tsx#<module-scope>" as SlotId)).toContain(
      '= _$ref("src/tabs.tsx#<module-scope>")({})();',
    );
    const { store, host } = await mount(before.cold);
    expect(html(host)).toBe("<main><div><p>panel</p></div><div><i>true</i></div></main>");

    const body = await emit(files("edited", ""));
    let selected = changedSlots(before, body);
    expect(selected).toEqual(["src/panel.tsx#Panel"]);
    await patch(store, body, selected);
    expect(html(host)).toBe("<main><div><p>edited</p></div><div><i>true</i></div></main>");

    // An edit of either scope recreates both, since each reads the other. Whichever runs first
    // in the reveal reads one that has not run: the reveal fails as a whole and the page keeps
    // the revision it had. A reload evaluates both in order, as the first render did.
    const scope = await emit(files("edited", 'Tabs.kind = "tabs";\n'));
    selected = changedSlots(body, scope);
    expect(selected).toEqual([
      "src/App.tsx#App",
      "src/panel.tsx#<module-scope>",
      "src/tabs.tsx#<module-scope>",
    ]);
    await expect(patch(store, scope, selected)).rejects.toMatchObject({
      code: "KST_ACTIVATION_TRANSACTION_FAILED",
    });
    flush();
    expect(html(host)).toBe("<main><div><p>edited</p></div><div><i>true</i></div></main>");
    const reloaded = await mount(scope.cold);
    expect(html(reloaded.host)).toBe("<main><div><p>edited</p></div><div><i>true</i></div></main>");
    expect((reloaded.store._$ref("src/tabs.tsx#Tabs" as SlotId) as { kind?: string }).kind).toBe(
      "tabs",
    );
  }, 60_000);
});

// A module scope that declares a class mints a new class each time it runs, while signals may hold
// instances of the old one. A patch that selects such a scope's delta reloads the document
// (`classScopes`, read by the patch loader against the deltas it selects).
describe("a module scope that declares a class", () => {
  const COUNTER_SCOPE = "src/counter.ts#<module-scope>" as SlotId;
  const files = (
    edit: Partial<Record<"label" | "partner" | "app", string>> & { readonly n?: number } = {},
  ): Files => [
    {
      path: "src/counter.ts",
      source:
        'import { partner } from "./partner";\n' +
        `export class Counter {\n  n = ${edit.n ?? 0};\n}\n` +
        `export const label = "${edit.label ?? "count"}";\n` +
        "export function describe() {\n  return partner();\n}\n",
    },
    {
      // Reads the counter scope, which reads it back: a cycle partner.
      path: "src/partner.ts",
      source:
        'import { Counter } from "./counter";\n' +
        `export function partner() {\n  return "${edit.partner ?? "p"}";\n}\n` +
        "export function make() {\n  return new Counter();\n}\n",
    },
    {
      // Only constructs the class.
      path: "src/App.tsx",
      source:
        'import { Counter, label } from "./counter";\n' +
        "export default function App() {\n  const counter = new Counter();\n" +
        `  return <main>{label}{String(counter.n)}${edit.app ?? ""}</main>;\n}\n`,
    },
  ];
  /**
   * What the patch loader reloads for: a selected or removed slot that is a class scope of the
   * installed image or of the successor.
   */
  const recreatedClassScopes = (
    before: Awaited<ReturnType<typeof emit>>,
    after: Awaited<ReturnType<typeof emit>>,
  ): SlotId[] =>
    [
      ...changedSlots(before, after),
      ...[...before.deltas.keys()].filter((s) => !after.deltas.has(s)),
    ]
      .filter((slot) => before.classScopes.includes(slot) || after.classScopes.includes(slot))
      .sort();

  it("is marked, and a patch that recreates it is marked whether or not the class changed", async () => {
    const before = await emit(files());
    expect(before.classScopes).toEqual([COUNTER_SCOPE]);
    expect(deltaOf(before, COUNTER_SCOPE)).toMatch(
      /let Counter\$[0-9a-f]{32} = class Counter \{\n\s+n = 0;/u,
    );

    // An edit to the class.
    expect(recreatedClassScopes(before, await emit(files({ n: 1 })))).toEqual([COUNTER_SCOPE]);
    // An edit to another declaration of the class's file: the class text is unchanged.
    expect(recreatedClassScopes(before, await emit(files({ label: "n" })))).toEqual([
      COUNTER_SCOPE,
    ]);
    // An edit to only a cycle partner.
    const partner = await emit(files({ partner: "q" }));
    expect(changedSlots(before, partner)).toContain("src/partner.ts#<module-scope>");
    expect(recreatedClassScopes(before, partner)).toEqual([COUNTER_SCOPE]);
  }, 60_000);

  it("is not recreated by an edit to a component in another file that only constructs it", async () => {
    const before = await emit(files());
    const app = await emit(files({ app: "!" }));
    expect(changedSlots(before, app)).toEqual([APP]);
    expect(recreatedClassScopes(before, app)).toEqual([]);
    // Without a class the same scope is not marked.
    const classless = files().map((file) =>
      file.path === "src/counter.ts"
        ? {
            ...file,
            source: file.source.replace(
              /export class Counter \{[^}]*\}\n/u,
              "export const Counter = 0;\n",
            ),
          }
        : file,
    );
    expect(classless[0]!.source).toContain("export const Counter = 0;");
    expect((await emit(classless)).classScopes).toEqual([]);
  }, 60_000);

  it.each([
    [
      "replaced by a same-named function",
      [
        {
          path: "src/counter.ts",
          source:
            'export function Counter(): number {\n  return 0;\n}\nexport const label = "count";\n',
        },
      ],
    ],
    ["deleted", [{ path: "src/counter.ts", source: 'export const label = "count";\n' }]],
    ["deleted with its file", []],
  ] as const)(
    "is recreated when the class is %s",
    async (_name, successor) => {
      const app = {
        path: "src/App.tsx",
        source: "export default function App() {\n  return <main>app</main>;\n}\n",
      };
      const before = await emit([
        {
          path: "src/counter.ts",
          source: 'export class Counter {\n  n = 0;\n}\nexport const label = "count";\n',
        },
        app,
      ]);
      const after = await emit([...successor, app]);
      expect(after.classScopes).toEqual([]);
      expect(recreatedClassScopes(before, after)).toEqual([COUNTER_SCOPE]);
    },
    60_000,
  );
});

// The scope binds a class under its emitted spelling, but the class keeps its authored `name`, as
// `this.name = this.constructor.name` in an `Error` subclass relies on. Its own reads in its body
// reach its inner binding, which static initializers read before the outer binding is initialized.
describe("a module scope class", () => {
  it("keeps its authored name, and its own reads in its body reach the class", async () => {
    const compiled = await emit([
      {
        path: "src/errors.ts",
        source:
          "export class HttpError extends Error {\n" +
          '  static readonly kind = "http";\n' +
          '  static first = new HttpError("first", 500);\n' +
          "  static label = HttpError.name;\n" +
          "  static all = { HttpError };\n" +
          "  status: number;\n" +
          "  constructor(message: string, status: number) {\n" +
          "    super(message);\n" +
          "    this.name = this.constructor.name;\n" +
          "    this.status = status;\n" +
          "  }\n" +
          "  static of(status: number): HttpError {\n" +
          '    return new HttpError("of", status);\n' +
          "  }\n" +
          "}\n" +
          "export class NotFound extends HttpError {\n" +
          "  constructor(message: string) {\n" +
          "    super(message, 404);\n" +
          "  }\n" +
          "}\n",
      },
      {
        path: "src/App.tsx",
        source:
          'import { HttpError, NotFound } from "./errors";\n' +
          "export default function App() {\n" +
          '  const missing = new NotFound("gone");\n' +
          "  const parts = [\n" +
          "    HttpError.name,\n" +
          "    HttpError.label,\n" +
          "    HttpError.first.name,\n" +
          "    String(HttpError.first instanceof HttpError),\n" +
          "    String(HttpError.all.HttpError === HttpError),\n" +
          "    HttpError.of(503).name,\n" +
          "    NotFound.name,\n" +
          "    missing.name,\n" +
          "    String(missing instanceof HttpError),\n" +
          "    String(missing.status),\n" +
          "  ];\n" +
          '  return <main>{parts.join(",")}</main>;\n' +
          "}\n",
      },
    ]);
    const scope = deltaOf(compiled, "src/errors.ts#<module-scope>" as SlotId);
    expect(scope).toMatch(/let HttpError\$[0-9a-f]{32} = class HttpError extends Error \{/u);
    expect(scope).toMatch(/let NotFound\$[0-9a-f]{32} = class NotFound extends HttpError\$/u);
    const { host } = await mount(compiled.cold);
    expect(html(host)).toBe(
      "<main>HttpError,HttpError,HttpError,true,true,HttpError,NotFound,NotFound,true,404</main>",
    );
  }, 60_000);
});

describe("a module scope that declares a class and reads a signal", () => {
  it("runs once: a later write to the signal mints no second class", async () => {
    const files: Files = [
      {
        path: "src/state.ts",
        source:
          'import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(0);\n',
      },
      {
        path: "src/counter.ts",
        source:
          'import { count } from "./state";\nexport class Counter {}\nexport const seen = count();\n',
      },
      {
        path: "src/App.tsx",
        source:
          'import { Counter, seen } from "./counter";\nimport { count } from "./state";\n' +
          "export default function App() {\n  const counter = new Counter();\n" +
          "  return <main>{seen}:{count()}:{String(counter instanceof Counter)}</main>;\n}\n",
      },
    ];
    const compiled = await emit(files);
    const { store, host } = await mount(compiled.cold);
    expect(html(host)).toBe("<main>0:0:true</main>");
    const record = (path: string) =>
      (store._$ref(`${path}#<module-scope>` as SlotId)({}) as () => Record<string, unknown>)();
    const named = (path: string, name: string) =>
      Object.entries(record(path)).find(([key]) => key.startsWith(`${name}$`))![1];
    const Counter = named("src/counter.ts", "Counter");
    expect(typeof Counter).toBe("function");

    (named("src/state.ts", "setCount") as (value: number) => void)(5);
    flush();
    // The scope body runs untracked: the read of `count` subscribed nothing, so the class and the
    // value read at module scope are the first run's.
    expect(html(host)).toBe("<main>0:5:true</main>");
    expect(named("src/counter.ts", "Counter")).toBe(Counter);
    expect(named("src/counter.ts", "seen")).toBe(0);
  }, 60_000);
});

describe("two module scopes that import a value from each other", () => {
  it("refuse the name the unfinished scope does not hold yet, as an ES module does", async () => {
    const compiled = await emit([
      {
        path: "src/a.tsx",
        source: 'import { b } from "./b";\nexport const a = "a";\nexport const ab = a + b;\n',
      },
      {
        path: "src/b.tsx",
        source: 'import { a } from "./a";\nexport const b = "b";\nexport const ba = b + a;\n',
      },
      {
        path: "src/App.tsx",
        source:
          'import { ab } from "./a";\nexport default function App() {\n  return <main>{ab}</main>;\n}\n',
      },
    ]);
    await expect(mount(compiled.cold)).rejects.toThrow(
      "Cannot access 'a' of src/a.tsx#<module-scope> before initialization: " +
        "its module scope is still evaluating (import cycle)",
    );
  }, 60_000);
});

describe("a module scope read while it is still evaluating", () => {
  it("names the cause when the reader is a function its own statements called", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          'const prefix = "p";\nfunction Row(props: { label: string }) {\n  return <b>{prefix}{props.label}</b>;\n}\n' +
          'const made = Row({ label: "m" });\nexport default function App() {\n  return <main>{made}</main>;\n}\n',
      },
    ]);
    await expect(mount(compiled.cold)).rejects.toThrow(
      "Cannot access 'prefix' of src/App.tsx#<module-scope> before initialization: " +
        "its module scope is still evaluating (code its own statements called reads it)",
    );
  }, 60_000);

  it("keeps reporting the error of a first evaluation that threw, not a cycle", () => {
    const store = installClientExecution(() => Promise.reject(new Error("no imports")));
    cleanups.push(() => store.dispose());
    const scope = "src/a.tsx#<module-scope>" as SlotId;
    let runs = 0;
    store._$define(scope, () => {
      runs += 1;
      throw new Error("first evaluation");
    });
    const read = () => (store._$ref(scope)({}) as () => { answer: number })().answer;
    expect(read).toThrow("first evaluation");
    // The scope's node holds the error. A later reader gets it again: the scope is neither run a
    // second time nor taken for one that is still evaluating.
    resetErrorHalt();
    expect(read).toThrow("first evaluation");
    expect(runs).toBe(1);
  });
});

describe("a direct call of a project component", () => {
  const CALLS = (row: string, app: string): Files => [
    {
      path: "src/row.tsx",
      source: `export function Row(props: { label: string }) {\n  return <b>${row}{props.label}</b>;\n}\n`,
    },
    {
      path: "src/App.tsx",
      source:
        'import { Row } from "./row";\nconst made = Row({ label: "m" });\n' +
        `export default function App() {\n  return <main>${app}{made}{Row({ label: "a" })}</main>;\n}\n`,
    },
  ];

  it("runs the component as a plain function, in a component body and at module scope", async () => {
    const compiled = await emit(CALLS("", ""));
    // No chunk names the callee's function: each binds the slot's call port.
    for (const slot of ["src/App.tsx#App", "src/App.tsx#<module-scope>"] as SlotId[]) {
      const delta = deltaOf(compiled, slot);
      expect(delta).toContain('= _$ref("src/row.tsx#Row", "call");');
      expect(delta).not.toMatch(/\bRow\$[0-9a-f]{32}\b/u);
    }
    const { store, host } = await mount(compiled.cold);
    expect(html(host)).toBe("<main><b>m</b><b>a</b></main>");
    // A plain call: the definition's own result, with no instance or accessor in between.
    const made = { made: true };
    const call = store._$ref("src/row.tsx#Row" as SlotId, "call");
    expect(store._$ref("src/row.tsx#Row" as SlotId, "call")).toBe(call);
    const tx = beginPatch(
      { write: ["src/row.tsx#Row" as SlotId], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land("src/row.tsx#Row" as SlotId, () => made);
    await tx.settled;
    expect(call({})).toBe(made);
  }, 60_000);

  it("is the same plain call in a client that hydrates a server render", async () => {
    const { store } = await mount((await emit(CALLS("", ""))).cold);
    // A document that carries server hydration records, which a session requires.
    vi.stubGlobal("_$HY", { r: {} });
    const session = openHydrationSession({
      renderId: "direct-call",
      clientOnlySlots: [],
      derivedRegions: [],
    });
    // The lowering replaces `_$ref` and `_$at` and copies the rest of the client it is given.
    const lowered = session.lower(store as unknown as Parameters<typeof session.lower>[0]);
    const row = "src/row.tsx#Row" as SlotId;
    // The lowering wraps placements. A call port is not one: it passes through untouched.
    expect(lowered._$ref(row, "call")).toBe(store._$ref(row, "call"));
    expect(lowered._$ref(row, "call")).not.toBe(lowered._$ref(row));
    const made = (lowered._$ref(row, "call") as (props: { label: string }) => unknown)({
      label: "z",
    });
    expect((made as HTMLElement).outerHTML.replace(/<!--[^>]*-->/gu, "")).toBe("<b>z</b>");
  }, 60_000);

  it("follows a patch of the component: every caller is selected with it", async () => {
    const before = await emit(CALLS("", ""));
    const { store, host } = await mount(before.cold);
    const after = await emit(CALLS("!", ""));
    const selected = changedSlots(before, after);
    expect(selected).toEqual(["src/App.tsx#<module-scope>", "src/App.tsx#App", "src/row.tsx#Row"]);
    await patch(store, after, selected);
    expect(html(host)).toBe("<main><b>!m</b><b>!a</b></main>");
  }, 60_000);

  it("stays bound when only the caller is patched", async () => {
    const before = await emit(CALLS("", ""));
    const { store, host } = await mount(before.cold);
    const after = await emit(CALLS("", "x"));
    const selected = changedSlots(before, after);
    expect(selected).toEqual(["src/App.tsx#App"]);
    await patch(store, after, selected);
    expect(html(host)).toBe("<main>x<b>m</b><b>a</b></main>");
  }, 60_000);

  // The caller is linked to the callee's compiled code, not to its text.
  const LINKED = (leaf: string, label: string): Files => [
    { path: "src/a.tsx", source: "export function Leaf() {\n  return <i>a</i>;\n}\n" },
    { path: "src/b.tsx", source: "export function Leaf() {\n  return <u>b</u>;\n}\n" },
    {
      path: "src/row.tsx",
      source:
        `import { Leaf } from "./${leaf}";\n` +
        `export function Row(props: { label: ${label} }) {\n  return <b><Leaf />{props.label}</b>;\n}\n`,
    },
    {
      path: "src/App.tsx",
      source:
        'import { Row } from "./row";\nexport default function App() {\n  return <main>{Row({ label: "a" })}</main>;\n}\n',
    },
  ];

  it("selects nothing for an edit that leaves the component's compiled code unchanged", async () => {
    const before = await emit(LINKED("a", "string"));
    const after = await emit(LINKED("a", "string | number"));
    expect(changedSlots(before, after)).toEqual([]);
  }, 60_000);

  it("selects every caller when the component's code changes and its text does not", async () => {
    const before = await emit(LINKED("a", "string"));
    const { store, host } = await mount(before.cold);
    expect(html(host)).toBe("<main><b><i>a</i>a</b></main>");
    // `Leaf` now resolves to another file's component: `Row`'s body text is the same.
    const after = await emit(LINKED("b", "string"));
    const selected = changedSlots(before, after);
    expect(selected).toEqual(["src/App.tsx#App", "src/row.tsx#Row"]);
    await patch(store, after, selected);
    expect(html(host)).toBe("<main><b><u>b</u>a</b></main>");
  }, 60_000);
});

describe("several direct calls of a component that renders a child component", () => {
  const files = (leaf: string, row: string, app: string, body: string): Files => [
    {
      path: "src/leaf.tsx",
      source: `export function Leaf(props: { label: string }) {\n  return <i>${leaf}{props.label}</i>;\n}\n`,
    },
    {
      path: "src/row.tsx",
      source:
        'import { Leaf } from "./leaf";\n' +
        `export function Row(props: { label: string }) {\n  return <b>${row}<Leaf label={props.label} /></b>;\n}\n`,
    },
    {
      path: "src/App.tsx",
      source:
        'import { Row } from "./row";\n' +
        `export default function App(props: { labels: () => string[] }) {\n  return <main>${app}${body}</main>;\n}\n`,
    },
  ];

  it.each([
    ["called twice", '{Row({ label: "a" })}{Row({ label: "b" })}'],
    ["called beside its tag form", '{Row({ label: "a" })}<Row label="b" />'],
    ["called in .map", "{props.labels().map((label) => Row({ label }))}"],
  ])(
    "%s: each call has its own child, across patches of the child, the callee and the caller",
    async (_name, body) => {
      const [labels, setLabels] = createSignal(["a", "b"]);
      const before = await emit(files("", "", "", body));
      const { store, host } = await mount(before.cold, { labels });
      expect(html(host)).toBe("<main><b><i>a</i></b><b><i>b</i></b></main>");

      const leaf = await emit(files("~", "", "", body));
      let selected = changedSlots(before, leaf);
      expect(selected).toEqual(["src/leaf.tsx#Leaf"]);
      await patch(store, leaf, selected);
      expect(html(host)).toBe("<main><b><i>~a</i></b><b><i>~b</i></b></main>");

      const row = await emit(files("~", "!", "", body));
      selected = changedSlots(leaf, row);
      expect(selected).toEqual(["src/App.tsx#App", "src/row.tsx#Row"]);
      await patch(store, row, selected);
      expect(html(host)).toBe("<main><b>!<i>~a</i></b><b>!<i>~b</i></b></main>");

      const app = await emit(files("~", "!", "x", body));
      selected = changedSlots(row, app);
      expect(selected).toEqual(["src/App.tsx#App"]);
      await patch(store, app, selected);
      expect(html(host)).toBe("<main>x<b>!<i>~a</i></b><b>!<i>~b</i></b></main>");

      // A call is a function call: the expression it stands in still tracks what it reads.
      setLabels(["b", "c", "d"]);
      flush();
      expect(html(host)).toBe(
        body.includes("labels()")
          ? "<main>x<b>!<i>~b</i></b><b>!<i>~c</i></b><b>!<i>~d</i></b></main>"
          : "<main>x<b>!<i>~a</i></b><b>!<i>~b</i></b></main>",
      );
    },
    60_000,
  );
});

describe("a direct call whose callee reads a signal in its body", () => {
  it("re-runs with the expression that holds the call, as a function call does", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          "function Leaf(props: { label: string }) {\n  return <i>{props.label}</i>;\n}\n" +
          "function Row(props: { count: () => number; label: string }) {\n  const now = props.count();\n" +
          "  return <b>{now}<Leaf label={props.label} /></b>;\n}\n" +
          "export default function App(props: { count: () => number }) {\n" +
          '  return <main>{Row({ count: props.count, label: "a" })}{Row({ count: props.count, label: "b" })}</main>;\n}\n',
      },
    ]);
    const [count, setCount] = createSignal(0);
    const { host } = await mount(compiled.cold, { count });
    expect(html(host)).toBe("<main><b>0<i>a</i></b><b>0<i>b</i></b></main>");
    setCount(7);
    flush();
    expect(html(host)).toBe("<main><b>7<i>a</i></b><b>7<i>b</i></b></main>");
  }, 60_000);
});

describe("a module-scope component made by a Solid factory", () => {
  /** Let the import broker's promise and the read it resumes settle. */
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  };

  it("dynamic(): renders as a tag and from a table, and follows a patch of its target", async () => {
    const files = (view: string): Files => [
      {
        path: "src/App.tsx",
        source:
          'import { dynamic, Dynamic } from "@solidjs/web";\n' +
          `function Viewer() {\n  return <b>${view}</b>;\n}\n` +
          "const Active = dynamic(() => Viewer);\nconst rows = [{ component: Active }];\n" +
          "export default function App() {\n" +
          "  return <main><Active /><Dynamic component={rows[0].component} /></main>;\n}\n",
      },
    ];
    const before = await emit(files("view"));
    const { store, host } = await mount(before.cold);
    expect(html(host)).toBe("<main><b>view</b><b>view</b></main>");
    const after = await emit(files("seen"));
    const selected = changedSlots(before, after);
    // The factory holds the target's slot handle, so the module scope is not recreated.
    expect(selected).toEqual(["src/App.tsx#Viewer"]);
    await patch(store, after, selected);
    expect(html(host)).toBe("<main><b>seen</b><b>seen</b></main>");
  }, 60_000);

  it.each([
    ["the export option", 'lazy(() => import("./heavy"), { export: "Heavy" })'],
    [
      "a default-shaped module",
      'lazy(() => import("./heavy").then((module) => ({ default: module.Heavy })))',
    ],
  ])(
    "lazy() with %s: loads a project file, as a tag and from a table, and follows a patch",
    async (_name, factory) => {
      const files = (heavy: string): Files => [
        {
          path: "src/heavy.tsx",
          source: `export function Heavy() {\n  return <b>${heavy}</b>;\n}\n`,
        },
        {
          path: "src/App.tsx",
          source:
            'import { Dynamic } from "@solidjs/web";\nimport { lazy, Loading } from "solid-js";\n' +
            `const Heavy = ${factory};\nconst routes = [{ path: "/x", component: Heavy }];\n` +
            "export default function App() {\n  return (\n    <main>\n" +
            "      <Loading fallback={<i>wait</i>}><Heavy /><Dynamic component={routes[0].component} /></Loading>\n" +
            "    </main>\n  );\n}\n",
        },
      ];
      const before = await emit(files("heavy"));
      const { store, host } = await mount(before.cold, {}, before.imports);
      expect(html(host)).toBe("<main><i>wait</i></main>");
      await settle();
      expect(html(host)).toBe("<main><b>heavy</b><b>heavy</b></main>");

      // The loaded module's export is the component's slot handle: the mounted instances follow.
      // The importer names the target by path, so its module scope is not recreated.
      const after = await emit(files("light"));
      const selected = changedSlots(before, after);
      expect(selected).toEqual(["src/heavy.tsx#Heavy"]);
      await patch(store, after, selected);
      expect(html(host)).toBe("<main><b>light</b><b>light</b></main>");

      // An edit of the importer's own scope makes a new lazy component, which imports again. The
      // namespace it asks for is the one the cold module installed, now reading the edited target.
      const moved = await emit(
        files("light").map((file) =>
          file.path !== "src/App.tsx"
            ? file
            : {
                path: file.path,
                source: file.source.replace('path: "/x"', 'path: "/y"'),
              },
        ),
      );
      const reselected = changedSlots(after, moved);
      expect(reselected).toEqual(["src/App.tsx#<module-scope>", "src/App.tsx#App"]);
      await patch(store, moved, reselected);
      await settle();
      expect(html(host)).toBe("<main><b>light</b><b>light</b></main>");
    },
    60_000,
  );

  describe("when a patch changes what the imported file exports", () => {
    const files = (heavy: readonly string[], lazy: readonly string[], text = "heavy"): Files => [
      {
        path: "src/heavy.tsx",
        source: heavy
          .map((name) =>
            name === "Heavy"
              ? `export function Heavy() {\n  return <b>${text}</b>;\n}\n`
              : `export function ${name}() {\n  return <em>${name.toLowerCase()}</em>;\n}\n`,
          )
          .join(""),
      },
      {
        path: "src/App.tsx",
        source:
          'import { lazy, Loading } from "solid-js";\n' +
          lazy
            .map(
              (name) => `const ${name} = lazy(() => import("./heavy"), { export: "${name}" });\n`,
            )
            .join("") +
          "export default function App() {\n  return (\n    <main>\n" +
          `      <Loading fallback={<i>wait</i>}>${lazy.map((name) => `<${name} />`).join("")}</Loading>\n` +
          "    </main>\n  );\n}\n",
      },
    ];

    it("the namespace row lists each export, a component by its slot", async () => {
      expect((await emit(files(["Heavy", "Light"], ["Heavy"]))).namespaces).toEqual([
        {
          namespaceId: "cross-chunk-bindings:src/heavy.tsx",
          path: "src/heavy.tsx",
          exports: [
            { authored: "Heavy", emitted: "src/heavy.tsx#Heavy" },
            { authored: "Light", emitted: "src/heavy.tsx#Light" },
          ],
        },
      ]);
    }, 60_000);

    it("an added export the importer starts to load needs the reload: the booted namespace does not list it", async () => {
      const before = await emit(files(["Heavy"], ["Heavy"]));
      const after = await emit(files(["Heavy", "Light"], ["Heavy", "Light"]));
      // The loader's test of a patch manifest against the document (`patch-loader.test.ts` (p2)).
      expect(projectNamespacesInstalled(before.namespaces, after.namespaces)).toBe(false);
      // What the reload shows.
      const { host } = await mount(after.cold, {}, after.imports);
      await settle();
      expect(html(host)).toBe("<main><b>heavy</b><em>light</em></main>");
    }, 60_000);

    it("a patch that leaves the export list alone lands without one", async () => {
      const before = await emit(files(["Heavy", "Light"], ["Heavy"]));
      const { store, host } = await mount(before.cold, {}, before.imports);
      await settle();
      // An edit inside the imported file, then the importer starting to load a listed export.
      const body = await emit(files(["Heavy", "Light"], ["Heavy"], "edited"));
      const importer = await emit(files(["Heavy", "Light"], ["Heavy", "Light"], "edited"));
      expect(projectNamespacesInstalled(before.namespaces, body.namespaces)).toBe(true);
      expect(projectNamespacesInstalled(before.namespaces, importer.namespaces)).toBe(true);
      await patch(store, body, changedSlots(before, body));
      await patch(store, importer, changedSlots(body, importer));
      await settle();
      expect(html(host)).toBe("<main><b>edited</b><em>light</em></main>");
    }, 60_000);
  });

  describe("beside module state in the importing file", () => {
    const files = (heavy: string, other: string): Files => [
      {
        path: "src/heavy.tsx",
        source: `export function Heavy() {\n  return <b>${heavy}</b>;\n}\n`,
      },
      {
        path: "src/Later.tsx",
        source:
          'import { count } from "./App";\nexport function Later() {\n  return <u>{count()}</u>;\n}\n',
      },
      {
        path: "src/App.tsx",
        source:
          'import { createSignal, lazy, Loading, Show } from "solid-js";\nimport { Later } from "./Later";\n' +
          'const Heavy = lazy(() => import("./heavy"), { export: "Heavy" });\n' +
          "export const [count, setCount] = createSignal(0);\n" +
          `function Other() {\n  return <s>${other}</s>;\n}\n` +
          "export default function App(props: { set: (set: (next: number) => void) => void; later: () => boolean }) {\n" +
          "  props.set(setCount);\n  return (\n    <main>\n" +
          "      <Loading fallback={<i>wait</i>}><Heavy /></Loading><Other /><p>{count()}</p>\n" +
          "      <Show when={props.later()}><Later /></Show>\n    </main>\n  );\n}\n",
      },
    ];
    /** Mount with the count set to 5 through the setter `App` hands out. */
    const mounted = async (before: Awaited<ReturnType<typeof emit>>) => {
      let setCount: (next: number) => void = () => undefined;
      const [later, setLater] = createSignal(false);
      const { store, host } = await mount(
        before.cold,
        {
          set: (set: (next: number) => void) => {
            setCount = set;
          },
          later,
        },
        before.imports,
      );
      await settle();
      setCount(5);
      flush();
      expect(html(host)).toBe("<main><b>heavy</b><s>o</s><p>5</p></main>");
      return {
        store,
        host,
        set: (next: number) => {
          setCount(next);
          flush();
        },
        showLater: () => {
          setLater(true);
          flush();
        },
      };
    };

    it("an edit of the lazily imported file keeps the importer's module scope", async () => {
      const before = await emit(files("heavy", "o"));
      const { store, host, set, showLater } = await mounted(before);
      const after = await emit(files("light", "o"));
      const selected = changedSlots(before, after);
      expect(selected).toEqual(["src/heavy.tsx#Heavy"]);
      await patch(store, after, selected);
      // One module scope: the mounted reader, a reader mounted afterwards and the setter agree.
      showLater();
      expect(html(host)).toBe("<main><b>light</b><s>o</s><p>5</p><u>5</u></main>");
      set(9);
      expect(html(host)).toBe("<main><b>light</b><s>o</s><p>9</p><u>9</u></main>");
    }, 60_000);

    it("a scope recreated for its import table re-runs every reader of it", async () => {
      const before = await emit(files("heavy", "o"));
      const { store, host, set, showLater } = await mounted(before);
      // `Other` reads nothing from the scope. Its edit changes the file's identity, which the
      // file's import table authenticates; the scope's bytes name that table.
      const after = await emit(files("heavy", "x"));
      expect(after.imports[0]!.tableId).not.toBe(before.imports[0]!.tableId);
      const selected = changedSlots(before, after);
      expect(selected).toEqual([
        "src/App.tsx#<module-scope>",
        "src/App.tsx#App",
        "src/App.tsx#Other",
        "src/Later.tsx#Later",
      ]);
      await patch(store, after, selected);
      await settle();
      // The scope is new, so its state starts over, in one place: no reader keeps the old one.
      showLater();
      expect(html(host)).toBe("<main><b>heavy</b><s>x</s><p>0</p><u>0</u></main>");
      set(9);
      expect(html(host)).toBe("<main><b>heavy</b><s>x</s><p>9</p><u>9</u></main>");
    }, 60_000);
  });
});

describe("one local name bound differently in two files", () => {
  it("gives each file the export it imported", async () => {
    const compiled = await emit([
      {
        path: "src/pick.tsx",
        source:
          'import { Show as Gate } from "solid-js";\n' +
          "export function Pick(props: { value: string }) {\n" +
          '  return <Gate when={props.value === "a"} fallback={<i>other</i>}><b>a</b></Gate>;\n}\n',
      },
      {
        path: "src/App.tsx",
        source:
          'import { For as Gate } from "solid-js";\nimport { Pick } from "./pick";\n' +
          "export default function App() {\n" +
          '  return <main><Pick value="a" /><Pick value="b" /><Gate each={["x", "y"]}>{(row) => <u>{row}</u>}</Gate></main>;\n}\n',
      },
    ]);
    // Both exports are imported; one keeps the authored local and the other takes a fresh one.
    const header = compiled.cold.slice(0, compiled.cold.indexOf("\n"));
    const locals = new Map(
      [...header.matchAll(/\b(Show|For) as (\S+?)[,\s]/gu)].map((match) => [match[1], match[2]]),
    );
    expect([...locals.keys()].sort()).toEqual(["For", "Show"]);
    expect(new Set(locals.values()).size).toBe(2);
    expect([...locals.values()]).toContain("Gate");
    const { host } = await mount(compiled.cold);
    expect(html(host)).toBe("<main><b>a</b><i>other</i><u>x</u><u>y</u></main>");
  }, 60_000);

  it("keeps two project targets, a package export and a module-scope const apart", async () => {
    const compiled = await emit([
      {
        path: "src/a.tsx",
        source: 'export function CardA() {\n  return <i>a</i>;\n}\nexport const toneA = "ta";\n',
      },
      {
        path: "src/b.tsx",
        source: 'export function CardB() {\n  return <b>b</b>;\n}\nexport const toneB = "tb";\n',
      },
      {
        path: "src/one.tsx",
        source:
          'import { CardA as Card, toneA as tone } from "./a";\n' +
          "export function One() {\n  return <p><Card />{tone}</p>;\n}\n",
      },
      {
        path: "src/two.tsx",
        source:
          'import { Dynamic } from "@solidjs/web";\n' +
          'export function Two() {\n  return <Dynamic component="em">two</Dynamic>;\n}\n',
      },
      {
        path: "src/three.tsx",
        source:
          'const Dynamic = "three";\nexport function Three() {\n  return <u>{Dynamic}</u>;\n}\n',
      },
      {
        path: "src/App.tsx",
        source:
          'import { CardB as Card, toneB as tone } from "./b";\n' +
          'import { One } from "./one";\nimport { Two } from "./two";\nimport { Three } from "./three";\n' +
          "export default function App() {\n  return <main><One /><Card />{tone}<Two /><Three /></main>;\n}\n",
      },
    ]);
    const { host } = await mount(compiled.cold);
    expect(html(host)).toBe("<main><p><i>a</i>ta</p><b>b</b>tb<em>two</em><u>three</u></main>");
  }, 60_000);
});

describe("a plain named import used only as a type", () => {
  // `Accessor` and `Component` are type-only exports of `solid-js`: no ES module binding exists.
  const TYPED: Files = Object.freeze([
    {
      path: "src/count.tsx",
      source:
        'import { Accessor, Component } from "solid-js";\n' +
        "export const read = (value: Accessor<number>): number => value();\n" +
        "export function Count(props: Parameters<Component<{ n: Accessor<number> }>>[0]) {\n" +
        "  return <b>{read(props.n)}</b>;\n}\n",
    },
    {
      path: "src/App.tsx",
      source:
        'import { Accessor, createSignal } from "solid-js";\nimport { Count } from "./count";\n' +
        "export default function App() {\n  const [n] = createSignal(2);\n" +
        "  const shown: Accessor<number> = n;\n  return <main><Count n={shown} /></main>;\n}\n",
    },
  ]);
  const bindsTypeName = (module: string): boolean =>
    /^import [^;]*\b(Accessor|Component)\b/mu.test(module);

  it("emits no binding for it, and the cold module and every delta module link", async () => {
    const compiled = await emit(TYPED);
    expect(bindsTypeName(compiled.cold)).toBe(false);
    for (const slot of compiled.deltas.keys())
      expect(bindsTypeName(deltaOf(compiled, slot))).toBe(false);
    const { host } = await mount(compiled.cold);
    expect(html(host)).toBe("<main><b>2</b></main>");
    for (const slot of compiled.deltas.keys()) await evaluate(deltaOf(compiled, slot));
  }, 60_000);
});

describe("a function holding an import(), read from another file", () => {
  // The function is a slot body in its own file's chunk, not a module-scope binding.
  const LAZY = (value: string): Files[number] => ({
    path: "src/lazy.tsx",
    source: `export function later() {\n  if (Math.random() < 0) void import("solid-js");\n  return "${value}";\n}\n`,
  });
  const APP = (tag: string): Files[number] => ({
    path: "src/App.tsx",
    source: `import { later } from "./lazy";\nexport default function App() {\n  return <p>{later()}-${tag}</p>;\n}\n`,
  });

  type Linked = Readonly<{
    cold: string;
    deltas: ReadonlyMap<SlotId, { readonly hash: string; readonly bytes: Uint8Array }>;
  }>;
  /** The whole project compiled as one input, and its deltas. */
  async function wholeProject(files: Files): Promise<Linked> {
    const compiled = await emit(files);
    return { cold: compiled.cold, deltas: compiled.deltas };
  }
  /** Each file compiled as its own owner, as the daemon does, then linked. */
  async function perOwner(files: Files): Promise<Linked> {
    const [project, derived] = await Promise.all([
      normalizeProjectModules([...files], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      }),
      deriveProject(files),
    ]);
    const roster = deriveAuthenticatedAuthoredSiteRoster(
      derived,
      Object.freeze({
        sessionId: "cross-chunk-bindings",
        walEpoch: "test",
        seq: 0,
        projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    );
    const known = new Set(project.files.map((file) => file.path));
    const owners = [];
    for (const file of project.files) {
      const resolvedTargets = [...new Set(file.imports.map((binding) => binding.specifier))].map(
        (specifier) => {
          const target = project.files.find(
            (row) => row.path === resolveSpecifier(file.path, specifier, known),
          )!;
          return {
            routedSpecifier: specifier,
            targetPath: target.path,
            targetModuleId: target.nf.id,
            exports: file.imports
              .filter((binding) => binding.specifier === specifier)
              .map((binding) => ({
                authored: binding.imported,
                declaration: target.nf.children.find(
                  (node) => node.exported === true && node.atoms.includes(binding.imported),
                )!,
              })),
          };
        },
      );
      const input = clientClaimPartitionInputForCurrentFileV1(
        { projectId: "cross-chunk-bindings" },
        file,
        {
          routing: undefined,
          project: { ...project, files: [file] },
          verificationProject: project,
          ownerCompilationFacts: clientOwnerCompilationFactsV1({
            entry: APP_SLOT,
            owner: file,
            resolvedTargets,
          }),
          admittedEntityNames: [],
          authoredSiteRoster: roster,
        },
      );
      owners.push(...(await emitRevision(input!, authority)).linkOwners);
    }
    const linked = await materializeClientLinkCompositionV1({
      owners,
      entry: APP_SLOT,
      libraryUrl: LIBRARY.url,
    });
    return { cold: new TextDecoder().decode(linked.module.bytes), deltas: linked.deltas };
  }
  const APP_SLOT = "src/App.tsx#App" as SlotId;
  const LATER = "src/lazy.tsx#later" as SlotId;

  it.each([
    ["the whole project", wholeProject],
    ["each file as its owner", perOwner],
  ] as const)(
    "compiled as %s: reads it through its slot and follows an edit of the caller or of the function",
    async (_name, build) => {
      const first = await build([LAZY("one"), APP("a")]);
      const app = new TextDecoder().decode(first.deltas.get(APP_SLOT)!.bytes);
      expect(app).toContain(`= _$ref("${LATER}", "call");`);
      expect(app).not.toMatch(/\blater\$[0-9a-f]{32}\b/u);
      for (const [files, slots, text] of [
        [[LAZY("one"), APP("b")], [APP_SLOT], "one-b"],
        [[LAZY("two"), APP("a")], [APP_SLOT, LATER], "two-a"],
      ] as const) {
        const { store, host } = await mount(first.cold);
        expect(host.textContent).toBe("one-a");
        const next = await build(files);
        const selected = [...next.deltas]
          .filter(([slot, delta]) => first.deltas.get(slot)?.hash !== delta.hash)
          .map(([slot]) => slot)
          .sort();
        // The caller is linked to the function it calls, so an edit of the function selects it.
        expect(selected).toEqual([...slots].sort());
        const modules = await Promise.all(
          selected.map((slot) => evaluate(new TextDecoder().decode(next.deltas.get(slot)!.bytes))),
        );
        const tx = beginPatch(
          { write: selected, add: [], remove: [] },
          { store, report: () => undefined, mode: "prepare" },
        );
        for (const initialize of modules) {
          setSiteModuleUrl("src/App.tsx");
          initialize(tx.view);
        }
        expect(await tx.settled).toEqual({ landed: selected, failed: [] });
        tx.commit();
        flush();
        expect(host.textContent).toBe(text);
      }
    },
    60_000,
  );

  // A module statement of another file that extends the function (`box.prototype.get = …`) is
  // ordered before its readers only when the compile sees that file: not in an owner compile.
  it.each([
    ["the whole project", wholeProject, true],
    ["each file as its owner", perOwner, false],
  ] as const)(
    "compiled as %s: re-runs a reader that holds it as a value or constructs it, when it changes",
    async (_name, build, extended) => {
      const lazy = (value: string): Files[number] => ({
        path: "src/lazy.tsx",
        source:
          LAZY(value).source +
          'export function box() {\n  if (Math.random() < 0) void import("solid-js");\n  Object.assign(this, { at: 1 });\n}\n' +
          (extended ? 'box.prototype.get = function () {\n  return "g";\n};\n' : ""),
      });
      const app: Files[number] = {
        path: "src/App.tsx",
        source:
          'import { later, box } from "./lazy";\n' +
          "export default function App() {\n  const made = new box() as { at: number; get?(): string };\n" +
          "  return <p>{[1].map(later).join()}-{String(made instanceof box)}-{made.at}-{box.length}-{made.get?.()}</p>;\n}\n",
      };
      const first = await build([lazy("one"), app]);
      const { store, host } = await mount(first.cold);
      const tail = extended ? "-g" : "-";
      expect(host.textContent).toBe(`one-true-1-0${tail}`);
      const next = await build([lazy("two"), app]);
      const selected = [...next.deltas]
        .filter(([slot, delta]) => first.deltas.get(slot)?.hash !== delta.hash)
        .map(([slot]) => slot)
        .sort();
      // `box` names its file's import table, whose id follows the file's text; so does the scope.
      expect(selected).toEqual([
        APP_SLOT,
        ...(extended ? ["src/lazy.tsx#<module-scope>"] : []),
        "src/lazy.tsx#box",
        LATER,
      ]);
      const ordered = [
        ...selected.filter((slot) => slot.endsWith("#<module-scope>")),
        ...selected.filter((slot) => !slot.endsWith("#<module-scope>")),
      ];
      const modules = await Promise.all(
        ordered.map((slot) => evaluate(new TextDecoder().decode(next.deltas.get(slot)!.bytes))),
      );
      const tx = beginPatch(
        { write: ordered, add: [], remove: [] },
        { store, report: () => undefined, mode: "prepare" },
      );
      for (const initialize of modules) {
        setSiteModuleUrl("src/App.tsx");
        initialize(tx.view);
      }
      expect(await tx.settled).toEqual({ landed: ordered, failed: [] });
      tx.commit();
      flush();
      expect(host.textContent).toBe(`two-true-1-0${tail}`);
    },
    60_000,
  );

  it("constructs through a replaced prototype and preserves a derived constructor's prototype", async () => {
    const compiled = await emit([
      {
        path: "src/lazy.tsx",
        source:
          "export function box() {\n" +
          '  if (Math.random() < 0) void import("solid-js");\n  Object.assign(this, { at: 1 });\n}\n' +
          'box.prototype = { get() { return "g"; } };\n',
      },
      {
        path: "src/App.tsx",
        source:
          'import { box } from "./lazy";\n' +
          "export default function App() {\n" +
          "  const made = new box();\n  return <p>{made.get()}-{String(made instanceof box)}-{made.at}</p>;\n}\n",
      },
    ]);
    const { store, host } = await mount(compiled.cold);
    expect(host.textContent).toBe("g-true-1");
    const box = store._$ref("src/lazy.tsx#box" as SlotId, "call");
    // An installed library can derive from an authored callable even though authored classes
    // and new.target syntax are outside the NF slice. Native instanceof must use that receiver.
    function Derived() {}
    Object.setPrototypeOf(Derived, box);
    Object.setPrototypeOf(Derived.prototype, box.prototype);
    const child = Reflect.construct(box, [], Derived);
    expect(Object.getPrototypeOf(child)).toBe(Derived.prototype);
    expect(child instanceof Derived).toBe(true);
    expect(child instanceof box).toBe(true);
    expect(Reflect.construct(box, []) instanceof Derived).toBe(false);

    const asyncSlot = "src/lazy.tsx#async" as SlotId;
    // Handles may be read before their definitions register, including in SSR owner factories.
    const asyncHandle = store._$ref(asyncSlot, "call");
    store._$define(asyncSlot, async () => undefined);
    expect(() => Reflect.construct(asyncHandle, [])).toThrow(TypeError);
    expect(() => ({}) instanceof asyncHandle).toThrow(TypeError);
  }, 60_000);

  it("is a server function's admitted stub, not a slot body, when it is a server function", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "src/api.tsx",
          source:
            'export async function load() {\n  "use server";\n  return (await import("solid-js")).untrack.name;\n}\n',
        },
        { path: "src/client.tsx", source: LAZY("x").source },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const declaration = (path: string, name: string) =>
      project.files
        .find((file) => file.path === path)!
        .nf.children.find((node) => node.exported === true && node.atoms.includes(name))!;
    const owner = project.files.find((file) => file.path === "src/client.tsx")!;
    const facts = clientOwnerCompilationFactsV1({
      entry: APP_SLOT,
      owner,
      resolvedTargets: [
        {
          routedSpecifier: "./api",
          targetPath: "src/api.tsx",
          targetModuleId: "api",
          exports: [{ authored: "load", declaration: declaration("src/api.tsx", "load") }],
        },
        {
          routedSpecifier: "./client",
          targetPath: "src/client.tsx",
          targetModuleId: "client",
          exports: [{ authored: "later", declaration: declaration("src/client.tsx", "later") }],
        },
      ],
    });
    expect(
      facts.resolvedProjectSpecifiers.flatMap((row) =>
        row.exports.map((target) => [target.authored, target.targetPlacement]),
      ),
    ).toEqual([
      ["load", "scope"],
      ["later", "call"],
    ]);
  }, 60_000);

  it("is one object read by import, by import() and in its own file", async () => {
    const compiled = await emit([
      {
        path: "src/lazy.tsx",
        source: LAZY("x").source + "export function self() {\n  return later;\n}\n",
      },
      {
        path: "src/App.tsx",
        source:
          'import { createSignal } from "solid-js";\nimport { later, self } from "./lazy";\n' +
          'export default function App() {\n  const [same, setSame] = createSignal("?");\n' +
          '  void import("./lazy").then((m) => setSame(String(m.later === later && self() === later)));\n' +
          "  return <p>{same()}</p>;\n}\n",
      },
    ]);
    const { host } = await mount(compiled.cold, {}, compiled.imports);
    await vi.waitFor(() => {
      flush();
      expect(host.textContent).toBe("true");
    });
  }, 60_000);
});
