// The browser runtime image. Downloads each pinned artifact
// once into a verified build cache. Boot selects an immutable version derived from build inputs;
// archive directories locate file bytes without a separate runtime verification catalog.
import { execFile, spawn } from "node:child_process";
import { sha256Hex, sha512Integrity } from "@karst/crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { constants as zlib, zstdCompress, zstdDecompress } from "node:zlib";
import { promisify } from "node:util";
import {
  BROWSER_MODULE_RUNTIME_DIR,
  browserRuntimeAuthorityManifest,
  type BrowserRuntimeAuthorityManifest,
} from "@karst/os/browser-profile";
import {
  BROWSER_PAGE_VIEW_BINDINGS_FILE,
  BROWSER_RELEASE_LIBRARY_DIR,
  BROWSER_SHELL_ASSET_DIR,
} from "@karst/os/browser-layout";
import { buildBrowserProviderBundles } from "./provider-bundles.js";
import { buildPageView, pageViewSourcePaths, type PageViewBindings } from "./page-view-build.js";
import { PAGE_VIEW_FILE, PAGE_VIEW_PRELOAD_FILE, pageViewPreload } from "./page-view-preload.js";
import { previewHostFiles, PREVIEW_HOST_MODULE, PREVIEW_ROOT } from "./preview-host-files.js";
import { lowerReleaseForBrowser, BROWSER_MANIFEST, BROWSER_ROOT } from "./lowering.js";
import { browserNodeSourcePaths, stageBrowserNode } from "./browser-node-image.js";
import { stageEpoxy, type EpoxyPin } from "./relay-image.js";
import { asciiJavaScript } from "../../../scripts/ascii-javascript.mjs";
import type {
  BrowserPayloadReceipt,
  BrowserPayloadSourceCommit,
} from "../scripts/build-payload.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
export const PINS_PATH = resolve(PACKAGE_ROOT, "image-pins.json");
export const IMAGE_ROOT = resolve(REPOSITORY_ROOT, ".karst/browser-runtime-image");
const IMAGE_ASSEMBLY_REVISION = 41;
/** `KARST_BROWSER_NODE_TRACE=1` builds browser-node with its member trace (`src/node/guest/trace.ts`). */
const BROWSER_NODE_TRACE = process.env.KARST_BROWSER_NODE_TRACE === "1";
/** Target pack size before compression; a single larger content gets a pack of its own. */
const PACK_TARGET_BYTES = 32 * 1024 * 1024;
/** Approved level 12: about 0.73 s less JS decoding for 5.71 MB more boot transfer. */
const PACK_ZSTD_LEVEL = 12;
const compress = promisify(zstdCompress);
/** Small ordinary boot settings; the archives carry their own file directories. */
const BOOT_CONFIG = "boot.json";
const decompress = promisify(zstdDecompress);
/**
 * Packages in the image whose tarball ships no license text, by path under the image's
 * `node_modules`: a pin, or a package a pin's tarball bundles (`<pin>/node_modules/<name>`).
 * Assembly stages the checked-in text (`pinLicensePath`) as that package's `LICENSE`, and refuses a
 * tarball that already has one there.
 */
export const PIN_LICENSES: readonly string[] = Object.freeze([
  "@sqlite.org/sqlite-wasm",
  "@tailwindcss/oxide-wasm32-wasi",
  "@tailwindcss/oxide-wasm32-wasi/node_modules/@napi-rs/wasm-runtime",
  "@tailwindcss/oxide-wasm32-wasi/node_modules/@tybys/wasm-util",
  "lightningcss-wasm",
  // napi-wasm declares MIT and its author but ships no text anywhere, upstream included: the
  // standard MIT text with that author.
  "lightningcss-wasm/node_modules/napi-wasm",
]);
/** The checked-in text for `path`; a bundled package's sits under `bundled/`, out of `node_modules`. */
export const pinLicensePath = (path: string): string =>
  `packages/browser-runtime/image-licenses/${path.replaceAll("/node_modules/", "/bundled/")}/LICENSE`;
const ASSEMBLY_SOURCES = Object.freeze([
  ...PIN_LICENSES.map(pinLicensePath),
  "pnpm-lock.yaml",
  "packages/browser-runtime/package.json",
  "packages/browser-runtime/web/image-service-worker.js",
  "packages/browser-runtime/web/image-pack-worker.js",
  "packages/browser-runtime/web/image-files.js",
  "packages/browser-runtime/web/module-route.js",
  "packages/browser-runtime/web/runtime-image.js",
  "packages/browser-runtime/src/image.ts",
  "packages/browser-runtime/src/origins.ts",
  "packages/browser-runtime/src/headers.ts",
  "packages/browser-runtime/web/runtime-boot-error.js",
  "packages/browser-runtime/web/image-workers.js",
  "packages/browser-runtime/web/export-project.js",
  "packages/project-service/src/export-zip.js",
  "packages/browser-runtime/web/exit-diagnostic.js",
  "packages/browser-runtime/web/host-folders.js",
  "packages/browser-runtime/web/host-folder-volume.js",
  "packages/browser-runtime/web/sandbox-network.js",
  "packages/browser-runtime/web/installed-measurement-preload.cjs",
  "packages/browser-runtime/web/terms.html",
  "packages/browser-runtime/src/page-view-build.ts",
  "packages/browser-runtime/src/page-view-preload.ts",
  "packages/browser-runtime/src/provider-bundles.ts",
  "packages/browser-runtime/src/preview-host-files.ts",
  "packages/browser-runtime/src/lowering.ts",
  "packages/browser-runtime/scripts/module-graph.mjs",
  "packages/browser-runtime/src/browser-node-image.ts",
  "packages/browser-runtime/src/relay-image.ts",
  "packages/browser-runtime/src/preview-http.js",
  "packages/browser-runtime/src/preview-host.js",
  "packages/browser-runtime/src/preview-remote-host.js",
  "packages/browser-runtime/src/preview-service-worker.js",
  "packages/browser-runtime/src/pglite-worker.js",
  "packages/browser-runtime/src/sqlite-worker.ts",
  "packages/os/src/browser-sqlite-driver.ts",
  "packages/os/src/database-source.ts",
  "packages/os/src/sqlite-connection.ts",
  "packages/os/src/sqlite-worker-protocol.ts",
  "packages/browser-runtime/scripts/build-payload.mjs",
  "packages/browser-runtime/scripts/cycle-prebundle.mjs",
  "packages/karst/scripts/setup-local-release.mjs",
  "scripts/ascii-javascript.mjs",
  "packages/os/src/browser-profile.ts",
  "packages/os/src/browser-layout.js",
  "packages/os/src/browser-storage.js",
] as const);

export interface NpmPin {
  readonly version: string;
  readonly url: string;
  readonly integrity: string;
  readonly license: string;
}

export interface ImagePins {
  readonly npm: Readonly<Record<string, NpmPin>>;
  /**
   * Stock packages a Cloudflare tab build reads that the image holds only changed (patched or
   * lowered) or not at all, at the export lockfile's versions: staged under
   * `EXPORT_PACKAGES_IMAGE_DIRECTORY`, in the `export` late group.
   */
  readonly export: Readonly<Record<string, NpmPin>>;
  /** The browser runtime's WISP/TLS network stack, loaded only for a relay request. */
  readonly epoxy?: EpoxyPin;
}

/** The workspace snapshot a browser image's payload was built from, and what that build produced. */
export interface PayloadSource {
  readonly commit: string;
  readonly tree: string;
  readonly lockHash: string;
}

export interface ImageFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

/** The browser runtime image tree under an image root. */
export function imageTree(root: string = IMAGE_ROOT): string {
  return join(root, "tree");
}

const HOST_DIST = "host-dist";
/** The release's unlowered modules for host producers, kept beside the tree of image `version`. */
export function imageHostDist(version: string, root: string = IMAGE_ROOT): string {
  return join(root, HOST_DIST, version);
}
/** The release's starter compiler, which only the host dist keeps. */
export const HOST_PRODUCER = "admitted-starter-producer.js";
/**
 * Release entries the image leaves out: `karst agent`'s stdio MCP proxy, which the browser
 * runtime never runs (Helm's extension runs the proxy inside the Pi Worker).
 */
const BROWSER_UNSHIPPED_RELEASE_ENTRIES = Object.freeze(["agent-mcp-proxy-main.js"]);

/** Ordinary boot settings and transport metadata; file locations live inside each archive. */
export interface ImageBootConfig {
  readonly version: string;
  readonly assemblyRevision: number;
  readonly assemblySourceHash: string;
  /** Pinned external image inputs. */
  readonly pins: ImagePins;
  /** The payload's workspace source. */
  readonly payloadSource?: PayloadSource;
  readonly authority?: BrowserRuntimeAuthorityManifest;
  readonly packs: readonly ImagePack[];
  /** Starter packages with lowered files, by name to version (`loweredStarterPackages`). */
  readonly loweredPackages: Readonly<Record<string, string>>;
}

export interface ImagePack {
  readonly path: string;
  readonly size: number;
  readonly encoding: "zstd";
  readonly late?: LateGroup;
  readonly rawSize: number;
}

/** A missing pin or failed download. Steps record `blocked`, never `no`, for this cause. */
export class ImageBlockedError extends Error {}

export async function readPins(): Promise<ImagePins> {
  return JSON.parse(await readFile(PINS_PATH, "utf8")) as ImagePins;
}

/**
 * Selects one workspace snapshot commit for every browser image request of a process tree (a test
 * run's global setup sets it), so source edits made during the run do not rebuild the image
 * under running cases. Unset, each request snapshots the workspace afresh.
 */
export const BROWSER_PAYLOAD_SOURCE_ENV = "KARST_BROWSER_PAYLOAD_SOURCE";

/** The browser image's payload source identity (`browserPayloadSourceCommit`). */
export async function payloadSourceCommit(): Promise<BrowserPayloadSourceCommit> {
  const selected = process.env[BROWSER_PAYLOAD_SOURCE_ENV];
  if (selected !== undefined) {
    if (!/^[0-9a-f]{40}$/u.test(selected))
      throw new TypeError(`${BROWSER_PAYLOAD_SOURCE_ENV} is not a full commit`);
    const tree = await new Promise<string>((done, fail) =>
      execFile(
        "git",
        ["rev-parse", "--verify", `${selected}^{tree}`],
        { cwd: REPOSITORY_ROOT, encoding: "utf8" },
        (error, stdout) => (error === null ? done(stdout.trim()) : fail(error)),
      ),
    );
    return { commit: selected, tree };
  }
  const { browserPayloadSourceCommit } = await import("../scripts/build-payload.mjs");
  return browserPayloadSourceCommit(REPOSITORY_ROOT);
}

/**
 * Builds `runtime`'s tree (`imageTree`) with its `boot.json`, reusing verified downloads from
 * `<cache>`. The tree is assembled in a sibling directory and renamed into place.
 */
export function buildImage(
  root: string = IMAGE_ROOT,
  cache: string = join(IMAGE_ROOT, "downloads"),
): Promise<ImageBootConfig> {
  return withImageLock(root, () => buildUnlocked(root, cache));
}

/**
 * Returns the immutable build for these pins and assembly sources. Build-cache packs retain
 * their provenance check; browser loading does not repeat it.
 */
export function ensureImage(
  root: string = IMAGE_ROOT,
): Promise<{ dir: string; boot: ImageBootConfig }> {
  const dir = imageTree(root);
  return withImageLock(root, async () => {
    const pins = await readPins();
    const sourceHash = await assemblySourceHash();
    const payloadSource = await payloadSourceCommit();
    const existing = await readFile(join(dir, BOOT_CONFIG), "utf8")
      .then((text) => JSON.parse(text) as ImageBootConfig)
      .catch(() => undefined);
    if (
      existing?.version === imageVersion(pins, sourceHash, payloadSource) &&
      (await packsIntact(dir, existing.packs)) &&
      (await stat(join(imageHostDist(existing.version, root), HOST_PRODUCER)).then(
        () => true,
        () => false,
      ))
    ) {
      return { dir, boot: existing };
    }
    return { dir, boot: await buildUnlocked(root, join(root, "downloads"), payloadSource) };
  });
}

/**
 * The browser image's version also names its payload's workspace snapshot commit, so a change to any
 * payload source rebuilds it and an unchanged tree reuses it.
 */
export function imageVersion(
  pins: ImagePins,
  sourceHash: string,
  payloadSource?: BrowserPayloadSourceCommit,
): string {
  return sha256Hex(
    JSON.stringify({
      assemblyRevision: IMAGE_ASSEMBLY_REVISION,
      assemblySourceHash: sourceHash,
      pins,
      ...(payloadSource === undefined ? {} : { payloadSource: payloadSource.commit }),
      ...(BROWSER_NODE_TRACE ? { browserNodeTrace: true } : {}),
    }),
  );
}

async function stageNpmPackage(
  staging: string,
  cache: string,
  name: string,
  pin: NpmPin,
  directory = "node_modules",
): Promise<void> {
  const archive = `${name.replace("/", "+")}-${pin.version}.tgz`;
  const bytes = await verifiedDownload(cache, archive, pin.url, integrityCheck(pin.integrity));
  const target = join(staging, directory, ...name.split("/"));
  await mkdir(target, { recursive: true });
  // Extract the verified bytes themselves, not the cache file they came from.
  await untar(bytes, target);
  await stagePinLicenses(target, name);
}

/** Stages every checked-in license text for pin `name` and the packages it bundles into `target`. */
export async function stagePinLicenses(target: string, name: string): Promise<void> {
  for (const path of PIN_LICENSES)
    if (path === name || path.startsWith(`${name}/node_modules/`))
      await stagePinLicense(join(target, path.slice(name.length)), path);
}

/** Copies the checked-in license text for `path` into its staged package directory `target`. */
export async function stagePinLicense(target: string, path: string): Promise<void> {
  await cp(join(REPOSITORY_ROOT, pinLicensePath(path)), join(target, "LICENSE"), {
    force: false,
    errorOnExist: true,
  });
}

async function buildUnlocked(
  root: string,
  cache: string,
  snapshot?: BrowserPayloadSourceCommit,
): Promise<ImageBootConfig> {
  const pins = await readPins();
  const sourceHash = await assemblySourceHash();
  const payloadSource = snapshot ?? (await payloadSourceCommit());
  const version = imageVersion(pins, sourceHash, payloadSource);
  await mkdir(cache, { recursive: true });
  const staging = await mkdtemp(join(root, "tree-staging-"));
  // Host producers run the release's unlowered modules; published beside the tree with it.
  const hostDist = join(root, `host-dist-staging-${globalThis.crypto.randomUUID()}`);
  try {
    for (const [name, pin] of Object.entries(pins.npm)) {
      await stageNpmPackage(staging, cache, name, pin);
    }
    let loweredPackages: Record<string, string> = {};
    const payload = await sourcePayload(cache, payloadSource);
    await untar(payload.bytes, staging, 0, false);
    const metadata = JSON.parse(
      await readFile(join(staging, "karst/release-metadata.json"), "utf8"),
    ) as {
      commit?: unknown;
      variant?: unknown;
    };
    if (metadata.commit !== payload.commit || metadata.variant !== payload.variant) {
      throw new TypeError("browser release differs from its source commit or variant");
    }
    let payloadFiles = (
      await Promise.all(
        ["karst", "starter"].map(async (root) =>
          (await listTree(join(staging, root))).map((path) => `${root}/${path}`),
        ),
      )
    ).flat();
    const payloadBuild: PayloadSource = {
      commit: payloadSource.commit,
      tree: payloadSource.tree,
      lockHash: payload.lockHash,
    };
    payloadFiles = await prunePayload(staging, payloadFiles);
    const removed = await stripImage(staging);
    payloadFiles = payloadFiles.filter((path) => !removed.has(path));
    // After the strip, so the export packages stay as published: a tab build reads them as an
    // install of the export would.
    for (const [name, pin] of Object.entries(pins.export))
      await stageNpmPackage(staging, cache, name, pin, EXPORT_PACKAGES_IMAGE_DIRECTORY);
    await cp(join(staging, "karst/dist"), hostDist, { recursive: true });
    // Keep the release-owned producer only in hostDist; drop the entries the image never runs.
    const dropped = [HOST_PRODUCER, ...BROWSER_UNSHIPPED_RELEASE_ENTRIES].map(
      (name) => `dist/${name}`,
    );
    for (const prefix of ["karst", "starter/node_modules/karst"]) {
      for (const path of dropped) await rm(join(staging, prefix, path));
    }
    payloadFiles = payloadFiles.filter(
      (path) => !dropped.some((tail) => path.endsWith(`/${tail}`)),
    );
    await stageBrowserNode(staging, cache);
    await mkdir(join(staging, "host"), { recursive: true });
    for (const name of [
      "image-service-worker.js",
      "image-pack-worker.js",
      "image-files.js",
      "module-route.js",
      "runtime-image.js",
    ]) {
      await cp(join(PACKAGE_ROOT, "web", name), join(staging, "host", name));
    }
    // `web/browser-layout.js` only re-exports this for the page; the image files import it directly.
    await cp(
      join(PACKAGE_ROOT, "../os/src/browser-layout.js"),
      join(staging, "host/browser-layout.js"),
    );
    {
      const epoxy = pins.epoxy;
      if (epoxy === undefined) throw new ImageBlockedError("epoxy pin is missing");
      await stageEpoxy(
        staging,
        () =>
          verifiedDownload(
            cache,
            `epoxy-tls-${epoxy.version}.tgz`,
            epoxy.url,
            integrityCheck(epoxy.integrity),
          ),
        (bytes, target) => untar(bytes, target),
      );
      // The separate-origin preview host and Service Worker helpers.
      await mkdir(join(staging, PREVIEW_ROOT), { recursive: true });
      for (const [name, contents] of await previewHostFiles(PREVIEW_HOST_MODULE)) {
        await writeFile(join(staging, PREVIEW_ROOT, name), contents);
      }
    }
    const providers = await buildBrowserProviderBundles(staging);
    const providerRoot = join(staging, "providers");
    await mkdir(providerRoot, { recursive: true });
    await Promise.all([
      writeFile(join(providerRoot, "lightning.cjs"), providers.lightning),
      writeFile(join(providerRoot, "esbuild.cjs"), providers.esbuild),
      writeFile(join(providerRoot, "oxide.cjs"), providers.oxide),
      writeFile(join(providerRoot, "oxide-worker.mjs"), providers.oxideWorker),
      writeFile(
        join(providerRoot, "pglite-worker.mjs"),
        await readFile(new URL("./pglite-worker.js", import.meta.url)),
      ),
      writeFile(join(providerRoot, "sqlite-worker.mjs"), providers.sqliteWorker),
    ]);
    // The browser runtime's lowered modules. In-place texts replace their originals only in the
    // packs (`substitutes`): staging keeps the release as Node would run it, for the host producers
    // and scans below. After every image file a Worker loads in place, so the manifest's CommonJS
    // scan (`dynamicImports`) sees them all; `module-runtime/` is staged later, and its files are
    // only copied into generations, never loaded where they lie.
    const { substitutes } = await lowerReleaseForBrowser(
      staging,
      await loweringEntries(staging),
      INSTALLED_RELEASE_COPIES,
    );
    loweredPackages = await loweredStarterPackages(
      staging,
      JSON.parse(await readFile(join(staging, BROWSER_MANIFEST), "utf8")).modules,
    );
    if ((await assemblySourceHash()) !== sourceHash) {
      throw new Error("image assembly sources changed while building");
    }
    const executableExclusions: string[] = [];
    for (const path of payloadFiles) {
      if (!path.startsWith("starter/node_modules/")) continue;
      if (((await stat(join(staging, path))).mode & 0o111) !== 0) {
        executableExclusions.push(`workspace/${path.slice("starter/".length)}`);
      }
    }
    const authority = browserRuntimeAuthorityManifest(
      { readinessMs: 240_000, probeMs: 60_000 },
      executableExclusions,
    );
    const settings: Omit<ImageBootConfig, "packs"> = {
      version,
      assemblyRevision: IMAGE_ASSEMBLY_REVISION,
      assemblySourceHash: sourceHash,
      pins,
      payloadSource: payloadBuild,
      loweredPackages,
      authority,
    };
    await produceModuleRuntime(root, staging, settings);
    await asciiImageJavaScript(staging, IMAGE_BUILT_DIRECTORIES);
    const files = await hashTree(staging, substitutes);
    const packs = await writePacks(
      staging,
      files,
      await piOnlyPackageDirectories(staging),
      substitutes,
    );
    const boot: ImageBootConfig = { ...settings, packs };
    await writeFile(join(staging, BOOT_CONFIG), `${JSON.stringify(boot)}\n`);
    // After the packs, so these copies stay out of them: the host serves these files. The view's
    // preloads read both directories.
    await Promise.all([
      produceHostFiles(version, staging, BROWSER_RELEASE_LIBRARY_DIR, "--produce-release-library"),
      produceHostFiles(version, staging, BROWSER_SHELL_ASSET_DIR, "--produce-shell-assets"),
    ]);
    await producePageView(staging);
    // Never publish inputs mixed with checkout edits.
    if ((await assemblySourceHash()) !== sourceHash)
      throw new Error("image assembly sources changed while building");
    const tree = imageTree(root);
    await rm(tree, { recursive: true, force: true });
    await rm(join(root, HOST_DIST), { recursive: true, force: true });
    await mkdir(join(root, HOST_DIST));
    await rename(hostDist, imageHostDist(version, root));
    await rename(staging, tree);
    return boot;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(hostDist, { recursive: true, force: true });
  }
}

/**
 * The module executor's runtime bundles, built once here instead of in every generation.
 * Each depends only on the release and the browser
 * context mode: every input resolves from `/runtime/karst`, which no session replaces. The
 * release's host child produces them as the service process's host would, on the image's esbuild-wasm and at the
 * paths the service process sees, into `module-runtime/` beside `boot.json`.
 */
async function produceModuleRuntime(
  root: string,
  staging: string,
  settings: Omit<ImageBootConfig, "packs">,
): Promise<void> {
  const out = await mkdtemp(join(root, "module-runtime-"));
  // The producer selects the profile from a boot config; the final one is written after the packs.
  await writeFile(join(staging, BOOT_CONFIG), JSON.stringify({ ...settings, packs: [] }));
  try {
    await runImageProducer(
      settings.version,
      ["--ro-bind", staging, "/runtime", "--bind", out, "/module-runtime"],
      "/runtime/karst",
      [
        "/runtime/karst/dist/project-service-host-child.js",
        "--project-service-child",
        "--produce-module-runtime",
        "/module-runtime",
      ],
    );
    await cp(out, join(staging, BROWSER_MODULE_RUNTIME_DIR), { recursive: true });
  } finally {
    await rm(join(staging, BOOT_CONFIG), { force: true });
    await rm(out, { recursive: true, force: true });
  }
}

/**
 * Release files the host serves outside the packs (`origins.ts`), written by the release itself into
 * `directory` of the tree: `--produce-release-library` writes every release library module as
 * `BROWSER_RELEASE_LIBRARY_DIR/b3-<hex>.js` (served at `/m/r/`) through its own decode of its frozen
 * partition and base library, so generated modules are included; `--produce-shell-assets` writes
 * every member of its frozen shell asset manifest as `BROWSER_SHELL_ASSET_DIR/<file>` (served at
 * `/__karst/project/shell/`). Each producer hashes every file against its URL.
 */
async function produceHostFiles(
  version: string,
  staging: string,
  directory: string,
  flag: "--produce-release-library" | "--produce-shell-assets",
): Promise<void> {
  const out = join(staging, directory);
  await mkdir(out);
  await runImageProducer(
    version,
    ["--ro-bind", staging, "/runtime", "--bind", out, "/out"],
    "/runtime/karst",
    [
      "/runtime/karst/dist/project-service-host-child.js",
      "--project-service-child",
      flag,
      "/runtime/karst",
      "/out",
    ],
  );
}

/**
 * The launcher view (`page-view-build.ts`) as `PAGE_VIEW_FILE`, outside the packs: the page loads
 * it from the host. The release library producer names what the view binds to in
 * `BROWSER_PAGE_VIEW_BINDINGS_FILE`, which is taken out of the served directory here. Beside the
 * view, `PAGE_VIEW_PRELOAD_FILE` names what the launcher document preloads for it.
 */
async function producePageView(staging: string): Promise<void> {
  const file = join(staging, BROWSER_RELEASE_LIBRARY_DIR, BROWSER_PAGE_VIEW_BINDINGS_FILE);
  const bindings = JSON.parse(await readFile(file, "utf8")) as PageViewBindings;
  await rm(file);
  const view = Buffer.from(
    asciiImageModule(Buffer.from(await buildPageView(bindings)).toString("utf8"), PAGE_VIEW_FILE),
  );
  await writeFile(join(staging, PAGE_VIEW_FILE), view);
  const preload = await pageViewPreload(
    view,
    bindings.stylesheets,
    join(staging, BROWSER_RELEASE_LIBRARY_DIR),
    join(staging, BROWSER_SHELL_ASSET_DIR),
  );
  await writeFile(join(staging, PAGE_VIEW_PRELOAD_FILE), `${JSON.stringify(preload)}\n`);
}

/**
 * The tree's directories whose JavaScript the image builds or copies itself (browser-node, epoxy, the
 * image Service Worker and preview files, the providers, the module runtime). The release and the
 * starter's installed release are written in ASCII by release assembly.
 */
const IMAGE_BUILT_DIRECTORIES = Object.freeze(["host", "providers", BROWSER_MODULE_RUNTIME_DIR]);

/**
 * `text` (the module at image path `path`) written in ASCII (`asciiJavaScript`): one non-ASCII
 * character makes V8 hold the whole source at two bytes per character in every tab. Non-ASCII the
 * pass leaves (a tagged template's raw text, JSX, a parse error) fails the build.
 */
export function asciiImageModule(text: string, path: string): string {
  const ascii = asciiJavaScript(text, path);
  const at = ascii.search(/[\u0080-\uffff]/);
  if (at !== -1)
    throw new TypeError(
      `${path} holds non-ASCII the pass cannot rewrite: ${JSON.stringify(ascii.slice(Math.max(0, at - 60), at + 10))}`,
    );
  return ascii;
}

/** Rewrites every `.js`, `.mjs` and `.cjs` file under `directories` of `staging` with `asciiImageModule`. */
export async function asciiImageJavaScript(
  staging: string,
  directories: readonly string[],
): Promise<void> {
  for (const directory of directories) {
    for (const path of await listTree(join(staging, directory))) {
      if (!/\.[mc]?js$/u.test(path)) continue;
      const file = join(staging, directory, path);
      const text = await readFile(file, "utf8");
      const ascii = asciiImageModule(text, `${directory}/${path}`);
      if (ascii !== text) await writeFile(file, ascii, "utf8");
    }
  }
}

/**
 * The starter packages a lowered module belongs to, by name to version: the package directory
 * after the path's last `node_modules/`. A name at two versions has no single release pin and
 * fails the build.
 */
export async function loweredStarterPackages(
  staging: string,
  modules: readonly string[],
): Promise<Record<string, string>> {
  const packages: Record<string, string> = {};
  const roots = new Set<string>();
  for (const path of modules) {
    if (!path.startsWith("starter/node_modules/")) continue;
    const at = path.lastIndexOf("node_modules/") + "node_modules/".length;
    const segments = path.slice(at).split("/");
    roots.add(
      path.slice(0, at) + segments.slice(0, segments[0]!.startsWith("@") ? 2 : 1).join("/"),
    );
  }
  for (const root of [...roots].sort()) {
    const { name, version } = JSON.parse(
      await readFile(join(staging, root, "package.json"), "utf8"),
    ) as { name: string; version: string };
    if (packages[name] !== undefined && packages[name] !== version) {
      throw new TypeError(
        `browser image lowers two versions of ${name}: ${packages[name]} and ${version}`,
      );
    }
    packages[name] = version;
  }
  return packages;
}

/**
 * The starter's installed `karst` is the image's release (the `karst` entry always means the
 * running release), so its `dist` is a copy of the release's. A process the session starts from
 * it, such as the Strada LSP server, runs the release's lowered modules while the image holds the
 * package, instead of lowering the release twice.
 */
const INSTALLED_RELEASE_COPIES = Object.freeze({
  "starter/node_modules/karst/dist/": "karst/dist/",
});

/**
 * browser runtime lowering roots: every top-level release module (the CLI, worker entries and
 * producers) and the modules the service process reaches only through a computed `import()`.
 */
async function loweringEntries(staging: string): Promise<string[]> {
  const release = (await readdir(join(staging, "karst/dist"), { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => `karst/dist/${entry.name}`);
  // `browser-sqlite` imports sqlite-wasm by a computed file URL.
  // Pi's installed library bundle, under /workspace where the late `agent` group installs it: the
  // Pi Worker imports it by a computed file URL.
  return [
    ...release.sort(),
    "node_modules/@sqlite.org/sqlite-wasm/dist/index.mjs",
    `starter/node_modules/${PI_PACKAGE}/dist/bundle/index.js`,
  ];
}

/**
 * Runs a release producer on the build host as the service process sees the image, under the browser profile of
 * image `version`. bwrap (bubblewrap, a build-host tool) starts from an empty root; `binds` mounts
 * the image at /runtime and the project at /workspace, the paths the service process sees. It has
 * no network unless `network` (the registry fetch of a starter's packages).
 */
export async function runImageProducer(
  version: string,
  binds: readonly string[],
  chdir: string,
  producer: readonly string[],
  network = false,
): Promise<void> {
  const node = await realpath(process.execPath);
  const nodeRoot = dirname(dirname(node));
  // `/etc/resolv.conf` is often a link out of `/etc` (systemd-resolved's stub under `/run`).
  const resolver = network ? await realpath("/etc/resolv.conf").catch(() => null) : null;
  await run("bwrap", [
    "--die-with-parent",
    "--unshare-all",
    ...(network ? ["--share-net"] : []),
    "--tmpfs",
    "/",
    "--ro-bind",
    "/usr",
    "/usr",
    "--ro-bind",
    "/etc",
    "/etc",
    ...(resolver === null ? [] : ["--ro-bind-try", resolver, resolver]),
    "--ro-bind-try",
    "/lib",
    "/lib",
    "--ro-bind-try",
    "/lib64",
    "/lib64",
    "--ro-bind-try",
    "/bin",
    "/bin",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--ro-bind",
    nodeRoot,
    nodeRoot,
    ...binds,
    "--clearenv",
    "--setenv",
    "HOME",
    "/tmp",
    "--setenv",
    "PATH",
    "/usr/bin",
    // The image's esbuild-wasm provider reads the browser global `self`, which the service process's realm has.
    "--setenv",
    "NODE_OPTIONS",
    "--import=data:text/javascript,globalThis.self=globalThis",
    "--setenv",
    "KARST_RUNTIME_PROFILE",
    "browser-runtime",
    "--setenv",
    "KARST_RUNTIME_BOOT_CONFIG",
    "/runtime/boot.json",
    "--setenv",
    "KARST_RUNTIME_IMAGE_VERSION",
    version,
    "--chdir",
    chdir,
    node,
    ...producer,
  ]);
}

export function run(command: string, args: readonly string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0 ? done() : fail(new Error(`${command} exited ${code}: ${stderr}`)),
    );
  });
}

const SOURCE_MAP = /\.(?:js|mjs|cjs|ts|mts|cts|css)\.map$/u;

/**
 * Drop payload files the sandbox never loads. Native executables cannot run in
 * the browser; source maps are not read at runtime. `paths` are image-relative.
 */
async function prunePayload(staging: string, paths: readonly string[]): Promise<string[]> {
  const kept: string[] = [];
  for (const path of paths) {
    const absolute = join(staging, path);
    if (SOURCE_MAP.test(path) || nativeExecutable(path, await readHead(absolute))) {
      await rm(absolute);
    } else {
      kept.push(path);
    }
  }
  return kept;
}

/**
 * Paths step 11 never changes: the starter's installed Karst (step 14 replaces it with the image's
 * own copy afterwards), the release's frozen browser assets, and its declared runtime file tree.
 */
const STRIP_PROTECTED = ["starter/node_modules/karst/", "karst/frozen/", "karst/dist/runtime/"];
/** Step 11 changes installed packages and the release's own build output, never authored files. */
const STRIPPED = (path: string): boolean =>
  path.includes("node_modules/") || path.startsWith("karst/dist/");
/**
 * Development-only files no runtime path reads. READMEs and other docs stay: Pi reads its own.
 * Pi's doc images are referenced only by `<img>` tags in that markdown (step 13).
 */
const STRIP_REMOVED = [
  /\.map$/u,
  /\/@earendil-works\/pi-coding-agent\/docs\/images\//u,
  // PGlite loads an extension bundle only when passed in its options; Karst passes none.
  /\/@electric-sql\/pglite\/dist\/pgcrypto\.tar\.gz$/u,
  // The extension build resolves icon imports to Lucide's `dist/source` files and the checker reads
  // `dist/types`; of `cjs` and `esm` only the entries stay, which an export's Lucide transform reads
  // in the Cloudflare tab build (`require.resolve`, then the `import` entry's icon list).
  /\/@lucide\/solid\/dist\/(?:cjs|esm)\/(?!lucide-solid\.m?js$)/u,
  /\.flow$/u,
  /(?<!\.d)\.(?:ts|mts|cts)$/u,
  /\.tsx$/u,
  /\/(?:CHANGELOG|HISTORY)(?:\.(?:md|markdown|txt))?$/iu,
];
/** A trailing inline source map: the last line of a script or stylesheet. */
const INLINE_MAP =
  /\n(?:\/\/[#@] sourceMappingURL=data:[^\n]*|\/\*[#@] sourceMappingURL=data:[^\n]*\*\/)\n?$/u;

/**
 * Remove files no runtime path reads and trailing inline source maps, across
 * the payload and the pinned npm packages, the starter's release tarball (only `karst
 * upgrade` reads it) and the starter's copy of the runtime archive (an export reads the release's,
 * `RUNTIME_ARCHIVE_IMAGE_PATH`). Runs before reference facts are prepared, so facts name the
 * stripped bytes. Returns the removed image paths.
 */
export async function stripImage(staging: string): Promise<Set<string>> {
  const removed = new Set<string>([
    "starter/.karst-release/karst.tgz",
    "starter/node_modules/karst/runtime/karst.tgz",
  ]);
  for (const path of removed) await rm(join(staging, path));
  for (const path of await listTree(staging)) {
    if (!STRIPPED(path) || STRIP_PROTECTED.some((prefix) => path.startsWith(prefix))) continue;
    if (STRIP_REMOVED.some((pattern) => pattern.test(path))) {
      await rm(join(staging, path));
      removed.add(path);
    } else if (/\.(?:[cm]?js|css)$/u.test(path)) {
      const source = await readFile(join(staging, path), "latin1");
      const map = INLINE_MAP.exec(source);
      if (map !== null)
        await writeFile(join(staging, path), `${source.slice(0, map.index)}\n`, "latin1");
    }
  }
  return removed;
}

async function readHead(path: string): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function nativeExecutable(path: string, head: Buffer): boolean {
  const magic = head.toString("hex");
  // ELF; 32- and 64-bit little-endian Mach-O; PE only where the name says so ("MZ" is two ASCII bytes).
  return (
    magic === "7f454c46" ||
    magic === "cefaedfe" ||
    magic === "cffaedfe" ||
    (magic.startsWith("4d5a") && /\.(?:node|exe|dll)$/u.test(path))
  );
}

/**
 * Distinct content is packed once with all of its paths in the archive directory. Build-time
 * hashes deduplicate contents and name the compressed packs; no verification catalog is shipped.
 * A path in `substitutes` packs those bytes instead of its staging file (`hashTree`).
 */
async function writePacks(
  staging: string,
  files: readonly ImageFile[],
  piOnly: ReadonlySet<string>,
  substitutes: ReadonlyMap<string, Buffer>,
): Promise<ImagePack[]> {
  // A content is late only when every path naming it is in the same late group.
  const groups = new Map<string, LateGroup | undefined>();
  const unique = new Map<string, ImageFile>();
  const paths = new Map<string, string[]>();
  for (const file of files) {
    const group = lateGroup(file.path, piOnly);
    const aliases = paths.get(file.sha256) ?? [];
    aliases.push(file.path);
    paths.set(file.sha256, aliases);
    if (!unique.has(file.sha256)) {
      unique.set(file.sha256, file);
      groups.set(file.sha256, group);
    } else if (groups.get(file.sha256) !== group) {
      groups.set(file.sha256, undefined);
    }
  }
  await mkdir(join(staging, "packs"));
  const raw: {
    bytes: Buffer;
    entries: { paths: string[]; offset: number; size: number }[];
    late: LateGroup | undefined;
  }[] = [];
  for (const late of [undefined, ...LATE_GROUPS]) {
    let chunks: Buffer[] = [];
    let entries: { paths: string[]; offset: number; size: number }[] = [];
    let size = 0;
    const flush = (): void => {
      if (entries.length === 0) return;
      const directory = Buffer.from(JSON.stringify(entries));
      const prefix = Buffer.alloc(4);
      prefix.writeUInt32LE(directory.length);
      raw.push({ bytes: Buffer.concat([prefix, directory, ...chunks]), entries, late });
      chunks = [];
      entries = [];
      size = 0;
    };
    for (const file of unique.values()) {
      if (groups.get(file.sha256) !== late) continue;
      if (size > 0 && size + file.size > PACK_TARGET_BYTES) flush();
      const bytes = substitutes.get(file.path) ?? (await readFile(join(staging, file.path)));
      entries.push({ paths: paths.get(file.sha256)!, offset: size, size: bytes.length });
      chunks.push(bytes);
      size += bytes.length;
    }
    flush();
  }
  // Packs compress concurrently on the libuv pool, each single-threaded. (Node 26's async
  // zstdCompress with nbWorkers 1 returns empty output for a 69 MB input.) A pack that does not
  // round-trip refuses the build.
  return Promise.all(
    raw.map(async ({ bytes: content, late }) => {
      const bytes = await compress(content, {
        params: { [zlib.ZSTD_c_compressionLevel]: PACK_ZSTD_LEVEL },
      });
      if (!(await decompress(bytes)).equals(content))
        throw new Error("image pack does not round-trip through zstd");
      const path = `packs/${sha256Hex(bytes)}.pack`;
      await writeFile(join(staging, path), bytes);
      return {
        path,
        size: bytes.length,
        encoding: "zstd" as const,
        rawSize: content.length,
        ...(late === undefined ? {} : { late }),
      };
    }),
  );
}

export type LateGroup = "agent" | "pglite" | "host" | "export";
const LATE_GROUPS: readonly LateGroup[] = ["agent", "pglite", "host", "export"];
/** The release's runtime-only `karst` archive, which only a native export reads (`export` group). */
export const RUNTIME_ARCHIVE_IMAGE_PATH = "karst/runtime/karst.tgz";
/** The stock packages of `ImagePins.export`, one directory per package name (`export` group). */
export const EXPORT_PACKAGES_IMAGE_DIRECTORY = "karst/runtime/node_modules";
/**
 * Step 15. `agent`: Pi's bundle and the packages only it loads, in both installed trees
 * (step 16: the payload keeps no other Pi build); the Pi Worker imports its library API after the
 * service process installed the group. `pglite`: PGlite's wasm, data and extension archives, which only
 * the PGlite Worker reads; the service process and the host child import PGlite's JS at start, so it stays. `host`:
 * host-only runtime assets fetched over HTTP; their packs are never fetched. `export`: the release's
 * runtime-only `karst` archive, which the service process reads when a project is exported, and
 * the stock packages a Cloudflare tab build reads (`ImagePins.export`).
 */
const AGENT_PACKAGE = /^(?:@earendil-works\/[^/]+|@silvia-odwyer\/[^/]+)$/u;
const PGLITE_LATE =
  /(?:^|\/)node_modules\/@electric-sql\/pglite\/dist\/[^/]+\.(?:wasm|data|tar\.gz)$/u;

/** `piOnly` holds installed package directories (`<root>/node_modules/<name>/`) only Pi reaches. */
export function lateGroup(
  path: string,
  piOnly: ReadonlySet<string> = new Set(),
): LateGroup | undefined {
  // A browser runtime lowered copy goes with its original.
  if (path.startsWith(`${BROWSER_ROOT}/starter/`))
    return lateGroup(path.slice(BROWSER_ROOT.length + 1), piOnly);
  // The page fetches host assets directly; no guest reads these packs.
  if (path.startsWith("host/")) return "host";
  if (path === RUNTIME_ARCHIVE_IMAGE_PATH || path.startsWith(`${EXPORT_PACKAGES_IMAGE_DIRECTORY}/`))
    return "export";
  if (PGLITE_LATE.test(path)) return "pglite";
  if (!path.startsWith("starter/node_modules/") && !path.startsWith("karst/node_modules/"))
    return undefined;
  const packages = [...path.matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)\//gu)];
  const innermost = packages.at(-1);
  if (innermost === undefined) return undefined;
  if (AGENT_PACKAGE.test(innermost[1]!)) return "agent";
  const directory = path.slice(0, innermost.index! + innermost[0].length);
  return piOnly.has(directory) ? "agent" : undefined;
}

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

/**
 * Installed package directories reachable from the starter's or the release's declared
 * dependencies only through Pi, by Node resolution over each package's dependencies,
 * optionalDependencies and peerDependencies. On the release side a package any runtime module
 * names as a specifier stays at boot, because the service process runs from that tree.
 */
async function piOnlyPackageDirectories(staging: string): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  let runtimeText: string | undefined;
  for (const root of ["starter", "karst"]) {
    const manifest = JSON.parse(
      await readFile(join(staging, root, "package.json"), "utf8"),
    ) as Record<string, unknown>;
    const declared = ["dependencies", "devDependencies", "optionalDependencies"].flatMap((field) =>
      Object.keys((manifest[field] ?? {}) as Record<string, string>),
    );
    const all = await installedClosure(staging, root, declared, undefined);
    const withoutPi = await installedClosure(staging, root, declared, PI_PACKAGE);
    for (const [directory, name] of all) {
      if (withoutPi.has(directory)) continue;
      if (root === "karst") {
        runtimeText ??= await runtimeModuleText(staging);
        if (
          new RegExp(
            `["'\`]${name.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&")}(?:/[^"'\`]*)?["'\`]`,
            "u",
          ).test(runtimeText)
        )
          continue;
      }
      found.add(directory);
    }
  }
  return found;
}

/** `<image dir>/` -> package name, for every installed package `declared` reaches. */
async function installedClosure(
  staging: string,
  root: string,
  declared: readonly string[],
  skipped: string | undefined,
): Promise<Map<string, string>> {
  const reached = new Map<string, string>();
  const queue = declared.map((name) => [root, name] as const);
  while (queue.length > 0) {
    const [from, name] = queue.pop()!;
    if (name === skipped) continue;
    let directory: string | undefined;
    for (let base = from; base === root || base.startsWith(`${root}/`); base = dirname(base)) {
      const candidate = `${base}/node_modules/${name}`;
      if (
        await stat(join(staging, candidate, "package.json")).then(
          () => true,
          () => false,
        )
      ) {
        directory = candidate;
        break;
      }
    }
    if (directory === undefined || reached.has(`${directory}/`)) continue;
    reached.set(`${directory}/`, name);
    const manifest = JSON.parse(
      await readFile(join(staging, directory, "package.json"), "utf8"),
    ) as Record<string, unknown>;
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const dependency of Object.keys((manifest[field] ?? {}) as Record<string, string>))
        queue.push([directory, dependency]);
    }
  }
  return reached;
}

/** Every runtime module the service process and its Workers run from the release: `karst/dist` and `providers`. */
async function runtimeModuleText(staging: string): Promise<string> {
  const parts: string[] = [];
  for (const directory of ["karst/dist", "providers"]) {
    for (const path of await listTree(join(staging, directory))) {
      if (/\.(?:m?js|cjs)$/u.test(path))
        parts.push(await readFile(join(staging, directory, path), "utf8"));
    }
  }
  return parts.join("\n");
}

async function packsIntact(dir: string, packs: readonly ImagePack[] | undefined): Promise<boolean> {
  if (packs === undefined) return false;
  for (const pack of packs) {
    const bytes = await readFile(join(dir, pack.path)).catch(() => undefined);
    if (bytes === undefined || `packs/${sha256Hex(bytes)}.pack` !== pack.path) return false;
  }
  return true;
}

/**
 * `ASSEMBLY_SOURCES`, then every file of the launcher view (`pageViewSourcePaths`), then
 * browser-node's build inputs (`browserNodeSourcePaths`).
 */
async function assemblySourceHash(): Promise<string> {
  const parts: Uint8Array[] = [];
  for (const path of [
    ...ASSEMBLY_SOURCES,
    ...(await pageViewSourcePaths()),
    ...(await browserNodeSourcePaths()),
  ]) {
    parts.push(
      Buffer.from(`${path}\0`),
      await readFile(join(REPOSITORY_ROOT, path)),
      Buffer.from("\0"),
    );
  }
  return sha256Hex(Buffer.concat(parts));
}

/**
 * Serializes builders and readers of one image root across processes. The lock file names its
 * owner's pid, so a lock left by a killed process is reclaimed instead of waited on.
 */
export async function withImageLock<T>(root: string, body: () => Promise<T>): Promise<T> {
  await mkdir(root, { recursive: true });
  const lock = join(root, ".lock");
  for (let attempt = 0; ; attempt++) {
    try {
      await writeFile(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = Number(await readFile(lock, "utf8").catch(() => ""));
      if (Number.isInteger(owner) && owner > 0 && !alive(owner)) {
        await rm(lock, { force: true });
        continue;
      }
      if (attempt > 1200)
        throw new Error(`image lock held by pid ${owner} for 10 minutes: ${lock}`);
      await new Promise((done) => setTimeout(done, 500));
    }
  }
  try {
    return await body();
  } finally {
    await rm(lock, { force: true });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function untar(bytes: Buffer, target: string, stripComponents = 1, gzip = true): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(
      "tar",
      [gzip ? "-xz" : "-x", "-C", target, `--strip-components=${stripComponents}`],
      {
        stdio: ["pipe", "ignore", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0 ? done() : fail(new Error(`tar exited ${code}: ${stderr}`)),
    );
    child.stdin.end(bytes);
  });
}

type Check = (bytes: Buffer) => string | undefined;

function sha256Check(expected: string): Check {
  return (bytes) => {
    const actual = sha256Hex(bytes);
    return actual === expected ? undefined : `sha256 ${actual}, pinned ${expected}`;
  };
}

/** A pinned npm integrity value; every pin is `sha512-<base64>`. */
function integrityCheck(expected: string): Check {
  return (bytes) => {
    const actual = sha512Integrity(bytes);
    return actual === expected ? undefined : `${actual}, pinned ${expected}`;
  };
}

const SOURCE_PAYLOAD_PREFIX = "browser-payload-source-";
const SOURCE_PAYLOAD_ARCHIVE = /^browser-payload-source-[0-9a-f]{64}\.tar(?:\.json)?$/u;
/** Release build units reused across source snapshots (`ReleaseBuildCache`); it prunes itself. */
const RELEASE_BUILD_CACHE = "release-build-cache";
/** The payload's prepared third-party installs, keyed by their inputs; it keeps one entry. */
const PAYLOAD_INSTALL_CACHE = "browser-payload-installs";

/**
 * The browser image's payload, built from the workspace snapshot commit
 * as the `browser` release variant. The build cache keeps only the latest snapshot's archive; its
 * receipt binds the archive bytes, which a later build checks before reusing them.
 */
async function sourcePayload(
  cache: string,
  source: BrowserPayloadSourceCommit,
): Promise<{ bytes: Buffer; commit: string; variant: "browser"; lockHash: string }> {
  const { browserPayloadToolchain, buildBrowserPayload } =
    await import("../scripts/build-payload.mjs");
  // A toolchain change can change payload bytes, so it names a different archive.
  const toolchain = await browserPayloadToolchain();
  const name = `${SOURCE_PAYLOAD_PREFIX}${sha256Hex(JSON.stringify({ commit: source.commit, variant: "browser", toolchain }))}.tar`;
  const path = join(cache, name);
  const accept = (bytes: Buffer, receipt: BrowserPayloadReceipt) => {
    if (
      receipt.schema !== "karst.browser-payload.v1" ||
      receipt.commit !== source.commit ||
      receipt.variant !== "browser" ||
      receipt.node !== toolchain.node ||
      receipt.npm !== toolchain.npm ||
      receipt.pnpm !== toolchain.pnpm
    )
      return undefined;
    return {
      bytes,
      commit: receipt.commit,
      variant: "browser" as const,
      lockHash: receipt.lockHash,
    };
  };
  // A cached archive may have changed since its build; a fresh one is the bytes its receipt hashed.
  const cached = await Promise.all([readFile(path), readFile(`${path}.json`, "utf8")]).then(
    ([bytes, text]) => {
      const receipt = JSON.parse(text) as BrowserPayloadReceipt;
      return sha256Check(receipt.sha256)(bytes) === undefined ? accept(bytes, receipt) : undefined;
    },
    () => undefined,
  );
  if (cached !== undefined) return cached;
  // A private directory, so the receipt names the final archive and no partial matches the prefix.
  const partial = await mkdtemp(join(cache, "payload-source-partial-"));
  const temporary = join(partial, name);
  try {
    const receipt = (await buildBrowserPayload({
      commit: source.commit,
      output: temporary,
      releaseBuildCache: join(cache, RELEASE_BUILD_CACHE),
      installCache: join(cache, PAYLOAD_INSTALL_CACHE),
    })) as BrowserPayloadReceipt;
    const built = accept(await readFile(temporary), receipt);
    if (built === undefined)
      throw new TypeError("browser payload built from source differs from its receipt");
    await rename(temporary, path);
    await rename(`${temporary}.json`, `${path}.json`);
    // Every source edit names a new archive; drop the superseded ones.
    for (const entry of await readdir(cache)) {
      if (SOURCE_PAYLOAD_ARCHIVE.test(entry) && entry !== name && entry !== `${name}.json`) {
        await rm(join(cache, entry), { force: true });
      }
    }
    return built;
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}

async function verifiedDownload(
  cache: string,
  name: string,
  url: string,
  check: Check,
): Promise<Buffer> {
  const path = join(cache, name);
  const cached = await readFile(path).catch(() => undefined);
  if (cached && check(cached) === undefined) return cached;
  let bytes: Buffer;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new ImageBlockedError(`download failed for ${url}: ${String(error)}`, { cause: error });
  }
  const mismatch = check(bytes);
  if (mismatch !== undefined) throw new ImageBlockedError(`${url}: ${mismatch}`);
  // Builders of different roots share the cache; a unique partial name keeps them from colliding.
  const partial = `${path}.${globalThis.crypto.randomUUID()}.partial`;
  await writeFile(partial, bytes);
  await rename(partial, path);
  return bytes;
}

/** Every file under `root`, relative and sorted; a link or special file refuses the build. */
async function listTree(root: string): Promise<string[]> {
  const paths: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) paths.push(relative(root, path).split(sep).join("/"));
      else throw new Error(`image entry is neither file nor directory: ${path}`);
    }
  }
  await walk(root);
  return paths.sort();
}

/** Every file under `root`, with a path in `substitutes` described by those bytes instead of its own. */
async function hashTree(
  root: string,
  substitutes: ReadonlyMap<string, Buffer>,
): Promise<ImageFile[]> {
  const files: ImageFile[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = relative(root, path).split(sep).join("/");
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const bytes = substitutes.get(name) ?? (await readFile(path));
        files.push({
          path: name,
          size: bytes.length,
          sha256: sha256Hex(bytes),
        });
      } else {
        throw new Error(`image entry is neither file nor directory: ${path}`);
      }
    }
  }
  await walk(root);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
