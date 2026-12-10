/**
 * Whole-root native hydration through the real client-runtime image boot path.
 *
 * Fixtures come from the production compilers: the browser cold module from `emitRevision` and
 * its delta from the production link, the server module from the retained SSR owner units, and the
 * hydration lists from the sealed UI plan. The browser half is the real built library and the
 * real `bootClientRevision.prepareCold`/`applyPatch` in Chrome.
 *
 * THE SERVER INSTALLER HERE IS TEST-LOCAL. `renderServer` is a thin stand-in for the production native
 * render adapter: `_$ref` calls the emitted body directly, `_$at` passes through plus the plan's
 * `clientOnly`/derived-`Loading` lowering. It exists to produce a real server document; it is not
 * evidence about the product server path.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Page } from "playwright";
import { describe, expect, test } from "vitest";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  nativeServerIdentitiesV1,
  nativeSolidDataOperationsOf,
  runtimeSignalPlanV1,
  type ClientRevisionHydrationV1,
  type PatchManifest,
  type RevisionManifest,
  type UiPlanV1,
} from "@karst/atlas";
import {
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
  emitRevision,
} from "../src/session-compile";
import { linkedDelta } from "./linked-deltas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { deriveProject, normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { prepareUiPlacementV1 } from "../../authoring/src/ui-placement-projection";
import { sealEmittedUiPlanV1 } from "../../authoring/src/ui-plan-emission";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
  testEcosystemBundleBuilder,
} from "./frozen-client-library-fixture";
import type { EmittedModule } from "../src/compile/contracts";
import { solidForkEsbuild } from "./solid-fork-esbuild";
import { bundleUiRenderer, renderBuffered } from "./ui-render-fixture";
import { newChromeContext } from "./shared-chrome";
import { uiRenderHydrationOfPlanV1 } from "../src/server/ui-render";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PROJECT_ID = `npr2_b3:${"a".repeat(32)}` as const;
const RENDER_ID = "t";

/**
 * `karst/helm` for the browser ecosystem: the real `helm-root.tsx` and its shared
 * shape, with the chat panel replaced by a marker element (the panel's own behavior is not under
 * test; its server channel does not exist here).
 */
const HELM_ROOT = fileURLToPath(new URL("../../helm/src/panel/helm-root.tsx", import.meta.url));
const helmRootResolver: import("esbuild").Plugin = {
  name: "test-helm-root",
  setup(builder) {
    builder.onResolve({ filter: /^karst\/helm$/ }, () => ({ path: HELM_ROOT }));
    builder.onResolve({ filter: /^\.\/helm-panel$/ }, (args) =>
      args.importer === HELM_ROOT
        ? { path: "helm-panel", namespace: "test-helm-panel" }
        : undefined,
    );
    builder.onLoad({ filter: /.*/, namespace: "test-helm-panel" }, () => ({
      loader: "js",
      contents: `
      export function HelmPanel() {
        const panel = document.createElement("aside");
        panel.setAttribute("data-helm-panel", "");
        panel.textContent = "panel";
        return panel;
      }`,
    }));
  },
};
const helmEcosystems = new Map<string, Promise<EmittedModule>>();
async function helmEcosystemModule(specifiers: readonly string[]): Promise<EmittedModule> {
  const key = specifiers.join("\0");
  let module = helmEcosystems.get(key);
  if (module === undefined) {
    module = (async () => {
      const library = await frozenClientLibraryFixture();
      return testEcosystemBundleBuilder(
        fileURLToPath(new URL("..", import.meta.url)),
        `b3:${"7".repeat(32)}`,
        [helmRootResolver],
      )({
        specifiers: [...specifiers],
        dev: false,
        libraryUrl: library.url,
        libraryHash: library.hash,
      });
    })();
    helmEcosystems.set(key, module);
  }
  return module;
}

/** One compile per distinct source and option set in this file; cases only read the result. */
const compiled = new Map<string, ReturnType<typeof compileOnce>>();
function compile(
  source: string,
  options: { readonly helmRoot?: boolean; readonly attachmentHooks?: boolean } = {},
): ReturnType<typeof compileOnce> {
  const key = `${options.helmRoot === true ? "root" : "plain"}\0${options.attachmentHooks === true}\0${source}`;
  let out = compiled.get(key);
  if (out === undefined) {
    out = compileOnce(source, options);
    compiled.set(key, out);
  }
  return out;
}

async function compileOnce(
  source: string,
  options: { readonly helmRoot?: boolean; readonly attachmentHooks?: boolean } = {},
) {
  const sources = [{ path: "app/main.tsx", source }];
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "s3", activationId: "s3" },
  });
  const preparation = prepareUiPlacementV1(project);
  const sourceRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "s3",
    walEpoch: "e",
    seq: 0,
    projectId: PROJECT_ID,
  });
  const input = await admittedNativeClientInput({
    project,
    authoredSiteRoster: sourceRoster,
    projectId: PROJECT_ID,
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
    ...(options.attachmentHooks === true ? { attachmentHooks: true } : {}),
    ...(options.helmRoot === true ? { helmRoot: true } : {}),
  });
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const builder = Object.assign(
    options.helmRoot === true
      ? async (request: { readonly specifiers: readonly string[] }) =>
          helmEcosystemModule(request.specifiers)
      : async () => ecosystem,
    { library },
  );
  const emitted = await emitRevision(input.revision, builder);
  await attachNativeUiServerUnitsV1({
    revision: input.revision,
    owners: emitted.linkOwners,
    ecosystemBuilder: builder,
    ...(emitted.ecosystem === undefined ? {} : { ecosystem: emitted.ecosystem }),
  });
  const { browser, server } = await composeNativeUiEmissionV1({
    owners: emitted.linkOwners,
    entry: input.revision.entry,
    entryCarrier: input.revision.entryCarrier ?? input.revision.entry,
    sourceRoster,
    browser: emitted,
    runtimeSpecifier: "./runtime.js",
  });
  const artifact = sealEmittedUiPlanV1({
    preparation,
    sourceRoster,
    browser,
    server,
    nativeData: input.nativeSolidDataOperations!,
  });
  const plan = artifact.plan as UiPlanV1;
  const imageId = asReleaseImageId(emitted.cold.hash);
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "s3", walEpoch: "e", seq: 0, projectId: PROJECT_ID },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    rosterId: sourceRoster.rosterId,
  });
  const manifest: RevisionManifest = {
    imageId,
    compilerExecutionId: emitted.cold.hash as `b3:${string}`,
    projectId: input.revision.projectId,
    library: [emitted.library, ...(emitted.ecosystem === undefined ? [] : [emitted.ecosystem])].map(
      (module) => ({ url: module.url, hash: module.hash }),
    ),
    cold: { url: emitted.cold.url, hash: emitted.cold.hash },
    entry: input.revision.entry,
    ecosystemTouched: [...emitted.ecosystemTouched],
    authoredImportTables: emitted.authoredImportTables,
    projectNamespaces: emitted.projectNamespaces,
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId: null,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: signalPlanOf(emitted.signalFacts, sourceTarget, imageId, null),
    // The whole-root carrier, as `publication-store.ts` derives it from the image's native data.
    ...(input.nativeSolidDataOperations === undefined
      ? {}
      : {
          serverIdentities: nativeServerIdentitiesV1(
            nativeSolidDataOperationsOf(input.nativeSolidDataOperations),
          ),
        }),
  };
  const modules = new Map<string, Uint8Array>();
  for (const module of [
    emitted.cold,
    emitted.library,
    ...(emitted.ecosystem ? [emitted.ecosystem] : []),
    ...emitted.dynamicModules,
  ])
    modules.set(module.url, module.bytes);
  return { input, emitted, server, artifact, plan, manifest, modules, builder, sourceRoster };
}
type Compiled = Awaited<ReturnType<typeof compileOnce>>;

function hydrationOf(plan: UiPlanV1): ClientRevisionHydrationV1 {
  return {
    renderId: RENDER_ID,
    clientOnlySlots: plan.sites
      .filter((site) => site.initial === "client-only")
      .map((site) => site.client!.declarationSlot),
    derivedRegions: plan.regions
      .filter((region) => region.kind === "derived")
      .map((region) => ({
        declarationSlot: region.occurrence.declarationSlot,
        siteId: region.occurrence.siteId,
      })),
  };
}

/** Test-local server installer; see the file header. */
const SERVER_INSTALLER = `import initialize from "emitted-ui";
import { nativeRouterNotFoundV1 } from "@karst/client-runtime/image-shared";
import { createComponent, Loading } from "solid-js";
import { renderToStream, generateHydrationScript, clientOnly } from "@solidjs/web";
export async function render(hydration, lowerDerived) {
  const events = [];
  const html = await renderToStream(root(hydration, lowerDerived), {
    renderId: hydration.renderId,
    onError: (error, context) => events.push({ handling: context.handling, boundary: context.boundary ?? null }),
  });
  return { html, script: generateHydrationScript(), events };
}
/** The served path: the shell flushes first, so a later failure is a failed fragment. */
export function renderPiped(hydration, lowerDerived) {
  const events = [];
  let html = "";
  return new Promise((resolve) => {
    renderToStream(root(hydration, lowerDerived), {
      renderId: hydration.renderId,
      onError: (error, context) => events.push({ handling: context.handling, boundary: context.boundary ?? null }),
    }).pipe({
      write: (chunk) => { html += chunk; },
      end: () => resolve({ html, script: generateHydrationScript(), events }),
    });
  });
}
/** S3B: the same render piped; each write is forwarded as it happens. */
export function stream(hydration, lowerDerived, sink) {
  sink.script(generateHydrationScript());
  renderToStream(root(hydration, lowerDerived), { renderId: hydration.renderId, onError: () => {} })
    .pipe({ write: (chunk) => sink.write(chunk), end: () => sink.end() });
}
function root(hydration, lowerDerived) {
  const definitions = new Map(), scopes = new Map(), siteOwner = new Map(), refSlot = new WeakMap();
  const clientOnlySlots = new Set(hydration.clientOnlySlots);
  const derived = new Set(hydration.derivedRegions.map((row) => row.declarationSlot + "\\0" + row.siteId));
  const ref = (id) => {
    if (id.endsWith("#<module-scope>")) return () => () => {
      if (!scopes.has(id)) scopes.set(id, definitions.get(id)());
      return scopes.get(id);
    };
    const fn = (props) => definitions.get(id)(props);
    refSlot.set(fn, id);
    return fn;
  };
  const at = (component, site) => {
    const inner = clientOnlySlots.has(refSlot.get(component))
      ? clientOnly(() => { throw new Error("browser import invoked during SSR"); })
      : component;
    return (props) => {
      if (!(lowerDerived && derived.has(siteOwner.get(site) + "\\0" + site.id))) return createComponent(inner, props);
      return createComponent(Loading, { get children() { return createComponent(inner, props); } });
    };
  };
  initialize({ _$define: (id, body) => definitions.set(id, body), _$ref: ref, _$at: at,
    _$sites: (slot, table) => { for (const row of Object.values(table)) siteOwner.set(row, slot); },
    _$origin: (_slot, _id, pair) => pair, _$namespace: () => {},
    // Production's wrapper (\`ui-render.ts\`): the server renders no default page, a browser does.
    _$notFound: nativeRouterNotFoundV1,
    // Server observation records nothing here: a pass-through tracking table.
    _$track: () => ({ d: (x) => x, i: () => undefined, r: () => undefined, w: (u) => u, h: (f) => f, e: (f) => f() }),
    _$import: () => { throw new Error("unexpected import"); },
    _$bindUiRenderRead: () => () => { throw new Error("fixture has no render reads"); } });
  return () => createComponent(ref(hydration.entry), {});
}`;

interface ServerDocument {
  html: string;
  script: string;
  events: { handling: string; boundary: string | null }[];
}
interface ServerStreamSink {
  script(html: string): void;
  write(chunk: string): void;
  end(): void;
}
interface ServerInstaller {
  render(hydration: unknown, lowerDerived: boolean): Promise<ServerDocument>;
  renderPiped(hydration: unknown, lowerDerived: boolean): Promise<ServerDocument>;
  stream(hydration: unknown, lowerDerived: boolean, sink: ServerStreamSink): void;
}

async function renderServer(
  out: Compiled,
  options: { lowerDerived?: boolean } = {},
): Promise<ServerDocument> {
  return (await serverInstaller(out)).render(
    { ...hydrationOf(out.plan), entry: out.plan.entry.server.declarationSlot },
    options.lowerDerived ?? true,
  );
}

async function serverInstaller(out: Compiled): Promise<ServerInstaller> {
  const sources = new Map<string, string>([
    ["emitted-ui", out.artifact.serverModules[out.plan.entry.server.entryKey]!],
    ...Object.entries(out.artifact.serverModules).map(
      ([key, source]) => [`./${key.slice("uiModules/".length)}`, source] as const,
    ),
  ]);
  const resolveDir = fileURLToPath(new URL("../", import.meta.url));
  const fork = solidForkEsbuild("server");
  const built = await build({
    stdin: { contents: SERVER_INSTALLER, loader: "js", resolveDir },
    plugins: [
      ...fork.plugins,
      {
        name: "emitted-ui",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) =>
            sources.has(args.path) ? { path: args.path, namespace: "emitted-ui" } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "emitted-ui" }, (args) => ({
            contents: sources.get(args.path)!,
            loader: "js",
            resolveDir,
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    conditions: ["node", "import"],
    alias: fork.alias,
    define: fork.define,
    logLevel: "silent",
  });
  return (await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0]!.contents).toString("base64")}`
  )) as ServerInstaller;
}

/**
 * Real boot in the page. `__boot` prepares, reveals and waits for `settleHydration`; a hydrated
 * activation finalizes only on an `ok` outcome and rolls back otherwise, as the browser installer does.
 * `sharedConfig.registry` claims are recorded independently of the product's own detector.
 */
function bootScript(libraryUrl: string): string {
  return `
const library = await import(${JSON.stringify(libraryUrl)});
const evidence = globalThis.__ev = { diagnostics: [], hits: 0, misses: [] };
{
  let registry;
  const wrapped = new WeakSet();
  Object.defineProperty(library.sharedConfig, "registry", { configurable: true, get() { return registry; }, set(value) {
    registry = value;
    if (value && !wrapped.has(value)) {
      wrapped.add(value);
      const get = value.get.bind(value);
      value.get = (key) => { evidence.serverKeys ??= value.size; const node = get(key); if (node === undefined) evidence.misses.push(key); else evidence.hits++;
        return node; };
    }
  } });
}
const refuse = () => Promise.resolve({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system", message: "no server operations",
  repair: { id: "retry-after", params: { phase: "pre-accept" } } });
const ports = {
  mount: document.getElementById("root"),
  moduleBroker: { importServed: (ref) => import(ref.url), importAuthored: () => Promise.reject(new Error("unexpected authored import")) },
  invocation: { accept: refuse, acceptServerReference: refuse },
  report: (diagnostic) => evidence.diagnostics.push({ code: diagnostic.code, params: diagnostic.params }),
};
globalThis.__boot = async (manifest, hydration) => {
  const handle = await library.bootClientRevision.prepareCold(manifest, hydration === null ? ports : { ...ports, hydration });
  try { handle.reveal(); } catch (error) { return { refused: error.code, params: error.params }; }
  const outcome = await handle.settleHydration();
  globalThis.__outcome = outcome;
  if (outcome === undefined || outcome.ok) handle.finalize(); else handle.rollback();
  return outcome === undefined ? null : outcome.ok
    ? { ok: true, failedBoundaries: [...outcome.failedBoundaries] }
    : { ok: false, code: outcome.diagnostic.code, params: outcome.diagnostic.params };
};
// The other boot door: it returns before hydration ends and owns the failure handling itself.
globalThis.__bootDirect = async (manifest, hydration) => {
  const result = await library.bootClientRevision(manifest, { ...ports, hydration });
  return result.dispose === undefined ? "no-boot" : "booted";
};
globalThis.__patch = async (manifest) => {
  const handle = await library.bootClientRevision.applyPatch(manifest, ports);
  const failed = handle.failed.map((row) => row.code);
  if (failed.length === 0) { handle.commit(); library.flush(); }
  return { landed: [...handle.landed], failed };
};
globalThis.__ready = true;
`;
}

interface Session {
  page: Page;
  pageErrors: string[];
}

async function withDocument<T>(
  out: Compiled,
  document: { html: string; script: string } | null,
  run: (session: Session) => Promise<T>,
  extra: ReadonlyMap<string, Uint8Array> = new Map(),
): Promise<T> {
  const boot = bootScript(out.manifest.library[0]!.url);
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const bytes =
      path === "/boot.js"
        ? new TextEncoder().encode(boot)
        : (out.modules.get(path) ?? extra.get(path));
    if (bytes !== undefined) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(Buffer.from(bytes));
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    // Stash every server-rendered hydration node before any module runs.
    const stash = `<script>globalThis.__server = [...document.querySelectorAll("#root [_hk]")];</script>`;
    response.end(
      `<!doctype html><meta charset=utf-8>${document?.script ?? ""}<div id=root>${document?.html ?? ""}</div>${stash}<script type=module src=/boot.js></script>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const context = await newChromeContext();
  try {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await page.waitForFunction(() => (globalThis as { __ready?: boolean }).__ready === true);
    return await run({ page, pageErrors });
  } finally {
    await context.close();
    server.close();
  }
}

/**
 * The server render piped into an open HTTP response, in the shape of the progressive document
 * contract without its carriers: hydration script, the async boot module, then the shell and its
 * end marker, then Solid's chunks as they are written. The test releases each server gate
 * (`__gate(name)` in authored code) and decides whether the response ends with Solid or is cut.
 */
interface StreamSession extends Session {
  settle(name: string, outcome: "resolve" | "reject"): void;
  /** Ends the response now, whatever Solid still owes. */
  truncate(): void;
}

async function withStream<T>(
  out: Compiled,
  boot: string,
  run: (session: StreamSession) => Promise<T>,
): Promise<T> {
  const installer = await serverInstaller(out);
  const gates = new Map<
    string,
    { promise: Promise<string>; resolve(value: string): void; reject(error: Error): void }
  >();
  const gate = (name: string) => {
    let entry = gates.get(name);
    if (entry === undefined) {
      let resolve!: (value: string) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<string>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      promise.catch(() => {});
      entry = { promise, resolve, reject };
      gates.set(name, entry);
    }
    return entry;
  };
  const scope = globalThis as { __gate?: (name: string) => Promise<string> };
  scope.__gate = (name) => gate(name).promise;
  let closed = false;
  let response: import("node:http").ServerResponse | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    response?.end();
  };
  const server = createServer((request, res) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const bytes = path === "/boot.js" ? new TextEncoder().encode(boot) : out.modules.get(path);
    if (bytes !== undefined) {
      res.writeHead(200, { "content-type": "text/javascript" });
      res.end(Buffer.from(bytes));
      return;
    }
    if (path !== "/" || response !== undefined) {
      res.writeHead(404).end();
      return;
    }
    response = res;
    res.writeHead(200, { "content-type": "text/html" });
    let head = "";
    let shell = false;
    installer.stream(
      { ...hydrationOf(out.plan), entry: out.plan.entry.server.declarationSlot },
      true,
      {
        script: (html) => {
          head = html;
        },
        write: (chunk) => {
          if (closed) return;
          if (shell) {
            res.write(chunk);
            return;
          }
          shell = true;
          res.write(
            `<!doctype html><meta charset=utf-8>${head}<script type=module async src=/boot.js></script>` +
              `<div id=root>${chunk}</div><template data-shell-end></template>`,
          );
        },
        end: close,
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const context = await newChromeContext();
  try {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
      waitUntil: "commit",
    });
    return await run({
      page,
      pageErrors,
      settle: (name, outcome) =>
        outcome === "resolve"
          ? gate(name).resolve(name)
          : gate(name).reject(new Error(`${name} failed`)),
      truncate: close,
    });
  } finally {
    close();
    await context.close();
    server.closeAllConnections();
    server.close();
    delete scope.__gate;
  }
}

/**
 * How the page settles the sections still pending when the document closes, as the browser-shell
 * terminal guard does: `hold` them (a refused or witness-less document), `reject` them as
 * server-failed fragments (a deadline witness), or `none` (a complete document). The guard is
 * a window-capture `DOMContentLoaded` listener, so it runs before Solid's truncation sweep. With
 * `late`, the page boots only after parsing ended and decides right after the root pass.
 */
type StreamTerminal = "hold" | "reject" | "none";

/**
 * The page side of `withStream`: waits for the shell end marker, then hydrates (while the document
 * is still loading, unless `late`) and records the root outcome (the commit point) and the full
 * outcome (after every streamed section). The page's `__gate` answers after 50 ms and records its
 * calls.
 */
function streamBootScript(out: Compiled, terminal: StreamTerminal, late = false): string {
  const decide =
    terminal === "none"
      ? ""
      : `const decide = () => {
  const hy = globalThis._$HY;
  for (const key of Object.keys(hy.r)) {
    const id = key.slice(0, -3);
    if (key.endsWith("_fr") && hy.fr.${terminal}(id)) probe.decided.push(id);
  }
};`;
  return `
const library = await import(${JSON.stringify(out.manifest.library[0]!.url)});
const probe = globalThis.__probe = { gates: [], decided: [], diagnostics: [], readyStateAtHydrate: null, root: null, full: null };
globalThis.__gate = (name) => { probe.gates.push(name); return new Promise((done) => setTimeout(() => done(name + " fresh"), 50)); };
const summary = (outcome) => outcome === undefined ? null : outcome.ok
  ? { ok: true, ...(outcome.failedBoundaries === undefined ? {} : { failedBoundaries: [...outcome.failedBoundaries] }) }
  : { ok: false, code: outcome.diagnostic.code, params: outcome.diagnostic.params };
${decide}
${terminal !== "none" && !late ? `window.addEventListener("DOMContentLoaded", decide, { capture: true });` : ""}
await new Promise((resolve) => {
  const parsed = () => ${late ? "" : `document.querySelector("template[data-shell-end]") !== null || `}document.readyState !== "loading";
  if (parsed()) { resolve(); return; }
  ${
    late
      ? `document.addEventListener("DOMContentLoaded", () => resolve(), { once: true });`
      : `const observer = new MutationObserver(() => { if (parsed()) { observer.disconnect(); resolve(); } });
  observer.observe(document, { childList: true, subtree: true });`
  }
});
const refuse = () => Promise.resolve({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system", message: "no server operations",
  repair: { id: "retry-after", params: { phase: "pre-accept" } } });
const handle = await library.bootClientRevision.prepareCold(${JSON.stringify(out.manifest)}, {
  mount: document.getElementById("root"),
  moduleBroker: { importServed: (ref) => import(ref.url), importAuthored: () => Promise.reject(new Error("unexpected authored import")) },
  invocation: { accept: refuse, acceptServerReference: refuse },
  report: (diagnostic) => probe.diagnostics.push({ code: diagnostic.code, params: diagnostic.params }),
  hydration: ${JSON.stringify(hydrationOf(out.plan))},
});
probe.readyStateAtHydrate = document.readyState;
handle.reveal();
${terminal !== "none" && late ? "decide();" : ""}
const root = await handle.settleRootHydration();
if (root === undefined || root.ok) handle.finalize(); else handle.rollback();
probe.root = summary(root);
handle.settleHydration().then((full) => { globalThis.__outcome = full; probe.full = summary(full); });
`;
}

interface StreamProbe {
  gates: string[];
  decided: string[];
  diagnostics: { code: string }[];
  readyStateAtHydrate: string | null;
  root: unknown;
  full: {
    ok: boolean;
    failedBoundaries?: string[];
    code?: string;
    params?: Record<string, unknown>;
  } | null;
}
const probeOf = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as { __probe: StreamProbe }).__probe);

const STREAMED = `import { createMemo, createSignal, Loading } from "solid-js";
const gate = (name: string) => (globalThis as unknown as { __gate(name: string): Promise<string> }).__gate(name);
export function Editor() { const [draft, setDraft] = createSignal("draft");
  return <label><input id="draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} /><output id="echo">{draft()}</output></label>; }
export function Sec(props: { name: string }) { const value = createMemo(async () => gate(props.name));
  return <p id={"sec-" + props.name}>{value()}</p>; }
export function Skewed() { const value = createMemo(async () => gate("m"));
  return typeof document === "undefined" ? <><i id="m">{value()}</i><i id="m-extra">extra</i></> : <i id="m">{value()}</i>; }
export default function App() { return <main><Editor />
  <Loading fallback={<i id="wait-a">wait</i>}><Sec name="a" /></Loading>
  <Loading fallback={<i id="wait-b">wait</i>}><Sec name="b" /></Loading>
  <Loading fallback={<i id="wait-c">wait</i>}><Sec name="c" /></Loading>
  <Loading fallback={<i id="wait-m">wait</i>}><Skewed /></Loading></main>; }`;

const boot = (
  page: Page,
  manifest: RevisionManifest,
  hydration: ClientRevisionHydrationV1 | null,
) =>
  page.evaluate(
    ([m, h]) =>
      (globalThis as unknown as { __boot(m: unknown, h: unknown): Promise<unknown> }).__boot(m, h),
    [manifest, hydration] as const,
  );

const evidence = (page: Page) =>
  page.evaluate(() => {
    const ev = (
      globalThis as unknown as {
        __ev: { diagnostics: unknown[]; hits: number; misses: string[]; serverKeys?: number };
      }
    ).__ev;
    const server = (globalThis as unknown as { __server: Element[] }).__server;
    return {
      diagnostics: ev.diagnostics,
      hits: ev.hits,
      misses: ev.misses,
      serverKeys: ev.serverKeys ?? 0,
      serverNodes: server.length,
      serverNodesKept: server.filter((node) => node.isConnected).length,
    };
  });

const text = (page: Page, id: string) =>
  page.evaluate((key) => document.getElementById(key)?.textContent ?? null, id);
const count = (page: Page, id: string) =>
  page.evaluate((key) => document.querySelectorAll(`[id="${key}"]`).length, id);

const MIXED = (
  label: string,
) => `import { createSignal, createContext, useContext, createMemo } from "solid-js";
const Theme = createContext("light");
export function Summary() { return <p id="summary">Summary</p>; }
export function Editor() { const [draft, setDraft] = createSignal("draft");
  return <label><input id="draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} /><output id="echo">{draft()}</output></label>; }
export function ThemeReader() { return <span id="theme">{useContext(Theme)}</span>; }
export function Nested() { const [note, setNote] = createSignal("note");
  return <label><input id="nested" value={note()} onInput={(event) => setNote(event.currentTarget.value)} /><output id="nested-echo">{note()}</output></label>; }
export function Shared(props: { value: () => number }) { return <em id="shared">{props.value()}</em>; }
export function BrowserOnly() { return <span id="browser-only">{String(window.innerWidth > 0)}</span>; }
export function Async() { const value = createMemo(async () => "Async ready"); return <section id="async">{value()}</section>; }
export default function App() { const [count, setCount] = createSignal(0);
  return <main><h1 id="label">${label}</h1><Summary /><Editor /><Theme value="dark"><ThemeReader /><Nested /></Theme><Shared value={count} />
    <button id="inc" onClick={() => setCount(count() + 1)}>inc</button><BrowserOnly /><Async /></main>; }`;

describe("whole-root hydration through the real prepareCold", () => {
  // The server mounts each route level through `_$route`, as the client does, and its wrapper memos
  // take no hydration id: `createUniqueId` in a layout and a leaf still agree with the client.
  test("#998: authored route retention bookkeeping preserves SSR hydration identity", async () => {
    const out = await compile(`import { createUniqueId } from "solid-js";
import { createRouter } from "@solidjs/router";
export function Layout(props: { children?: unknown }) {
  const id = createUniqueId();
  return <main data-layout-id={id}><header>layout</header>{props.children}<footer>tail</footer></main>;
}
export function Leaf() {
  const id = createUniqueId();
  return <section data-leaf-id={id}><label for={id}>draft</label><input id={id} /></section>;
}
const Router = createRouter({ routes: [{ component: Layout, children: [{ path: "/", component: Leaf }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`);
    const rendered = await renderBuffered((await bundleUiRenderer(out)).install(), {
      url: "http://127.0.0.1/",
      hydration: uiRenderHydrationOfPlanV1(out.plan, RENDER_ID),
      read: () => Promise.reject(new Error("no reads")),
    });
    if (rendered.kind !== "complete") throw new Error(`adapter render ${rendered.kind}`);
    await withDocument(
      out,
      { html: rendered.html, script: rendered.hydrationScript },
      async ({ page, pageErrors }) => {
        const before = await page.locator("#root").innerHTML();
        await page.locator("input").fill("before hydration");
        expect(await boot(page, out.manifest, hydrationOf(out.plan))).toEqual({
          ok: true,
          failedBoundaries: [],
        });
        const claimed = await evidence(page);
        expect(claimed.serverKeys).toBeGreaterThan(0);
        expect(claimed.misses).toEqual([]);
        expect(claimed.hits).toBe(claimed.serverKeys);
        expect(claimed.serverNodesKept).toBe(claimed.serverNodes);
        expect(claimed.diagnostics).toEqual([]);
        expect(await page.locator("#root").innerHTML()).toBe(before);
        expect(await page.locator("input").inputValue()).toBe("before hydration");
        expect(pageErrors).toEqual([]);
      },
    );
  }, 240_000);

  test("native duplicate row occurrences hydrate and retain independent drafts through a parent edit", async () => {
    const source = (rows: string[]) => `import { createSignal, For } from "solid-js";
export function Row(props: {label: string}) {
  const [draft, setDraft] = createSignal("");
  return <input data-label={props.label} value={draft()} onInput={event => setDraft(event.currentTarget.value)} />;
}
export default function App() {
  return <main><For each={${JSON.stringify(rows)}} keyed={(row: string) => row}>
    {row => <Row label={row()} />}
  </For></main>;
}`;
    const v1 = await compile(source(["a", "a", "b"]));
    const v2 = await compile(source(["b", "a", "a"]));
    const app = "app/main.tsx#App";
    const delta = await linkedDelta(v2.input.revision, v2.emitted, app);
    const patch = successorManifest(v1.manifest, v2, app, delta);
    const rendered = await renderServer(v1);
    const served = new Map([...v2.modules, [delta.url, delta.bytes]]);
    await withDocument(
      v1,
      rendered,
      async ({ page, pageErrors }) => {
        expect(await boot(page, v1.manifest, hydrationOf(v1.plan))).toEqual({
          ok: true,
          failedBoundaries: [],
        });
        const claimed = await evidence(page);
        expect(claimed.serverKeys).toBeGreaterThan(0);
        expect(claimed.misses).toEqual([]);
        expect(claimed.hits).toBe(claimed.serverKeys);
        expect(claimed.serverNodesKept).toBe(claimed.serverNodes);
        for (const [index, value] of ["A", "B", "C"].entries())
          await page.locator("input").nth(index).fill(value);
        const patched = await page.evaluate(
          (m) =>
            (
              globalThis as unknown as {
                __patch(m: unknown): Promise<unknown>;
              }
            ).__patch(m),
          patch,
        );
        expect(patched).toEqual({ landed: [app], failed: [] });
        expect(
          await page
            .locator("input")
            .evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).value)),
        ).toEqual(["C", "A", "B"]);
        await page.locator("input").nth(1).fill("after");
        expect(
          await page
            .locator("input")
            .evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).value)),
        ).toEqual(["C", "after", "B"]);
        expect(pageErrors).toEqual([]);
      },
      served,
    );
  }, 240_000);

  test("claims every server node of a compiled mixed page; typing, a shared getter and context work", async () => {
    const out = await compile(MIXED("v1"));
    const hydration = hydrationOf(out.plan);
    // The fixture exercises both lowerings, so neither list may silently be empty.
    expect(hydration.clientOnlySlots).toEqual(["app/main.tsx#BrowserOnly"]);
    expect(hydration.derivedRegions.length).toBeGreaterThan(0);
    const rendered = await renderServer(out);
    expect(rendered.html).toContain("Async ready");
    expect(rendered.html).not.toContain("browser-only");
    await withDocument(out, rendered, async ({ page, pageErrors }) => {
      await page.evaluate(() => {
        (globalThis as { __draft?: Element | null }).__draft = document.getElementById("draft");
      });
      expect(await boot(page, out.manifest, hydration)).toEqual({ ok: true, failedBoundaries: [] });
      const claimed = await evidence(page);
      expect(claimed.serverKeys).toBeGreaterThan(5);
      expect(claimed.misses).toEqual([]);
      expect(claimed.hits).toBe(claimed.serverKeys);
      expect(claimed.serverNodesKept).toBe(claimed.serverNodes);
      expect(claimed.diagnostics).toEqual([]);
      expect(
        await page.evaluate(
          () =>
            (globalThis as { __draft?: Element | null }).__draft ===
            document.getElementById("draft"),
        ),
      ).toBe(true);
      expect(await text(page, "theme")).toBe("dark");
      await page.waitForFunction(
        () => document.getElementById("browser-only")?.textContent === "true",
      );
      for (const id of [
        "summary",
        "draft",
        "echo",
        "theme",
        "nested",
        "shared",
        "inc",
        "browser-only",
        "async",
      ]) {
        expect(await count(page, id), id).toBe(1);
      }
      await page.locator("#draft").fill("typed");
      await page.waitForFunction(() => document.getElementById("echo")?.textContent === "typed");
      await page.locator("#inc").click();
      await page.waitForFunction(() => document.getElementById("shared")?.textContent === "1");
      expect(pageErrors).toEqual([]);
    });
  }, 240_000);

  test("dormant attachment hooks hydrate the same server document identically to native output", async () => {
    // Hooks on vs off over one server document.
    const source = `import { createSignal, For, Show } from "solid-js";
export default function App() {
  const [picked, setPicked] = createSignal("none");
  const [open, setOpen] = createSignal(true);
  return <main><p id="picked">{picked()}</p><button id="toggle" onClick={() => setOpen(!open())}>toggle</button>
    <Show when={open()}><section id="panel"><b>in</b><em>panel</em></section></Show>
    <ul><For each={["a", "b"]}>{(row) => <li><button data-row={row} onClick={() => setPicked(row)}>{row}</button><i>x</i></li>}</For></ul></main>;
}`;
    const off = await compile(source);
    const on = await compile(source, { attachmentHooks: true });
    const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    expect(decode(off.emitted.cold.bytes)).not.toContain("_$attach");
    expect(decode(on.emitted.cold.bytes)).toContain("client._$attach");
    expect(decode(on.server.module.bytes)).toBe(decode(off.server.module.bytes));
    const rendered = await renderServer(off);
    expect((await renderServer(on)).html).toBe(rendered.html);
    const drive = (out: Compiled) =>
      withDocument(out, rendered, async ({ page, pageErrors }) => {
        const booted = await boot(page, out.manifest, hydrationOf(out.plan));
        const read = () => page.evaluate(() => document.getElementById("root")!.innerHTML);
        const claimed = await evidence(page);
        const hydrated = await read();
        await page.locator("[data-row=b]").click();
        await page.waitForFunction(() => document.getElementById("picked")?.textContent === "b");
        await page.locator("#toggle").click();
        await page.waitForFunction(() => document.getElementById("panel") === null);
        await page.locator("#toggle").click();
        await page.waitForFunction(() => document.getElementById("panel") !== null);
        await page.locator("[data-row=a]").click();
        await page.waitForFunction(() => document.getElementById("picked")?.textContent === "a");
        return { booted, claimed, hydrated, interacted: await read(), pageErrors: [...pageErrors] };
      });
    const native = await drive(off);
    const hooked = await drive(on);
    expect(native.booted).toEqual({ ok: true, failedBoundaries: [] });
    expect(native.claimed.serverKeys).toBeGreaterThan(0);
    expect(native.claimed.misses).toEqual([]);
    expect(native.claimed.hits).toBe(native.claimed.serverKeys);
    expect(native.claimed.serverNodesKept).toBe(native.claimed.serverNodes);
    expect(native.pageErrors).toEqual([]);
    // Same keys claimed, the same server nodes kept, the same DOM, and the same event behavior.
    expect(hooked).toEqual(native);
  }, 240_000);

  test("a live successor patch after hydration keeps state exactly as after a cold CSR boot", async () => {
    const v1 = await compile(MIXED("v1"));
    const v2 = await compile(MIXED("v2"));
    // Only the authored `App` body changed; the generated entry is not a successor slot.
    const app = "app/main.tsx#App";
    const delta = await linkedDelta(v2.input.revision, v2.emitted, app);
    expect(delta).toBeDefined();
    const patch = successorManifest(v1.manifest, v2, app, delta);
    const rendered = await renderServer(v1);
    const drive = async (
      { page, pageErrors }: Session,
      hydration: ClientRevisionHydrationV1 | null,
    ) => {
      const booted = await boot(page, v1.manifest, hydration);
      await page.locator("#nested").fill("kept");
      await page.locator("#draft").fill("typed");
      await page.locator("#inc").click();
      await page.waitForFunction(
        () =>
          document.getElementById("nested-echo")?.textContent === "kept" &&
          document.getElementById("shared")?.textContent === "1",
      );
      await page.evaluate(() => {
        const scope = globalThis as { __before?: Record<string, Element | null> };
        scope.__before = Object.fromEntries(
          ["nested", "draft", "theme", "async"].map((id) => [id, document.getElementById(id)]),
        );
      });
      const patched = await page.evaluate(
        (m) => (globalThis as unknown as { __patch(m: unknown): Promise<unknown> }).__patch(m),
        patch,
      );
      await page
        .waitForFunction(() => document.getElementById("label")?.textContent === "v2", undefined, {
          timeout: 5_000,
        })
        .catch(async (error: unknown) => {
          throw new Error(
            `successor did not land: ${JSON.stringify({ patched, ev: await evidence(page), pageErrors })}`,
            { cause: error },
          );
        });
      const state = await page.evaluate(() => {
        const before = (globalThis as unknown as { __before: Record<string, Element | null> })
          .__before;
        const read = (id: string) => document.getElementById(id)?.textContent ?? null;
        return {
          sameNodes: Object.fromEntries(
            Object.entries(before).map(([id, node]) => [id, node === document.getElementById(id)]),
          ),
          texts: Object.fromEntries(
            ["label", "nested-echo", "echo", "shared", "theme", "async"].map((id) => [
              id,
              read(id),
            ]),
          ),
          nestedValue:
            (document.getElementById("nested") as HTMLInputElement | null)?.value ?? null,
          nestedCount: document.querySelectorAll("#nested").length,
        };
      });
      // The successor's handlers are live in the retained subtree.
      await page.locator("#nested").fill("kept again");
      await page.waitForFunction(
        () => document.getElementById("nested-echo")?.textContent === "kept again",
      );
      await page.locator("#inc").click();
      await page.waitForFunction(() => document.getElementById("shared")?.textContent === "2");
      return {
        booted,
        patched,
        state,
        diagnostics: (await evidence(page)).diagnostics,
        pageErrors: [...pageErrors],
      };
    };
    const served = new Map([...v2.modules, [delta.url, delta.bytes]]);
    const hydrated = await withDocument(
      v1,
      rendered,
      (session) => drive(session, hydrationOf(v1.plan)),
      served,
    );
    const csr = await withDocument(v1, null, (session) => drive(session, null), served);
    expect(hydrated.booted).toEqual({ ok: true, failedBoundaries: [] });
    expect(csr.booted).toBeNull();
    // What a cold CSR boot does with this plan: the patch lands; the certified signals (`App`'s
    // count, `Editor`'s draft) keep their values; the hoisted provider is reclaimed, so its subtree
    // keeps its nodes; and `Nested`'s signal, whose chain crosses the provider (a foreign receiver
    // the compiler does not certify), resets with its coded KST_SIGNAL_STATE_REINITIALIZED row instead of transferring.
    expect(csr).toMatchObject({
      patched: { landed: [app], failed: [] },
      state: {
        sameNodes: { nested: true, draft: true, theme: true, async: true },
        texts: {
          label: "v2",
          "nested-echo": "note",
          echo: "typed",
          shared: "1",
          theme: "dark",
          async: "Async ready",
        },
        nestedValue: "note",
        nestedCount: 1,
      },
      diagnostics: [
        {
          code: "KST_SIGNAL_STATE_REINITIALIZED",
          params: {
            transferred: "2",
            totalResets: "1",
            resets: ["app/main.tsx#Nested/s1|ambiguous-origin"],
          },
        },
      ],
      pageErrors: [],
    });
    // The hydrated document behaves identically, including every retained node.
    expect(hydrated).toEqual({ ...csr, booted: hydrated.booted });
  }, 360_000);

  test("a misaligned document settles KST_HYDRATION_FAILED instead of success, and a fresh render recovers", async () => {
    const out = await compile(MIXED("v1"));
    // The server omits the derived `Loading` the browser mirrors: every key below it shifts.
    const rendered = await renderServer(out, { lowerDerived: false });
    await withDocument(out, rendered, async ({ page, pageErrors }) => {
      expect(await boot(page, out.manifest, hydrationOf(out.plan))).toEqual({
        ok: false,
        code: "KST_HYDRATION_FAILED",
        params: {
          reason: "unclaimed-server-nodes",
          renderId: RENDER_ID,
          unclaimed: expect.any(Number),
          missed: expect.any(Number),
          firstKey: expect.stringMatching(/^t/),
        },
      });
      // Solid itself stayed silent: the independent claim record shows misses, and no error.
      const claimed = await evidence(page);
      expect(claimed.misses.length).toBeGreaterThan(0);
      expect(claimed.diagnostics).toEqual([]);
      expect(pageErrors).toEqual([]);
      // The rolled-back activation left an empty mount. The document's one hydration is spent:
      // another hydrating boot refuses before any authored code runs; the fallback is an ordinary
      // render.
      expect(await page.evaluate(() => document.getElementById("root")!.childElementCount)).toBe(0);
      expect(await boot(page, out.manifest, hydrationOf(out.plan))).toEqual({
        refused: "KST_HYDRATION_FAILED",
        params: { reason: "hydration-already-started", renderId: RENDER_ID },
      });
      expect(await boot(page, out.manifest, null)).toBeNull();
      expect(await count(page, "draft")).toBe(1);
      await page.locator("#draft").fill("fresh");
      await page.waitForFunction(() => document.getElementById("echo")?.textContent === "fresh");
    });
    // `bootClientRevision` itself returns before hydration ends; on the failed outcome it reports
    // and rolls its own boot back instead of leaving authored code running over dead server nodes.
    await withDocument(out, rendered, async ({ page, pageErrors }) => {
      expect(
        await page.evaluate(
          ([m, h]) =>
            (
              globalThis as unknown as {
                __bootDirect(m: unknown, h: unknown): Promise<unknown>;
              }
            ).__bootDirect(m, h),
          [out.manifest, hydrationOf(out.plan)] as const,
        ),
      ).toBe("booted");
      await page.waitForFunction(
        () =>
          (globalThis as unknown as { __ev: { diagnostics: unknown[] } }).__ev.diagnostics.length >
          0,
      );
      expect((await evidence(page)).diagnostics).toEqual([
        {
          code: "KST_HYDRATION_FAILED",
          params: expect.objectContaining({
            reason: "unclaimed-server-nodes",
            renderId: RENDER_ID,
          }),
        },
      ]);
      expect(await page.evaluate(() => document.getElementById("root")!.childElementCount)).toBe(0);
      expect(pageErrors).toEqual([]);
    });
  }, 240_000);

  test("failed server fragments are listed at hydration end and confirm only a settled fresh render", async () => {
    const out = await compile(`import { createMemo, Loading, Errored } from "solid-js";
export function Steady() { return <h2 id="steady">steady</h2>; }
export function Derived() { const value = createMemo(async () => {
  if (typeof document === "undefined") throw new Error("server-only failure");
  await new Promise((done) => setTimeout(done, 300));
  return "derived recovered"; });
  return <div><Loading fallback={<i>q</i>}><Quick /></Loading><p id="derived">{value()}</p></div>; }
export function Quick() { const value = createMemo(async () => "quick"); return <s id="quick">{value()}</s>; }
export function Authored() { const value = createMemo(async () => {
  if (typeof document === "undefined") { await new Promise((done) => setTimeout(done, 20)); throw new Error("server-only failure"); }
  await new Promise((done) => setTimeout(done, 700));
  return "authored recovered"; });
  return <p id="authored">{value()}</p>; }
export function Broken() { const value = createMemo(async () => { await new Promise((done) => setTimeout(done, 20)); throw new Error("always fails"); });
  return <p id="broken">{value()}</p>; }
export default function App() { return <main><Steady /><Derived />
  <Errored fallback={<b id="authored-failed">failed</b>}><Loading fallback={<i>wait</i>}><Authored /></Loading></Errored>
  <Errored fallback={<b id="broken-failed">failed</b>}><Loading fallback={<i>wait</i>}><Broken /></Loading></Errored>
</main>; }`);
    const rendered = await (
      await serverInstaller(out)
    ).renderPiped({ ...hydrationOf(out.plan), entry: out.plan.entry.server.declarationSlot }, true);
    const failedOnServer = rendered.events
      .flatMap((row) => (row.handling === "client" && row.boundary !== null ? [row.boundary] : []))
      .sort();
    // After the shell, a failure under an authored Errored draws that fallback on the server; only
    // the section with no Errored is the browser's to recover.
    expect(failedOnServer).toHaveLength(1);
    expect(rendered.events.filter((row) => row.handling === "fallback")).toHaveLength(2);
    await withDocument(out, rendered, async ({ page }) => {
      await page.evaluate(() => {
        (globalThis as { __steady?: Element | null }).__steady = document.getElementById("steady");
      });
      const booted = (await boot(page, out.manifest, hydrationOf(out.plan))) as {
        ok: boolean;
        failedBoundaries: string[];
      };
      // `ok` also means no template clone while claiming: the fresh renders claim nothing.
      // Solid's `_fr` records list the two sections behind a server fallback as well.
      expect(booted.ok).toBe(true);
      expect(booted.failedBoundaries).toEqual(expect.arrayContaining(failedOnServer));
      expect(booted.failedBoundaries).toHaveLength(3);
      expect((await evidence(page)).misses).toEqual([]);
      const settled = await page.evaluate(async (ids) => {
        const outcome = (
          globalThis as unknown as { __outcome: { recovered(id: string): Promise<void> } }
        ).__outcome;
        // What was on screen when each confirmation fired: a premature one would see nothing.
        const shown = () =>
          ["derived", "authored"]
            .filter((key) => document.getElementById(key)?.textContent === `${key} recovered`)
            .join("+");
        const within = (id: string) =>
          Promise.race([
            outcome.recovered(id).then(shown),
            new Promise((resolve) => setTimeout(() => resolve("pending"), 2_500)),
          ]);
        return Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await within(id)])));
      }, booted.failedBoundaries);
      const texts = await page.evaluate(() =>
        Object.fromEntries(
          ["derived", "authored", "authored-failed", "broken-failed"].map((id) => [
            id,
            document.getElementById(id)?.textContent ?? null,
          ]),
        ),
      );
      // An authored Errored's server fallback stays: no fresh render and no automatic fallback. The
      // server's error it holds is not a client fault; Broken, failing in the browser too, is
      // reported as its own.
      expect(texts).toEqual({
        derived: "derived recovered",
        authored: null,
        "authored-failed": "failed",
        "broken-failed": "failed",
      });
      expect(await page.locator("[data-component-error]").count()).toBe(0);
      expect(
        (await evidence(page)).diagnostics.filter(
          (diagnostic) => (diagnostic as { code: string }).code === "KST_UNCAUGHT_REACTIVE_ERROR",
        ),
      ).toEqual([
        expect.objectContaining({
          params: expect.objectContaining({
            slot: "app/main.tsx#Broken",
            causeMessage: "always fails",
          }),
        }),
      ]);
      expect((await evidence(page)).diagnostics).not.toContainEqual(
        expect.objectContaining({ code: "KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER" }),
      );
      // The fresh render confirmed only once its own async content was on screen (the nested
      // `Loading` inside it settling at once confirmed nothing); a section behind a server fallback
      // never renders fresh, so it never confirms.
      expect(Object.values(settled).sort()).toEqual(["derived", "pending", "pending"]);
      expect(
        await page.evaluate(
          () =>
            (globalThis as { __steady?: Element | null }).__steady ===
            document.getElementById("steady"),
        ),
      ).toBe(true);
    });
  }, 240_000);

  test("a read that fails before the first flush under an authored Errored keeps its fallback", async () => {
    const out = await compile(`import { createMemo, Loading, Errored } from "solid-js";
export function Authored() { const value = createMemo(async () => {
  if (typeof document === "undefined") throw new Error("server-only failure");
  return "authored recovered"; });
  return <p id="authored">{value()}</p>; }
export default function App() { return <main>
  <Errored fallback={<b id="authored-failed">failed</b>}><Loading fallback={<i>wait</i>}><Authored /></Loading></Errored>
</main>; }`);
    const rendered = await renderServer(out);
    expect(rendered.events.map((row) => row.handling)).toEqual(["fallback"]);
    await withDocument(out, rendered, async ({ page }) => {
      const booted = (await boot(page, out.manifest, hydrationOf(out.plan))) as {
        ok: boolean;
        failedBoundaries: string[];
      };
      expect(booted.ok).toBe(true);
      expect(await page.locator("#authored-failed").textContent()).toBe("failed");
      expect(await page.locator("#authored").count()).toBe(0);
    });
  }, 240_000);

  test("after hydration a remounted branch renders exactly as after a cold CSR boot", async () => {
    // One client-only declaration and one derived region, both inside a branch that can remount.
    // The derived read is slow enough that an extra `Loading` would show an intermediate state.
    const out = await compile(`import { createMemo, createSignal, Show } from "solid-js";
export function BrowserOnly() { return <span id="browser-only">{String(window.innerWidth > 0)}</span>; }
export function Async() { const value = createMemo(async () => { await new Promise((done) => setTimeout(done, 100)); return "Async ready"; }); return <b id="async">{value()}</b>; }
export default function App() { const [open, setOpen] = createSignal(true);
  return <main><button id="toggle" onClick={() => setOpen(!open())}>toggle</button>
    <Show when={open()}><section id="panel"><BrowserOnly /><Async /></section></Show></main>; }`);
    const hydration = hydrationOf(out.plan);
    expect(hydration.clientOnlySlots).toEqual(["app/main.tsx#BrowserOnly"]);
    expect(hydration.derivedRegions.length).toBeGreaterThan(0);
    const rendered = await renderServer(out);
    /** Every distinct DOM state of the branch from a close/reopen until it settles. */
    const remount = async (
      { page, pageErrors }: Session,
      input: ClientRevisionHydrationV1 | null,
    ) => {
      const booted = await boot(page, out.manifest, input);
      await page.waitForFunction(
        () =>
          document.getElementById("async")?.textContent === "Async ready" &&
          document.getElementById("browser-only")?.textContent === "true",
      );
      await page.locator("#toggle").click();
      await page.waitForFunction(() => document.getElementById("panel") === null);
      const states = await page.evaluate(async () => {
        const root = document.getElementById("root")!;
        const seen: string[] = [];
        const record = () => {
          const html = document.getElementById("panel")?.outerHTML ?? "<none>";
          if (seen.at(-1) !== html) seen.push(html);
        };
        const observer = new MutationObserver(record);
        observer.observe(root, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        document.getElementById("toggle")!.click();
        await new Promise((done) => setTimeout(done, 300));
        observer.disconnect();
        record();
        return seen;
      });
      return { booted, states, pageErrors: [...pageErrors] };
    };
    const hydrated = await withDocument(out, rendered, (session) => remount(session, hydration));
    const csr = await withDocument(out, null, (session) => remount(session, null));
    expect(hydrated.booted).toEqual({ ok: true, failedBoundaries: [] });
    expect(csr.pageErrors).toEqual([]);
    expect(csr.states.at(-1)).toContain("Async ready");
    // No `clientOnly` deferral and no extra `Loading` after hydration ended: the same sequence of
    // DOM states as the CSR page, not just the same end state.
    expect(hydrated.states).toEqual(csr.states);
    expect(hydrated.pageErrors).toEqual([]);
  }, 240_000);
});

describe("whole-root hydration of the generated Helm root", () => {
  const COUNTER = `import { createSignal } from "solid-js";
export default function App() { const [count, setCount] = createSignal(0);
  return <main><h1 id="label">v1</h1><button id="inc" onClick={() => setCount(count() + 1)}>{count()}</button><p id="tail">tail</p></main>; }`;

  test("the server root hydrates with no mismatch, and the panel mounts only after hydration", async () => {
    const out = await compile(COUNTER, { helmRoot: true });
    const root = `${PROJECT_ID}#host-helm-root`;
    expect(out.manifest.entry).toBe(root);
    expect(out.plan.entry.server.declarationSlot).toBe(root);
    // The production render adapter renders the server document; the root leaves no panel markup.
    const outcome = await renderBuffered((await bundleUiRenderer(out)).install(), {
      url: "http://127.0.0.1/",
      hydration: uiRenderHydrationOfPlanV1(out.plan, RENDER_ID),
      read: () => Promise.reject(new Error("no reads")),
    });
    if (outcome.kind !== "complete")
      throw new Error(`adapter render ${outcome.kind}: ${JSON.stringify(outcome)}`);
    expect(outcome.html).toContain('id="tail"');
    expect(outcome.html).not.toContain("data-helm");
    await withDocument(
      out,
      { html: outcome.html, script: outcome.hydrationScript },
      async ({ page, pageErrors }) => {
        // Record whether the panel existed while the document was still hydrating.
        await page.evaluate(() => {
          const scope = globalThis as { __panelBeforeEnd?: boolean };
          scope.__panelBeforeEnd = false;
          new MutationObserver(() => {
            if (
              (globalThis as unknown as { __outcome?: unknown }).__outcome === undefined &&
              document.querySelector("[data-helm-panel]") !== null
            )
              scope.__panelBeforeEnd = true;
          }).observe(document.body, { childList: true, subtree: true });
        });
        expect(await page.locator("[data-helm-panel]").count()).toBe(0);
        const ids = ["label", "inc", "tail"];
        await page.evaluate((keys) => {
          (globalThis as { __nodes?: (Element | null)[] }).__nodes = keys.map((key) =>
            document.getElementById(key),
          );
        }, ids);
        expect(await boot(page, out.manifest, hydrationOf(out.plan))).toEqual({
          ok: true,
          failedBoundaries: [],
        });
        const claimed = await evidence(page);
        expect(claimed.serverKeys).toBeGreaterThan(0);
        expect(claimed.misses).toEqual([]);
        // Every server node, the ones after the button included, is claimed in place.
        expect(
          await page.evaluate(
            (keys) =>
              keys.map(
                (key, index) =>
                  document.getElementById(key) ===
                  (globalThis as { __nodes?: (Element | null)[] }).__nodes![index],
              ),
            ids,
          ),
        ).toEqual([true, true, true]);
        expect(claimed.hits).toBe(claimed.serverKeys);
        expect(claimed.serverNodesKept).toBe(claimed.serverNodes);
        expect(claimed.diagnostics).toEqual([]);
        await page.waitForSelector("[data-helm] > [data-helm-root] > [data-helm-panel]");
        expect(
          await page.evaluate(
            () => (globalThis as { __panelBeforeEnd?: boolean }).__panelBeforeEnd,
          ),
        ).toBe(false);
        expect(
          await page.evaluate(() => document.getElementById("root")!.querySelector("[data-helm]")),
        ).toBeNull();
        await page.locator("#inc").click();
        await page.waitForFunction(() => document.getElementById("inc")?.textContent === "1");
        expect(await text(page, "tail")).toBe("tail");
        expect(pageErrors).toEqual([]);
      },
    );
  }, 240_000);
});

describe("streamed sections through the real prepareCold", () => {
  /** Hydrate the shell, settle `a` and fail `c` on the server, then type while `b` and `m` are pending. */
  const typeWhilePending = async ({ page, settle }: StreamSession) => {
    await page.waitForFunction(
      () => (globalThis as unknown as { __probe?: StreamProbe }).__probe?.root != null,
      undefined,
      { timeout: 30_000 },
    );
    await page.evaluate(() => {
      (globalThis as { __draft?: Element | null }).__draft = document.getElementById("draft");
    });
    settle("a", "resolve");
    settle("c", "reject");
    await page.waitForFunction(
      () =>
        document.getElementById("sec-a")?.textContent === "a" &&
        document.getElementById("sec-c")?.textContent === "c fresh",
    );
    await page.locator("#draft").fill("typed");
    await page.waitForFunction(() => document.getElementById("echo")?.textContent === "typed");
  };
  const typedKept = (page: Page) =>
    page.evaluate(() => ({
      same:
        (globalThis as { __draft?: Element | null }).__draft === document.getElementById("draft"),
      value: (document.getElementById("draft") as HTMLInputElement | null)?.value ?? null,
      echo: document.getElementById("echo")?.textContent ?? null,
    }));
  const fullOutcome = (page: Page) =>
    page.waitForFunction(
      () => (globalThis as unknown as { __probe: StreamProbe }).__probe.full !== null,
      undefined,
      { timeout: 10_000 },
    );
  const texts = (page: Page) =>
    page.evaluate(() =>
      Object.fromEntries(
        ["sec-a", "sec-b", "sec-c", "m", "m-extra", "wait-a", "wait-b", "wait-c", "wait-m"].map(
          (id) => [id, document.getElementById(id)?.textContent ?? null],
        ),
      ),
    );

  /** Every failed boundary's `recovered` within 2 s: "recovered" or "pending" per id. */
  const recoveries = (page: Page, ids: readonly string[]) =>
    page.evaluate(async (list) => {
      const outcome = (
        globalThis as unknown as { __outcome: { recovered(id: string): Promise<void> } }
      ).__outcome;
      return Promise.all(
        list.map((id) =>
          Promise.race([
            outcome.recovered(id).then(() => "recovered"),
            new Promise((resolve) => setTimeout(() => resolve("pending"), 2_000)),
          ]),
        ),
      );
    }, ids);

  // A deadline witness's pending sections are rejected exactly as server-failed fragments
  // (kernel `_$HY.fr.reject`), so they take the ordinary recovery path and confirm their recovery. The
  // whole-document path (a cut answer's held sections, pending sections at a deadline, and a held
  // section re-created after a refused document ended) is proven end to end through the real shell
  // and gateway in `ssr-bootstrap-browser.test.ts`.
  test("a deadline with a late boot: the root hydrates after parsing and the rejected sections still recover", async () => {
    const out = await compile(STREAMED);
    await withStream(out, streamBootScript(out, "reject", true), async (session) => {
      const { page, pageErrors, settle } = session;
      settle("a", "resolve");
      settle("c", "reject");
      await page.waitForFunction(() => document.getElementById("sec-a")?.textContent === "a");
      await page.waitForTimeout(200);
      session.truncate();
      await fullOutcome(page);
      const probe = await probeOf(page);
      // Solid's own sweep is not armed for a runtime that booted after parsing.
      expect(probe.readyStateAtHydrate).not.toBe("loading");
      expect(probe.root).toEqual({ ok: true });
      expect(probe.decided).toHaveLength(2);
      expect(probe.full!.failedBoundaries).toHaveLength(3);
      expect(await recoveries(page, probe.full!.failedBoundaries!)).toEqual([
        "recovered",
        "recovered",
        "recovered",
      ]);
      expect(await texts(page)).toMatchObject({
        "sec-a": "a",
        "sec-b": "b fresh",
        "sec-c": "c fresh",
        m: "m fresh",
      });
      // `c`'s server rejection landed before any runtime loaded. rc.15's hydration script marks
      // every promise stored in `_$HY.r` handled, so no serialized rejection surfaces unhandled;
      // nor do the client-side rejections at the terminal.
      expect(pageErrors).toEqual([]);
    });
  }, 240_000);

  // A re-created boundary takes a fresh hydration id no declaration names; its plan region
  // still decides. Toggling `on` off and on re-creates `b`'s authored `Loading`.
  const TOGGLED = `import { createMemo, createSignal, Loading, Show } from "solid-js";
const gate = (name: string) => (globalThis as unknown as { __gate(name: string): Promise<string> }).__gate(name);
export function Sec(props: { name: string }) { const value = createMemo(async () => gate(props.name));
  return <p id={"sec-" + props.name}>{value()}</p>; }
export default function App() { const [on, setOn] = createSignal(true);
  return <main><button id="toggle" onClick={() => setOn(!on())}>toggle</button>
  <Loading fallback={<i id="wait-a">wait</i>}><Sec name="a" /></Loading>
  <Show when={on()}><Loading fallback={<i id="wait-b">wait</i>}><Sec name="b" /></Loading></Show></main>; }`;
  const rootCommitted = (page: Page) =>
    page.waitForFunction(
      () => (globalThis as unknown as { __probe?: StreamProbe }).__probe?.root != null,
      undefined,
      { timeout: 30_000 },
    );
  /** Toggle `b`'s ancestor off and on, then let any fresh render run. */
  const recreate = async (page: Page) => {
    await page.locator("#toggle").click();
    await page.waitForFunction(() => document.getElementById("wait-b") === null);
    await page.locator("#toggle").click();
    await page.waitForTimeout(300);
  };
  /** The browser's own reads of `b` (a hydrated memo replays `a`'s under Solid's inert Promise). */
  const clientGates = async (page: Page) =>
    (await probeOf(page)).gates.filter((name) => name === "b");

  test("a section re-created while its fragment is pending waits for the decision; held, it never runs", async () => {
    const out = await compile(TOGGLED);
    await withStream(out, streamBootScript(out, "hold"), async (session) => {
      const { page, pageErrors } = session;
      await rootCommitted(page);
      await recreate(page);
      expect(await texts(page)).toMatchObject({ "sec-b": null, "wait-b": "wait" });
      session.truncate();
      await fullOutcome(page);
      await page.waitForTimeout(300);
      expect(await clientGates(page)).toEqual([]);
      expect(await texts(page)).toMatchObject({ "sec-b": null, "wait-b": "wait" });
      expect(pageErrors).toEqual([]);
    });
  }, 240_000);

  test("a section re-created while its fragment is pending renders once that fragment settles", async () => {
    const out = await compile(TOGGLED);
    await withStream(out, streamBootScript(out, "none"), async (session) => {
      const { page, pageErrors, settle } = session;
      await rootCommitted(page);
      await recreate(page);
      // Hydration ends with `a` (the re-created `b` released its original boundary); `b`'s
      // fragment is still pending, so its re-created occurrence still waits.
      settle("a", "resolve");
      await fullOutcome(page);
      await page.waitForTimeout(300);
      expect(await clientGates(page)).toEqual([]);
      expect(await texts(page)).toMatchObject({ "sec-a": "a", "sec-b": null, "wait-b": "wait" });
      settle("b", "resolve");
      // The re-created occurrence then renders as after a cold CSR boot: its own browser read.
      await page.waitForFunction(() =>
        (globalThis as unknown as { __probe: StreamProbe }).__probe.gates.includes("b"),
      );
      expect(await clientGates(page)).toEqual(["b"]);
      await page.waitForFunction(() => document.getElementById("sec-b")?.textContent === "b fresh");
      expect(await texts(page)).toMatchObject({ "sec-b": "b fresh" });
      expect(pageErrors).toEqual([]);
    });
  }, 240_000);

  test("a mismatch in a section streamed after the root commit settles KST_HYDRATION_FAILED without undoing the root (R13)", async () => {
    const out = await compile(STREAMED);
    await withStream(out, streamBootScript(out, "none"), async (session) => {
      const { page, pageErrors, settle } = session;
      await typeWhilePending(session);
      settle("b", "resolve");
      settle("m", "resolve");
      await fullOutcome(page);
      const probe = await probeOf(page);
      expect(probe.root).toEqual({ ok: true });
      expect(probe.full).toEqual({
        ok: false,
        code: "KST_HYDRATION_FAILED",
        params: expect.objectContaining({ reason: "unclaimed-server-nodes", renderId: RENDER_ID }),
      });
      expect(await typedKept(page)).toEqual({ same: true, value: "typed", echo: "typed" });
      expect(await texts(page)).toMatchObject({ "sec-a": "a", "sec-b": "b", m: "m" });
      expect(pageErrors).toEqual([]);
    });
  }, 240_000);
});

function successorManifest(
  predecessor: RevisionManifest,
  successor: Compiled,
  slot: RevisionManifest["entry"],
  delta: { readonly url: string; readonly hash: string },
): PatchManifest {
  const imageId = asReleaseImageId(successor.emitted.cold.hash);
  const rosterId = successor.sourceRoster.rosterId;
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "s3", walEpoch: "e", seq: 1, projectId: PROJECT_ID },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    correspondenceId: `pci1_b3:${"7".repeat(32)}`,
    rosterId,
  });
  return admitPatchManifest({
    ...successor.manifest,
    imageId,
    predecessorImageId: predecessor.imageId,
    deltas: [{ slot, url: delta.url, hash: delta.hash }],
    removed: [],
    sourceTarget,
    // The compiled bindings, as `project-service` stamps them: their root-anchored paths name the
    // root instance the plan's rows and the signal plan's moves address.
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId: predecessor.imageId,
      bindings: successor.emitted.authoredSiteBindings.map((binding) => ({
        address: { rosterId, ref: binding.ref },
        declarationSlot: binding.declarationSlot,
        runtimePath: binding.runtimePath,
      })),
      renames: [],
      disposals: [],
    }),
    signalPlan: signalPlanOf(
      successor.emitted.signalFacts,
      sourceTarget,
      imageId,
      predecessor.imageId,
      successor.emitted.authoredSiteBindings,
    ),
  });
}

/**
 * The certified plan for this fixture pair, built from the compiler's emitted signal facts. Both
 * revisions declare the same signals at the same sites (only a heading's text differs), so every
 * successor origin names its same-named predecessor. The daemon derives this in the product; here
 * it is the certification whose honouring after hydration is under test.
 */
function signalPlanOf(
  facts: Compiled["emitted"]["signalFacts"],
  sourceTarget: ReturnType<typeof certifiedSourceTargetV1>,
  imageId: ReturnType<typeof asReleaseImageId>,
  predecessorImageId: ReturnType<typeof asReleaseImageId> | null,
  bindings: Compiled["emitted"]["authoredSiteBindings"] = [],
) {
  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget,
    imageId,
    predecessorImageId,
    origins: facts.origins.map((origin) => ({
      originId: origin.originId,
      declarationSlot: origin.declarationSlot,
      declaration: { rosterId: sourceTarget.rosterId, ref: origin.declaration.ref },
      fingerprint: origin.fingerprint,
      transferable: origin.transferable,
      predecessor:
        predecessorImageId === null
          ? { kind: "none" as const, reason: "unmatched-target" as const }
          : {
              kind: "preserved" as const,
              originId: origin.originId,
              declarationSlot: origin.declarationSlot,
            },
    })),
    // Placement is the compiler's. A passed-children link would need the daemon's receiver
    // analysis; these fixtures have none, and it fails closed if one appears.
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
    moves: bindings
      .filter((binding) => binding.runtimePath.at(-1)?.kind === "for")
      .map((binding) => ({ from: binding.runtimePath, to: binding.runtimePath })),
  });
}
