/**
 * Real compiled UI project for the render adapter proofs: both production UI compilers,
 * the daemon's placement join and the sealed plan. No handwritten plan or entry.
 */
import { build, type PluginBuild } from "esbuild";
import { fileURLToPath } from "node:url";
import { normalizeProjectModules } from "@karst/nf-transform";
import { hashCanonicalId } from "@karst/crypto";
import {
  clientModuleUrl,
  ecosystemLibraryIdsHeader,
  libraryLinkLine,
  libraryLinkExports,
  libraryLinkPreloadLine,
} from "@karst/atlas";
import { ecosystemSpecifiers } from "../src/compile/ecosystem-specifiers";
import type { EcosystemBundleBuilder } from "../src/compile/emit-revision-core";
import type { EmittedModule, LibraryPartitionBarrels } from "../src/compile/contracts";
import {
  nativeServerIdentitiesV1,
  nativeSolidDataOperationsOf,
  type NativeRouterOutput,
  type NativeServerIdentitiesV1,
  type UiPlanV1,
} from "@karst/atlas";
import {
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
  emitRevision,
} from "../src/session-compile";
import {
  UI_RENDER_ROUTER_ENTRY_SOURCE,
  type UiRenderInstallationV1,
  type UiRenderOutcomeV1,
  type UiRenderRequestV1,
  type UiRenderShellFactsV1,
  type UiRenderSolidRuntimeV1,
} from "../src/server/ui-render";
import { deriveProject, normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { acceptedSourceAuthorImportableMembership } from "../../authoring/src/accepted-source-membership";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { prepareUiPlacementV1 } from "../../authoring/src/ui-placement-projection";
import {
  routeHydratedPlacementV1,
  sealEmittedUiPlanV1,
} from "../../authoring/src/ui-plan-emission";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";
import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";
import { FILE_ROUTE_FLAGS_MODULE_SOURCE } from "@karst/nf-transform";
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

export type UiSource = { readonly path: string; readonly source: string };

/** The source-render harness supplies Router's real bytes as its test library root. */
export function uiEcosystemBuilder(
  library: EmittedModule,
  root: EmittedModule,
): EcosystemBundleBuilder {
  const encode = (text: string) => new TextEncoder().encode(text);
  const partition = hashCanonicalId("b3:", encode(`ui-test-library:${library.hash}:${root.hash}`));
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      const specifiers = ecosystemSpecifiers(options.specifiers);
      const ids = Object.fromEntries(
        specifiers.map((specifier) => [specifier, hashCanonicalId("b3:", encode(specifier))]),
      );
      const bytes = encode(
        ecosystemLibraryIdsHeader(ids) +
          libraryLinkLine({ partition }) +
          libraryLinkPreloadLine([{ url: root.url, hash: root.hash }]) +
          libraryLinkExports(specifiers.map(() => root.url)) +
          `import * as namespace from ${JSON.stringify(root.url)};\n` +
          `export const __karstEcosystemLibraryNamespacesV1 = Object.freeze({${specifiers
            .map((specifier) => `${JSON.stringify(specifier)}:namespace`)
            .join(",")}});\n`,
      );
      const hash = hashCanonicalId("b3:", bytes);
      return { bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() };
    },
    { library, libraryModulesOf: async () => [root] },
  );
}

export async function compileUiProject(
  sources: readonly UiSource[],
  pins = { programId: "s3", activationId: "s3" },
  projectIslands = false,
  options: {
    readonly preferredModule?: string;
    readonly helmRoot?: boolean;
    readonly ecosystemBuilder?: EcosystemBundleBuilder;
    /** `execution.runtimeTracking: false`: no tracking in either projection. */
    readonly runtimeTracking?: false;
    /** The admission configuration's routing (file pages). */
    readonly routing?: RoutingConfigurationV1;
    /** The library partition's barrel table, which rewrites a project's named imports. */
    readonly barrels?: LibraryPartitionBarrels;
    /** `admission.effectsAnalysis: false`: derive without effects analysis. */
    readonly effectsAnalysis?: false;
  } = {},
) {
  // Accepted-source membership, as the project gate normalizes: `karst/catalog` names admit.
  const membership = { authorImportableMembership: acceptedSourceAuthorImportableMembership() };
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(membership),
  });
  const derived = await deriveProject(sources, {
    routing: options.routing,
    artifactPins: pins,
    ...membership,
    ...(options.routing === undefined ? {} : { projectScope: "s3" }),
    ...(options.effectsAnalysis === undefined ? {} : { effectsAnalysis: false }),
  });
  const preparation = prepareUiPlacementV1(project);
  const sourceRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "s3",
    walEpoch: "e",
    seq: 0,
    projectId: `npr2_b3:${"a".repeat(32)}`,
  });
  const input = await admittedNativeClientInput({
    project,
    authoredSiteRoster: sourceRoster,
    projectId: "s3",
    preferredModule: options.preferredModule,
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
    ...(options.helmRoot === true ? { helmRoot: true } : {}),
    ...(options.runtimeTracking === false ? { runtimeTracking: false } : {}),
    ...(options.barrels === undefined ? {} : { barrels: options.barrels }),
  });
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const builder = options.ecosystemBuilder ?? uiEcosystemBuilder(library, ecosystem);
  const emitted = await emitRevision(input.revision, builder);
  await attachNativeUiServerUnitsV1({
    revision: input.revision,
    owners: emitted.linkOwners,
    ecosystemBuilder: builder,
    ...(emitted.ecosystem === undefined ? {} : { ecosystem: emitted.ecosystem }),
  });
  // The producer's seal-time placement: a route body outside every levelled chain hydrates the page.
  const placement = projectIslands
    ? routeHydratedPlacementV1(preparation, input.nativeSolidDataOperations!)
    : preparation;
  const entryCarrier = input.revision.entryCarrier ?? input.revision.entry;
  const slotOf = (row: (typeof placement.declarations)[number]) =>
    `${row.declaration.modulePath}#${row.declaration.localName}`;
  const clientDeclarationSlots = placement.declarations
    .filter((row) => row.placement === "client")
    .map(slotOf);
  const serverOwnedDeclarationSlots = placement.declarations
    .filter((row) => row.placement === "server")
    .map(slotOf);
  if (
    clientDeclarationSlots.length > 0 &&
    serverOwnedDeclarationSlots.length === 0 &&
    !clientDeclarationSlots.includes(entryCarrier)
  )
    clientDeclarationSlots.push(entryCarrier);
  if (clientDeclarationSlots.includes(entryCarrier))
    clientDeclarationSlots.push(input.revision.entry);
  const { browser, server } = await composeNativeUiEmissionV1({
    owners: emitted.linkOwners,
    entry: input.revision.entry,
    entryCarrier,
    sourceRoster,
    browser: emitted,
    runtimeSpecifier: "./runtime.js",
    ecosystemBuilder: builder,
    ...(projectIslands ? { clientDeclarationSlots, serverOwnedDeclarationSlots } : {}),
  });
  const artifact = sealEmittedUiPlanV1({
    preparation: placement,
    sourceRoster,
    browser,
    server,
    nativeData: input.nativeSolidDataOperations!,
  });
  return {
    project,
    derived,
    input,
    owners: emitted.linkOwners,
    browser,
    server,
    artifact,
    plan: artifact.plan as UiPlanV1,
  };
}

export type CompiledUiProject = Awaited<ReturnType<typeof compileUiProject>>;

const ADAPTER = fileURLToPath(new URL("../src/server/ui-render.ts", import.meta.url));

/**
 * `node:async_hooks` of a runtime whose async context does not propagate (the browser contract):
 * `run` names its store only while its callback runs synchronously, so
 * every continuation, `.then` and `await` alike, sees no store. Solid's request-event store is
 * created from it, exactly as the browser module executor's synchronous store behaves.
 */
const NO_PROPAGATION_ASYNC_HOOKS = `export class AsyncLocalStorage {
  #store;
  getStore() { return this.#store; }
  run(store, callback, ...args) {
    const previous = this.#store;
    this.#store = store;
    try { return callback(...args); } finally { this.#store = previous; }
  }
  exit(callback, ...args) { return this.run(undefined, callback, ...args); }
  enterWith() { throw new Error("enterWith needs async context propagation"); }
  disable() { this.#store = undefined; }
}
export default { AsyncLocalStorage };`;

/**
 * One esbuild bundle holding the exact emitted server modules, the render adapter and the fork's
 * server Solid. The adapter receives Solid by injection, as in the worker. `asyncContext:
 * "no-propagation"` bundles {@link NO_PROPAGATION_ASYNC_HOOKS} for every `node:async_hooks` import.
 */
export async function bundleUiRenderer(
  compiled: Pick<CompiledUiProject, "artifact" | "plan"> & {
    /** The compiled input: its native data gives the server identities the host would send. */
    readonly input?: Pick<CompiledUiProject["input"], "nativeSolidDataOperations">;
  },
  prelude = "",
  options: {
    readonly asyncContext?: "native" | "no-propagation";
    /** Server source standing in for `karst/catalog` (default: its record-link lookup only). */
    readonly catalog?: string;
  } = {},
): Promise<{
  install(): UiRenderInstallationV1;
  /**
   * Install as the worker does for an image with native data: the image's own Router and its sealed
   * native route tree (`nativeRouter`), so a levelled document renders one Frame per server level.
   */
  installRouted(nativeRouter: NativeRouterOutput): UiRenderInstallationV1;
  readonly solid: UiRenderSolidRuntimeV1;
}> {
  const serverModules = compiled.artifact.serverModules;
  const sources = new Map<string, string>([
    ["emitted-ui", serverModules["uiModules/main.js"]!],
    ...Object.entries(serverModules).map(
      ([key, source]) => [`./${key.slice("uiModules/".length)}`, source] as const,
    ),
  ]);
  const fork = solidForkEsbuild("server");
  const built = await build({
    stdin: {
      contents: `${prelude}
        import initialize, * as emitted from "emitted-ui";
        import * as solid from "solid-js";
        import * as web from "@solidjs/web";
        import * as frames from "@solidjs/web/frames";
        import * as storage from "@solidjs/web/storage";
        import { createRouter } from "@solidjs/router";
        import { installUiRenderModuleV1, uiRenderSolidRuntimeOfV1 } from ${JSON.stringify(ADAPTER)};
        export const solidRuntime = uiRenderSolidRuntimeOfV1({ ...solid, ...web, ...frames, ...storage });
        export function install(plan, nativeRouter, serverIdentities) {
          return installUiRenderModuleV1({ solid: solidRuntime, plan, initialize,
            publication: emitted._$nativeSingleFlightPublication, assets: emitted._$uiAssetManifest,
            ...(serverIdentities === undefined ? {} : { serverIdentities }),
            ...(nativeRouter === undefined ? {} : { router: { createRouter }, nativeRouter }) });
        }`,
      loader: "js",
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    },
    plugins: [
      ...fork.plugins,
      {
        name: "ui-router",
        setup(builder) {
          // The worker's UI Router entry: native Router plus the render-time action guard.
          builder.onResolve({ filter: /^@solidjs\/router$/ }, (args) =>
            args.namespace === "karst-ui-router"
              ? undefined
              : { path: "ui-router", namespace: "karst-ui-router" },
          );
          builder.onLoad({ filter: /.*/, namespace: "karst-ui-router" }, () => ({
            contents: UI_RENDER_ROUTER_ENTRY_SOURCE,
            loader: "js",
            resolveDir: fileURLToPath(new URL("../", import.meta.url)),
          }));
          // The worker's `@solidjs/router/fs` entry imports its generated flags module.
          builder.onResolve({ filter: /^filesystem-routing\/flags$/ }, () => ({
            path: "flags",
            namespace: "file-route-flags",
          }));
          builder.onLoad({ filter: /.*/, namespace: "file-route-flags" }, () => ({
            contents: FILE_ROUTE_FLAGS_MODULE_SOURCE,
            loader: "js",
          }));
        },
      },
      ...(options.asyncContext === "no-propagation"
        ? [
            {
              name: "no-propagation-async-hooks",
              setup(builder: PluginBuild) {
                builder.onResolve({ filter: /^(node:)?async_hooks$/ }, () => ({
                  path: "async_hooks",
                  namespace: "no-propagation",
                }));
                builder.onLoad({ filter: /.*/, namespace: "no-propagation" }, () => ({
                  contents: NO_PROPAGATION_ASYNC_HOOKS,
                  loader: "js",
                }));
              },
            },
          ]
        : []),
      ...(options.catalog === undefined
        ? []
        : [
            {
              name: "test-catalog",
              setup(builder: PluginBuild) {
                builder.onResolve({ filter: /^karst\/catalog$/ }, () => ({
                  path: "catalog",
                  namespace: "test-catalog",
                }));
                builder.onLoad({ filter: /.*/, namespace: "test-catalog" }, () => ({
                  contents: options.catalog!,
                  loader: "js",
                  resolveDir: fileURLToPath(new URL("../", import.meta.url)),
                }));
              },
            },
          ]),
      {
        name: "emitted-ui",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) =>
            sources.has(args.path) ? { path: args.path, namespace: "emitted-ui" } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "emitted-ui" }, (args) => ({
            contents: sources.get(args.path)!,
            loader: "js",
            resolveDir: fileURLToPath(new URL("../", import.meta.url)),
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    conditions: ["node", "import"],
    alias: {
      ...fork.alias,
      "karst/reactive-data": fileURLToPath(
        new URL("../../karst/src/exports/reactive-data/index.ts", import.meta.url),
      ),
      // The installed release's node condition selects this server variant for every owner.
      "karst/helm": fileURLToPath(
        new URL("../../karst/src/exports/helm.server.ts", import.meta.url),
      ),
      // The record-link lookup only: the full catalog barrel is not needed by these fixtures.
      "karst/catalog": fileURLToPath(
        new URL("../../catalog/src/solid/record-routes.ts", import.meta.url),
      ),
    },
    define: fork.define,
    logLevel: "silent",
  });
  const module = (await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0]!.contents).toString("base64")}`
  )) as {
    install(
      plan: UiPlanV1,
      nativeRouter?: NativeRouterOutput,
      serverIdentities?: NativeServerIdentitiesV1,
    ): UiRenderInstallationV1;
    solidRuntime: UiRenderSolidRuntimeV1;
  };
  // As the host derives them from the selected image's admitted native data.
  const native = compiled.input?.nativeSolidDataOperations;
  const serverIdentities =
    native === undefined
      ? undefined
      : nativeServerIdentitiesV1(nativeSolidDataOperationsOf(native));
  return {
    install: () => module.install(compiled.plan, undefined, serverIdentities),
    installRouted: (nativeRouter) => module.install(compiled.plan, nativeRouter, serverIdentities),
    solid: module.solidRuntime,
  };
}

/**
 * Native-source control: the same authored page compiled by the plain Solid SSR backend and
 * rendered by plain `renderToStream` (piped) with the adapter's render id. `entry` names the default root.
 */
export async function renderNativeControl(
  source: string,
  prelude = "",
  signal?: AbortSignal,
  onCompleteShell?: () => void,
): Promise<{ html: string; errors: string[] }> {
  const code = await nativeUiBackendTransform(source, "native-control.tsx", "ssr");
  const built = await build({
    stdin: {
      contents: `${prelude}\n${code}
      import { renderToStream as _$control, createComponent as _$component, createRequestEvent as _$event } from "@solidjs/web";
      import { provideRequestEvent as _$provide } from "@solidjs/web/storage";
      import { createRouter as _$router, defineRoutes as _$routes } from "@solidjs/router";
      const _$controlRouter = _$router({ routes: _$routes([{ path: "/", component: App }]) });
      export async function renderControl(signal, onCompleteShell) {
        const errors = [];
        const event = _$event(new Request("http://127.0.0.1:4100/"), { locals: {} });
        // Piped like the adapter (S3B): every write of the stream, in order.
        const html = await new Promise((resolve) => {
          let out = "";
          const aborted = () => resolve(out);
          signal?.addEventListener("abort", aborted, { once: true });
          _$provide(event, () => _$control(() => _$component(_$controlRouter, {}), { renderId: "t", signal, onCompleteShell,
            onError: (error, context) => { errors.push(String(context.handling)); } })
            .pipe({ write(chunk) { out += chunk; }, end() { signal?.removeEventListener("abort", aborted); resolve(out); } }));
          if (signal?.aborted) aborted();
        });
        return { html, errors };
      }`,
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      loader: "js",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    conditions: ["node", "import"],
    ...solidForkEsbuild("server"),
    logLevel: "silent",
    write: false,
  });
  const module = (await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0]!.contents).toString("base64")}`
  )) as {
    renderControl(
      signal?: AbortSignal,
      onCompleteShell?: () => void,
    ): Promise<{ html: string; errors: string[] }>;
  };
  return module.renderControl(signal, onCompleteShell);
}

/** A streamed render collected: the S3A buffered outcome shape for a `complete` render. */
export type BufferedUiRenderOutcome =
  | Exclude<UiRenderOutcomeV1, { readonly kind: "complete" }>
  | (Extract<UiRenderOutcomeV1, { readonly kind: "complete" }> & {
      readonly html: string;
      readonly hydrationScript: string;
      readonly headHtml: string;
      readonly routeId: string | null;
    });

/**
 * Render and collect the streamed writes in order (`writes`, when given, receives each one). A
 * `complete` outcome carries the whole document html (shell then chunks) and the shell's facts.
 */
export async function renderBuffered(
  installation: UiRenderInstallationV1,
  request: Omit<UiRenderRequestV1, "sink">,
  writes: { part: "shell" | "chunk"; html: string }[] = [],
): Promise<BufferedUiRenderOutcome> {
  let facts: UiRenderShellFactsV1 | undefined;
  const outcome = await installation.render({
    ...request,
    sink: {
      shell(html, shellFacts) {
        facts = shellFacts;
        writes.push({ part: "shell", html });
      },
      chunk(html) {
        writes.push({ part: "chunk", html });
      },
    },
  });
  if (outcome.kind !== "complete") return outcome;
  return {
    ...outcome,
    html: writes.map((write) => write.html).join(""),
    hydrationScript: facts!.hydrationScript,
    headHtml: facts!.headHtml,
    routeId: facts!.routeId,
  };
}
