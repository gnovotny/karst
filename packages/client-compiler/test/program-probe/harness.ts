/**
 * Program probe harness (test-only, unserved).
 *
 * One Chrome page, one served Solid library module. Application modules are
 * compiled natively and served once each; the authored program TSX module is
 * compiled natively for the native arm and normalized + linked for the shared
 * evaluator's relaxed mode through the production adapter (`page.ts`). Each mount renders the same
 * component: `native` mounts import the compiled module, `program` mounts run
 * their own interpreter instance. Both arms import the same application module
 * instances, so live state is shared, not copied.
 *
 * The program module is prepared once with program options and qualified at the
 * issuer (`qualify.ts`) here; the page receives the NF record and units,
 * assembles the view by reference and qualifies each unit against its served
 * namespaces, as a program client host does. Known deviation: external links
 * resolve through the page's loaded application namespaces by module path
 * (`__PROBE.app[path]`), not an exact image binding; the image id in the
 * targets is a placeholder.
 */
import { transformAsync, type PluginItem } from "@babel/core";
import { build, type Plugin } from "esbuild";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import type { Page } from "playwright";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  declarationLocalNames,
  type NfProjectEnvelope,
  type PartitionManifest,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";

import { JSX_BACKEND_OPTIONS } from "../../src/compile/contracts";
import { frozenClientLibraryFixture } from "../frozen-client-library-fixture";
import { newChromeContext } from "../shared-chrome";
// @ts-expect-error serve.mjs is an untyped ESM differential harness helper.
import { serveMemory } from "../differential/serve.mjs";
import type {
  EntryCounts,
  ProbeBootConfig,
  ProbeFailure,
  ProbeMountSpec,
  TemplateCounts,
} from "./page";
import { qualifyProbeProgram } from "./qualify";

export type { EntryCounts, ProbeFailure, ProbeMountSpec, TemplateCounts } from "./page";

const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;

/** Same author-import vehicle as `native-browser-differential.ts`. */
const VEHICLE = Object.freeze({
  catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map([
    [
      "solid-js",
      new Set([
        "Accessor",
        "Component",
        "Context",
        "Element",
        "MemoOptions",
        "Owner",
        "ParentProps",
        "Signal",
        "SignalOptions",
      ]),
    ],
    ["@solidjs/signals", new Set(["ContextNotFoundError", "Owner"])],
  ]),
});

const SOLID_SPECIFIERS = new Set(["solid-js", "@solidjs/web", "@solidjs/signals"]);
const BOOT_TIMEOUT_MS = 5_000;

export interface ProbeModule {
  /** Project path, e.g. `app/state.ts`. */
  readonly path: string;
  readonly source: string;
}

export interface ProgramProbe {
  readonly page: Page;
  /** `textContent` of the mount container, or of `selector` inside it. */
  text(mount: string, selector?: string): Promise<string | null>;
  html(mount: string): Promise<string>;
  click(mount: string, selector: string): Promise<void>;
  /** Let queued Solid work flush. */
  settle(): Promise<void>;
  /** Read a serializable export of a loaded application module (live binding). */
  appValue<T = unknown>(modulePath: string, name: string): Promise<T>;
  /** Call an exported application function in the page; the result must be serializable. */
  callApp<T = unknown>(modulePath: string, name: string, ...args: unknown[]): Promise<T>;
  /** Host-to-interpreted entry counts of a program mount; `null` for native mounts. */
  entries(mount: string): Promise<EntryCounts | null>;
  /** Template skeletons built and cloned by a program mount; `null` for native mounts. */
  templates(mount: string): Promise<TemplateCounts | null>;
  /** Instance stops a program mount reported (KST_PROGRAM_CLIENT_INSTANCE_STOPPED), in order. */
  failures(mount: string): Promise<readonly ProbeFailure[]>;
  /** Dispose one mount's Solid root; program mounts also retire their instance. */
  dispose(mount: string): Promise<void>;
}

const DEFAULT_MOUNTS: readonly ProbeMountSpec[] = Object.freeze([
  { id: "native", arm: "native" },
  { id: "program", arm: "program" },
]);

function moduleUrl(path: string): string {
  return `/probe/app/${path}.js`;
}

function resolveProjectPath(from: string, specifier: string, paths: ReadonlySet<string>): string {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    if (paths.has(candidate)) return candidate;
  }
  throw new Error(`probe: ${from} imports ${specifier}, which is not a probe module`);
}

function isProjectSpecifier(specifier: string): boolean {
  return specifier.startsWith("./") || specifier.startsWith("../");
}

/** Rewrites every import to its served URL; nothing is bundled in. */
function servedImportsPlugin(from: string, libraryUrl: string, paths: ReadonlySet<string>): Plugin {
  return {
    name: "probe-served-imports",
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === "entry-point") return undefined;
        if (SOLID_SPECIFIERS.has(args.path)) return { path: libraryUrl, external: true };
        if (isProjectSpecifier(args.path)) {
          return { path: moduleUrl(resolveProjectPath(from, args.path, paths)), external: true };
        }
        return { errors: [{ text: `probe: unsupported import ${args.path} in ${from}` }] };
      });
    },
  };
}

/** The installed native compiler with Karst's JSX options, as `stockModuleFor`. */
async function compileNative(
  module: ProbeModule,
  libraryUrl: string,
  paths: ReadonlySet<string>,
): Promise<string> {
  const out = await transformAsync(module.source, {
    filename: module.path,
    babelrc: false,
    configFile: false,
    presets: [[require.resolve("@babel/preset-typescript"), { isTSX: true, allExtensions: true }]],
    plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
  });
  if (typeof out?.code !== "string")
    throw new Error(`probe: native compile of ${module.path} produced no module`);
  const bundled = await build({
    stdin: { contents: out.code, sourcefile: module.path, loader: "js" },
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    plugins: [servedImportsPlugin(module.path, libraryUrl, paths)],
    logLevel: "silent",
    write: false,
  });
  return bundled.outputFiles[0]!.text;
}

/**
 * The issued NF record as the page receives it: the in-memory record value (host bindings
 * expanded) as JSON, and its units' canonical JSON bytes.
 */
interface ProbeRecordBytes {
  readonly recordId: string;
  readonly record: Uint8Array;
  readonly units: readonly Uint8Array[];
}

/**
 * Normalizes the application and program modules as one project, then prepares
 * the program module as the only owned module: project imports become
 * external-export bindings (partition id = the imported module path) and
 * package imports become library environment bindings bound to `libraryId`.
 */
async function prepareProgram(
  appModules: readonly ProbeModule[],
  program: ProbeModule & { readonly component: string },
  libraryId: string,
): Promise<ProbeRecordBytes> {
  const project = await normalizeProjectModules(
    [...appModules, program].map(({ path, source }) => ({ path, source })),
    VEHICLE,
  );
  const paths = new Set(project.files.map((file) => file.path));
  const file = project.files.find((candidate) => candidate.path === program.path);
  if (file === undefined) throw new Error(`probe: ${program.path} did not normalize`);
  const callAbi = "linked-call/1" as const;
  const externalImports = file.imports.filter((imported) => isProjectSpecifier(imported.specifier));
  const externalPartitionIds = [
    ...new Set(
      externalImports.map((imported) => resolveProjectPath(file.path, imported.specifier, paths)),
    ),
  ];
  const manifest: PartitionManifest = {
    partitionId: "program-probe",
    projection: "client",
    ownedModules: [{ modulePath: file.path, moduleId: file.nf.id }],
    owned: file.nf.children.flatMap((declaration) =>
      declarationLocalNames(declaration).map((localName) => ({
        modulePath: file.path,
        localName,
        nodeId: declaration.id,
        cellKind: declaration.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
      })),
    ),
    entries: [
      {
        entryId: program.component,
        modulePath: file.path,
        exportName: program.component,
        callAbi,
      },
    ],
    externalPartitions: externalImports.map((imported) => ({
      localSlot: `external:${imported.local}`,
      importingModulePath: file.path,
      localName: imported.local,
      target: {
        kind: "external-image" as const,
        releaseImageId: PLACEHOLDER_IMAGE_ID,
        partitionId: resolveProjectPath(file.path, imported.specifier, paths),
      },
      exportName: imported.imported,
      callAbi,
    })),
    partitionDependencyEdges: externalPartitionIds.map((toPartitionId) => ({
      fromPartitionId: "program-probe",
      toPartitionId,
    })),
    environment: file.imports
      .filter((imported) => !isProjectSpecifier(imported.specifier))
      .map((imported) => ({
        localSlot: `environment:${imported.local}`,
        importingModulePath: file.path,
        localName: imported.local,
        specifier: imported.specifier,
        importedName: imported.imported,
        bindingClass: "library" as const,
      })),
  };
  const envelope: NfProjectEnvelope = {
    files: project.files.map((entry) => ({
      path: entry.path,
      module: entry.nf,
      imports: entry.imports,
    })),
    exports: projectExportRowsV1(project.files),
  };
  const qualified = qualifyProbeProgram(envelope, manifest, libraryId);
  if (!qualified.ok) {
    throw new Error(
      `probe: program ${qualified.stage} refused: ${JSON.stringify(qualified.diagnostics)}`,
    );
  }
  const { prepared } = qualified;
  return {
    recordId: prepared.id,
    record: new TextEncoder().encode(JSON.stringify(prepared.record)),
    units: [...prepared.units.values()].map((unit) => unit.bytes),
  };
}

/** Placeholder source image: probe links resolve by module path (see the header). */
const PLACEHOLDER_IMAGE_ID = `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as ReleaseImageId;

async function bundlePage(libraryUrl: string): Promise<string> {
  const bundled = await build({
    entryPoints: [join(import.meta.dirname, "page.ts")],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    plugins: [
      {
        name: "probe-shared-solid",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^(solid-js|@solidjs\/web|@solidjs\/signals)$/ }, () => ({
            path: libraryUrl,
            external: true,
          }));
          pluginBuild.onResolve({ filter: /^node:/ }, (args) => ({
            errors: [{ text: `probe page must not import ${args.path}` }],
          }));
        },
      },
    ],
    logLevel: "silent",
    write: false,
  });
  return bundled.outputFiles[0]!.text;
}

const INDEX_HTML = (mounts: readonly ProbeMountSpec[]) => `<!doctype html><html><body>
${mounts.map((mount) => `<div id="mount-${mount.id}"></div>`).join("\n")}
<script type="module">
  import { bootProbe } from "/probe/page.js";
  globalThis.__PROBE_BOOT = async (config) => {
    try {
      globalThis.__PROBE = await bootProbe(config);
      globalThis.__PROBE_READY = true;
    } catch (error) {
      globalThis.__PROBE_ERROR = error instanceof Error ? (error.stack ?? error.message) : String(error);
    }
  };
  globalThis.__PROBE_LOADED = true;
</script></body></html>`;

interface ProbeGlobals {
  __PROBE_LOADED?: boolean;
  __PROBE_READY?: boolean;
  __PROBE_ERROR?: string;
  __PROBE_BOOT: (config: ProbeBootConfig) => Promise<void>;
  __PROBE: {
    app: Record<string, Record<string, unknown>>;
    entries: (id: string) => EntryCounts | null;
    templates: (id: string) => TemplateCounts | null;
    failures: (id: string) => readonly ProbeFailure[];
    dispose: (id: string) => void;
  };
}

export async function runProgramProbe<T>(options: {
  readonly appModules?: readonly ProbeModule[];
  readonly program: ProbeModule & { readonly component: string };
  /** A native application component that wraps every mount (for providers). */
  readonly wrapper?: { readonly module: string; readonly export: string };
  readonly mounts?: readonly ProbeMountSpec[];
  /** Boot budget in ms (default 5,000); deep-nesting measurements mount slowly. */
  readonly bootTimeoutMs?: number;
  readonly observe: (probe: ProgramProbe) => Promise<T>;
}): Promise<{ readonly observed: T; readonly errors: readonly string[] }> {
  const appModules = options.appModules ?? [];
  const mounts = options.mounts ?? DEFAULT_MOUNTS;
  const library = await frozenClientLibraryFixture();
  const paths = new Set([...appModules, options.program].map((module) => module.path));
  const program = await prepareProgram(appModules, options.program, library.url);

  const files: Record<string, string | Buffer> = {
    "/index.html": INDEX_HTML(mounts),
    [library.url]: Buffer.from(library.bytes),
    "/probe/page.js": await bundlePage(library.url),
    "/probe/native.js": await compileNative(options.program, library.url, paths),
  };
  for (const module of appModules) {
    files[moduleUrl(module.path)] = await compileNative(module, library.url, paths);
  }
  const config: ProbeBootConfig = {
    libraryUrl: library.url,
    appModules: appModules.map((module) => ({ path: module.path, url: moduleUrl(module.path) })),
    nativeUrl: "/probe/native.js",
    component: options.program.component,
    ...(options.wrapper === undefined ? {} : { wrapper: options.wrapper }),
    program: {
      recordId: program.recordId,
      record: Buffer.from(program.record).toString("utf8"),
      units: program.units.map((bytes) => Buffer.from(bytes).toString("utf8")),
    },
    mounts,
  };

  const server = await serveMemory({ files });
  try {
    const context = await newChromeContext();
    try {
      const page = await context.newPage();
      try {
        return await drivePage(page, server.origin as string, config, options);
      } finally {
        await page.close();
      }
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
}

/** Page errors and `console.error` messages both land in `errors`. */
async function drivePage<T>(
  page: Page,
  origin: string,
  config: ProbeBootConfig,
  options: {
    readonly bootTimeoutMs?: number;
    readonly observe: (probe: ProgramProbe) => Promise<T>;
  },
): Promise<{ readonly observed: T; readonly errors: readonly string[] }> {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  const inMount = (mount: string, selector?: string) => {
    const container = page.locator(`#mount-${mount}`);
    return selector === undefined ? container : container.locator(selector);
  };
  await page.goto(`${origin}/index.html`);
  await page.waitForFunction(() => (globalThis as unknown as ProbeGlobals).__PROBE_LOADED === true);
  await page.evaluate((value) => {
    void (globalThis as unknown as ProbeGlobals).__PROBE_BOOT(value);
  }, config);
  await page.waitForFunction(
    () => {
      const state = globalThis as unknown as ProbeGlobals;
      return state.__PROBE_READY === true || state.__PROBE_ERROR !== undefined;
    },
    undefined,
    { timeout: options.bootTimeoutMs ?? BOOT_TIMEOUT_MS },
  );
  const bootError = await page.evaluate(
    () => (globalThis as unknown as ProbeGlobals).__PROBE_ERROR ?? null,
  );
  if (bootError !== null) throw new Error(`probe boot failed: ${bootError}`);

  const probe: ProgramProbe = {
    page,
    text: (mount, selector) => inMount(mount, selector).textContent(),
    html: (mount) => inMount(mount).innerHTML(),
    click: (mount, selector) => inMount(mount, selector).click(),
    settle: async () => {
      await page.evaluate(() => Promise.resolve());
    },
    appValue: (modulePath, name) =>
      page.evaluate(
        ([path, key]) => {
          const namespace = (globalThis as unknown as ProbeGlobals).__PROBE.app[path!];
          if (namespace === undefined) throw new Error(`no application module ${path}`);
          return namespace[key!];
        },
        [modulePath, name] as const,
      ) as never,
    callApp: (modulePath, name, ...args) =>
      page.evaluate(
        ([path, key, callArgs]) => {
          const fn = (globalThis as unknown as ProbeGlobals).__PROBE.app[path]?.[key];
          if (typeof fn !== "function") throw new Error(`${path} has no function export ${key}`);
          return (fn as (...values: unknown[]) => unknown)(...callArgs);
        },
        [modulePath, name, args] as const,
      ) as never,
    entries: (mount) =>
      page.evaluate((id) => (globalThis as unknown as ProbeGlobals).__PROBE.entries(id), mount),
    templates: (mount) =>
      page.evaluate((id) => (globalThis as unknown as ProbeGlobals).__PROBE.templates(id), mount),
    failures: (mount) =>
      page.evaluate((id) => (globalThis as unknown as ProbeGlobals).__PROBE.failures(id), mount),
    dispose: (mount) =>
      page.evaluate((id) => (globalThis as unknown as ProbeGlobals).__PROBE.dispose(id), mount),
  };
  return { observed: await options.observe(probe), errors };
}
