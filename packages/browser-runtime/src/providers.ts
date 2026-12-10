import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { BROWSER_RUNTIME_PROFILE, type BrowserRuntimeProfile } from "@karst/os/browser-profile";
import type { ClassScannerProvider, CssTransformProvider } from "@karst/style-engine";
import {
  discoverProjectCandidates,
  observeDocumentScans,
  type OxideScannerPort,
} from "@karst/style-engine/oxide-scanner";

export type BrowserBundlerProvider = Readonly<{ build: (typeof import("esbuild"))["build"] }>;
/** The class scanner, and Oxide's own `scanFiles` on a fresh scanner (the Cloudflare tab build's). */
export type BrowserClassScannerProvider = ClassScannerProvider &
  Readonly<{
    scanFiles(files: readonly { content: string; extension: string }[]): string[];
  }>;

type Role = "scanner" | "cssTransform" | "bundler";
type Selected = Readonly<{
  identity: string;
  provider: Promise<unknown>;
  close(): Promise<void>;
}>;

const require = createRequire(import.meta.url);
const selected = new Map<Role, Selected>();

/**
 * One process-scoped provider per role, initialized on its first call; concurrent callers share
 * the load and a failed load is retried by the next call. Every held provider belongs to one image.
 */
function selectedProvider<T>(
  role: Role,
  profile: BrowserRuntimeProfile,
  create: () => Promise<Readonly<{ provider: T; close(): void }>>,
): Promise<T> {
  const identity = `${profile.bootConfigPath}\0${profile.imageVersion}`;
  for (const held of selected.values()) {
    if (held.identity !== identity) {
      throw new TypeError("browser providers belong to a different selected image");
    }
  }
  const held = selected.get(role);
  if (held !== undefined) return held.provider as Promise<T>;
  const created = create();
  const entry: Selected = Object.freeze({
    identity,
    provider: created.then(
      (value) => value.provider,
      (error: unknown) => {
        if (selected.get(role) === entry) selected.delete(role);
        throw error;
      },
    ),
    close: async () => {
      const value = await created.catch(() => undefined);
      value?.close();
    },
  });
  selected.set(role, entry);
  return entry.provider as Promise<T>;
}

/** The selected image's Oxide class scanner (Oxide's wasm and its Worker). */
export function browserClassScannerProviderFor(
  profile: BrowserRuntimeProfile,
): Promise<BrowserClassScannerProvider> {
  return selectedProvider("scanner", profile, () => createClassScannerProvider(profile));
}

/** The selected image's lightningcss-wasm transform. */
export function browserCssTransformProviderFor(
  profile: BrowserRuntimeProfile,
): Promise<CssTransformProvider> {
  return selectedProvider("cssTransform", profile, () => createCssTransformProvider(profile));
}

/**
 * The selected image's esbuild-wasm bundler. esbuild-wasm initializes once per process, so a
 * process uses either this or `createBrowserBundlerProvider`.
 */
export function browserBundlerProviderFor(
  profile: BrowserRuntimeProfile,
): Promise<BrowserBundlerProvider> {
  return selectedProvider("bundler", profile, async () => {
    const created = await createBrowserBundlerProvider(profile);
    return { provider: created.bundlerProvider, close: created.close };
  });
}

/** Closes every provider this process selected, for a command that exits after its work. */
export async function closeBrowserWasmProviders(): Promise<void> {
  const held = [...selected.values()];
  selected.clear();
  for (const entry of held) await entry.close();
}

function checkedPackageVersion(root: string, name: string, version: string): void {
  const found = JSON.parse(
    readFileSync(join(root, "node_modules", name, "package.json"), "utf8"),
  ) as { version?: unknown };
  if (found.version !== version)
    throw new TypeError(`browser provider ${name} differs from selected profile`);
}

type BrowserEsbuild = {
  initialize(input: { wasmModule: WebAssembly.Module; worker: false }): Promise<void>;
  stop(): void;
  build: (typeof import("esbuild"))["build"];
};

function selectedProviderRoot(
  profile: BrowserRuntimeProfile,
  roles: readonly ("lightningcss" | "oxide" | "esbuild")[],
): string {
  if (profile.authority.profile !== BROWSER_RUNTIME_PROFILE) {
    throw new TypeError("browser provider construction requires the selected browser profile");
  }
  const root = dirname(profile.bootConfigPath);
  for (const role of roles) {
    const pin = profile.substitutePins[role];
    checkedPackageVersion(root, pin.name, pin.version);
  }
  return root;
}

async function initializedEsbuild(root: string): Promise<BrowserEsbuild> {
  const esbuild = require(join(root, "providers/esbuild.cjs")) as BrowserEsbuild;
  await esbuild.initialize({
    wasmModule: await WebAssembly.compile(
      readFileSync(join(root, "node_modules/esbuild-wasm/esbuild.wasm")),
    ),
    worker: false,
  });
  return esbuild;
}

/** esbuild-wasm's in-memory build, writing its output files when `write` is not false. */
function bundlerBuild(esbuild: BrowserEsbuild): (typeof import("esbuild"))["build"] {
  return (async (options: Parameters<typeof esbuild.build>[0]) => {
    const write = options.write !== false;
    if (write && options.outfile === undefined && options.outdir === undefined) {
      throw new TypeError("browser bundler requires outfile or outdir when write is enabled");
    }
    const result = await esbuild.build({ ...options, write: false });
    if (!write) return result;
    if (result.outputFiles === undefined || result.outputFiles.length === 0) {
      throw new TypeError("browser bundler produced no output files");
    }
    for (const file of result.outputFiles) {
      if (!isAbsolute(file.path))
        throw new TypeError("browser bundler output path is not absolute");
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.contents);
    }
    const { outputFiles: _outputFiles, ...written } = result;
    return written;
  }) as (typeof import("esbuild"))["build"];
}

/** Refuses a selected image whose esbuild pin differs from its installed package, without loading esbuild. */
export function checkBrowserBundlerPin(profile: BrowserRuntimeProfile): void {
  selectedProviderRoot(profile, ["esbuild"]);
}

/**
 * The selected image's esbuild-wasm bundler, without CSS transformation or class scanning.
 * Image producers and application hosts own this provider and close it after their work ends.
 * esbuild-wasm initializes once per process, so a process uses either this or `browserBundlerProviderFor`.
 */
export async function createBrowserBundlerProvider(profile: BrowserRuntimeProfile): Promise<
  Readonly<{
    bundlerProvider: BrowserBundlerProvider;
    close(): void;
  }>
> {
  const esbuild = await initializedEsbuild(selectedProviderRoot(profile, ["esbuild"]));
  return Object.freeze({
    bundlerProvider: Object.freeze({ build: bundlerBuild(esbuild) }),
    close: () => esbuild.stop(),
  });
}

async function createCssTransformProvider(
  profile: BrowserRuntimeProfile,
): Promise<Readonly<{ provider: CssTransformProvider; close(): void }>> {
  const root = selectedProviderRoot(profile, ["lightningcss"]);
  const lightning = require(join(root, "providers/lightning.cjs")) as {
    readonly Features: CssTransformProvider["features"];
    readonly transform: CssTransformProvider["transform"];
    default(input: Promise<Uint8Array>): Promise<unknown>;
  };
  await lightning.default(
    Promise.resolve(
      readFileSync(join(root, "node_modules/lightningcss-wasm/lightningcss_node.wasm")),
    ),
  );
  return Object.freeze({
    provider: Object.freeze({ features: lightning.Features, transform: lightning.transform }),
    close() {},
  });
}

async function createClassScannerProvider(
  profile: BrowserRuntimeProfile,
): Promise<Readonly<{ provider: BrowserClassScannerProvider; close(): void }>> {
  const root = selectedProviderRoot(profile, ["oxide"]);
  const workerUrl = self.URL.createObjectURL(
    new self.Blob([readFileSync(join(root, "providers/oxide-worker.mjs"))], {
      type: "text/javascript",
    }),
  );
  let oxide:
    | {
        Scanner: new (options: { sources: [] }) => OxideScannerPort;
        ready(): Promise<void>;
        dispose(): void;
      }
    | undefined;
  try {
    const oxideModule = require(join(root, "providers/oxide.cjs")) as {
      initialize(wasmBytes: Uint8Array, workerUrl: string): Promise<NonNullable<typeof oxide>>;
    };
    oxide = await oxideModule.initialize(
      readFileSync(
        join(
          root,
          "node_modules/@tailwindcss/oxide-wasm32-wasi/tailwindcss-oxide.wasm32-wasi.wasm",
        ),
      ),
      workerUrl,
    );
    await oxide.ready();
  } catch (error) {
    oxide?.dispose();
    self.URL.revokeObjectURL(workerUrl);
    throw error;
  }
  const selectedOxide = oxide;
  return Object.freeze({
    provider: Object.freeze({
      observeDocumentScans,
      discoverProjectCandidates: (input: unknown) =>
        discoverProjectCandidates(
          input,
          undefined,
          () => new selectedOxide.Scanner({ sources: [] }),
        ),
      scanFiles: (files: readonly { content: string; extension: string }[]) =>
        new selectedOxide.Scanner({ sources: [] }).scanFiles(files) as string[],
    }),
    close() {
      selectedOxide.dispose();
      self.URL.revokeObjectURL(workerUrl);
    },
  });
}
