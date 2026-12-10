// @vitest-environment jsdom
/**
 * Compiled client ownership and element registration. Modules come from the production compiler
 * (`emitRevision`, `execution.runtimeTracking` on and off); only ESM import delivery is test-local.
 * Execution uses the production client store, registry and renderer wrappers, and the page's
 * runtime observation reads what they registered.
 *
 * A compiled clone resolves to its exact authored occurrence, the slot instance whose body created
 * it and the uses that placed it, through runtime relationships only: equal elements of two uses,
 * equal literal siblings, keyed rows, passed children, fragments, portal and `Dynamic` output and
 * module-level helpers. Registrations follow `Show` disposal, the release basis is the project
 * `versionId`, and tracking off emits and records nothing.
 */
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";
import { transformSync, types as t, type NodePath } from "@babel/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import { createComponent, flush, getOwner, onCleanup, type Component, type Owner } from "solid-js";
import * as solidWeb from "@solidjs/web";
import * as router from "@solidjs/router";
import * as routerFs from "@solidjs/router/fs";
import { hydrate, render } from "@solidjs/web";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeProjectModules } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import {
  authoredSiteRefKey,
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientDataUrl,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  encodeSsrEvidenceBlockV1,
  runtimeSignalPlanV1,
  type PatchManifest,
  type ObservationEventV1,
  type ObservationReleaseV1,
  type ObservationResolutionV1,
  type SlotId,
  type SsrEvidenceTableV1,
  type SourceOccurrenceV1,
} from "@karst/atlas";
import { installedPageObservation } from "@karst/client-runtime/page-observation";
import type { InterpretedSlotSuccessor } from "@karst/client-runtime/interpreted-slot-successor";
import { defineInterpretedSlots } from "@karst/client-runtime/application-client";
import { installInterpreterInstance } from "@karst/client-runtime/shared-client-adapter";
import { decodeNfRecordV1, decodeNfUnitV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject, normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import { linkedDelta } from "./linked-deltas";
import {
  planApplicationClient,
  prepareApplicationClient,
} from "../src/compile/application-interpreter";
import type { BeginNativeRouterQueryBindings } from "../../client-runtime/src/image-shared/module-execution";
import { compiledObservationOf } from "../../client-runtime/src/image/compiled-observation";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { applyReservedPatch, createPatchLoader } from "../../client-runtime/src/image/patch-loader";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import * as backend from "../../client-runtime/src/image/web-backend";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  setSiteModuleUrl(undefined);
  flush();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const VERSION = `b3:${"9".repeat(32)}` as const;
const RELEASE = Object.freeze({
  versionId: VERSION,
  clientImageId: `b3:${"d".repeat(32)}` as const,
});
const PROJECT_ID = `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
// Compilation reads only the library's URL; the module evaluates against the in-process runtime.
const libraryBytes = new TextEncoder().encode("export {};\n");
const LIBRARY = Object.freeze({
  bytes: libraryBytes,
  hash: hashCanonicalId("b3:", libraryBytes),
  url: clientModuleUrl(hashCanonicalId("b3:", libraryBytes)),
  map: new Uint8Array(),
});

const BUILDER = Object.assign(
  async () => {
    throw new Error("fixture has no ecosystem import");
  },
  { library: LIBRARY },
);
/** For a fixture that imports package components: they resolve by name in {@link importDelivered}. */
const ECOSYSTEM_BUILDER = Object.assign(
  async () => {
    const bytes = new TextEncoder().encode("export {};\n// ecosystem");
    const hash = hashCanonicalId("b3:", bytes);
    return { bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() };
  },
  { library: LIBRARY },
);

type Install = (client: ClientExecutionContext) => void;

/** `source` as `app/main.tsx` at roster `seq`, compiled by `emitRevision`. */
async function emit(
  source: string,
  seq = 0,
  runtimeTracking = true,
  builder: typeof BUILDER | typeof ECOSYSTEM_BUILDER = BUILDER,
) {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(
    project,
    Object.freeze({
      sessionId: "compiled-observation",
      walEpoch: "p02",
      seq,
      projectId: PROJECT_ID,
    }),
  );
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: PROJECT_ID,
    authoredSiteRoster: roster,
    ...(runtimeTracking ? {} : { runtimeTracking: false }),
  });
  const emitted = await emitRevision(input, builder);
  return { input, roster, emitted, imageId: asReleaseImageId(emitted.cold.hash) };
}

/** `source` compiled and imported over the in-process runtime. */
async function compile(
  source: string,
  runtimeTracking = true,
  packages?: Record<string, unknown>,
): Promise<{ code: string; install: Install }> {
  const emitted = await emit(
    source,
    0,
    runtimeTracking,
    packages === undefined ? BUILDER : ECOSYSTEM_BUILDER,
  );
  const code = new TextDecoder().decode(emitted.emitted.cold.bytes);
  return {
    code,
    install: ((await importDelivered(code, packages)) as { default: Install }).default,
  };
}

async function importDelivered(
  code: string,
  packages: Record<string, unknown> = {},
): Promise<unknown> {
  vi.stubGlobal("__compiledObservationImports", { ...solid, ...backend, ...packages });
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
                  if (!t.isImportSpecifier(spec)) throw new Error("expected named import");
                  const imported = t.isIdentifier(spec.imported)
                    ? spec.imported.name
                    : spec.imported.value;
                  return t.variableDeclarator(
                    spec.local,
                    t.memberExpression(
                      t.memberExpression(
                        t.identifier("globalThis"),
                        t.identifier("__compiledObservationImports"),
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
  return import(`data:text/javascript,${encodeURIComponent(delivered)}`);
}

function mount(install: Install, slot: SlotId, runtimeTracking = true) {
  const store = installClientExecution(undefined, undefined, runtimeTracking, RELEASE);
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("app/main.tsx");
  install(store);
  const host = document.body.appendChild(document.createElement("div"));
  let root!: Owner;
  // A render id gives every owner the id hydration keys derive from.
  const dispose = render(
    () => {
      root = getOwner()!;
      return createComponent(store._$ref(slot) as Component, {});
    },
    host,
    undefined,
    { renderId: "t" },
  );
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return { store, host, root, page: installedPageObservation()! };
}

/** Every owner id under `root`, in tree order: what hydration keys are made of. */
function ownerIds(root: Owner): string[] {
  type Node = { id?: string | null; _firstChild: Node | null; _nextSibling: Node | null };
  const ids: string[] = [];
  const visit = (node: Node | null, depth: number) => {
    for (let child = node?._firstChild ?? null; child !== null; child = child._nextSibling) {
      ids.push(`${depth}:${child.id ?? "-"}`);
      visit(child, depth + 1);
    }
  };
  visit(root as unknown as Node, 0);
  return ids;
}

const click = (host: Element, id: string): void => {
  (host.querySelector(`[id="${id}"]`) as HTMLElement).click();
  flush();
};
function exact(
  resolution: ObservationResolutionV1,
): Extract<ObservationResolutionV1, { kind: "exact" }> {
  if (resolution.kind !== "exact")
    throw new Error(`expected exact, got ${JSON.stringify(resolution)}`);
  return resolution;
}
const siteOf = (occurrence: SourceOccurrenceV1): string => authoredSiteRefKey(occurrence.site);
const containerName = (occurrence: SourceOccurrenceV1): string => {
  const container = occurrence.site.container;
  return container.kind === "module"
    ? `module:${container.modulePath}`
    : container.declaration.localName;
};
/** Events delivered after the next microtask. */
async function settle(events: ObservationEventV1[][]): Promise<ObservationEventV1[]> {
  await Promise.resolve();
  await Promise.resolve();
  return events.splice(0).flat();
}

const CARDS = `import { createSignal, For, Show } from "solid-js";
import { Portal, Dynamic } from "@solidjs/web";
const cell = (text: string) => <b id="cell">{text}</b>;
function InfoCard(props: { title: string }) {
  return <div class="card"><h3>{props.title}</h3></div>;
}
function Card(props: { children: JSX.Element }) {
  return <article>{props.children}</article>;
}
function Frag() {
  return <><i class="f">f1</i><i class="f">f2</i></>;
}
export default function App() {
  const [items, setItems] = createSignal(["a", "b", "c"]);
  const [open, setOpen] = createSignal(true);
  return <main>
    {cell("m")}
    <InfoCard title="Orders" />
    <InfoCard title="Customers" />
    <ul id="siblings"><li>Item</li><li>Item</li></ul>
    <ul id="rows"><For each={items()}>{(item) => <li class="row">{item}</li>}</For></ul>
    <button id="drop" onClick={() => setItems(items().slice(1))}>d</button>
    <button id="open" onClick={() => setOpen(!open())}>o</button>
    <Show when={open()}><p id="extra">extra</p></Show>
    <Card><p id="passed">passed</p></Card>
    <Frag />
    <Portal><div class="portal">P</div></Portal>
    <Dynamic component="em">dyn</Dynamic>
  </main>;
}
`;
const APP = "app/main.tsx#App" as SlotId;

describe("compiled registration", () => {
  it("resolves equal elements of two uses to one occurrence in distinct instances and reports their uses", async () => {
    const { host, page } = mount((await compile(CARDS)).install, APP);
    const app = exact(page.resolve(host.querySelector("main")!));
    expect(app.occurrence).toMatchObject({
      kind: "intrinsic",
      basis: { kind: "project", ...RELEASE },
    });
    expect(containerName(app.occurrence)).toBe("App");
    expect(app.uses).toEqual({ links: [], end: null });
    expect(page.bases()).toEqual([{ kind: "project", ...RELEASE }]);

    // One hoisted `<h3>` template, two uses: one occurrence, two instances, two use sites.
    const [orders, customers] = [...host.querySelectorAll("h3")].map((h3) =>
      exact(page.resolve(h3)),
    );
    expect(orders!.occurrence).toEqual(customers!.occurrence);
    expect(containerName(orders!.occurrence)).toBe("InfoCard");
    expect(orders!.instance).not.toBe(customers!.instance);
    expect(orders!.instance).not.toBe(app.instance);
    expect(orders!.uses.end).toBeNull();
    expect(orders!.uses.links.map((link) => [link.kind, containerName(link)])).toEqual([
      ["component-use", "App"],
    ]);
    expect(siteOf(orders!.uses.links[0]!)).not.toBe(siteOf(customers!.uses.links[0]!));
    expect(page.resolve(host.querySelector("h3")!.firstChild!)).toEqual(orders);

    const instances = page.instances();
    expect(instances.map((row) => row.component.declaration.localName)).toEqual([
      "App",
      "InfoCard",
      "InfoCard",
      "Card",
      "Frag",
    ]);
    expect(instances[0]!.instance).toBe(app.instance);
    expect(instances.slice(1).every((row) => row.parent === app.instance)).toBe(true);
    expect(instances.slice(1, 3).map((row) => row.instance)).toEqual([
      orders!.instance,
      customers!.instance,
    ]);
    expect(instances[2]!.uses.links).toEqual(customers!.uses.links);
    expect(page.matches(orders!.occurrence)).toEqual(
      [...host.querySelectorAll("h3")].map((h3, index) => ({
        instance: [orders, customers][index]!.instance,
        roots: [h3],
      })),
    );
    expect(page.matches(customers!.uses.links[0]!)).toEqual([
      { instance: app.instance, roots: [host.querySelectorAll(".card")[1]] },
    ]);

    // Equal literal siblings are two occurrences; keyed rows share one.
    const [first, second] = [...host.querySelectorAll("#siblings li")].map((li) =>
      exact(page.resolve(li)),
    );
    expect(siteOf(first!.occurrence)).not.toBe(siteOf(second!.occurrence));
    const rows = [...host.querySelectorAll("li.row")].map((li) => exact(page.resolve(li)));
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => siteOf(row.occurrence))).size).toBe(1);
    expect(rows.every((row) => row.instance === app.instance)).toBe(true);
    expect(page.matches(rows[0]!.occurrence).flatMap((match) => match.roots)).toEqual([
      ...host.querySelectorAll("li.row"),
    ]);

    // A module-level helper's element: its own module occurrence, created by App's evaluation.
    const cell = exact(page.resolve(host.querySelector("#cell")!));
    expect(containerName(cell.occurrence)).toBe("module:app/main.tsx");
    expect(cell.instance).toBe(app.instance);

    // A passed child keeps App's row and instance; the `<Card>` use extends its path.
    const passed = exact(page.resolve(host.querySelector("#passed")!));
    expect(containerName(passed.occurrence)).toBe("App");
    expect(passed.instance).toBe(app.instance);
    expect(passed.uses.links).toEqual(instances[3]!.uses.links);
    const article = exact(page.resolve(host.querySelector("article")!));
    expect(containerName(article.occurrence)).toBe("Card");
    expect(article.instance).toBe(instances[3]!.instance);

    // Fragment children: distinct occurrences of one `Frag` instance, placed by its use.
    const [f1, f2] = [...host.querySelectorAll("i.f")].map((node) => exact(page.resolve(node)));
    expect(siteOf(f1!.occurrence)).not.toBe(siteOf(f2!.occurrence));
    expect(f1!.instance).toBe(f2!.instance);
    expect(f1!.instance).toBe(instances[4]!.instance);
    expect(page.matches(f1!.uses.links[0]!)).toEqual([
      { instance: app.instance, roots: [...host.querySelectorAll("i.f")] },
    ]);

    // Portal content lives outside the app root; the portal use reports it as its root.
    const portaled = document.body.querySelector(":scope > div.portal")!;
    expect(host.contains(portaled)).toBe(false);
    const content = exact(page.resolve(portaled));
    expect(containerName(content.occurrence)).toBe("App");
    expect(content.uses.links).toHaveLength(1);
    expect(page.head(content.uses.links[0]!)).toEqual({
      kind: "package",
      name: "Portal",
      members: [],
      specifier: "@solidjs/web",
    });
    expect(page.matches(content.uses.links[0]!)).toEqual([
      { instance: app.instance, roots: [portaled] },
    ]);

    // Package output with no authored element of its own resolves to its authored use.
    const dynamic = exact(page.resolve(host.querySelector("em")!));
    expect(dynamic.occurrence.kind).toBe("component-use");
    expect(containerName(dynamic.occurrence)).toBe("App");
    expect(page.head(dynamic.occurrence)).toEqual({
      kind: "package",
      name: "Dynamic",
      members: [],
      specifier: "@solidjs/web",
    });
    expect(page.head(orders!.uses.links[0]!)).toEqual({
      kind: "component",
      name: "InfoCard",
      members: [],
      definition: { scope: "module", modulePath: "app/main.tsx", localName: "InfoCard" },
    });
  });

  it("follows conditional disposal and keyed row removal with registration events", async () => {
    const { host, page } = mount((await compile(CARDS)).install, APP);
    const events: ObservationEventV1[][] = [];
    cleanups.push(page.subscribe((batch) => events.push([...batch])));
    const extra = host.querySelector("#extra")!;
    const occurrence = exact(page.resolve(extra)).occurrence;
    click(host, "open");
    expect(host.querySelector("#extra")).toBeNull();
    expect(page.resolve(extra)).toEqual({ kind: "unavailable", reason: "unregistered-node" });
    expect(page.matches(occurrence)).toEqual([]);
    click(host, "open");
    const again = host.querySelector("#extra")!;
    expect(again).not.toBe(extra);
    expect(exact(page.resolve(again)).occurrence).toEqual(occurrence);
    expect(
      (await settle(events))
        .filter((event) => event.kind === "registration")
        .map((event) => event.occurrence),
    ).toContainEqual(occurrence);

    const [dropped, kept] = [...host.querySelectorAll("li.row")];
    click(host, "drop");
    expect(page.resolve(dropped!)).toEqual({ kind: "unavailable", reason: "unregistered-node" });
    expect(exact(page.resolve(kept!)).occurrence).toEqual(
      exact(page.resolve(host.querySelector("li.row")!)).occurrence,
    );
    expect(
      page.matches(exact(page.resolve(kept!)).occurrence).flatMap((match) => match.roots),
    ).toEqual([...host.querySelectorAll("li.row")]);
  });

  it("removes every record of a disposed store", async () => {
    const { host, page, store } = mount((await compile(CARDS)).install, APP);
    const main = host.querySelector("main")!;
    expect(page.instances()).toHaveLength(5);
    cleanups.pop()!();
    store.dispose();
    expect(page.instances()).toEqual([]);
    expect(page.resolve(main)).toEqual({ kind: "unavailable", reason: "unregistered-node" });
  });
});

describe("tracking off", () => {
  it("emits no table, marker or binding and records nothing", async () => {
    const [on, off] = await Promise.all([compile(CARDS), compile(CARDS, false)]);
    expect(on.code).toContain("_$track");
    expect(on.code).toMatch(/_track\$\w+\.e\(/u);
    for (const absent of ["_$track", "_track$", "__karstTrack"])
      expect(off.code).not.toContain(absent);
    const a = mount(off.install, APP, false);
    const b = mount(on.install, APP);
    expect(b.host.innerHTML).toBe(a.host.innerHTML);
    // Hydration keys derive from owner ids: tracking creates no owner.
    const ids = ownerIds(a.root);
    expect(ids.length).toBeGreaterThan(10);
    expect(ids.every((id) => !id.endsWith(":-"))).toBe(true);
    expect(ownerIds(b.root)).toEqual(ids);
    // The document's observation belongs to the tracking image; the off image registered nothing.
    expect(a.page).toBe(b.page);
    expect(b.page.resolve(a.host.querySelector("main")!)).toEqual({
      kind: "unavailable",
      reason: "unregistered-node",
    });
    expect(b.page.instances().map((row) => row.component.declaration.localName)).toEqual([
      "App",
      "InfoCard",
      "InfoCard",
      "Card",
      "Frag",
    ]);
  });
});

describe("spread evidence attributes", () => {
  it("drops the evidence attributes from an intrinsic spread and keeps the rest reactive", async () => {
    const SPREAD = `import { createSignal } from "solid-js";
function Box(props: Record<string, unknown>) { return <div {...props}>box</div>; }
export default function App() {
  const [title, setTitle] = createSignal("a");
  return <main><Box data-tro="forged.1" attr:DATA-TRO-TABLE="x" id="box" title={title()} /><button id="set" onClick={() => setTitle("b")}>s</button></main>;
}`;
    const { host, page } = mount((await compile(SPREAD)).install, APP);
    const box = host.querySelector("#box")!;
    expect(box.getAttributeNames().filter((name) => name.startsWith("data-tro"))).toEqual([]);
    expect(box.getAttribute("title")).toBe("a");
    click(host, "set");
    expect(box.getAttribute("title")).toBe("b");
    expect(containerName(exact(page.resolve(box)).occurrence)).toBe("Box");
  });
});

const CLAIMED = `import { For } from "solid-js";
function InfoCard(props: { title: string }) {
  return <div class="card"><h3>{props.title}</h3></div>;
}
export default function App() {
  return <main>
    <InfoCard title="Orders" />
    <InfoCard title="Customers" />
    <ul><For each={["a", "b"]}>{(item) => <li class="row">{item}</li>}</For></ul>
  </main>;
}
`;

/** One Node child render per (source, renderId): the output is deterministic. */
const serverRenders = new Map<string, { html: string; script: string }>();

/**
 * `source`'s server HTML from the native server backend over Solid's server renderer, with the
 * hydration bootstrap evaluated. Bundled and rendered in a Node child: esbuild needs Node's realm,
 * which the jsdom environment replaces.
 */
async function serverHtml(source: string, renderId: string): Promise<string> {
  const key = JSON.stringify([source, renderId]);
  const rendered = serverRenders.get(key) ?? (await renderInChild(source, renderId));
  serverRenders.set(key, rendered);
  // A fresh bootstrap per document render: the script keeps an existing `_$HY`.
  delete (globalThis as { _$HY?: unknown })._$HY;
  // oxlint-disable-next-line eslint/no-eval -- runs the rendered bootstrap script in the global scope, as the browser would
  (0, eval)(/<script[^>]*>([\s\S]*)<\/script>/u.exec(rendered.script)![1]!);
  return rendered.html;
}

async function renderInChild(
  source: string,
  renderId: string,
): Promise<{ html: string; script: string }> {
  const test = dirname(fileURLToPath(import.meta.url));
  const runner = `
    import { build } from "esbuild";
    import { solidForkEsbuild } from ${JSON.stringify(pathToFileURL(join(test, "solid-fork-esbuild.ts")).href)};
    let code = "";
    for await (const chunk of process.stdin) code += chunk;
    const built = await build({
      stdin: { contents: code, resolveDir: ${JSON.stringify(test)}, loader: "js" },
      bundle: true, platform: "node", format: "esm", target: "node24", conditions: ["node", "import"],
      ...solidForkEsbuild("server"), logLevel: "silent", write: false,
    });
    const page = await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].contents).toString("base64"));
    process.stdout.write(JSON.stringify(page.run()));`;
  const entry = `${await nativeUiBackendTransform(source, "fixture.tsx", "ssr")}
    import { renderToString, generateHydrationScript } from "@solidjs/web";
    export function run() {
      return { html: renderToString(() => App(), { renderId: ${JSON.stringify(renderId)} }), script: generateHydrationScript() };
    }`;
  return JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "-e", runner], {
      cwd: dirname(test),
      input: entry,
      encoding: "utf8",
    }),
  ) as { html: string; script: string };
}

/**
 * Hydrate `html` with the compiled `install`; every server node it claimed, and the root owner.
 * `before` runs after the store is installed and before hydration (server evidence is adopted then).
 */
function hydrated(
  html: string,
  install: Install,
  runtimeTracking: boolean,
  before?: (host: HTMLElement) => void,
) {
  const host = document.body.appendChild(document.createElement("div"));
  host.innerHTML = html;
  const store = installClientExecution(undefined, undefined, runtimeTracking, RELEASE);
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("app/main.tsx");
  install(store);
  before?.(host);
  const server = [...host.querySelectorAll("*")];
  let root!: Owner;
  const dispose = hydrate(
    () => {
      root = getOwner()!;
      return createComponent(store._$ref(APP) as Component, {});
    },
    host,
    { renderId: "c" },
  );
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  const claimed = [...host.querySelectorAll("*")];
  expect(claimed).toHaveLength(server.length);
  expect(claimed.every((node, index) => node === server[index])).toBe(true);
  return { host, root };
}

describe("hydration claim", () => {
  it("registers claimed server nodes as the clones they stand for, with the owner ids of tracking off", async () => {
    const [off, { install }] = await Promise.all([compile(CLAIMED, false), compile(CLAIMED)]);
    // Hydration keys derive from owner ids: tracking creates no owner (hydration owner counts).
    const offIds = ownerIds(hydrated(await serverHtml(CLAIMED, "c"), off.install, false).root);
    expect(offIds.length).toBeGreaterThan(3);
    const { host, root } = hydrated(await serverHtml(CLAIMED, "c"), install, true);
    expect(ownerIds(root)).toEqual(offIds);

    const page = installedPageObservation()!;
    const app = exact(page.resolve(host.querySelector("main")!));
    expect(containerName(app.occurrence)).toBe("App");
    const [orders, customers] = [...host.querySelectorAll("h3")].map((h3) =>
      exact(page.resolve(h3)),
    );
    expect(orders!.occurrence).toEqual(customers!.occurrence);
    expect(containerName(orders!.occurrence)).toBe("InfoCard");
    expect(orders!.instance).not.toBe(customers!.instance);
    expect(siteOf(orders!.uses.links[0]!)).not.toBe(siteOf(customers!.uses.links[0]!));
    const rows = [...host.querySelectorAll("li.row")].map((li) => exact(page.resolve(li)));
    expect(rows.map((row) => row.instance)).toEqual([app.instance, app.instance]);
    expect(page.matches(rows[0]!.occurrence).flatMap((match) => match.roots)).toEqual([
      ...host.querySelectorAll("li.row"),
    ]);
    expect(page.instances().map((row) => row.component.declaration.localName)).toEqual([
      "App",
      "InfoCard",
      "InfoCard",
    ]);
  });
});

// ── Successor and rollback ────────────────────────────────────────────────────
// The successor's delta and its plans come from the production compiler; the reveal is the real
// patch loader's prepared commit, as `boot.ts` drives it.

const CARD_SLOT = "app/main.tsx#InfoCard" as SlotId;
const PATCHED = (h3 = "", guard = "") => `import { createSignal, Show } from "solid-js";
function InfoCard(props: { title: string }) {
  ${guard}
  const [count, setCount] = createSignal(0);
  return <div class="card"><h3${h3}>{props.title}</h3><button class="bump" onClick={() => setCount(count() + 1)}>{count()}</button></div>;
}
export default function App() {
  const [more, setMore] = createSignal(false);
  return <main><InfoCard title="Orders" /><InfoCard title="Customers" /><button id="more" onClick={() => setMore(true)}>+</button><Show when={more()}><p id="later">later</p></Show></main>;
}
`;
type Emitted = Awaited<ReturnType<typeof emit>>;

function signalPlan(successor: Emitted, predecessor: Emitted | null) {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "compiled-observation",
      walEpoch: "p02",
      seq: predecessor === null ? 0 : 1,
      projectId: PROJECT_ID,
    },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    ...(predecessor === null ? {} : { correspondenceId: `pci1_b3:${"7".repeat(32)}` }),
    rosterId: successor.roster.rosterId,
  });
  const facts = successor.emitted.signalFacts;
  const plan = runtimeSignalPlanV1({
    revision: 1,
    sourceTarget,
    imageId: successor.imageId,
    predecessorImageId: predecessor?.imageId ?? null,
    origins: facts.origins.map((origin) => ({
      originId: origin.originId,
      declarationSlot: origin.declarationSlot,
      declaration: { rosterId: sourceTarget.rosterId, ref: origin.declaration.ref },
      fingerprint: origin.fingerprint,
      transferable: origin.transferable,
      predecessor:
        predecessor === null || origin.fingerprint === null
          ? { kind: "none" as const, reason: "unmatched-target" as const }
          : {
              kind: "preserved" as const,
              originId: origin.originId,
              declarationSlot: origin.declarationSlot,
            },
    })),
    links: facts.links.map((link) => ({
      declarationSlot: link.declarationSlot,
      site: link.site,
      kind: link.kind,
      placement:
        link.placement.kind === "passed-children"
          ? { kind: "passed-children" as const, receiversSingleShot: false }
          : link.placement,
    })),
    untagged: [],
    moves: [],
  });
  return { plan, sourceTarget };
}

/** The successor's patch manifest for its changed `InfoCard`, with the delta module staged. */
async function patchOf(
  modules: Map<string, unknown>,
  predecessor: Emitted,
  successor: Emitted,
): Promise<PatchManifest> {
  const delta = await linkedDelta(successor.input, successor.emitted, CARD_SLOT);
  modules.set(delta.url, await importDelivered(new TextDecoder().decode(delta.bytes)));
  const { plan, sourceTarget } = signalPlan(successor, predecessor);
  return admitPatchManifest({
    imageId: successor.imageId,
    compilerExecutionId: successor.imageId,
    projectId: PROJECT_ID,
    library: [{ url: LIBRARY.url, hash: LIBRARY.hash }],
    cold: { url: successor.emitted.cold.url, hash: successor.emitted.cold.hash },
    entry: APP,
    ecosystemTouched: [],
    predecessorImageId: predecessor.imageId,
    deltas: [{ slot: CARD_SLOT, url: delta.url, hash: delta.hash }],
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId: successor.imageId,
      predecessorImageId: predecessor.imageId,
      bindings: successor.emitted.authoredSiteBindings.map((binding) => ({
        address: { rosterId: successor.roster.rosterId, ref: binding.ref },
        declarationSlot: binding.declarationSlot,
        runtimePath: binding.runtimePath,
      })),
      renames: [],
      disposals: [],
    }),
    signalPlan: plan,
  });
}

const NO_QUERY_BINDINGS: BeginNativeRouterQueryBindings = () =>
  Object.freeze({
    binderFor: () => () => () => () =>
      Promise.reject(new Error("no native router query in this harness")),
    touchedSlots: new Set<SlotId>(),
    commit() {
      /* nothing bound */
    },
    abort() {
      /* nothing bound */
    },
  });

/** The running v1 application under a real patch loader; `onRevealStart` is the boot's reveal hook. */
async function patchable(onRevealStart?: () => void) {
  const v1 = await emit(PATCHED());
  const install = (
    (await importDelivered(new TextDecoder().decode(v1.emitted.cold.bytes))) as { default: Install }
  ).default;
  const mounted = mount(install, APP);
  const modules = new Map<string, unknown>();
  const reports: string[] = [];
  const loader = createPatchLoader({
    initialImageId: v1.imageId,
    initialCompilerExecutionId: v1.imageId,
    libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY.hash,
    initialSignalPlan: signalPlan(v1, null).plan,
    moduleBroker: Object.freeze({
      async importServed(ref: { readonly url: string }) {
        const module = modules.get(ref.url);
        if (module === undefined) throw new Error(`missing module: ${ref.url}`);
        return module;
      },
      importAuthored: async () => {
        throw new Error("no authored dynamic import");
      },
    }) as Parameters<typeof createPatchLoader>[0]["moduleBroker"],
    report: (diagnostic) => {
      reports.push(diagnostic.code);
    },
    installErrorHandler: () => ({ uninstall: () => undefined }),
    beginNativeRouterQueryBindings: NO_QUERY_BINDINGS,
    ...(onRevealStart === undefined ? {} : { onRevealStart }),
  });
  cleanups.push(() => loader.dispose());
  const events: ObservationEventV1[][] = [];
  cleanups.push(mounted.page.subscribe((batch) => events.push([...batch])));
  return {
    ...mounted,
    v1,
    loader,
    events,
    /** Prepare `successor` as a patch for `release` and commit it; the error it raised. */
    async reveal(successor: Emitted, release: ObservationReleaseV1): Promise<unknown> {
      const handle = await applyReservedPatch(loader, await patchOf(modules, v1, successor));
      let thrown: unknown;
      try {
        compiledObservationOf(mounted.store)!.staging(release, () => handle.commit());
      } catch (error) {
        thrown = error;
      }
      flush();
      return thrown;
    },
  };
}

// A client edit outside the carrier module keeps `versionId`; the client image names the successor.
const V2 = Object.freeze({ versionId: VERSION, clientImageId: `b3:${"e".repeat(32)}` as const });

describe("successor and rollback", () => {
  it("keeps instances across an accepted successor, re-registers their output and moves the basis", async () => {
    const app = await patchable();
    const { host, page } = app;
    (host.querySelectorAll("button.bump")[1] as HTMLElement).click();
    flush();
    const before = page.instances();
    const [orders] = [...host.querySelectorAll("h3")].map((h3) => exact(page.resolve(h3)));
    await settle(app.events);

    expect(await app.reveal(await emit(PATCHED(' class="v2"'), 1), V2)).toBeUndefined();
    expect(host.querySelectorAll("h3.v2")).toHaveLength(2);
    // Native state continues; the instances are the same handles, now on the successor release.
    expect([...host.querySelectorAll("button.bump")].map((button) => button.textContent)).toEqual([
      "0",
      "1",
    ]);
    expect(page.instances().map((row) => row.instance)).toEqual(before.map((row) => row.instance));
    expect(page.bases()).toEqual([{ kind: "project", ...V2 }]);
    const after = exact(page.resolve(host.querySelector("h3")!));
    expect(after.instance).toBe(orders!.instance);
    expect(after.occurrence.basis).toEqual({ kind: "project", ...V2 });
    expect(siteOf(after.occurrence)).toBe(siteOf(orders!.occurrence));
    expect(after.uses.links.map(siteOf)).toEqual(orders!.uses.links.map(siteOf));
    const events = await settle(app.events);
    expect(events.flatMap((event) => (event.kind === "successor" ? [event.instance] : []))).toEqual(
      before.slice(1).map((row) => row.instance),
    );
    expect(events.some((event) => event.kind === "dispose" || event.kind === "mount")).toBe(false);
  });

  it("restores the predecessor's records when the successor's reveal fails", async () => {
    const app = await patchable();
    const { host, page } = app;
    (host.querySelectorAll("button.bump")[1] as HTMLElement).click();
    flush();
    const before = page.instances();
    const resolved = [...host.querySelectorAll("h3, main")].map((node) => page.resolve(node));
    await settle(app.events);

    const broken = await emit(
      PATCHED("", 'if (props.title === "Customers") throw new TypeError("customers");'),
      1,
    );
    expect(await app.reveal(broken, V2)).toBeInstanceOf(Error);
    expect(app.loader.installedImageId).toBe(app.v1.imageId);
    expect([...host.querySelectorAll("button.bump")].map((button) => button.textContent)).toEqual([
      "0",
      "1",
    ]);
    // The predecessor's instances, occurrences and release basis, unchanged.
    expect(page.bases()).toEqual([{ kind: "project", ...RELEASE }]);
    expect(page.instances().map((row) => row.instance)).toEqual(before.map((row) => row.instance));
    expect([...host.querySelectorAll("h3, main")].map((node) => page.resolve(node))).toEqual(
      resolved,
    );
    const events = await settle(app.events);
    expect(events.flatMap((event) => (event.kind === "rollback" ? [event.instance] : []))).toEqual(
      before.slice(1).map((row) => row.instance),
    );
    expect(events.some((event) => event.kind === "successor" || event.kind === "dispose")).toBe(
      false,
    );
  });
});

describe("an interrupted reveal", () => {
  it("leaves no attempt open when the reveal hook throws, so later output registers at once", async () => {
    let fail = true;
    const app = await patchable(() => {
      if (fail) {
        fail = false;
        throw new Error("reveal hook");
      }
    });
    const { host, page } = app;
    expect(await app.reveal(await emit(PATCHED(' class="v2"'), 1), V2)).toBeInstanceOf(Error);
    click(host, "more");
    const later = exact(page.resolve(host.querySelector("#later")!));
    expect(later.occurrence.basis).toEqual({ kind: "project", ...RELEASE });
    expect(page.bases()).toEqual([{ kind: "project", ...RELEASE }]);
  });
});

// ── Mixed compiled and interpreted trees ──────────────────────────────────────

const MIXED: Readonly<Record<string, string>> = Object.freeze({
  "app/main.tsx": `import { Dynamic } from "@solidjs/web";
import { Panel, Badge } from "./panel";
export default function App() {
  return <main><Panel title="P1"><p id="passed">passed</p></Panel><Panel title="P2"><p>other</p></Panel><Dynamic component={Badge} /></main>;
}
`,
  "app/panel.tsx": `"use esm";
import { Leaf } from "./leaf";
export function Panel(props: { title: string; children: JSX.Element }) {
  return <section class="panel"><h4>{props.title}</h4><div class="body">{props.children}</div><Leaf /></section>;
}
export function Badge() {
  return <b class="badge">b</b>;
}
`,
  "app/leaf.tsx": `export function Leaf() {
  return <em class="leaf">leaf</em>;
}
`,
});

describe("mixed compiled and interpreted trees", () => {
  it("links compiled and interpreted instances and uses through each other", async () => {
    const files = Object.entries(MIXED).map(([path, source]) => ({ path, source }));
    const project = await normalizeProjectModules(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const roster = deriveAuthenticatedAuthoredSiteRoster(
      project,
      Object.freeze({
        sessionId: "compiled-observation",
        walEpoch: "p02",
        seq: 0,
        projectId: PROJECT_ID,
      }),
    );
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: PROJECT_ID,
      authoredSiteRoster: roster,
    });
    const defaults = {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    } as const;
    const plan = planApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
    })!;
    const emitted = await emitRevision(
      {
        ...input,
        interpretedClient: {
          slots: plan.slots,
          prepare: (ids) => plan.prepare(ids, interpretedClientTransportOfLaneInputV1(input)),
        },
      },
      BUILDER,
    );
    // Only Panel is compiled; App and Leaf run interpreted.
    const cold = new TextDecoder().decode(emitted.cold.bytes);
    expect(cold).toContain('_$define("app/panel.tsx#Panel"');
    expect(cold).not.toContain('_$define("app/main.tsx#App"');
    expect(cold).not.toContain('_$define("app/leaf.tsx#Leaf"');
    const prepared = prepareApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: "app/main.tsx#App",
      installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
      transport: interpretedClientTransportOfLaneInputV1(input),
    })!;

    const store = installClientExecution(undefined, undefined, true, RELEASE);
    cleanups.push(() => store.dispose());
    setSiteModuleUrl("app/panel.tsx");
    ((await importDelivered(cold)) as { default: Install }).default(store);
    const native = { ...solidWeb, ...solid };
    const { successor } = await installInterpreterInstance({
      kind: "application",
      recordId: prepared.id,
      release: RELEASE,
      record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
      units: new Map(
        [...prepared.units.values()].map((row) => [
          row.id,
          decodeNfUnitV1(row.bytes, { verify: "issuer" }),
        ]),
      ),
      library: native,
      importLibrary: async () => native,
      store: store._$clientStore!,
      ref: store._$ref,
    } as never);
    const unexpected = (): never => {
      throw new Error("unexpected host port use");
    };
    defineInterpretedSlots(successor, store, {
      bindServerOperation: unexpected,
      bindManagedRouterAction: unexpected,
      bindNativeRouterQuery: unexpected,
    } as never);
    const host = document.body.appendChild(document.createElement("div"));
    const dispose = render(
      () => createComponent(store._$ref("app/main.tsx#App" as SlotId) as Component, {}),
      host,
    );
    cleanups.push(() => {
      dispose();
      host.remove();
    });
    flush();
    const page = installedPageObservation()!;
    const names = (links: readonly SourceOccurrenceV1[]) => links.map(containerName);

    // Interpreted App, compiled Panel (two uses), interpreted Leaf under each.
    const app = exact(page.resolve(host.querySelector("main")!));
    const [p1, p2] = [...host.querySelectorAll("h4")].map((h4) => exact(page.resolve(h4)));
    expect(containerName(p1!.occurrence)).toBe("Panel");
    expect(p1!.occurrence).toEqual(p2!.occurrence);
    expect(p1!.instance).not.toBe(p2!.instance);
    expect(names(p1!.uses.links)).toEqual(["App"]);
    expect(siteOf(p1!.uses.links[0]!)).not.toBe(siteOf(p2!.uses.links[0]!));
    expect(p1!.uses.end).toBeNull();
    // A passed child keeps the interpreted App's row and instance; the compiled use extends its path.
    const passed = exact(page.resolve(host.querySelector("#passed")!));
    expect(containerName(passed.occurrence)).toBe("App");
    expect(passed.instance).toBe(app.instance);
    expect(passed.uses.links).toEqual(p1!.uses.links);
    // An interpreted instance placed by a compiled use: its path runs through both executors.
    const [leaf1, leaf2] = [...host.querySelectorAll("em.leaf")].map((em) =>
      exact(page.resolve(em)),
    );
    expect(containerName(leaf1!.occurrence)).toBe("Leaf");
    expect(leaf1!.instance).not.toBe(leaf2!.instance);
    expect(names(leaf1!.uses.links)).toEqual(["Panel", "App"]);
    expect(leaf1!.uses.links[1]).toEqual(p1!.uses.links[0]);
    expect(leaf2!.uses.links[1]).toEqual(p2!.uses.links[0]);
    expect(leaf1!.uses.end).toBeNull();

    const instances = page.instances();
    expect(instances.map((row) => row.component.declaration.localName)).toEqual([
      "App",
      "Panel",
      "Leaf",
      "Panel",
      "Leaf",
      "Badge",
    ]);
    expect(instances[1]!.parent).toBe(app.instance);
    expect(instances[2]!.parent).toBe(p1!.instance);
    expect(instances[2]!.instance).toBe(leaf1!.instance);
    // The interpreted App's `<Panel>` is the compiled Panel's own use, and the compiled Panel's
    // `<Leaf />` the interpreted Leaf's: each executor's written use mounts the other's instance.
    // The compiled Badge `<Dynamic>` calls is not the use's own: that use calls `Dynamic`.
    expect(instances.map((row) => row.mount)).toEqual([
      "entry",
      "use",
      "use",
      "use",
      "use",
      "other",
    ]);
    expect(instances[1]!.uses.links[0]).toEqual(p1!.uses.links[0]);
    expect(page.bases()).toEqual([{ kind: "project", ...RELEASE }]);
  });
});

describe("compiled-to-interpreted handover", () => {
  it("ends the compiled instances of slot nodes whose slot moves to the interpreter", async () => {
    const app = await patchable();
    const { host, page } = app;
    const before = page.instances();
    expect(before.map((row) => row.component.declaration.localName)).toEqual([
      "App",
      "InfoCard",
      "InfoCard",
    ]);
    await settle(app.events);

    // The ESM half removes `InfoCard` and the interpreted half writes it: one slot changes executor.
    const imageId = asReleaseImageId(`b3:${"6".repeat(32)}`);
    const recordId = `b3:${"5".repeat(32)}`;
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: { projectId: PROJECT_ID, sessionId: "compiled-observation", walEpoch: "p02", seq: 1 },
      rosterId: app.v1.roster.rosterId,
      acceptedRevisionId: `apr2_b3:${"4".repeat(32)}`,
      acceptedTransitionId: `apt3_b3:${"5".repeat(32)}`,
      correspondenceId: `pci1_b3:${"7".repeat(32)}`,
    });
    const manifest = admitPatchManifest({
      imageId,
      compilerExecutionId: imageId,
      predecessorImageId: app.v1.imageId,
      projectId: PROJECT_ID,
      library: [{ url: LIBRARY.url, hash: LIBRARY.hash }],
      cold: { url: clientModuleUrl(imageId), hash: imageId },
      entry: APP,
      ecosystemTouched: [],
      removed: [CARD_SLOT],
      deltas: [],
      sourceTarget,
      interpreted: { record: { url: clientDataUrl(recordId), hash: recordId } },
      applicationPlan: currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget,
        imageId,
        predecessorImageId: app.v1.imageId,
        bindings: [],
        renames: [],
        disposals: [],
      }),
      signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, app.v1.imageId),
    });
    const interpretedBody = (props: { title: string }) => {
      const node = document.createElement("p");
      node.className = "interpreted";
      node.textContent = props.title;
      return node;
    };
    const successor: InterpretedSlotSuccessor = {
      recordId: recordId as InterpretedSlotSuccessor["recordId"],
      slots: new Map([
        [
          CARD_SLOT,
          { key: `b3:${"3".repeat(32)}`, bindsTransport: false, register: () => interpretedBody },
        ],
      ]),
      removed: [],
      graph: () => ({ apply() {}, commit() {}, abort() {} }),
    } as InterpretedSlotSuccessor;
    const handle = await applyReservedPatch(app.loader, manifest, successor);
    expect(handle.failed).toEqual([]);
    handle.commit();
    flush();

    expect(host.querySelectorAll("p.interpreted")).toHaveLength(2);
    // The compiled `InfoCard` instances ended with the handover; no ghost stays listed.
    expect(page.instances().map((row) => row.instance)).toEqual([before[0]!.instance]);
    const events = await settle(app.events);
    expect(events.flatMap((event) => (event.kind === "dispose" ? [event.instance] : []))).toEqual(
      before.slice(1).map((row) => row.instance),
    );
    expect(page.resolve(host.querySelector("p.interpreted")!)).toEqual({
      kind: "unavailable",
      reason: "unregistered-node",
    });
  });
});

// ── Server evidence claim ────────────────────────────────────────────────────

describe("server evidence claim", () => {
  it("hands claimed server rows to the client registration and leaves a mismatched row claim-mismatch", async () => {
    const { install } = await compile(CLAIMED);
    // What the client registers for each server element, from a hydration without evidence; the
    // table below is what a server render with the same sites writes.
    const plain = hydrated(await serverHtml(CLAIMED, "c"), install, true);
    const page = installedPageObservation()!;
    const nodes = [...plain.host.querySelectorAll("*")];
    const answers = nodes.map((node) => exact(page.resolve(node)));
    const appUses = answers[0]!.uses;
    const containers: string[] = [];
    const sites: string[] = [];
    const container = (value: unknown) => {
      const at = containers.indexOf(JSON.stringify(value));
      return at >= 0 ? at : containers.push(JSON.stringify(value)) - 1;
    };
    const site = (kind: string, ref: SourceOccurrenceV1["site"]) => {
      const row = JSON.stringify([kind, container(ref.container), ref.siteId]);
      const at = sites.indexOf(row);
      return at >= 0 ? at : sites.push(row) - 1;
    };
    const instances: unknown[][] = [];
    const instanceOf = new Map<unknown, number>();
    for (const answer of answers) {
      if (instanceOf.has(answer.instance)) continue;
      const use = answer.uses.links[0];
      const component = container({
        kind: "declaration",
        declaration: {
          scope: "module",
          modulePath: "app/main.tsx",
          localName: containerName(answer.occurrence),
        },
      });
      instanceOf.set(
        answer.instance,
        instances.push(
          use === undefined
            ? [component, "entry", null]
            : [component, site("component-use", use.site), 0],
        ) - 1,
      );
    }
    const tableOf = (attempt: string, siteOfRow: (index: number) => number): SsrEvidenceTableV1 =>
      ({
        attempt,
        offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
        containers: containers.map((row) => JSON.parse(row)),
        sites: sites.map((row) => JSON.parse(row)),
        instances: instances as never,
        rows: answers.map((answer, index) => [siteOfRow(index), instanceOf.get(answer.instance)!]),
      }) as SsrEvidenceTableV1;
    const rowSites = answers.map((answer) => site(answer.occurrence.kind, answer.occurrence.site));
    const attributed = (attempt: string, table: SsrEvidenceTableV1) => async () => {
      const html = await serverHtml(CLAIMED, "c");
      let row = 0;
      return (
        `<script type="application/json" data-tro-table>${encodeSsrEvidenceBlockV1(table)}</script>` +
        html.replace(/<([a-z0-9]+)/gu, (open) => `${open} data-tro="${attempt}.${row++}"`)
      );
    };
    const basis = Object.freeze({
      kind: "project" as const,
      versionId: VERSION,
      serverCursor: Object.freeze({ epoch: "e", seq: 1 }),
    });

    // Same sites and basis: every claimed node is the client's registration, with the same use path.
    const CLAIM = `pba1_${"c".repeat(32)}`;
    const claimedHtml = await attributed(
      CLAIM,
      tableOf(CLAIM, (index) => rowSites[index]!),
    )();
    const { host } = hydrated(claimedHtml, install, true, (at) => {
      page.serverDocument(at, CLAIM, basis);
      // Before hydration the server rows answer: the table was accepted.
      expect(siteOf(exact(page.resolve(at.querySelector("h3")!)).occurrence)).toBe(
        siteOf(answers[2]!.occurrence),
      );
    });
    // Adoption strips the attributes; the (inert) table block stays where the gateway wrote it.
    expect(host.querySelector("[data-tro]")).toBeNull();
    const claimed = [...host.querySelectorAll(":not(script)")].map((node) =>
      exact(page.resolve(node)),
    );
    expect(claimed.map((answer) => siteOf(answer.occurrence))).toEqual(
      answers.map((answer) => siteOf(answer.occurrence)),
    );
    expect(
      claimed.map((answer) => answer.uses.links.map((link) => authoredSiteRefKey(link.site))),
    ).toEqual(
      answers.map((answer) => answer.uses.links.map((link) => authoredSiteRefKey(link.site))),
    );
    // No server instance is listed beside the hydrated ones (both hydrations of this test): every
    // server row was claimed and retired.
    expect(
      page.instances().map((row) => [row.component.declaration.localName, row.uses.end]),
    ).toEqual([
      ["App", null],
      ["InfoCard", null],
      ["InfoCard", null],
      ["App", null],
      ["InfoCard", null],
      ["InfoCard", null],
    ]);
    expect(claimed[0]!.uses).toEqual(appUses);

    // The first `<h3>` row names the `<main>` site: that node is registered by neither side.
    const MISMATCH = `pba1_${"d".repeat(32)}`;
    const h3 = nodes.findIndex((node) => node.tagName === "H3");
    const mismatchedHtml = await attributed(
      MISMATCH,
      tableOf(MISMATCH, (index) => rowSites[index === h3 ? 0 : index]!),
    )();
    const mismatched = hydrated(mismatchedHtml, install, true, (at) =>
      page.serverDocument(at, MISMATCH, basis),
    ).host;
    expect(page.resolve(mismatched.querySelectorAll("h3")[0]!)).toEqual({
      kind: "unavailable",
      reason: "claim-mismatch",
    });
    expect(exact(page.resolve(mismatched.querySelectorAll("h3")[1]!)).occurrence).toEqual(
      answers[h3 + 2]!.occurrence,
    );
  });
});

// ── Package children of a removed row ────────────────────────────────────────

/** Catalog-shaped package components: each inserts its `children` into its own element. */
const mountedPackages = new Map<string, number>();
const wrapping = (tag: string) => (props: { children?: unknown }) => {
  mountedPackages.set(tag, (mountedPackages.get(tag) ?? 0) + 1);
  onCleanup(() => mountedPackages.set(tag, mountedPackages.get(tag)! - 1));
  const node = document.createElement(tag);
  solidWeb.insert(node, () => props.children);
  return node;
};
const TABLE = {
  TableBody: wrapping("tbody"),
  TableRow: wrapping("tr"),
  TableCell: wrapping("td"),
  Badge: wrapping("b"),
};
const ROWS = (directive = "") => `${directive}import { createSignal, For } from "solid-js";
import { Badge, TableBody, TableCell, TableRow } from "ui-kit";
function TitleCell(props: { task: string }) {
  return <span class="title"><Badge>{props.task}</Badge></span>;
}
export default function App() {
  const [page, setPage] = createSignal(0);
  return <div><button id="next" onClick={() => setPage(page() + 1)}>n</button>
    <TableBody><For each={[page() * 2, page() * 2 + 1].map((i) => "t" + i)}>{(task) =>
      <TableRow><TableCell><TitleCell task={task} /></TableCell></TableRow>}</For></TableBody>
  </div>;
}
`;

/** `source` (default `ROWS`) run by the interpreter over the production install. */
async function mountInterpreted(
  tracking: boolean,
  source = ROWS(),
  packages: Record<string, unknown> = TABLE,
) {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(
    project,
    Object.freeze({
      sessionId: "compiled-observation",
      walEpoch: "p02",
      seq: 0,
      projectId: PROJECT_ID,
    }),
  );
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: PROJECT_ID,
    authoredSiteRoster: roster,
    ...(tracking ? {} : { runtimeTracking: false }),
  });
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    ssr: false,
    entry: "app/main.tsx#App",
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
    transport: interpretedClientTransportOfLaneInputV1(input),
  })!;
  const store = installClientExecution(undefined, undefined, tracking, RELEASE);
  cleanups.push(() => store.dispose());
  const native = { ...solidWeb, ...solid };
  const { successor } = await installInterpreterInstance({
    kind: "application",
    recordId: prepared.id,
    release: RELEASE,
    record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
    units: new Map(
      [...prepared.units.values()].map((row) => [
        row.id,
        decodeNfUnitV1(row.bytes, { verify: "issuer" }),
      ]),
    ),
    library: native,
    importLibrary: async () => ({ ...native, ...packages }),
    store: store._$clientStore!,
    ref: store._$ref,
  } as never);
  const unexpected = (): never => {
    throw new Error("unexpected host port use");
  };
  defineInterpretedSlots(successor, store, {
    bindServerOperation: unexpected,
    bindManagedRouterAction: unexpected,
    bindNativeRouterQuery: unexpected,
  } as never);
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => createComponent(store._$ref(APP) as Component, {}), host);
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return { host, page: installedPageObservation()! };
}

describe("package children of a removed row", () => {
  // One row: TableRow > TableCell > TitleCell (project) > Badge. "next" replaces every row. The
  // compiled arms guard retained package children (`child-owner.ts`), which held `TableCell`, and
  // with it `TitleCell`, after its row was removed. The interpreter does not retain package
  // children; its arms pin the same behavior for the other executor.
  it.each([
    ["compiled", true],
    ["compiled", false],
    ["interpreted", true],
    ["interpreted", false],
  ] as const)(
    "disposes the project instances they hold (%s, tracking %s)",
    async (executor, tracking) => {
      mountedPackages.clear();
      const { host, page } =
        executor === "compiled"
          ? mount((await compile(ROWS('"use esm";\n'), tracking, TABLE)).install, APP, tracking)
          : await mountInterpreted(tracking);
      const titles = () =>
        page.instances().filter((row) => row.component.declaration.localName === "TitleCell");
      const events: ObservationEventV1[][] = [];
      cleanups.push(page.subscribe((batch) => events.push([...batch])));
      expect([...host.querySelectorAll("span.title")].map((node) => node.textContent)).toEqual([
        "t0",
        "t1",
      ]);
      const counts = Object.fromEntries(mountedPackages);
      expect(counts).toEqual({ tbody: 1, tr: 2, td: 2, b: 2 });
      const before = titles();
      expect(before).toHaveLength(tracking ? 2 : 0);
      await settle(events);

      click(host, "next");
      expect([...host.querySelectorAll("span.title")].map((node) => node.textContent)).toEqual([
        "t2",
        "t3",
      ]);
      // The replaced rows' package and project instances are gone with them.
      expect(Object.fromEntries(mountedPackages)).toEqual(counts);
      const after = titles();
      expect(after).toHaveLength(tracking ? 2 : 0);
      expect(after.filter((row) => before.some((old) => old.instance === row.instance))).toEqual(
        [],
      );
      const disposed = (await settle(events)).flatMap((event) =>
        event.kind === "dispose" ? [event.instance] : [],
      );
      for (const row of before) expect(disposed).toContain(row.instance);
    },
  );
});

// ── Mount kinds ──────────────────────────────────────────────────────────────

/**
 * Every way an instance is mounted, under the application's own `@solidjs/router`: written uses
 * (one passed into `<Layout>`), `<Dynamic>`, a direct call, a module-scope helper's `<Badge/>`,
 * and two route levels (a layout route under a `<Layout>` use, and its child level).
 */
const MOUNTED = `import { createRouter } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
function Badge() {
  return <b class="badge">b</b>;
}
const badge = () => <Badge />;
const header = <Badge />;
function Card() {
  return <i class="card">c</i>;
}
function Icon() {
  return <u class="icon">i</u>;
}
function Direct(props: { label: string }) {
  return <s class="direct">{props.label}</s>;
}
export function Layout(props: { children?: JSX.Element }) {
  return <section>{props.children}</section>;
}
export function Shell(props: { children?: JSX.Element }) {
  return <nav>{props.children}</nav>;
}
export function Home() {
  return <p class="home">home</p>;
}
const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/", component: Home }] }] });
export default function App() {
  return <main>
    <Card />
    <Layout><Card /></Layout>
    <Dynamic component={Icon} />
    {Direct({ label: "d" })}
    {badge()}
    {header}
    <Router>{(props: { children?: JSX.Element }) => <Layout>{props.children}</Layout>}</Router>
  </main>;
}
`;

/** `source` with its native Router tree, compiled by `emitRevision` and imported. */
async function compileRouted(source: string): Promise<Install> {
  const files = [{ path: "app/main.tsx", source }];
  const derived = await deriveProject(files, {
    routing: undefined,
    artifactPins: { programId: "mount-kinds", activationId: "mount-kinds" },
  });
  const project = await normalizeProjectModules(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: PROJECT_ID,
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
      sessionId: "compiled-observation",
      walEpoch: "p02",
      seq: 0,
      projectId: PROJECT_ID,
    }),
    nativeRouterQueries: derived.nativeSolidDataCompileWitness!.census,
    nativeRouterTree: deriveNativeRouterTreeFromWitness({
      witness: derived.nativeSolidDataCompileWitness!,
    }),
  });
  const emitted = await emitRevision(input, ECOSYSTEM_BUILDER);
  const code = new TextDecoder().decode(emitted.cold.bytes);
  return ((await importDelivered(code, { ...router, ...routerFs })) as { default: Install })
    .default;
}

describe("mount kinds", () => {
  it.each(["compiled", "interpreted"] as const)(
    "names a written use, an unproven use, a route level, the entry and every other mount (%s)",
    async (executor) => {
      history.replaceState(null, "", "/");
      const { host, page } =
        executor === "compiled"
          ? mount(await compileRouted(MOUNTED), APP)
          : await mountInterpreted(true, MOUNTED, { ...router, ...routerFs });
      expect(host.querySelector("p.home")).not.toBeNull();
      expect(host.querySelector("s.direct")).not.toBeNull();
      const rows = page.instances();
      const kinds = rows.map((row) => [row.component.declaration.localName, row.mount]);
      expect(kinds).toEqual(
        expect.arrayContaining([
          ["App", "entry"],
          ["Card", "use"],
          ["Layout", "use"],
          ["Icon", "other"],
          ["Badge", "use"],
          ["Shell", "route"],
          ["Home", "route"],
        ]),
      );
      // Both `<Card />` uses (one passed into `<Layout>`) and both `<Layout>` uses are their own.
      expect(kinds.filter(([name]) => name === "Card")).toEqual([
        ["Card", "use"],
        ["Card", "use"],
      ]);
      expect(kinds.filter(([name]) => name === "Layout")).toEqual([
        ["Layout", "use"],
        ["Layout", "use"],
      ]);
      const of = (name: string) =>
        rows.find((row) => row.component.declaration.localName === name)!;
      // A direct call runs the body as a plain function in its caller's run: no instance of its
      // own, and its element belongs to the caller.
      expect(kinds.filter(([name]) => name === "Direct")).toEqual([]);
      expect(exact(page.resolve(host.querySelector("s.direct")!)).instance).toBe(
        of("App").instance,
      );
      // The passed `<Card />`'s own use is `links[0]`, its path continuing through `<Layout>`'s.
      expect(
        rows
          .filter((row) => row.component.declaration.localName === "Card")
          .map((row) => row.uses.links.map(containerName)),
      ).toEqual([["App"], ["App", "App"]]);
      // The helper's `<Badge/>` and the one module scope evaluation renders (`header`, with no
      // frame current) are their own uses either way. The interpreter proves their rows in the
      // module scope; compiled module scope has no `_$at` site, so their paths end unproven.
      const badges = rows.filter((row) => row.component.declaration.localName === "Badge");
      expect(
        badges.map((row) => [row.mount, row.uses.links.map(containerName), row.uses.end]),
      ).toEqual(
        executor === "compiled"
          ? [
              ["use", [], "use-unavailable"],
              ["use", [], "use-unavailable"],
            ]
          : [
              ["use", ["module:app/main.tsx"], null],
              ["use", ["module:app/main.tsx"], null],
            ],
      );
      expect(of("App").uses).toEqual({ links: [], end: null });
    },
  );
});
