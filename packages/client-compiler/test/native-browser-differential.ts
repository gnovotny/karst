import { transformAsync, type PluginItem } from "@babel/core";
import { build } from "esbuild";
import { createRequire } from "node:module";
import type { Page } from "playwright";
import { expect } from "vitest";

import { emitProjectDialectDts, normalizeProjectModules, printProject } from "@karst/nf-transform";
import { formatDiagnostics, typecheckProjectFiles } from "@karst/nf-transform/testing";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { clientDataUrl } from "@karst/atlas";
import type { PreparedNfRecord } from "@karst/nf-interpreter";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";

import { clientInputForRevision, type EmitRevisionInput } from "../src";
import { JSX_BACKEND_OPTIONS } from "../src/compile/contracts";
import { emitRevision as emitRevisionWithAuthority } from "../src/compile/emit-revision";
import type { EcosystemBundleBuilder } from "../src/compile/emit-revision-core";
import { planApplicationClient } from "../src/compile/application-interpreter";
import {
  frozenClientLibraryFixture,
  solidCoreExternalPlugin,
  testEcosystemBundleBuilder,
} from "./frozen-client-library-fixture";
import { newChromeContext } from "./shared-chrome";
// @ts-expect-error serve.mjs is an untyped ESM differential harness helper.
import { serveMemory } from "./differential/serve.mjs";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";

const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;

const SOLID_TYPE_MEMBERSHIP = new Set([
  "Accessor",
  "Component",
  "Context",
  "Element",
  "MemoOptions",
  "Owner",
  "ParentProps",
  "Signal",
  "SignalOptions",
]);

const VEHICLE = Object.freeze({
  catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map([
    ["solid-js", SOLID_TYPE_MEMBERSHIP],
    ["@solidjs/signals", new Set(["ContextNotFoundError", "Owner"])],
  ]),
});

/** One module (`app/main.tsx`) or a project of modules keyed by path, entry `app/main.tsx`. */
export type NativeSource = string | Readonly<Record<string, string>>;

const sourceModules = (source: NativeSource) =>
  typeof source === "string"
    ? [{ path: "app/main.tsx", source }]
    : Object.entries(source).map(([path, text]) => ({ path, source: text }));

export async function nativeProjectFor(source: NativeSource) {
  return normalizeProjectModules(sourceModules(source), VEHICLE);
}

/** The client executor an arm compiles for: native ESM, or the relaxed interpreter. */
type NativeClientExecutor = "esm" | "interpreter";

/** Project defaults of the interpreted arm: every module without `"use esm"` is interpreted. */
const INTERPRETED_DEFAULTS = Object.freeze({
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const);

/** The client data files of an NF record at their content URLs. */
export const interpretedClientData = (prepared: PreparedNfRecord): Record<string, Buffer> =>
  Object.fromEntries([
    [clientDataUrl(prepared.id), Buffer.from(prepared.recordBytes)],
    ...[...prepared.recordParts].map(
      ([id, bytes]) => [clientDataUrl(id), Buffer.from(bytes)] as const,
    ),
    ...[...prepared.units.values()].map(
      (row) => [clientDataUrl(row.id), Buffer.from(row.bytes)] as const,
    ),
  ]);

/** Strict TS6 typecheck of authored source against the pinned rc.5 declarations. */
export async function assertStrictInstalledSource(source: string): Promise<void> {
  const project = await nativeProjectFor(source);
  const diagnostics = typecheckProjectFiles(
    printProject(project),
    emitProjectDialectDts({ topicNames: ["storage"] }),
    "karst-strict-installed-",
    { jsxImportSource: "@solidjs/web" },
  );
  if (diagnostics.length > 0) {
    throw new Error(`strict installed typecheck failed:\n${formatDiagnostics(diagnostics)}`);
  }
}

export async function nativeInputFor(source: NativeSource, projectId = "native-differential") {
  return (await nativeProjectAndInputFor(source, projectId)).input;
}

async function nativeProjectAndInputFor(source: NativeSource, projectId: string) {
  const project = await nativeProjectFor(source);
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId,
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      project,
      Object.freeze({
        sessionId: "native-browser-differential",
        walEpoch: "native-browser-differential-v1",
        seq: 0,
        projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ),
  });
  if (input === undefined) throw new Error("clientInputForRevision returned undefined");
  return { project, input };
}

/** `input` with its NF record planned the way the producer plans it (`ssr: false`). */
function interpretedInputOf(
  project: Awaited<ReturnType<typeof nativeProjectFor>>,
  input: EmitRevisionInput,
): EmitRevisionInput {
  const plan = planApplicationClient({
    project,
    defaults: INTERPRETED_DEFAULTS,
    ssr: false,
    entry: input.entryCarrier ?? input.entry,
  });
  if (plan === undefined) throw new Error("interpreted arm: no module is interpreted");
  return {
    ...input,
    interpretedClient: {
      slots: plan.slots,
      prepare: (ids) => plan.prepare(ids, interpretedClientTransportOfLaneInputV1(input)),
    },
  };
}

const INSTALLED_GRAPH_IDENTITY = `b3:${"a".repeat(32)}` as const;
/** One ecosystem builder per resolve directory, so arms of a file share its bundle cache. */
const ecosystemBuilders = new Map<string, ReturnType<typeof testEcosystemBundleBuilder>>();

async function emitNativeSource(
  source: NativeSource,
  projectId: string,
  admittedInput: EmitRevisionInput | undefined,
  ecosystemResolveDir: string,
  executor: NativeClientExecutor,
): Promise<{
  readonly input: EmitRevisionInput;
  readonly emitted: Awaited<ReturnType<typeof emitRevisionWithAuthority>>;
}> {
  let input: EmitRevisionInput;
  if (executor === "interpreter") {
    const prepared = await nativeProjectAndInputFor(source, projectId);
    input = interpretedInputOf(prepared.project, prepared.input);
  } else {
    input = admittedInput ?? (await nativeInputFor(source, projectId));
  }
  const library = await frozenClientLibraryFixture();
  const installedGraphIdentity = INSTALLED_GRAPH_IDENTITY;
  let builder = ecosystemBuilders.get(ecosystemResolveDir);
  if (builder === undefined) {
    builder = testEcosystemBundleBuilder(ecosystemResolveDir, installedGraphIdentity, [], true);
    ecosystemBuilders.set(ecosystemResolveDir, builder);
  }
  const built = builder;
  const ecosystem = Object.defineProperties(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => built(options),
    {
      library: { value: library },
      installedGraphIdentity: { value: installedGraphIdentity },
    },
  ) as EcosystemBundleBuilder;
  return { input, emitted: await emitRevisionWithAuthority(input, ecosystem) };
}

function revisionManifest(
  input: EmitRevisionInput,
  emitted: Awaited<ReturnType<typeof emitRevisionWithAuthority>>,
) {
  const library = [{ url: emitted.library.url, hash: emitted.library.hash }];
  if (emitted.ecosystem !== undefined) {
    library.push({ url: emitted.ecosystem.url, hash: emitted.ecosystem.hash });
  }
  return {
    imageId: emitted.cold.hash,
    projectId: input.projectId,
    library,
    cold: { url: emitted.cold.url, hash: emitted.cold.hash },
    entry: input.entry,
    ecosystemTouched: [...emitted.ecosystemTouched],
    authoredImportTables: emitted.authoredImportTables,
    projectNamespaces: emitted.projectNamespaces,
    ...(emitted.interpreted === undefined
      ? {}
      : {
          interpreted: {
            record: { url: clientDataUrl(emitted.interpreted.id), hash: emitted.interpreted.id },
          },
        }),
  };
}

async function stockModuleFor(
  source: string,
  libraryUrl: string,
  ecosystemSpecifiers: readonly string[],
  stockRouterComponent: string | undefined,
  ecosystemResolveDir: string,
): Promise<string> {
  const out = await transformAsync(source, {
    filename: "app/main.tsx",
    babelrc: false,
    configFile: false,
    presets: [[require.resolve("@babel/preset-typescript"), { isTSX: true, allExtensions: true }]],
    plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
  });
  if (typeof out?.code !== "string") throw new Error("stock JSX backend produced no module");
  if (
    stockRouterComponent !== undefined &&
    !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(stockRouterComponent)
  )
    throw new Error("stock Router component export is not an identifier");
  const stockSource =
    stockRouterComponent !== undefined
      ? `${out.code}\nimport { createRouter as __createNativeStockRouter } from "@solidjs/router";\nexport const __NATIVE_STOCK_ROUTER = __createNativeStockRouter({ routes: [{ path: "/", component: ${stockRouterComponent} }] });\n`
      : out.code;
  const bundled =
    ecosystemSpecifiers.length === 0
      ? stockSource
      : new TextDecoder().decode(
          (
            await build({
              stdin: {
                contents: stockSource,
                resolveDir: ecosystemResolveDir,
                sourcefile: "app/main.tsx",
                loader: "tsx",
              },
              bundle: true,
              platform: "browser",
              format: "esm",
              target: "es2022",
              conditions: ["browser", "import"],
              plugins: [solidCoreExternalPlugin()],
              define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
              logLevel: "silent",
              write: false,
            })
          ).outputFiles[0]!.contents,
        );
  return bundled
    .replaceAll('"solid-js"', JSON.stringify(libraryUrl))
    .replaceAll('"@solidjs/signals"', JSON.stringify(libraryUrl))
    .replaceAll('"@solidjs/web"', JSON.stringify(libraryUrl))
    .replaceAll('"@solidjs/web/server-functions"', JSON.stringify(libraryUrl))
    .replaceAll('"@solidjs/web/server-functions/client"', JSON.stringify(libraryUrl));
}

const BOOT_PAGE = `<!doctype html><html><body><div id="root"></div><script type="module">
      globalThis.__NATIVE_BOOT = async (m) => {
        try {
          const lib = await import(m.library[0].url);
          const importModule = (url) => import(url);
          const moduleBroker = {
            importServed: (ref) => importModule(ref.url),
            importAuthored: async () => { throw new Error("unexpected authored import"); },
          };
          const boot = await lib.bootClientRevision(m, {
            mount: document.querySelector("#root"),
            importModule,
            moduleBroker,
            invocation: {
              accept: () => Promise.resolve({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system", message: "test", repair: { id: "retry-after", params: {} } }),
              acceptServerReference: () => Promise.resolve({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system", message: "test", repair: { id: "retry-after", params: {} } }),
            },
            report: (diagnostic) => {
              globalThis.__NATIVE_DIAGNOSTICS ??= [];
              globalThis.__NATIVE_DIAGNOSTICS.push(diagnostic);
            },
          });
          globalThis.__NATIVE_DISPOSE = boot.dispose;
          globalThis.__NATIVE_READY = true;
        } catch (error) {
          globalThis.__NATIVE_ERROR = error instanceof Error ? error.message : String(error);
        }
      };
      globalThis.__NATIVE_STOCK = async (url, libraryUrl, exportName) => {
        try {
          globalThis.__NATIVE_DISPOSE?.();
          document.querySelector("#root").replaceChildren();
          const lib = await import(libraryUrl);
          const app = await import(url);
          globalThis.__NATIVE_STOCK_DISPOSE = lib.render(
            () => lib.createComponent(app[exportName], {}),
            document.querySelector("#root"),
          );
          globalThis.__NATIVE_STOCK_READY = true;
        } catch (error) {
          globalThis.__NATIVE_STOCK_ERROR = error instanceof Error ? error.message : String(error);
        }
      };
    </script></body></html>`;

/** Boot `manifest` with the client runtime on `page` and fail on a boot error or a hang. */
async function bootClient(page: Page, manifest: unknown): Promise<void> {
  await page.evaluate((value) => {
    void (
      globalThis as unknown as { __NATIVE_BOOT: (manifest: unknown) => Promise<void> }
    ).__NATIVE_BOOT(value);
  }, manifest);
  try {
    await page.waitForFunction(
      () => {
        const state = globalThis as unknown as {
          __NATIVE_READY?: boolean;
          __NATIVE_ERROR?: string;
        };
        return state.__NATIVE_READY === true || state.__NATIVE_ERROR !== undefined;
      },
      undefined,
      { timeout: 2_000 },
    );
  } catch (error) {
    const state = await page.evaluate(() => ({
      boot: typeof (globalThis as unknown as { __NATIVE_BOOT?: unknown }).__NATIVE_BOOT,
      ready: (globalThis as unknown as { __NATIVE_READY?: unknown }).__NATIVE_READY,
      error: (globalThis as unknown as { __NATIVE_ERROR?: unknown }).__NATIVE_ERROR,
      diagnostics: (globalThis as unknown as { __NATIVE_DIAGNOSTICS?: unknown })
        .__NATIVE_DIAGNOSTICS,
    }));
    throw new Error(`client boot did not settle: ${JSON.stringify(state)} (${String(error)})`);
  }
  const bootError = await page.evaluate(
    () => (globalThis as unknown as { __NATIVE_ERROR?: string }).__NATIVE_ERROR ?? null,
  );
  if (bootError !== null) throw new Error(`client boot failed: ${bootError}`);
}

const disposeClient = (page: Page) => async () => {
  await page.evaluate(() => {
    (globalThis as unknown as { __NATIVE_DISPOSE?: () => void }).__NATIVE_DISPOSE?.();
  });
};

/**
 * Run `observe` against stock Solid and the Karst ESM client in one Chrome page and, with
 * `interpreted`, against the interpreted client in a fresh page of the same browser.
 * A project `source` (a path-keyed record) needs a single-module `stockSource` for the stock arm.
 */
export async function runNativeBrowserDifferential<T, D = never>(options: {
  readonly source: NativeSource;
  readonly stockSource?: string;
  readonly admittedInput?: EmitRevisionInput;
  readonly interpreted?: boolean;
  readonly stockRouterComponent?: string;
  readonly projectId?: string;
  readonly ecosystemSpecifiers?: readonly string[];
  readonly ecosystemResolveDir?: string;
  readonly browserPathname?: string;
  readonly configurePage?: (page: Page) => void;
  readonly observe: (page: Page) => Promise<T>;
  readonly afterDispose?: (page: Page, dispose: () => Promise<void>) => Promise<D>;
  readonly beforeStockObservation?: () => void;
}): Promise<{
  readonly emitted: T;
  readonly stock: T;
  /** Present when `interpreted` is set. */
  readonly interpreted?: T;
  readonly disposed:
    | { readonly emitted: D; readonly stock: D; readonly interpreted?: D }
    | undefined;
  readonly errors: readonly string[];
}> {
  const projectId = options.projectId ?? "native-differential";
  const ecosystemResolveDir = options.ecosystemResolveDir ?? import.meta.dirname;
  const stockSource = options.stockSource ?? options.source;
  if (typeof stockSource !== "string")
    throw new Error("a project source needs a single-module stockSource");
  if (options.interpreted === true && options.admittedInput !== undefined) {
    throw new Error(
      "the interpreted arm plans its input from source; admittedInput would compare different inputs",
    );
  }
  const compiled = await emitNativeSource(
    options.source,
    projectId,
    options.admittedInput,
    ecosystemResolveDir,
    "esm",
  );
  const interpreted =
    options.interpreted === true
      ? await emitNativeSource(
          options.source,
          projectId,
          undefined,
          ecosystemResolveDir,
          "interpreter",
        )
      : undefined;
  const stockModule = await stockModuleFor(
    stockSource,
    compiled.emitted.library.url,
    options.ecosystemSpecifiers ?? [],
    options.stockRouterComponent,
    ecosystemResolveDir,
  );
  const files: Record<string, string | Buffer> = {
    "/index.html": BOOT_PAGE,
    "/stock.js": stockModule,
  };
  for (const arm of interpreted === undefined ? [compiled] : [compiled, interpreted]) {
    const { emitted } = arm;
    files[emitted.cold.url] = Buffer.from(emitted.cold.bytes);
    files[emitted.library.url] = Buffer.from(emitted.library.bytes);
    for (const module of emitted.dynamicModules) files[module.url] = Buffer.from(module.bytes);
    if (emitted.ecosystem !== undefined)
      files[emitted.ecosystem.url] = Buffer.from(emitted.ecosystem.bytes);
    if (emitted.interpreted !== undefined)
      Object.assign(files, interpretedClientData(emitted.interpreted));
  }
  const server = await serveMemory({ files });
  const errors: string[] = [];
  const contexts: Awaited<ReturnType<typeof newChromeContext>>[] = [];
  const openPage = async () => {
    const context = await newChromeContext();
    contexts.push(context);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    options.configurePage?.(page);
    await page.goto(`${server.origin}/index.html`);
    if (options.browserPathname !== undefined) {
      await page.evaluate(
        (pathname) => history.replaceState(null, "", pathname),
        options.browserPathname,
      );
    }
    return page;
  };
  try {
    const page = await openPage();
    await bootClient(page, revisionManifest(compiled.input, compiled.emitted));
    const emitted = await options.observe(page);
    const emittedDisposed =
      options.afterDispose === undefined
        ? undefined
        : await options.afterDispose(page, disposeClient(page));

    options.beforeStockObservation?.();
    await page.evaluate(
      ({ url, libraryUrl, exportName }) => {
        void (
          globalThis as unknown as {
            __NATIVE_STOCK: (
              moduleUrl: string,
              runtimeUrl: string,
              exportName: string,
            ) => Promise<void>;
          }
        ).__NATIVE_STOCK(url, libraryUrl, exportName);
      },
      {
        url: "/stock.js",
        libraryUrl: compiled.emitted.library.url,
        exportName: options.stockRouterComponent !== undefined ? "__NATIVE_STOCK_ROUTER" : "App",
      },
    );
    await page.waitForFunction(() => {
      const state = globalThis as unknown as {
        __NATIVE_STOCK_READY?: boolean;
        __NATIVE_STOCK_ERROR?: string;
      };
      return state.__NATIVE_STOCK_READY === true || state.__NATIVE_STOCK_ERROR !== undefined;
    });
    const stockError = await page.evaluate(
      () =>
        (globalThis as unknown as { __NATIVE_STOCK_ERROR?: string }).__NATIVE_STOCK_ERROR ?? null,
    );
    if (stockError !== null) throw new Error(`stock client boot failed: ${stockError}`);
    const stock = await options.observe(page);
    const stockDisposed =
      options.afterDispose === undefined
        ? undefined
        : await options.afterDispose(page, async () => {
            await page.evaluate(() => {
              (
                globalThis as unknown as { __NATIVE_STOCK_DISPOSE?: () => void }
              ).__NATIVE_STOCK_DISPOSE?.();
            });
          });

    let interpretedObserved: T | undefined;
    let interpretedDisposed: D | undefined;
    if (interpreted !== undefined) {
      const armPage = await openPage();
      await bootClient(armPage, revisionManifest(interpreted.input, interpreted.emitted));
      interpretedObserved = await options.observe(armPage);
      interpretedDisposed =
        options.afterDispose === undefined
          ? undefined
          : await options.afterDispose(armPage, disposeClient(armPage));
    }
    return {
      emitted,
      stock,
      ...(interpreted === undefined ? {} : { interpreted: interpretedObserved }),
      disposed:
        emittedDisposed === undefined || stockDisposed === undefined
          ? undefined
          : {
              emitted: emittedDisposed,
              stock: stockDisposed,
              ...(interpreted === undefined ? {} : { interpreted: interpretedDisposed }),
            },
      errors,
    };
  } finally {
    for (const context of contexts) await context.close();
    await server.close();
  }
}

/** Text of every element with an `id`, in document order, keyed by id. */
export const texts = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll("#root [id]")].map((node) => [node.id, node.textContent]),
    ),
  );

/**
 * Run `observe` on the stock, ESM and interpreted arms; expect no page errors and every Karst
 * arm equal to stock. Returns the stock observation.
 */
export async function parity<T>(options: {
  readonly source: NativeSource;
  readonly stockSource?: string;
  readonly projectId: string;
  readonly ecosystemSpecifiers?: readonly string[];
  readonly ecosystemResolveDir?: string;
  readonly observe: (page: Page) => Promise<T>;
}): Promise<T> {
  const result = await runNativeBrowserDifferential({ ...options, interpreted: true });
  expect(result.errors).toEqual([]);
  expect(result.emitted).toEqual(result.stock);
  expect(result.interpreted).toEqual(result.stock);
  return result.stock;
}
