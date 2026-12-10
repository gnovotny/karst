import { hashCanonicalId } from "@karst/crypto";
import { join } from "node:path";

import { transformAsync } from "@babel/core";
import type * as esbuild from "esbuild";
import { releaseModuleUrl } from "@karst/atlas";

import { captureBundlerProvider, type BundlerProvider } from "./bundler-provider";
import { ClientCompileError, type ClientLibraryModule } from "./contracts";
import { JSX_BACKEND_PLUGINS } from "./jsx-backend";

export type { ClientLibraryModule } from "./contracts";

const SERVER_FUNCTION_CLIENT_EXPORTS = Object.freeze([
  "ChunkReader",
  "ERROR_HEADER",
  "EVENT_STREAM_HEARTBEAT",
  "EventStreamReader",
  "FLASH_COOKIE",
  "GET",
  "LAST_EVENT_ID_HEADER",
  "LIVE_WIRE",
  "REDIRECT_HEADER",
  "REVALIDATE_HEADER",
  "SERVER_FUNCTION_INVOKE",
  "SINGLE_FLIGHT_HEADER",
  "UNKNOWN_HEADER",
  "clearFlashCookie",
  "configureServerFunctionsClient",
  "createChunk",
  "createEventChunk",
  "createServerReference",
  "decodeErrorHeaderValue",
  "decodeRedirectHeaderValue",
  "decodeResponse",
  "decodeResponsePayload",
  "deliverFlightData",
  "deserializeStream",
  "encodeErrorHeaderValue",
  "frameAddress",
  "getFlightDataConsumer",
  "getFlightDataSourceIds",
  "getServerFunctionInvocation",
  "getServerFunctionMetadata",
  "getServerFunctionsCodec",
  "hasFlashCookie",
  "hasFlightMetadata",
  "invoke",
  "isEventStream",
  "isServerFunction",
  "live",
  "parseServerFunctionActionUrl",
  "positionDigest",
  "registerServerReference",
  "serializeString",
  "serverFunctionActionUrl",
  "serverFunctionUrl",
  "subscribeFlightData",
  "withMeta",
]);

export interface ClientLibraryAssemblyInputs {
  /** Content-verified `karst/dist/runtime` directory. */
  readonly runtimeRoot: string;
  /** Content-verified bundled client image runtime. */
  readonly clientExecutorModule: string;
  /** A profile-selected, initialized bundler; omitted selects lazy Node esbuild. */
  readonly bundlerProvider?: BundlerProvider;
}

function solidKernelRoot(inputs: ClientLibraryAssemblyInputs): string {
  return join(inputs.runtimeRoot, "solid-kernel");
}

function webBrowserEntry(inputs: ClientLibraryAssemblyInputs): string {
  // The pin-checked browser artifact embedded in the Karst runtime — not
  // node_modules/@solidjs/web/dist/web.js. The recorded local extension opens a
  // private hook at the first actual delegated handler inside eventHandler;
  // attachDelegatedEvent stays the stock native listener. Types and
  // @solidjs/web subpaths still come from the registry package.
  return join(solidKernelRoot(inputs), "web/web.js");
}

/**
 * The `@solidjs/signals` exports `solid-js` exports from a binding of its own (its wrappers, and
 * `DEV`/`OBSERVE`, which it re-derives). The library exports `solid-js`'s, so a `@solidjs/signals`
 * importer gets the same value as a `solid-js` one. A rebase that adds a conflicting name fails the
 * library's superset test.
 */
const SOLID_WRAPPED_SIGNALS_EXPORTS = Object.freeze([
  "DEV",
  "OBSERVE",
  "createContext",
  "createDeferred",
  "createEffect",
  "createErrorBoundary",
  "createLoadingBoundary",
  "createMemo",
  "createOptimistic",
  "createOptimisticStore",
  "createProjection",
  "createRenderEffect",
  "createRevealOrder",
  "createRoot",
  "createSignal",
  "createStore",
  "from",
]);

// Star-export the three Solid packages so the library surface is the union of their
// public names, not a closed extra list. `latest` is Solid's public export
// and is not wrapped or re-exported under another name.
// Authored and ecosystem importers receive the same function object; specifier
// rewrite changes only the source URL.
//
// The named exports from `runtime/web-backend.ts` OVERRIDE the `@solidjs/web`
// star for exactly the identifiers the emitted body imports for the DOM ops - an explicit named
// export takes precedence over `export *`. That is the whole selection mechanism: the compile still
// emits `import { template as _$template } from "@solidjs/web"`, `specifier-rewrite.ts` still maps
// that specifier to this module's URL, and nothing in the pinned Babel plugin or the copied Solid
// core changes. `@solidjs/web` resolves to the pin-checked `solid-kernel/web/web.js` artifact
// (private delegated-event hook only). Order matters: the star must come FIRST so the explicit names win.
// `withoutHostRetention` overrides nothing: the interpreter adapter binds it (`clientSolidWebOf`).
function libraryEntry(inputs: ClientLibraryAssemblyInputs): string {
  const fork = solidKernelRoot(inputs);
  const serverFunctionClientExports = SERVER_FUNCTION_CLIENT_EXPORTS.join(",\n  ");
  return `
import {
  emitClientReactiveJournalDiagnostic,
  installClientReactiveJournal,
  registerClientReactiveJournal,
} from ${JSON.stringify(inputs.clientExecutorModule)};
import {
  CANONICAL_BUDGET_EXCEEDED,
  installJournal,
  markReactiveScope,
  readJournal,
} from ${JSON.stringify(join(fork, "signals/src/wiring/journal.js"))};
import { installSettlingCap } from ${JSON.stringify(join(fork, "signals/src/wiring/settling-cap.js"))};
import { setDelegatedEventEnter } from ${JSON.stringify(join(fork, "web/delegated-event-slot.js"))};
import { flush as drainReactiveWork } from "solid-js";
const installInspectableJournal = (config) => Object.assign(installJournal(config), {
  // Private browser evidence seams, retained inside the document journal session and not
  // exported from the authored library surface: the read-only journal reader, and the host/authored
  // scope marker.
  read: readJournal,
  markScope: markReactiveScope,
});
const SETTLING_ROUNDS = 100;
// Evaluation claims the settling cap and the delegated-event drain and registers
// the journal installer. The document's first boot swaps them for the journal, which enforces the
// settling limit per transaction, when its manifest carries reactiveJournal: true
// (execution.reactiveJournal, default off).
registerClientReactiveJournal(() => installSettlingCap({
  settlingRounds: SETTLING_ROUNDS,
  emit: emitClientReactiveJournalDiagnostic,
}), setDelegatedEventEnter, drainReactiveWork, () => installClientReactiveJournal(installInspectableJournal, setDelegatedEventEnter, drainReactiveWork, {
  recordFrameworkIdentities: true,
  limits: {
    closedTransactions: 10_000,
    retainedBytes: 8 * 1024 * 1024,
    activeTransactionBytes: 4 * 1024 * 1024,
    settlingRounds: SETTLING_ROUNDS,
  },
  canonicalInspection: {
    ownKeys(value, maximumKeys) {
      // Reflect scratch remains host-owned. Only a vector admitted by this scalar cap crosses
      // into the journal's bounded active-transaction memory.
      const keys = Reflect.ownKeys(value);
      return keys.length <= maximumKeys ? keys : CANONICAL_BUDGET_EXCEEDED;
    },
    bigintToString(value, maximumCodeUnits) {
      const spelling = String(value);
      return spelling.length <= maximumCodeUnits ? spelling : CANONICAL_BUDGET_EXCEEDED;
    },
  },
  emit: emitClientReactiveJournalDiagnostic,
}));
export * from "@solidjs/web";
export * from "solid-js";
export * from "@solidjs/signals";
// Names solid-js wraps: two stars with different values make a name ambiguous, and esbuild drops it.
export {
  ${SOLID_WRAPPED_SIGNALS_EXPORTS.join(",\n  ")},
} from "solid-js";
// @solidjs/web re-exports \`heldRead\` (compiled stateful props import it) through solid-js/internal's
// own binding of the same function, so the name is ambiguous across the stars too.
export { heldRead } from "solid-js";
// The release-bundled client executor owns the one browser server-function
// registry. These explicit exports also resolve the five names shared with
// @solidjs/web to their equivalent browser client implementations.
export {
  ${serverFunctionClientExports},
} from ${JSON.stringify(inputs.clientExecutorModule)};
export {
  Dynamic,
  addEvent,
  className,
  dynamic,
  getNextElement,
  insert,
  spread,
  setAttribute,
  setAttributeNS,
  setProperty,
  style,
  template,
  withoutHostRetention,
} from ${JSON.stringify(inputs.clientExecutorModule)};
export {
  bootClientRevision,
  configureClientLibraries,
  prepareProgramLibraries,
  defineInterpretedSlots,
  installInterpreterInstance,
  clientUsageSnapshot,
  interpretedRecordOf,
  previewInterpretedSuccessor,
  mountPreviewOverlay,
  followClientServerSide,
  refreshClientEnvironment,
  revertClientPreview,
  previewLocalCandidateV1,
  endLocalCandidateV1,
  runningUnitV1,
  installedClientImagePort,
  installProgramHost,
  installProgramsOperations,
  Program,
  ClientOnlyAfterHydration,
  documentHydrationPending,
  liveAttachmentInstances,
  onAttachmentInstancesSettled,
  onAttachmentElementRetained,
  markAttachmentPlacementRange,
  prepareUiIslandRevision,
  applyGuardedUiFrameResponse,
  createUiFrameHost,
  createPatchLoader,
  installClientExecution,
  currentClient,
  resolveSite,
  assertSingleReactiveInstance,
  clientFaults,
  installRouterRevalidate as _$installRouterRevalidate,
  revalidateRouterQueries,
  openManagedQueryRead,
  createManagedQueryRead,
  readManagedQuery,
  createGeneratedSolidServerReference as _$createGeneratedSolidServerReference,
  createTransportQuery as _$createTransportQuery,
} from ${JSON.stringify(inputs.clientExecutorModule)};
`;
}

/** Upstream's rollup string tokens. Unreplaced, each is a truthy string. Observe follows dev. */
const SOLID_BUILD_TOKENS = ['"_SOLID_DEV_"', '"_SOLID_OBSERVE_"'] as const;

/** Exact quoted Solid build tokens → boolean literal. Misses single-quoted spellings. */
export function replaceSolidDevToken(source: string, dev: boolean): string {
  let out = source;
  for (const token of SOLID_BUILD_TOKENS) out = out.replaceAll(token, dev ? "true" : "false");
  return out;
}

function solidSourceLoader(path: string): esbuild.Loader | undefined {
  if (path.endsWith(".tsx") || path.endsWith(".mtsx") || path.endsWith(".ctsx")) return "tsx";
  if (path.endsWith(".ts") || path.endsWith(".mts") || path.endsWith(".cts")) return "ts";
  if (path.endsWith(".jsx") || path.endsWith(".mjsx") || path.endsWith(".cjsx")) return "jsx";
  if (path.endsWith(".js") || path.endsWith(".mjs") || path.endsWith(".cjs")) return "js";
  return undefined;
}

/** Rewrite the Solid dev token in TS and transpiled JS, including aliased `.js`. */
export function solidDevReplacePlugin(dev: boolean): esbuild.Plugin {
  return {
    name: "solid-dev-replace",
    setup(build) {
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
        const loader = solidSourceLoader(args.path);
        if (loader === undefined) return;
        const fs = await import("node:fs/promises");
        const src = await fs.readFile(args.path, "utf8");
        if (!SOLID_BUILD_TOKENS.some((token) => src.includes(token))) return;
        return { contents: replaceSolidDevToken(src, dev), loader };
      });
    },
  };
}

function forkAliasPlugin(inputs: ClientLibraryAssemblyInputs): esbuild.Plugin {
  const fork = solidKernelRoot(inputs);
  const solid = join(fork, "solid/src/index.js");
  const signals = join(fork, "signals/src/index.js");
  const web = webBrowserEntry(inputs);
  return {
    name: "fork-alias",
    setup(build) {
      // Exact `solid-js` only — a prefix alias turns `solid-js/signals` into
      // `solid/src/index.ts/signals`.
      build.onResolve({ filter: /^solid-js$/ }, () => ({ path: solid }));
      build.onResolve({ filter: /^solid-js\/signals$/ }, () => ({ path: signals }));
      build.onResolve({ filter: /^solid-js\/internal$/ }, () => ({
        path: join(fork, "solid/src/internal.js"),
      }));
      // `@solidjs/web/frames/trace` (a lazy frames tier) imports it; the client executor keeps it
      // external so its store-hydration copy imports the kernel's one `hydration.js` from here.
      build.onResolve({ filter: /^solid-js\/internal\/container-trace$/ }, () => ({
        path: join(fork, "solid/src/client/container-trace.js"),
      }));
      build.onResolve({ filter: /^solid-js\/instrument$/ }, () => ({
        path: join(fork, "signals/src/core/instrument.js"),
      }));
      build.onResolve({ filter: /^@solidjs\/signals$/ }, () => ({ path: signals }));
      build.onResolve({ filter: /^@solidjs\/web$/ }, () => ({ path: web }));
    },
  };
}

function jsxBackendPlugin(): esbuild.Plugin {
  return {
    name: "jsx-backend",
    setup(build) {
      build.onLoad({ filter: /\.jsx$/ }, async (args) => {
        const fs = await import("node:fs/promises");
        const src = await fs.readFile(args.path, "utf8");
        const out = await transformAsync(src, {
          filename: args.path,
          babelrc: false,
          configFile: false,
          plugins: JSX_BACKEND_PLUGINS.dom,
        });
        if (out?.code == null) {
          throw new ClientCompileError(
            "<library>",
            "jsx",
            `jsx backend produced no code for ${args.path}`,
          );
        }
        return { contents: out.code, loader: "js" };
      });
    },
  };
}

const cache = new Map<string, Promise<ClientLibraryModule>>();

async function buildUncached(
  dev: boolean,
  inputs: ClientLibraryAssemblyInputs,
): Promise<ClientLibraryModule> {
  let result: esbuild.BuildResult<{ metafile: true }>;
  try {
    const bundler = inputs.bundlerProvider ?? (await import("esbuild"));
    result = await bundler.build({
      stdin: {
        contents: libraryEntry(inputs),
        resolveDir: inputs.runtimeRoot,
        sourcefile: "client-library-entry.js",
        loader: "js",
      },
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      platform: "browser",
      minify: !dev,
      treeShaking: true,
      conditions: ["import", "browser"],
      define: {
        __DEV__: dev ? "true" : "false",
        __OBSERVE__: dev ? "true" : "false",
        __TEST__: "false",
      },
      plugins: libraryPlugins(inputs, dev),
      logLevel: "silent",
      absWorkingDir: inputs.runtimeRoot,
    });
  } catch (e) {
    throw new ClientCompileError(
      "<library>",
      "transpile",
      e instanceof Error ? e.message : String(e),
      e,
    );
  }
  const file = result.outputFiles?.[0];
  if (file === undefined) {
    throw new ClientCompileError("<library>", "transpile", "library bundle produced no output");
  }
  const mapFile = result.outputFiles?.find((f) => f.path.endsWith(".map"));
  // The metafile also lists a name two stars make ambiguous, which the output drops; the entry's
  // explicit exports leave none, and the library's superset test checks it against the output.
  const meta = Object.entries(result.metafile.outputs).find(([path]) => !path.endsWith(".map"));
  if (meta === undefined) {
    throw new ClientCompileError("<library>", "transpile", "library bundle has no metafile output");
  }
  const bytes = file.contents;
  const hash = hashCanonicalId("b3:", bytes);
  return {
    bytes,
    hash,
    url: releaseModuleUrl(hash),
    map: mapFile?.contents ?? new Uint8Array(),
    exports: Object.freeze([...meta[1].exports].sort()),
  };
}

function libraryPlugins(inputs: ClientLibraryAssemblyInputs, dev: boolean): esbuild.Plugin[] {
  return [forkAliasPlugin(inputs), solidDevReplacePlugin(dev), jsxBackendPlugin()];
}

/** Settings: esbuild ESM / browser, fork aliases, `__DEV__`/`__TEST__`, exact `_SOLID_DEV_`/`_SOLID_OBSERVE_` replace in TS/JS. */
export function buildClientLibrary(o: {
  readonly dev: boolean;
  readonly inputs: ClientLibraryAssemblyInputs;
}): Promise<ClientLibraryModule> {
  const inputs = o.inputs;
  if (inputs.bundlerProvider !== undefined) {
    return buildUncached(o.dev, {
      ...inputs,
      bundlerProvider: captureBundlerProvider(inputs.bundlerProvider),
    });
  }
  const key = `${o.dev}\0${inputs.runtimeRoot}\0${inputs.clientExecutorModule}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const built = buildUncached(o.dev, inputs).catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, built);
  return built;
}
