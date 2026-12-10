#!/usr/bin/env node
/** Assemble the dist-only `karst` package. */
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { builtinModules, createRequire } from "node:module";
import { readFileSync } from "node:fs";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { gunzipSync } from "node:zlib";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import releaseInputs from "../release-input-census.json" with { type: "json" };
import { buildRuntimePackage } from "./build-runtime-package.mjs";
import { drizzleKitReleaseBundlePlugin } from "./drizzle-kit-release-bundle.mjs";
import { asciiJavaScript } from "../../../scripts/ascii-javascript.mjs";
import { cacheablePlugin, openReleaseBuildCache } from "./release-build-cache.mjs";
import { solidBuildTokensPlugin } from "./solid-build-tokens.mjs";
import {
  SPELLING_DATA_ATTRIBUTIONS,
  SPELLING_DATA_FILES,
  SPELLING_DATA_PACKAGES,
} from "../../classifier/src/spelling-data.ts";
import { PATCHED_PI_AGENT_LOOP_LINE } from "../../project-service/src/pi-library.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = resolve(HERE, "..");
export const REPO_ROOT = resolve(PACKAGE_ROOT, "../..");
const requireFromPackage = createRequire(join(PACKAGE_ROOT, "package.json"));
const { transformAsync } = requireFromPackage("@babel/core");
const solidPlugin = requireFromPackage("@solidjs/babel-plugin");
const typescriptPreset = requireFromPackage("@babel/preset-typescript");
const esbuild = requireFromPackage("esbuild");
const { build } = esbuild;
const ts = requireFromPackage("@typescript/typescript6");
// The release's pinned tsrs (TypeScript 7) emits release declarations; its CLI is the
// interface used here, so declaration texts are still parsed and relocated with the TypeScript 6
// API above.
const DECLARATION_COMPILER = requireFromPackage.resolve("tsrs/package.json");
const compare = (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right));
const sortedUnique = (values) => [...new Set(values)].sort(compare);
const SHA256 = /^sha256:[0-9a-f]{64}$/u;
const FULL_COMMIT = /^[0-9a-f]{40}$/u;
export const NODE_ESM_REQUIRE_BANNER = [
  "/* karst-node-esm-require */",
  'import { createRequire as __karstCreateRequire } from "node:module";',
  "const require = __karstCreateRequire(import.meta.url);",
].join("\n");
// Do not force the `import` condition globally: bundled CommonJS dependencies
// such as pg must retain their `require` export while ESM edges select `import`.
export const NODE_EXECUTABLE_CONDITIONS = Object.freeze(["node"]);
/** Release variants select the native Node or browser platform composition. */
const RELEASE_VARIANTS = new Set(["node", "browser"]);
const BROWSER_PLATFORM_ENTRY = join(REPO_ROOT, "packages/browser-runtime/src/platform.ts");
const BROWSER_CRYPTO_ENTRY = join(REPO_ROOT, "packages/crypto/src/browser.ts");
/** `@karst/crypto`'s Node binding: `hash-wasm` BLAKE3 and native `node:crypto`. */
const NODE_CRYPTO_BINDING = Object.freeze([
  "packages/crypto/src/node.ts",
  "packages/crypto/src/crypto-node.ts",
]);
const PI_LIBRARY_ENTRY = join(REPO_ROOT, "packages/project-service/src/pi-library.ts");
const BROWSER_PI_LIBRARY_ENTRY = join(
  REPO_ROOT,
  "packages/project-service/src/browser-pi-library.ts",
);
const PI_WORKER_PLATFORM_ENTRY = join(
  REPO_ROOT,
  "packages/project-service/src/pi-worker-platform.ts",
);
const BROWSER_PI_WORKER_PLATFORM_ENTRY = join(
  REPO_ROOT,
  "packages/project-service/src/browser-pi-worker-platform.ts",
);

/**
 * Browser executable builds redirect the platform composition, `@karst/crypto`, Pi's library loader
 * (the image's Pi bundle) and the Pi Worker's platform (its install and environment). The
 * crypto alias selects the package's browser binding at bundle time, where the Node conditions
 * would select `node.ts`: the sandbox then instantiates no `hash-wasm`, and the
 * package's own hashing does not go through browser-node's emulated `node:crypto`. The subpaths
 * release code imports are binding-neutral; a build that reaches the Node binding another way fails
 * `assertNoNodeCryptoBinding`. The image ships one Pi bundle, so the service process bundles no copy of Pi.
 */
export function browserPlatformAliasPlugin() {
  return {
    name: "karst-browser-platform-alias",
    setup(api) {
      api.onResolve({ filter: /^@karst\/os\/node$/ }, () => ({ path: BROWSER_PLATFORM_ENTRY }));
      browserCryptoAliasPlugin().setup(api);
      api.onResolve({ filter: /^\.\/pi-library\.js$/ }, (args) =>
        join(args.resolveDir, "pi-library.ts") === PI_LIBRARY_ENTRY
          ? { path: BROWSER_PI_LIBRARY_ENTRY }
          : undefined,
      );
      api.onResolve({ filter: /^\.\/pi-worker-platform\.js$/ }, (args) =>
        join(args.resolveDir, "pi-worker-platform.ts") === PI_WORKER_PLATFORM_ENTRY
          ? { path: BROWSER_PI_WORKER_PLATFORM_ENTRY }
          : undefined,
      );
      // The service process passes just-bash its own fetch (`agentBashFetchV1`), so just-bash's network layer and
      // its undici transport are never used there.
      justBashUnshippedPlugin(BROWSER_JUST_BASH_UNSHIPPED).setup(api);
      // browser-node's `AsyncLocalStorage` loses its store at an `await`, so auth requests take
      // turns over better-auth's single-threaded request state (`request-turns-browser.ts`).
      api.onResolve({ filter: /^\.\/request-turns\.js$/ }, (args) =>
        join(args.resolveDir, "request-turns.ts") === AUTH_REQUEST_TURNS
          ? { path: BROWSER_AUTH_REQUEST_TURNS }
          : undefined,
      );
      api.onResolve({ filter: /^@better-auth\/core\/async_hooks$/ }, async (args) => {
        if (args.pluginData === BROWSER_AUTH_ASYNC_HOOKS) return undefined;
        const node = await api.resolve(args.path, {
          kind: args.kind,
          importer: args.importer,
          resolveDir: args.resolveDir,
          pluginData: BROWSER_AUTH_ASYNC_HOOKS,
        });
        if (node.errors.length > 0) return { errors: node.errors };
        return { path: join(dirname(node.path), BROWSER_AUTH_ASYNC_HOOKS) };
      });
      // SMTP is refused on the browser runtime (KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED), so its transport never loads there.
      api.onResolve({ filter: /^nodemailer$/ }, ({ path }) => ({
        path,
        namespace: BROWSER_NO_SMTP_NAMESPACE,
      }));
      api.onLoad({ filter: /.*/, namespace: BROWSER_NO_SMTP_NAMESPACE }, () => ({
        contents:
          'throw new Error("SMTP mail is not available in the browser runtime (KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED)");\n',
        loader: "js",
      }));
    },
  };
}

const AUTH_REQUEST_TURNS = join(REPO_ROOT, "packages/auth/src/request-turns.ts");
const BROWSER_AUTH_REQUEST_TURNS = join(REPO_ROOT, "packages/auth/src/request-turns-browser.ts");
/** `@better-auth/core`'s `browser` and `edge` entry for `async_hooks`, beside its Node entry. */
const BROWSER_AUTH_ASYNC_HOOKS = "pure.index.mjs";
const BROWSER_NO_SMTP_NAMESPACE = "karst-browser-no-smtp";
const AUTH_SEAM = "packages/project-service/src/project-auth-module.ts";
const AUTH_INPUT =
  /^(?:\.\.\/)*packages\/auth\/|\/node_modules\/(?:better-auth|@better-auth\/[^/]+|nodemailer)\//u;

/**
 * A service with auth disabled loads no auth package: with the dynamic import in `project-auth-module.ts`
 * cut, which only an auth-enabled composition calls, no entry reaches one by any import.
 */
export function assertAuthLoadedLazily(metafile) {
  // esbuild also names a dynamic import's target as its chunk's `entryPoint`.
  const dynamicTargets = new Set(
    Object.values(metafile.inputs).flatMap((input) =>
      (input.imports ?? []).filter((row) => row.kind === "dynamic-import").map((row) => row.path),
    ),
  );
  const pending = Object.values(metafile.outputs)
    .flatMap((output) => output.entryPoint ?? [])
    .filter((path) => !dynamicTargets.has(path));
  const importedBy = new Map(pending.map((path) => [path, "entry"]));
  while (pending.length > 0) {
    const path = pending.pop();
    if (AUTH_INPUT.test(normalize(path))) {
      throw new TypeError(
        `${importedBy.get(path)} imports ${path}; auth packages load only through the dynamic ` +
          `import in ${AUTH_SEAM}`,
      );
    }
    const seam = normalize(path).endsWith(AUTH_SEAM);
    for (const row of metafile.inputs[path]?.imports ?? []) {
      if (seam && row.kind === "dynamic-import" && AUTH_INPUT.test(normalize(row.path))) continue;
      if (importedBy.has(row.path)) continue;
      importedBy.set(row.path, path);
      pending.push(row.path);
    }
  }
}

/**
 * `@better-auth/core` imports `@opentelemetry/api` inside a `try` and otherwise uses its own no-op
 * tracer. Bundled, that import selects the package's CommonJS entry, whose dynamic-import namespace
 * holds only `default`: the library then reads `trace` and `SpanStatusCode` as undefined and answers
 * every request 500. The release ships a module that throws, which selects the no-op tracer.
 */
export function betterAuthNoTracerPlugin() {
  const namespace = "karst-release-better-auth-no-tracer";
  return {
    name: namespace,
    setup(api) {
      api.onResolve({ filter: /^@opentelemetry\/api$/ }, (args) =>
        /\/node_modules\/@better-auth\/core\//u.test(normalize(args.importer))
          ? { path: args.path, namespace }
          : undefined,
      );
      api.onLoad({ filter: /.*/, namespace }, () => ({
        contents: 'throw new Error("@opentelemetry/api is not shipped in the Karst release");\n',
        loader: "js",
      }));
    },
  };
}

/**
 * Packages just-bash imports only for what the agent bash runner does not use, by package and
 * the use. just-bash 3.6.1 loads each by its own import when that use starts: its native
 * compressors (`tar --xz`/`--zstd`, addons whose builds pnpm denies), `js-exec` and `sqlite3`
 * (unregistered commands). The release bundles a module that throws instead, so the use fails
 * naming the package rather than bundling dead code (`run` alone is 1.1 MB).
 */
const JUST_BASH_UNSHIPPED = Object.freeze({
  "node-liblzma": "tar --xz",
  "@mongodb-js/zstd": "tar --zstd",
  run: "js-exec",
  "sql.js": "sqlite3",
});
/**
 * just-bash's own network layer (`createSecureFetch`): its module evaluation imports it and keeps
 * a failure for the first request without a host `fetch`.
 */
const BROWSER_JUST_BASH_UNSHIPPED = Object.freeze({ "guarded-fetch": "network layer" });
const JUST_BASH_IMPORTER = /\/node_modules\/just-bash\//u;

export function justBashUnshippedPlugin(unshipped = JUST_BASH_UNSHIPPED) {
  const names = Object.keys(unshipped);
  const filter = new RegExp(`^(?:${names.map((name) => name.replaceAll(".", "\\.")).join("|")})$`);
  const namespace = "karst-release-just-bash-unshipped";
  return {
    name: namespace,
    setup(api) {
      api.onResolve({ filter }, (args) =>
        JUST_BASH_IMPORTER.test(args.importer) ? { path: args.path, namespace } : undefined,
      );
      api.onLoad({ filter: /.*/, namespace }, (args) =>
        unshipped[args.path] === undefined
          ? undefined
          : {
              contents: `throw new Error(${JSON.stringify(
                `${args.path} is not shipped in the Karst release ` +
                  `(just-bash ${unshipped[args.path]})`,
              )});\n`,
              loader: "js",
            },
      );
    },
  };
}

/** The crypto alias alone, for the browser release's project exports that resolve Node conditions. */
export function browserCryptoAliasPlugin() {
  return {
    name: "karst-browser-crypto-alias",
    setup(api) {
      api.onResolve({ filter: /^@karst\/crypto$/ }, () => ({ path: BROWSER_CRYPTO_ENTRY }));
    },
  };
}

/**
 * The aliases match imports by exact name, so a renamed package makes one match nothing and the
 * browser executables bundle the native Node platform, which the browser runtime refuses at run
 * time, or the Node crypto binding, which runs but instantiates `hash-wasm` in the sandbox.
 */
export function assertBrowserPlatformBundled(metafile) {
  const inputs = Object.keys(metafile.inputs).map(normalize);
  for (const [entry, specifier] of [
    [BROWSER_PLATFORM_ENTRY, "@karst/os/node"],
    [BROWSER_CRYPTO_ENTRY, "@karst/crypto"],
  ]) {
    if (!inputs.includes(normalize(relative(REPO_ROOT, entry)))) {
      throw new TypeError(
        `browser executables do not bundle ${normalize(relative(REPO_ROOT, entry))}; ` +
          `browserPlatformAliasPlugin matched no ${specifier} import`,
      );
    }
  }
  assertNoNodeCryptoBinding("browser executables", metafile);
  // Either auth alias matching nothing leaves a request's state to an `AsyncLocalStorage` that
  // drops it at the first `await`.
  const auth = inputs.filter((path) => AUTH_INPUT.test(path));
  for (const [selected, replaced, owner] of [
    [
      normalize(relative(REPO_ROOT, BROWSER_AUTH_REQUEST_TURNS)),
      normalize(relative(REPO_ROOT, AUTH_REQUEST_TURNS)),
      "the auth request turns",
    ],
    [
      `/dist/async_hooks/${BROWSER_AUTH_ASYNC_HOOKS}`,
      "/dist/async_hooks/index.mjs",
      "@better-auth/core/async_hooks",
    ],
  ]) {
    if (
      !auth.some((path) => path.endsWith(selected)) ||
      auth.some((path) => path.endsWith(replaced))
    ) {
      throw new TypeError(`browser executables do not select the browser entry of ${owner}`);
    }
  }
}

/** A browser build that reaches the Node crypto binding by another path (a subpath import) fails. */
export function assertNoNodeCryptoBinding(owner, metafile) {
  const inputs = Object.keys(metafile.inputs).map(normalize);
  const reached = inputs.filter(
    (path) => NODE_CRYPTO_BINDING.includes(path) || /(?:^|\/)node_modules\/hash-wasm\//u.test(path),
  );
  if (reached.length > 0)
    throw new TypeError(`Node crypto binding in ${owner}: ${reached.join(", ")}`);
}

const NODE_RUNTIME_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const FORBIDDEN_STAGE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".map", ".tsbuildinfo"]);
const FORBIDDEN_STAGE_SEGMENTS = new Set([
  "test",
  "tests",
  "fixture",
  "fixtures",
  "demo",
  "demos",
  "held",
  "quarantine",
]);
const PEER_NAMES = new Set(["solid-js", "@solidjs/web"]);
/** Its server render reads the release's one set of Lucide assets (`buildLucideAssets`). */
const LUCIDE_PACKAGE = "@lucide/solid";
/**
 * drizzle-orm entries the release builds once into `dist/drizzle/`. Executables import
 * them through the package's `#drizzle-orm` subpath imports, so every isolate that loads Karst
 * code holds one drizzle instance and Node never consults drizzle-orm's 290 KB manifest.
 */
export const SHARED_DRIZZLE_ORM_ENTRIES = Object.freeze([
  "_relations",
  "casing",
  "index",
  "node-postgres",
  // The codecs alone, without the driver's pg import (a PGlite service process never loads pg).
  "node-postgres/codecs",
  // SQLite's codecs carry no driver either, and the host loads these only on a SQLite database.
  "node-sqlite/codecs",
  "pg-core",
  "pg-proxy",
  "sqlite-core",
  "sqlite-proxy",
  "version",
]);
const SHARED_DRIZZLE_ORM_DIRECTORY = "dist/drizzle";
const PLATFORM_IMPORTS = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

function sha256(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function normalize(path) {
  return path.replaceAll("\\", "/");
}

function packageName(specifier) {
  return specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
}

function exactMap(rows) {
  return Object.fromEntries(
    [...rows]
      .sort((left, right) => compare(left.name, right.name))
      .map(({ name, version }) => [name, version]),
  );
}

export function releaseVersion(commit) {
  if (!FULL_COMMIT.test(commit))
    throw new TypeError("release commit must be a full lowercase git commit");
  return `0.0.0-dev.g${commit}`;
}

export function isSupportedNodeRuntimeVersion(value) {
  const match = NODE_RUNTIME_VERSION.exec(value);
  if (match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major === 26 || (major === 24 && minor >= 15);
}

function sharedDrizzleOrmEntry(specifier) {
  if (specifier === "drizzle-orm" || specifier === "#drizzle-orm") return "index";
  const match = /^#?drizzle-orm\/(.+)$/u.exec(specifier);
  return match !== null && match[1] !== "index" && SHARED_DRIZZLE_ORM_ENTRIES.includes(match[1])
    ? match[1]
    : undefined;
}

function isSharedDrizzleOrmImport(specifier) {
  return specifier.startsWith("#drizzle-orm") && sharedDrizzleOrmEntry(specifier) !== undefined;
}

export function sharedDrizzleOrmImports() {
  return Object.freeze({
    "#drizzle-orm": `./${SHARED_DRIZZLE_ORM_DIRECTORY}/index.js`,
    "#drizzle-orm/*": `./${SHARED_DRIZZLE_ORM_DIRECTORY}/*.js`,
  });
}

/** The release package's `#…` imports: shared drizzle-orm, the spell-check data and TypeScript. */
export function releasePackageImports() {
  return Object.freeze({
    ...sharedDrizzleOrmImports(),
    "#karst-spelling/*": `./${SPELLING_DATA_DIRECTORY}/*`,
    [RELEASE_TYPESCRIPT_IMPORT]: `./${RELEASE_TYPESCRIPT_DIRECTORY}/lib/typescript.js`,
  });
}

/**
 * The release's only TypeScript: the workspace's patched `typescript` (the `@typescript/typescript6`
 * shim's), copied into `dist/typescript/`. Karst's executables require it through the package's
 * `#karst-typescript` import, and the Strada checker loads it as its compiler directory; the release
 * declares no TypeScript package, so no install, npm's included, can substitute the registry's
 * unpatched bytes. The copy holds the files that load and that `getDefaultLibFilePath` reads beside
 * it: the manifest, which keeps it CommonJS, the licence and third-party notice,
 * `lib/typescript.js` and the `lib/lib.*.d.ts` declarations.
 */
const RELEASE_TYPESCRIPT_DIRECTORY = "dist/typescript";
const RELEASE_TYPESCRIPT_IMPORT = "#karst-typescript";
/** `patches/typescript@6.0.3.patch`'s scanner line (microsoft/TypeScript#63581). */
export const PATCHED_JSDOC_SCANNER_LOOP =
  "while (pos < end && (isIdentifierPart(char = codePointUnchecked(pos), languageVersion) || char === 45 /* minus */)) pos += charSize(char);";

/** The workspace's patched `typescript` package directory, which the release copies. */
function releaseTypeScriptSource() {
  return dirname(
    createRequire(requireFromPackage.resolve("@typescript/typescript6")).resolve(
      "typescript/package.json",
    ),
  );
}

/** Copies the patched TypeScript into `root`; a copy without the scanner patch fails. */
export async function copyReleaseTypeScript(root) {
  const source = releaseTypeScriptSource();
  const output = join(root, RELEASE_TYPESCRIPT_DIRECTORY);
  await mkdir(join(output, "lib"), { recursive: true });
  const compiler = await readFile(join(source, "lib/typescript.js"), "utf8");
  if (!compiler.includes(PATCHED_JSDOC_SCANNER_LOOP))
    throw new TypeError(
      `${source} lacks patches/typescript@6.0.3.patch: its JSDoc scanner hangs on a name ending in "-"`,
    );
  await writeFile(join(output, "lib/typescript.js"), compiler);
  const declarations = (await readdir(join(source, "lib"))).filter((name) =>
    /^lib\..*\.d\.ts$|^lib\.d\.ts$/u.test(name),
  );
  for (const path of [
    "package.json",
    "LICENSE.txt",
    "ThirdPartyNoticeText.txt",
    ...declarations.map((name) => `lib/${name}`),
  ])
    await copyFile(join(source, path), join(output, path));
}

/**
 * Pi's agent loop with `patches/@earendil-works__pi-agent-core@1.7.0.patch` (D48), copied with its
 * package manifest into `dist/pi-agent-core/`. An install that did not apply the patch (npm applies
 * no `patchedDependencies`) loads it in place of the installed module (`pi-library.ts`
 * `loadPatchedPiAgentLoop`).
 */
const RELEASE_PI_AGENT_LOOP_DIRECTORY = "dist/pi-agent-core";

/**
 * Pi's licence: the `earendil-works/pi` repository's `LICENSE` at 1.7.0. `@earendil-works/pi-agent-core`
 * ships none (its manifest says MIT), and the release copies its `dist/agent-loop.js`.
 */
const PI_LICENSE = `MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** Attribution the release notices carry beside a package's licence files, by package name. */
const NOTICE_ATTRIBUTIONS = Object.freeze({
  ...SPELLING_DATA_ATTRIBUTIONS,
  "@earendil-works/pi-agent-core": PI_LICENSE,
});

/** Copies the workspace's patched Pi agent loop into `root`; a copy without the patch fails. */
export async function copyReleasePiAgentLoop(root) {
  const pi = await realpath(
    join(REPO_ROOT, "packages/project-service/node_modules/@earendil-works/pi-coding-agent"),
  );
  const source = dirname(
    createRequire(join(pi, "package.json")).resolve("@earendil-works/pi-agent-core/package.json"),
  );
  const loop = await readFile(join(source, "dist/agent-loop.js"), "utf8");
  if (!loop.includes(PATCHED_PI_AGENT_LOOP_LINE))
    throw new TypeError(`${source} lacks patches/@earendil-works__pi-agent-core@1.7.0.patch`);
  const output = join(root, RELEASE_PI_AGENT_LOOP_DIRECTORY);
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "agent-loop.js"), loop);
  await copyFile(join(source, "package.json"), join(output, "package.json"));
}

/**
 * The classifier spell check's English data (`packages/classifier/src/spelling-data.ts`): exactly
 * the listed files of its `@cspell/dict-*` packages, gunzipped into `dist/spelling/` and reached
 * through the package's `#karst-spelling/*` import. Only the first spell check reads them.
 */
const SPELLING_DATA_DIRECTORY = "dist/spelling";
const requireFromClassifier = createRequire(join(REPO_ROOT, "packages/classifier/package.json"));

function spellingDataPackageRoot(name) {
  return dirname(requireFromClassifier.resolve(`${name}/cspell-ext.json`));
}

export async function copySpellingData(staging) {
  await mkdir(join(staging, SPELLING_DATA_DIRECTORY), { recursive: true });
  for (const file of SPELLING_DATA_FILES) {
    const bytes = await readFile(join(spellingDataPackageRoot(file.package), file.path));
    await writeFile(
      join(staging, SPELLING_DATA_DIRECTORY, file.name),
      file.gzip === true ? gunzipSync(bytes) : bytes,
    );
  }
}

/**
 * Starters are data (`packages/catalog/src/starters.ts`): each checkout starter's `src/`, and its
 * `starter.json` and `public/` when present, are copied to `starters/<name>/`, which `karst create`
 * reads. Their TypeScript is project source.
 */
const STARTERS_DIRECTORY = "starters";
const CHECKOUT_STARTERS = join(REPO_ROOT, "packages/catalog/starters");
const STARTER_NAME = /^[a-z0-9][a-z0-9-]*$/u;
/** The entries of a starter `readStarter` reads. */
const STARTER_ENTRIES = new Set(["src", "starter.json", "public"]);
/**
 * The only release files under `starters/`: starter sources, which are TypeScript and CSS by
 * design, a starter's manifest and its `public/` assets, whose bytes project admission types.
 */
const STARTER_SOURCE_FILE =
  /^starters\/[a-z0-9][a-z0-9-]*\/(?:src\/(?:[^/]+\/)*[^/]+\.(?:ts|tsx|css)|starter\.json|public\/(?:[^/]+\/)*[^/]+)$/u;

/** The checkout's starter names: every directory of `packages/catalog/starters`. */
async function starterNames() {
  const names = [];
  for (const entry of await readdir(CHECKOUT_STARTERS, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!STARTER_NAME.test(entry.name))
      throw new TypeError(`invalid starter directory name: ${entry.name}`);
    names.push(entry.name);
  }
  return names;
}

export async function copyStarters(staging) {
  for (const name of await starterNames()) {
    for (const entry of await readdir(join(CHECKOUT_STARTERS, name))) {
      if (!STARTER_ENTRIES.has(entry)) continue;
      await cp(
        join(CHECKOUT_STARTERS, name, entry),
        join(staging, STARTERS_DIRECTORY, name, entry),
        {
          recursive: true,
          errorOnExist: true,
          force: false,
        },
      );
    }
  }
}

/** Route every drizzle-orm import of an executable build to the shared release entries. */
export function sharedDrizzleOrmPlugin() {
  return {
    name: "karst-release-shared-drizzle-orm",
    setup(api) {
      api.onResolve({ filter: /^drizzle-orm(?:\/.*)?$/ }, (args) => {
        const entry = sharedDrizzleOrmEntry(args.path);
        if (entry === undefined) {
          throw new TypeError(
            `release imports drizzle-orm entry ${args.path} outside the shared roster`,
          );
        }
        return {
          path: entry === "index" ? "#drizzle-orm" : `#drizzle-orm/${entry}`,
          external: true,
        };
      });
    },
  };
}

async function buildSharedDrizzleOrm(staging, census, cache) {
  const drizzle = census.exactInstalledDependencies.find((row) => row.name === "drizzle-orm");
  if (drizzle === undefined)
    throw new TypeError("release inputs are missing the exact drizzle-orm dependency");
  const external = new Set(census.exactInstalledDependencies.map((row) => row.name));
  external.delete("drizzle-orm");
  const result = await releaseBuild(cache, "shared-drizzle-orm", {
    absWorkingDir: REPO_ROOT,
    entryPoints: SHARED_DRIZZLE_ORM_ENTRIES.map((entry) => ({
      in: `karst-drizzle-orm:${entry}`,
      out: entry,
    })),
    outdir: join(staging, SHARED_DRIZZLE_ORM_DIRECTORY),
    chunkNames: "[name]-[hash]",
    splitting: true,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: NODE_EXECUTABLE_CONDITIONS,
    legalComments: "none",
    minifyWhitespace: true,
    sourcemap: false,
    metafile: true,
    plugins: [
      cacheablePlugin(
        {
          name: "karst-release-drizzle-orm-entries",
          setup(api) {
            api.onResolve({ filter: /^karst-drizzle-orm:/ }, (args) => ({
              path: args.path.slice("karst-drizzle-orm:".length),
              namespace: "karst-drizzle-orm",
            }));
            api.onLoad({ filter: /.*/, namespace: "karst-drizzle-orm" }, (args) => ({
              contents: `export * from ${JSON.stringify(args.path === "index" ? "drizzle-orm" : `drizzle-orm/${args.path}`)};\n`,
              resolveDir: PACKAGE_ROOT,
              loader: "js",
            }));
            api.onResolve({ filter: /^[^./]/ }, (args) => {
              if (PLATFORM_IMPORTS.has(args.path) || external.has(packageName(args.path))) {
                return { path: args.path, external: true };
              }
              if (packageName(args.path) !== "drizzle-orm") {
                throw new TypeError(
                  `shared drizzle-orm build reaches undeclared package ${args.path}`,
                );
              }
              return undefined;
            });
          },
        },
        { external: [...external].sort() },
      ),
    ],
  });
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input.startsWith("karst-drizzle-orm:")) continue;
    const version = /drizzle-orm@([^/_]+)/u.exec(normalize(input))?.[1];
    if (version !== drizzle.version) {
      throw new TypeError(
        `shared drizzle-orm build read ${input} outside drizzle-orm@${drizzle.version}`,
      );
    }
  }
  return result.metafile;
}

/** `karst/catalog/theme.css`: the catalog theme a project imports after `tailwindcss`. */
export const CATALOG_THEME = Object.freeze({
  specifier: "karst/catalog/theme.css",
  source: "packages/catalog/src/theme.css",
  output: "dist/catalog/theme.css",
});

/**
 * `karst/catalog/themes/<id>.css`: the catalog themes (`scripts/gen-catalog-themes.mts`), which a
 * project imports after the catalog theme. Exported as one subpath pattern.
 */
export const CATALOG_THEMES = Object.freeze({
  pattern: "./catalog/themes/*.css",
  source: "packages/catalog/src/themes",
  output: "dist/catalog/themes",
});

/** Copy the catalog themes byte for byte into `root`'s `dist/catalog/themes/`. */
export async function copyCatalogThemes(root) {
  const output = join(root, CATALOG_THEMES.output);
  await mkdir(output, { recursive: true });
  const names = (await readdir(join(REPO_ROOT, CATALOG_THEMES.source))).filter((name) =>
    name.endsWith(".css"),
  );
  if (names.length === 0) throw new TypeError("the catalog has no themes to release");
  for (const name of names)
    await copyFile(join(REPO_ROOT, CATALOG_THEMES.source, name), join(output, name));
}

export function createDistManifest(census, commit, files, catalogEffectfulFiles) {
  const version = releaseVersion(commit);
  const peers = census.exactInstalledDependencies.filter((row) => PEER_NAMES.has(row.name));
  if (
    peers.length !== PEER_NAMES.size ||
    peers.some((row) => row.rule !== "emitted-public-js-or-type-reference")
  ) {
    throw new TypeError("release inputs do not contain the exact Solid peer roster");
  }
  const dependencies = census.exactInstalledDependencies.filter(
    (row) => !PEER_NAMES.has(row.name) && row.name !== "drizzle-kit",
  );
  const exports = Object.fromEntries(
    census.projectExports.map((row) => [
      `./${row.specifier.slice("karst/".length)}`,
      Object.freeze({
        types: `./${row.declarations}`,
        // A server variant (`karst/helm`) is what an SSR server render resolves
        // under Node's conditions; the browser ecosystem bundle's conditions never select it.
        ...(row.server === undefined ? {} : { node: `./${row.server.output}` }),
        import: `./${row.output}`,
      }),
    ]),
  );
  // CSS-aware bundlers (Vite with Tailwind) resolve `style`; Karst and Node resolve `default`.
  exports[`./${CATALOG_THEME.specifier.slice("karst/".length)}`] = Object.freeze({
    style: `./${CATALOG_THEME.output}`,
    default: `./${CATALOG_THEME.output}`,
  });
  exports[CATALOG_THEMES.pattern] = Object.freeze({
    style: `./${CATALOG_THEMES.output}/*.css`,
    default: `./${CATALOG_THEMES.output}/*.css`,
  });
  return {
    name: "karst",
    version,
    private: false,
    type: "module",
    license: "AGPL-3.0-only",
    bin: Object.fromEntries(
      Object.entries(census.packageShape.bin).map(([name, path]) => [name, `./${path}`]),
    ),
    exports,
    imports: releasePackageImports(),
    // The staging holds only release files, so top-level names select the same set; npm pack
    // matches every file against every pattern, and a per-file list made packing take ~30 s.
    files: sortedUnique(files.map((path) => path.split("/")[0])),
    ...(catalogEffectfulFiles === undefined
      ? {}
      : {
          sideEffects: sortedUnique([
            ...files.filter((path) => !path.startsWith("dist/catalog/")),
            ...catalogEffectfulFiles,
          ]).map((path) => `./${path}`),
        }),
    dependencies: exactMap(dependencies.filter((row) => row.optional !== true)),
    // A native addon its dependents run without: an install where it cannot build still succeeds.
    optionalDependencies: exactMap(dependencies.filter((row) => row.optional === true)),
    peerDependencies: exactMap(peers),
    engines: { node: ">=24.15.0 <25 || 26.x" },
  };
}

export function assertOutputImports(imports, declaredDependencies) {
  const declared = new Set(Object.keys(declaredDependencies));
  const failures = [];
  for (const specifier of sortedUnique(imports)) {
    if (
      PLATFORM_IMPORTS.has(specifier) ||
      isSharedDrizzleOrmImport(specifier) ||
      specifier === RELEASE_TYPESCRIPT_IMPORT
    )
      continue;
    if (specifier.startsWith("@karst/")) {
      failures.push(`external private workspace import ${specifier}`);
      continue;
    }
    const name = packageName(specifier);
    if (!declared.has(name)) failures.push(`undeclared external import ${specifier}`);
  }
  if (failures.length > 0) throw new TypeError(failures.join("; "));
}

export function assertRuntimeExportRoster(specifier, expected, actual) {
  const wanted = sortedUnique(expected);
  const found = sortedUnique(actual);
  if (JSON.stringify(wanted) !== JSON.stringify(found)) {
    throw new TypeError(
      `${specifier} runtime exports drifted: expected ${wanted.join(",")}; found ${found.join(",")}`,
    );
  }
}

/**
 * Rewrites each JavaScript file in `files` (paths relative to the repository root) in place with
 * {@link asciiJavaScript} and refuses one that is still not ASCII: V8 would hold its whole source
 * at two bytes per character.
 */
export async function asciiJavaScriptFiles(files) {
  await Promise.all(
    files
      .filter((path) => /\.m?js$/u.test(path))
      .map(async (path) => {
        const file = resolve(REPO_ROOT, path);
        const text = await readFile(file, "utf8");
        const ascii = asciiJavaScript(text, file);
        // A raw template, JSX or a parse error has no rewrite: it goes back to the source.
        const at = ascii.search(/[\u0080-\uffff]/);
        if (at !== -1)
          throw new TypeError(
            `${path} holds non-ASCII the pass cannot rewrite: ${JSON.stringify(ascii.slice(Math.max(0, at - 60), at + 10))}`,
          );
        if (ascii !== text) await writeFile(file, ascii, "utf8");
      }),
  );
}

export function assertNodeEsmRequireBridge(text, target = "Node ESM bundle") {
  if (
    !text.includes("/* karst-node-esm-require */") ||
    !text.includes("const require = __karstCreateRequire(import.meta.url);")
  ) {
    throw new TypeError(`${target} lacks the Node ESM require bridge`);
  }
}

export async function assertFreshDirectory(path) {
  try {
    await lstat(path);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  throw new TypeError(`release staging directory already exists: ${path}`);
}

function git(args, options = {}) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
}

export function assertCleanSelectedCommit(status, commit, selectedCommit = commit) {
  if (status !== "") throw new TypeError("release assembly requires a clean committed tree");
  if (!FULL_COMMIT.test(commit)) throw new TypeError("release HEAD is not a full lowercase commit");
  if (selectedCommit !== commit) throw new TypeError("selected release commit differs from HEAD");
  return commit;
}

async function selectedCommit(requested) {
  const status = git(["status", "--porcelain=v1", "--untracked-files=all"]);
  const commit = git(["rev-parse", "HEAD"]);
  return assertCleanSelectedCommit(status, commit, requested ?? commit);
}

export function exactExternalPlugin(census) {
  const names = new Set(census.exactInstalledDependencies.map((row) => row.name));
  return {
    name: "karst-release-exact-externals",
    setup(api) {
      api.onResolve({ filter: /^pg-native$/ }, () => ({
        path: "pg-native-retired",
        namespace: "karst-release",
      }));
      // @solidjs/babel-plugin requires this optional peer only to compile .tsrx sources.
      api.onResolve({ filter: /^@tsrx\/core$/ }, () => ({
        path: "tsrx-core-unsupported",
        namespace: "karst-release",
      }));
      api.onLoad({ filter: /^tsrx-core-unsupported$/, namespace: "karst-release" }, () => ({
        contents: 'throw new Error("Karst does not compile .tsrx sources");\n',
        loader: "js",
      }));
      api.onResolve({ filter: /^[^./]/ }, (args) => {
        if (names.has(packageName(args.path))) return { path: args.path, external: true };
        return undefined;
      });
      api.onLoad({ filter: /.*/, namespace: "karst-release" }, () => ({
        contents: "export default null;\n",
        loader: "js",
      }));
    },
  };
}

/**
 * The executables reach TypeScript through shared source-analysis modules, but a served revision
 * does not parse source and a restart restores its facts. This binding requires the release's
 * TypeScript (`#karst-typescript`, `copyReleaseTypeScript`) on first property access and then
 * replaces itself with the module, so later accesses read TypeScript directly and neither the host
 * child nor a restart pays its import. `version` names the compiler in session authority identity,
 * so the binding answers it from the exactly pinned package it bundles against, read at build
 * time, without loading TypeScript.
 */
export function deferredTypeScriptPlugin() {
  return {
    name: "karst-release-deferred-typescript",
    setup(api) {
      api.onResolve({ filter: /^#karst-typescript$/ }, (args) =>
        args.namespace === "karst-release-deferred-typescript"
          ? { path: args.path, external: true }
          : undefined,
      );
      api.onResolve({ filter: /^@typescript\/typescript6$/ }, () => ({
        path: "deferred-typescript",
        namespace: "karst-release-deferred-typescript",
      }));
      api.onLoad(
        { filter: /^deferred-typescript$/, namespace: "karst-release-deferred-typescript" },
        () => ({
          contents: [
            // The copied compiler's version (`copyReleaseTypeScript`).
            `const version = ${JSON.stringify(ts.version)};`,
            "let typescript = new Proxy({}, {",
            "  get(_, key) {",
            '    if (key === "version") return version;',
            '    typescript = require("#karst-typescript");',
            "    return typescript[key];",
            "  },",
            '  has(_, key) { typescript = require("#karst-typescript"); return key in typescript; },',
            "});",
            "export { typescript as default };",
            "",
          ].join("\n"),
          loader: "js",
        }),
      );
    },
  };
}

const DEFERRED_BABEL_CORE_FUNCTIONS = [
  "parseSync",
  "transformAsync",
  "transformFromAstSync",
  "transformSync",
];
const DEFERRED_BABEL_DEFAULTS = ["@babel/preset-typescript", "@solidjs/babel-plugin"];

/**
 * The client compile modules are in the static graph of `karst start`, but a restart restores
 * their outputs and never transforms. Their Babel imports bind to modules that require the
 * bundled package on first call or property access, so loading the compile layer no longer
 * evaluates Babel. A named import this binding does not provide fails the build.
 */
export function deferredBabelPlugin() {
  const namespace = "karst-release-deferred-babel";
  const specifiers = new Set(["@babel/core", ...DEFERRED_BABEL_DEFAULTS]);
  return {
    name: namespace,
    setup(api) {
      api.onResolve(
        { filter: /^(?:@babel\/core|@babel\/preset-typescript|@solidjs\/babel-plugin)$/ },
        (args) => {
          if (
            args.namespace === namespace ||
            args.kind !== "import-statement" ||
            !specifiers.has(args.path) ||
            args.importer.includes("/node_modules/")
          )
            return undefined;
          return { path: args.path, namespace, pluginData: { resolveDir: args.resolveDir } };
        },
      );
      api.onLoad({ filter: /.*/, namespace }, (args) => {
        const load = `let loaded;\nconst load = () => loaded ??= require(${JSON.stringify(args.path)});\n`;
        const contents =
          args.path === "@babel/core"
            ? [
                load,
                ...DEFERRED_BABEL_CORE_FUNCTIONS.map(
                  (name) => `export function ${name}(...args) { return load().${name}(...args); }`,
                ),
                "export const traverse = new Proxy(function traverse() {}, {",
                "  apply: (_, self, args) => Reflect.apply(load().traverse, self, args),",
                "  get: (_, key) => load().traverse[key],",
                "});",
                "export const types = new Proxy({}, {",
                "  get: (_, key) => load().types[key],",
                "  has: (_, key) => key in load().types,",
                "});",
                "",
              ].join("\n")
            : [
                load,
                "// Babel calls a plugin or preset; the wrapper resolves the CommonJS default on that call.",
                "export default function deferred(...args) {",
                "  const module = load();",
                '  const value = typeof module === "function" ? module : module.default;',
                "  return Reflect.apply(value, this, args);",
                "}",
                "",
              ].join("\n");
        return { contents, loader: "js", resolveDir: args.pluginData.resolveDir };
      });
    },
  };
}

function catalogSourceAliasPlugin() {
  return {
    name: "karst-release-catalog-source-alias",
    setup(api) {
      api.onResolve({ filter: /^~\// }, (args) => ({
        path: resolve(REPO_ROOT, "packages/catalog/src/solid", `${args.path.slice(2)}.ts`),
      }));
    },
  };
}

/** `transforms`, when given, keeps each file's result for later builds with the same target. */
function solidJsxPlugin(target = "dom", compileEcosystem = false, transforms) {
  return {
    name: "karst-release-solid-jsx",
    setup(api) {
      api.onLoad({ filter: /\.[jt]sx$/ }, async (args) => {
        if (
          target === "dom" &&
          !compileEcosystem &&
          normalize(args.path).includes("/node_modules/")
        )
          return undefined;
        if (transforms === undefined) return solidJsxTransform(args.path, target);
        let pending = transforms.get(args.path);
        if (pending === undefined) {
          pending = solidJsxTransform(args.path, target);
          transforms.set(args.path, pending);
        }
        return pending;
      });
    },
  };
}

async function solidJsxTransform(path, target) {
  const transformed = await transformAsync(await readFile(path, "utf8"), {
    filename: path,
    babelrc: false,
    configFile: false,
    sourceMaps: false,
    plugins: [
      [
        solidPlugin,
        {
          moduleName: "@solidjs/web",
          generate: target,
          hydratable: true,
          builtIns: [],
          wrapConditionals: true,
          contextToCustomElements: false,
          delegateEvents: true,
        },
      ],
    ],
    presets: [[typescriptPreset, { isTSX: true, allExtensions: true }]],
  });
  if (transformed?.code == null)
    throw new TypeError(`Solid JSX transform returned no code: ${path}`);
  return { contents: transformed.code, loader: "js", resolveDir: dirname(path) };
}

export function assertSolidCatalogOutput(text) {
  if (/\bReact\.(?:createElement|Fragment)\b/u.test(text)) {
    throw new TypeError("karst/catalog retained the classic React JSX transform");
  }
}

function metafileExternalImports(metafile) {
  return sortedUnique(
    Object.values(metafile.outputs).flatMap((output) =>
      output.imports.filter((row) => row.external).map((row) => row.path),
    ),
  );
}

function privateOrigins(metafile) {
  return sortedUnique(
    Object.keys(metafile.inputs).flatMap((path) => {
      const match = /^(?:\.\.\/)*packages\/([^/]+)\//u.exec(normalize(path));
      return match === null || match[1] === "karst" ? [] : [match[1]];
    }),
  );
}

/** Refuses the first of `paths` (checkout-relative, under `packages`) that Git does not track. */
export function assertTrackedInputs(paths, commit) {
  if (paths.length === 0) return;
  const tracked = gitPackageFiles("--cached");
  for (const path of paths) {
    if (!tracked.has(path)) {
      throw new TypeError(
        `private input is not tracked at ${commit}: ${path}; ` +
          `stage the path or mark it with git add -N ${path}`,
      );
    }
  }
}

function gitPackageFiles(...select) {
  return new Set(
    git(["ls-files", "-z", ...select, "--", "packages"], { maxBuffer: 256 * 1024 * 1024 }).split(
      "\0",
    ),
  );
}

/**
 * `untrackedInputs` is a development build's: it takes untracked files Git does not ignore and adds
 * their paths to the set. Without it, as in a release, an untracked input is refused.
 */
export async function assertPrivateInputOrigins(metafile, census, commit, untrackedInputs) {
  const expected = sortedUnique(census.privateWorkspaceOrigins);
  const actual = privateOrigins(metafile);
  const unexpected = actual.filter((name) => !expected.includes(name));
  if (unexpected.length > 0) {
    throw new TypeError(`unexpected private workspace origin(s): ${unexpected.join(",")}`);
  }
  const repository = await realpath(REPO_ROOT);
  const tracked = gitPackageFiles("--cached");
  const unignored =
    untrackedInputs === undefined ? new Set() : gitPackageFiles("--others", "--exclude-standard");
  for (const input of Object.keys(metafile.inputs)) {
    const normalized = normalize(input);
    if (!normalized.includes("packages/")) continue;
    const absolute = resolve(REPO_ROOT, input);
    const resolved = await realpath(absolute);
    if (resolved !== repository && !resolved.startsWith(`${repository}${sep}`)) {
      throw new TypeError(`private input resolves outside selected checkout: ${input}`);
    }
    const path = normalize(relative(REPO_ROOT, absolute));
    if (tracked.has(path)) continue;
    if (unignored.has(path)) untrackedInputs.add(path);
    else assertTrackedInputs([path], commit);
  }
  return actual;
}

export async function buildExecutables(
  staging,
  census,
  commit,
  extraDefines = {},
  extraPlugins = [],
  cache,
  untrackedInputs,
) {
  const kit = census.exactInstalledDependencies.find((row) => row.name === "drizzle-kit");
  if (kit === undefined)
    throw new TypeError("release inputs are missing the exact Drizzle Kit dependency");
  const kitRoot = await exactInstalledPackageRoot(kit.name, kit.version);
  const generation = census.productionEntries.find((row) => row.id === "shape-generation");
  const projectService = census.productionEntries.find(
    (row) => row.id === "project-service-host-child",
  );
  if (
    (generation === undefined) !== (projectService === undefined) ||
    (generation !== undefined && generation.runtimeSpecifier !== "./shape-generation.js")
  ) {
    throw new TypeError(
      "release inputs must select the host and deferred shape-generation entries together",
    );
  }
  const regularEntryPoints = Object.fromEntries(
    census.productionEntries
      .filter((row) => row !== generation && row !== projectService)
      .map((row) => [basename(row.output, extname(row.output)), join(REPO_ROOT, row.source)]),
  );
  const common = {
    absWorkingDir: REPO_ROOT,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: NODE_EXECUTABLE_CONDITIONS,
    banner: { js: NODE_ESM_REQUIRE_BANNER },
    define: {
      ...extraDefines,
      __KARST_PACKAGED_SOLID_KERNEL__: "true",
      __KARST_PACKAGED_DRIZZLE__: "true",
      __KARST_PACKAGED_SPELLING__: "true",
    },
    legalComments: "none",
    minifyWhitespace: true,
    sourcemap: false,
    metafile: true,
  };
  const externalNames = census.exactInstalledDependencies.map((row) => row.name);
  const kitPlugin = () =>
    cacheablePlugin(
      drizzleKitReleaseBundlePlugin({ kitRoot, externalPackageNames: externalNames }),
      { kitRoot, externalNames },
    );
  const dev = extraDefines.__DEV__ === "true";
  const result = await releaseBuild(cache, "executables", {
    ...common,
    entryPoints: regularEntryPoints,
    outdir: join(staging, "dist"),
    entryNames: "[name]",
    chunkNames: "[name]-[hash]",
    splitting: true,
    plugins: [
      cacheablePlugin(sharedDrizzleOrmPlugin()),
      ...extraPlugins,
      // The service process also generates the standalone export's initial migration. Kit is a bundled
      // PostgreSQL producer, rather than an installed dependency, on this path too.
      kitPlugin(),
      cacheablePlugin(deferredTypeScriptPlugin()),
      cacheablePlugin(deferredBabelPlugin()),
      cacheablePlugin(exactExternalPlugin(census), { externalNames }),
      cacheablePlugin(justBashUnshippedPlugin()),
      cacheablePlugin(betterAuthNoTracerPlugin()),
      cacheablePlugin(catalogSourceAliasPlugin()),
      cacheablePlugin(solidBuildTokensPlugin(dev), { dev }),
    ],
  });
  const deferredResult =
    generation === undefined
      ? undefined
      : await releaseBuild(cache, "executables-deferred", {
          ...common,
          entryPoints: Object.fromEntries(
            [projectService, generation].map((row) => [
              basename(row.output, extname(row.output)),
              join(REPO_ROOT, row.source),
            ]),
          ),
          outdir: join(staging, "dist"),
          entryNames: "[name]",
          chunkNames: "chunks/[name]-[hash]",
          splitting: true,
          plugins: [
            cacheablePlugin(sharedDrizzleOrmPlugin()),
            ...extraPlugins,
            kitPlugin(),
            cacheablePlugin(deferredTypeScriptPlugin()),
            cacheablePlugin(exactExternalPlugin(census), { externalNames }),
            cacheablePlugin(justBashUnshippedPlugin()),
            cacheablePlugin(betterAuthNoTracerPlugin()),
            cacheablePlugin(catalogSourceAliasPlugin()),
            cacheablePlugin(solidBuildTokensPlugin(dev), { dev }),
          ],
        });
  if (
    result.metafile === undefined ||
    (deferredResult !== undefined && deferredResult.metafile === undefined)
  ) {
    throw new TypeError("executable build did not return metadata");
  }
  assertAuthLoadedLazily(result.metafile);
  if (deferredResult !== undefined) assertAuthLoadedLazily(deferredResult.metafile);
  await asciiJavaScriptFiles(Object.keys(result.metafile.outputs));
  if (deferredResult !== undefined)
    await asciiJavaScriptFiles(Object.keys(deferredResult.metafile.outputs));
  const drizzleMetafile = await buildSharedDrizzleOrm(staging, census, cache);
  await copyReleaseTypeScript(staging);
  await copyReleasePiAgentLoop(staging);
  await assertPrivateInputOrigins(result.metafile, census, commit, untrackedInputs);
  if (deferredResult !== undefined)
    await assertPrivateInputOrigins(deferredResult.metafile, census, commit, untrackedInputs);
  return Object.freeze({
    inputs: Object.freeze({
      ...result.metafile.inputs,
      ...deferredResult?.metafile.inputs,
      ...drizzleMetafile.inputs,
    }),
    outputs: Object.freeze({
      ...result.metafile.outputs,
      ...deferredResult?.metafile.outputs,
      ...drizzleMetafile.outputs,
    }),
  });
}

function exportEntryCandidates(specifier) {
  const name = specifier.slice("karst/".length);
  return [
    join(PACKAGE_ROOT, "src", "exports", `${name}.ts`),
    join(PACKAGE_ROOT, "src", "exports", `${name}.tsx`),
    join(PACKAGE_ROOT, "src", "exports", name, "index.ts"),
    join(PACKAGE_ROOT, "src", "exports", name, "index.tsx"),
  ];
}

async function firstExisting(paths) {
  for (const path of paths) {
    try {
      if ((await stat(path)).isFile()) return path;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  throw new TypeError(`release export source is absent; tried ${paths.map(normalize).join(", ")}`);
}

/** The source entry a `karst/<subpath>` project export builds from. */
export function projectExportEntry(specifier) {
  return firstExisting(exportEntryCandidates(specifier));
}

function diagnosticText(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  if (diagnostic.file === undefined || diagnostic.start === undefined) return message;
  const point = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${normalize(relative(REPO_ROOT, diagnostic.file.fileName))}:${point.line + 1}:${point.character + 1}: ${message}`;
}

export function declarationCompilerOptions() {
  const configPath = join(REPO_ROOT, "packages/catalog/tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  if (loaded.error !== undefined) throw new TypeError(diagnosticText(loaded.error));
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, dirname(configPath));
  if (parsed.errors.length > 0) {
    throw new TypeError(
      `release declaration config failed: ${parsed.errors.map(diagnosticText).join("; ")}`,
    );
  }
  return {
    ...parsed.options,
    ...declarationOptionOverrides(join(REPO_ROOT, ".karst-release-declarations-unused")),
    tsBuildInfoFile: undefined,
  };
}

/** What the release declaration emit changes in the catalog configuration, in `tsconfig.json` form. */
function declarationOptionOverrides(outDir) {
  return {
    typeRoots: [join(REPO_ROOT, "node_modules/@types")],
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    declarationMap: false,
    sourceMap: false,
    outDir,
    rootDir: REPO_ROOT,
    incremental: false,
    composite: false,
    tsBuildInfoFile: null,
  };
}

function resolvedInternalModule(specifier, containingFile, options, declarations) {
  const resolved = ts.resolveModuleName(specifier, containingFile, options, ts.sys).resolvedModule
    ?.resolvedFileName;
  if (resolved === undefined) return undefined;
  const canonical = resolve(resolved.replace(/\.d\.[cm]?ts$/u, ".ts"));
  if (declarations.has(canonical)) return canonical;
  const direct = resolve(resolved);
  return declarations.has(direct) ? direct : undefined;
}

function declarationPackageReferences(text) {
  return sortedUnique(
    [...text.matchAll(/(?:from\s+|import\s*\()["']([^"']+)["']/gu)].flatMap((match) => {
      const specifier = match[1];
      return specifier.startsWith(".") ? [] : [packageName(specifier)];
    }),
  );
}

function declarationModuleReferences(file, text) {
  const source = ts.createSourceFile(
    `${file}.d.ts`,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const references = [];
  const visit = (node) => {
    let literal;
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      literal = node.moduleSpecifier;
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      literal = node.argument.literal;
    }
    if (literal !== undefined) {
      references.push(
        Object.freeze({
          specifier: literal.text,
          start: literal.getStart(source),
          end: literal.getEnd(),
        }),
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return references;
}

function declarationOutputName(file) {
  if (file.endsWith(".d.ts")) return file;
  if (/\.[jt]sx?$/u.test(file)) return `${file.replace(/\.[jt]sx?$/u, "")}.d.ts`;
  throw new TypeError(`release declaration source has unsupported extension: ${normalize(file)}`);
}

function declarationImportName(file) {
  if (file.endsWith(".d.ts")) return `${file.slice(0, -5)}.js`;
  throw new TypeError(`release declaration output has unsupported extension: ${normalize(file)}`);
}

function catalogDeclarationOutput({ entry, file, row, sourceRoot }) {
  if (file === entry) return row.declarations;
  const source = normalize(relative(sourceRoot, file));
  if (source === ".." || source.startsWith("../")) {
    throw new TypeError(
      `karst/catalog declaration source is outside the selected checkout: ${normalize(file)}`,
    );
  }
  return normalize(join(dirname(row.declarations), "internal", declarationOutputName(source)));
}

function assertDeclarationExportRoster(text, row) {
  const source = ts.createSourceFile(
    "release-entry.d.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const runtime = [];
  const types = [];
  for (const node of source.statements) {
    if (!ts.isExportDeclaration(node)) continue;
    if (node.exportClause === undefined || !ts.isNamedExports(node.exportClause)) {
      throw new TypeError(`${row.specifier} public declaration entry does not admit export *`);
    }
    for (const element of node.exportClause.elements) {
      (node.isTypeOnly || element.isTypeOnly ? types : runtime).push(element.name.text);
    }
  }
  const actualRuntime = sortedUnique(runtime);
  const actualTypes = sortedUnique(types);
  const expectedRuntime = sortedUnique([
    ...row.runtimeExports,
    ...(row.declarationOnlyExports ?? []),
  ]);
  const expectedTypes = sortedUnique(row.typeExports);
  if (JSON.stringify(actualRuntime) !== JSON.stringify(expectedRuntime)) {
    throw new TypeError(
      `${row.specifier} declaration runtime exports drifted: expected ${expectedRuntime.join(",")}; ` +
        `found ${actualRuntime.join(",")}`,
    );
  }
  if (JSON.stringify(actualTypes) !== JSON.stringify(expectedTypes)) {
    throw new TypeError(
      `${row.specifier} declaration type exports drifted: expected ${expectedTypes.join(",")}; ` +
        `found ${actualTypes.join(",")}`,
    );
  }
}

/** Retain TypeScript's module scopes while relocating the catalog declaration closure. */
export function catalogDeclarationFiles({
  entry,
  row,
  declarations,
  options,
  sourceRoot = REPO_ROOT,
}) {
  const pending = [entry];
  const included = new Set();
  const externalPackages = new Set();
  const files = new Map();
  while (pending.length > 0) {
    const file = pending.shift();
    if (included.has(file)) continue;
    included.add(file);
    const text = declarations.get(file);
    if (text === undefined) {
      throw new TypeError(`no emitted declaration for ${normalize(relative(sourceRoot, file))}`);
    }
    if (file === entry) assertDeclarationExportRoster(text, row);
    const output = catalogDeclarationOutput({ entry, file, row, sourceRoot });
    const edits = [];
    for (const reference of declarationModuleReferences(file, text)) {
      const internal = resolvedInternalModule(reference.specifier, file, options, declarations);
      if (internal === undefined) {
        if (reference.specifier.startsWith(".") || reference.specifier.startsWith("~/")) {
          throw new TypeError(
            `${row.specifier} declaration selected an unbundled internal import from ${reference.specifier}`,
          );
        }
        const dependency = packageName(reference.specifier);
        if (dependency.startsWith("@karst/")) {
          throw new TypeError(
            `${row.specifier} emitted a private declaration import: ${dependency}`,
          );
        }
        externalPackages.add(dependency);
        continue;
      }
      pending.push(internal);
      const target = catalogDeclarationOutput({ entry, file: internal, row, sourceRoot });
      const imported = declarationImportName(target);
      let specifier = normalize(relative(dirname(output), imported));
      if (!specifier.startsWith(".")) specifier = `./${specifier}`;
      edits.push({ ...reference, text: JSON.stringify(specifier) });
    }
    let relocated = text;
    for (const edit of edits.sort((left, right) => right.start - left.start)) {
      relocated = `${relocated.slice(0, edit.start)}${edit.text}${relocated.slice(edit.end)}`;
    }
    if (files.has(output))
      throw new TypeError(`${row.specifier} declaration output collides at ${output}`);
    files.set(output, relocated);
  }
  const references = [...externalPackages].sort(compare);
  return Object.freeze({ files, references: Object.freeze(references) });
}

/** Check the independently collected closure against the release census. */
export function catalogDeclarationGraph(input) {
  const graph = catalogDeclarationFiles(input);
  const { row } = input;
  const { references } = graph;
  const expected = sortedUnique(row.emittedPackageReferences);
  if (JSON.stringify(references) !== JSON.stringify(expected)) {
    throw new TypeError(
      `${row.specifier} declaration package references drifted: expected ${expected.join(",")}; ` +
        `found ${references.join(",")}`,
    );
  }
  return graph;
}

export function assertNoDuplicateDeclarationBindings(text, specifier = "release declaration") {
  const source = ts.createSourceFile(
    "release-api.d.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const bindings = new Set();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if ((statement.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      if (bindings.has(declaration.name.text)) {
        throw new TypeError(
          `${specifier} redeclares block-scoped binding ${declaration.name.text}`,
        );
      }
      bindings.add(declaration.name.text);
    }
  }
}

function standaloneDeclaration({ entry, row, declarations, options }) {
  const statements = [];
  const statementKeys = new Set();
  const imports = new Map();
  const sideEffectImports = new Set();
  const externalReexports = new Set();
  const directlyReexported = new Set();
  const included = new Set();
  const requests = new Map();
  const runtime = new Set(row.runtimeExports);
  const declarationOnly = new Set(row.declarationOnlyExports ?? []);
  const types = new Set(row.typeExports);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });

  const addImport = (node) => {
    const specifier = node.moduleSpecifier.text;
    const clause = node.importClause;
    if (clause === undefined) {
      sideEffectImports.add(specifier);
      return;
    }
    const key = `${specifier}\0${clause.isTypeOnly ? "type" : "value"}`;
    const record = imports.get(key) ?? {
      specifier,
      typeOnly: clause.isTypeOnly,
      defaults: new Set(),
      namespaces: new Set(),
      named: new Map(),
    };
    if (clause.name !== undefined) record.defaults.add(clause.name.text);
    if (clause.namedBindings !== undefined) {
      if (ts.isNamespaceImport(clause.namedBindings))
        record.namespaces.add(clause.namedBindings.name.text);
      else
        for (const element of clause.namedBindings.elements) {
          record.named.set(element.name.text, (element.propertyName ?? element.name).text);
        }
    }
    imports.set(key, record);
  };

  const addExternalReexport = (node, selected, sourceFile) => {
    const specifier = node.moduleSpecifier.text;
    const elements = selected.map((element) =>
      printer.printNode(ts.EmitHint.Unspecified, element, sourceFile),
    );
    externalReexports.add(
      `export${node.isTypeOnly ? " type" : ""} { ${elements.join(", ")} } from ${JSON.stringify(specifier)};`,
    );
    for (const element of selected) directlyReexported.add(element.name.text);
  };

  const addStatement = (node, sourceFile) => {
    let text = printer.printNode(ts.EmitHint.Unspecified, node, sourceFile);
    text = text.replace(/(^|\n)export\s+/gu, "$1").replace(/(^|\n)default\s+/gu, "$1");
    const statementKey = ts
      .createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
      .printNode(ts.EmitHint.Unspecified, node, sourceFile)
      .replace(/(^|\n)export\s+/gu, "$1")
      .replace(/(^|\n)default\s+/gu, "$1");
    if (!statementKeys.has(statementKey)) {
      statementKeys.add(statementKey);
      statements.push(text);
    }
  };

  const visit = (file, wanted) => {
    const existing = requests.get(file) ?? new Set();
    const additions = [...wanted].filter((name) => !existing.has(name));
    if (additions.length === 0) return;
    for (const name of additions) existing.add(name);
    requests.set(file, existing);
    const text = declarations.get(file);
    if (text === undefined)
      throw new TypeError(`no emitted declaration for ${normalize(relative(REPO_ROOT, file))}`);
    const sourceFile = ts.createSourceFile(
      `${file}.d.ts`,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );

    for (const node of sourceFile.statements) {
      if (ts.isImportDeclaration(node)) {
        const specifier = node.moduleSpecifier.text;
        const internal = resolvedInternalModule(specifier, file, options, declarations);
        if (internal === undefined) addImport(node);
        continue;
      }
      if (ts.isExportDeclaration(node)) {
        if (node.exportClause === undefined || !ts.isNamedExports(node.exportClause)) {
          if (node.moduleSpecifier === undefined) continue;
          if (file === entry) {
            throw new TypeError(
              `release declaration does not admit export * from ${node.moduleSpecifier.text}`,
            );
          }
          const specifier = node.moduleSpecifier.text;
          const internal = resolvedInternalModule(specifier, file, options, declarations);
          if (internal === undefined) {
            throw new TypeError(
              `release declaration selected an unbundled re-export from ${specifier}`,
            );
          }
          visit(internal, existing);
          continue;
        }
        const selected = node.exportClause.elements.filter((element) =>
          existing.has(element.name.text),
        );
        if (selected.length === 0) continue;
        if (node.moduleSpecifier === undefined) continue;
        const specifier = node.moduleSpecifier.text;
        const internal = resolvedInternalModule(specifier, file, options, declarations);
        if (internal === undefined) {
          addExternalReexport(node, selected, sourceFile);
          continue;
        }
        visit(
          internal,
          new Set(selected.map((element) => (element.propertyName ?? element.name).text)),
        );
        continue;
      }
      if (ts.isExportAssignment(node))
        throw new TypeError("release declaration does not admit export assignment");
      if (!included.has(file)) addStatement(node, sourceFile);
    }
    included.add(file);
  };

  visit(entry, new Set([...runtime, ...declarationOnly, ...types]));
  const importLines = [];
  for (const specifier of [...sideEffectImports].sort(compare))
    importLines.push(`import ${JSON.stringify(specifier)};`);
  for (const record of [...imports.values()].sort((left, right) =>
    compare(`${left.specifier}\0${left.typeOnly}`, `${right.specifier}\0${right.typeOnly}`),
  )) {
    const prefix = record.typeOnly ? "import type" : "import";
    for (const name of [...record.defaults].sort(compare)) {
      importLines.push(`${prefix} ${name} from ${JSON.stringify(record.specifier)};`);
    }
    for (const name of [...record.namespaces].sort(compare)) {
      importLines.push(`${prefix} * as ${name} from ${JSON.stringify(record.specifier)};`);
    }
    if (record.named.size > 0) {
      const names = [...record.named]
        .sort(([left], [right]) => compare(left, right))
        .map(([local, imported]) => (local === imported ? local : `${imported} as ${local}`));
      importLines.push(
        `${prefix} { ${names.join(", ")} } from ${JSON.stringify(record.specifier)};`,
      );
    }
  }
  const localRuntimeExports = [...runtime, ...declarationOnly]
    .filter((name) => !directlyReexported.has(name))
    .sort(compare);
  const localTypeExports = [...types].filter((name) => !directlyReexported.has(name)).sort(compare);
  const output = [
    ...importLines,
    ...statements,
    ...[...externalReexports].sort(compare),
    localRuntimeExports.length === 0 ? "" : `export { ${localRuntimeExports.join(", ")} };`,
    localTypeExports.length === 0 ? "" : `export type { ${localTypeExports.join(", ")} };`,
    "",
  ]
    .filter((line) => line !== "")
    .join("\n\n");
  assertNoDuplicateDeclarationBindings(output, row.specifier);
  const forbiddenImport = output.match(/(?:from\s+|import\s*\()["'](?:\.{1,2}\/|~\/)[^"']*/u)?.[0];
  const privateReference = declarationPackageReferences(output).find((name) =>
    name.startsWith("@karst/"),
  );
  if (forbiddenImport !== undefined || privateReference !== undefined) {
    const detail = forbiddenImport ?? privateReference;
    throw new TypeError(
      `${row.specifier} emitted a workspace-relative or private declaration import` +
        (detail === undefined ? "" : `: ${detail}`),
    );
  }
  const references = declarationPackageReferences(output);
  const expected = sortedUnique(row.emittedPackageReferences);
  if (JSON.stringify(references) !== JSON.stringify(expected)) {
    throw new TypeError(
      `${row.specifier} declaration package references drifted: expected ${expected.join(",")}; found ${references.join(",")}`,
    );
  }
  return `${output}\n`;
}

function normalizedDeclarationApi(text) {
  const source = ts.createSourceFile(
    "release-api.d.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  return source.statements
    .map((statement) => printer.printNode(ts.EmitHint.Unspecified, statement, source))
    .join("\n");
}

function storageDeclarationFromProjectDtsDonor(text) {
  const pushed = [];
  const source = ts.createSourceFile(
    "project-dts-donor.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "lines" &&
      node.expression.name.text === "push" &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      pushed.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const first = pushed.indexOf("  type BlobValue = {");
  const capability = pushed.indexOf("  type StorageCapability = {", first);
  const last = pushed.indexOf("  };", capability);
  const module = pushed.indexOf('declare module "karst/storage" {');
  if (first < 0 || capability < first || last < capability || module < 0) {
    throw new TypeError("karst/storage declaration donor lost its literal contract");
  }
  const value = pushed[module + 1];
  if (value !== "  export const Storage: __karst_dts.StorageCapability;") {
    throw new TypeError("karst/storage declaration donor lost its Storage export");
  }
  return [
    "declare namespace __karst_dts {",
    ...pushed.slice(first, last + 1),
    "}",
    value.replace("  export const", "declare const"),
    "export { Storage };",
  ].join("\n");
}

function assertDeclarationDonor({ declaration, declarations, options, row }) {
  const donor = row.declarationDonor;
  if (donor === undefined) return;
  const donorPath = resolve(REPO_ROOT, donor.path);
  let expected;
  if (donor.mode === "typescript-entry") {
    expected = standaloneDeclaration({ entry: donorPath, row, declarations, options });
  } else if (donor.mode === "project-dts-literal-module") {
    expected = storageDeclarationFromProjectDtsDonor(ts.sys.readFile(donorPath) ?? "");
  } else {
    throw new TypeError(`${row.specifier} has unsupported declaration donor mode ${donor.mode}`);
  }
  if (normalizedDeclarationApi(declaration) !== normalizedDeclarationApi(expected)) {
    throw new TypeError(`${row.specifier} declaration drifted from ${donor.path}`);
  }
}

/**
 * Type-check the export closure and emit one declaration per source file, keyed by its path.
 * The compiler runs as a process and writes to a scratch directory that is read back and removed.
 */
/**
 * The declarations of `roots` and of every checkout source they reach, by source path.
 *
 * `checkState` is a directory kept between builds. The compiler then reuses its type check of
 * unchanged files from there. It still emits every declaration: the output directory is new on
 * each run, and a changed output directory makes an incremental compile emit everything again.
 */
export async function emitDeclarationTexts(roots, checkState) {
  let unemitted;
  for (let attempt = 0; attempt < DECLARATION_EMIT_ATTEMPTS; attempt += 1) {
    const emitted = await compileDeclarations(roots, checkState);
    unemitted = unemittedDeclarationSource(roots, emitted);
    if (unemitted === undefined) return emitted;
  }
  throw new TypeError(
    `release declaration emit left out ${normalize(relative(REPO_ROOT, unemitted))} in each of ${String(DECLARATION_EMIT_ATTEMPTS)} compiles`,
  );
}

const DECLARATION_EMIT_ATTEMPTS = 4;

/**
 * A source the compile should have emitted and did not: a root, or a source that an emitted file
 * imports without going through `node_modules`. The compiler emits nothing for a file it reached
 * only through `node_modules`. TypeScript 7.1.0-dev.20260926.1 sometimes wrongly treated files
 * imported by path that way too, with no diagnostic, so one compile silently lost most of a
 * package; 160 compiles with 7.1.0-dev.20261011.1 did not, nor did 40 with tsrs
 * 0.18.0-ts7.1.0-dev.20260929. Later steps bundle or keep an import by whether its declaration
 * was emitted.
 */
export function unemittedDeclarationSource(
  roots,
  { declarations, inputs },
  options = declarationCompilerOptions(),
) {
  const sources = new Set(
    inputs.filter((file) => /\.[cm]?tsx?$/u.test(file) && !/\.d\.[cm]?ts$/u.test(file)),
  );
  const unemittedRoot = roots.find((root) => !declarations.has(root));
  if (unemittedRoot !== undefined) return unemittedRoot;
  const cache = ts.createModuleResolutionCache(REPO_ROOT, (name) => name, options);
  for (const file of declarations.keys()) {
    for (const { fileName } of ts.preProcessFile(ts.sys.readFile(file) ?? "", true, false)
      .importedFiles) {
      const resolved = ts.resolveModuleName(fileName, file, options, ts.sys, cache).resolvedModule;
      if (resolved === undefined || resolved.isExternalLibraryImport === true) continue;
      const source = resolve(resolved.resolvedFileName);
      if (sources.has(source) && !declarations.has(source)) return source;
    }
  }
  return undefined;
}

async function compileDeclarations(roots, checkState) {
  const scratch = await mkdtemp(join(tmpdir(), "karst-release-declarations-"));
  try {
    const outDir = join(scratch, "out");
    const project = join(scratch, "tsconfig.json");
    const buildInfo = checkState === undefined ? undefined : join(checkState, "tsbuildinfo");
    if (checkState !== undefined) await mkdir(checkState, { recursive: true });
    await writeFile(
      project,
      JSON.stringify({
        extends: join(REPO_ROOT, "packages/catalog/tsconfig.json"),
        compilerOptions: {
          ...declarationOptionOverrides(outDir),
          ...(buildInfo === undefined ? {} : { incremental: true, tsBuildInfoFile: buildInfo }),
        },
        include: [],
        files: roots,
      }),
    );
    const compiler = join(dirname(DECLARATION_COMPILER), "bin/tsrs");
    // The cache key names the tsrs package version, so its binary override must not swap the compiler.
    const { TSRS_BINARY: _override, ...env } = process.env;
    const { stdout } = await runFile(
      process.execPath,
      [compiler, "-p", project, "--listFiles", "--listEmittedFiles"],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env },
    ).catch((error) => {
      throw new TypeError(`release declaration diagnostics: ${error.message}`, { cause: error });
    });
    const inputs = [];
    const emitted = [];
    for (const line of stdout.split("\n")) {
      if (line === "") continue;
      if (line.startsWith("TSFILE: ")) {
        const output = resolve(line.slice("TSFILE: ".length));
        if (output !== buildInfo) emitted.push(output);
      } else if (resolve(line) === line) inputs.push(line);
      else throw new TypeError(`release declaration emit printed an unexpected line: ${line}`);
    }
    // The compiler names only its outputs; each one is matched to the source file it came from.
    const sourceByOutput = new Map(
      inputs.flatMap((file) => {
        const output = file.replace(/\.([cm]?)[jt]sx?$/u, ".d.$1ts");
        return output === file || /\.d\.[cm]?ts$/u.test(file)
          ? []
          : [[join(outDir, relative(REPO_ROOT, output)), file]];
      }),
    );
    const declarations = new Map();
    for (const output of emitted) {
      const source = sourceByOutput.get(output);
      if (source === undefined) {
        throw new TypeError(
          `release declaration emit wrote ${normalize(relative(outDir, output))} for no listed source`,
        );
      }
      declarations.set(source, await readFile(output, "utf8"));
    }
    return { declarations, inputs };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * The installed checker re-checks, on a collection typings change, only `karst/db` or
 * `karst/db/schema` importers that read an affected collection, modules naming a
 * `KarstCollection*` global, and their importers (`project-installed-checker-verdict.ts`). Another
 * export's declaration that read the typings would hide its importers from that re-check, so only
 * the `karst/db` declaration may.
 */
export function assertCollectionTypingsReader(specifier, output, declaration) {
  if (specifier === "karst/db") return;
  if (/KarstCollection|["']karst\/db(?:\/schema)?["']/u.test(declaration)) {
    throw new TypeError(
      `${output} (${specifier}) reads the collection typings; only the karst/db declaration may`,
    );
  }
}

async function emitProjectDeclarations(staging, census, sources, cache, checkState) {
  const roots = sortedUnique([
    ...sources.values(),
    ...census.projectExports.flatMap((row) =>
      row.declarationDonor?.mode === "typescript-entry"
        ? [resolve(REPO_ROOT, row.declarationDonor.path)]
        : [],
    ),
  ]);
  const options = declarationCompilerOptions();
  let declarations;
  if (cache === undefined)
    declarations = (await emitDeclarationTexts(roots, checkState)).declarations;
  else {
    const compiler = JSON.parse(await readFile(DECLARATION_COMPILER, "utf8")).version;
    const texts = await cache.memo(
      "declarations",
      { roots, options, typescript: compiler },
      async () => {
        const emitted = await emitDeclarationTexts(roots, checkState);
        return {
          inputs: emitted.inputs,
          value: [...emitted.declarations].map(([path, text]) => [
            normalize(relative(REPO_ROOT, path)),
            text,
          ]),
        };
      },
    );
    declarations = new Map(texts.map(([path, text]) => [resolve(REPO_ROOT, path), text]));
  }
  for (const row of census.projectExports) {
    const entry = sources.get(row.specifier);
    if (row.specifier === "karst/catalog") {
      const graph = catalogDeclarationGraph({ entry, row, declarations, options });
      for (const [output, declaration] of graph.files) {
        assertCollectionTypingsReader(row.specifier, output, declaration);
        await mkdir(dirname(join(staging, output)), { recursive: true });
        await writeFile(join(staging, output), declaration, "utf8");
      }
      continue;
    }
    const declaration = standaloneDeclaration({ entry, row, declarations, options });
    assertDeclarationDonor({ declaration, declarations, options, row });
    assertCollectionTypingsReader(row.specifier, row.declarations, declaration);
    await mkdir(dirname(join(staging, row.declarations)), { recursive: true });
    await writeFile(join(staging, row.declarations), declaration, "utf8");
  }
}

/**
 * A non-catalog project export (e.g. `karst/helm`) imports the public catalog as the
 * installed `karst/catalog` subpath instead of bundling it. The installed ecosystem bundle then
 * resolves both the project's and the export's catalog imports to one file, so component,
 * context and toast state are shared module instances.
 */
function publicCatalogReferencePlugin() {
  return {
    name: "karst-release-public-catalog-reference",
    setup(api) {
      api.onResolve({ filter: /^@karst\/catalog$/ }, () => ({
        path: "karst/catalog",
        external: true,
      }));
    },
  };
}

const CHAT_PACKAGE_ROOT = join(REPO_ROOT, "packages/chat");
const CHAT_SOURCE_ROOT = join(CHAT_PACKAGE_ROOT, "src");
export const CHAT_SPECIFIER = "karst/chat";

/** `@karst/chat`'s modules by source file: the package subpath `chatInternals` names each one by. */
function chatModuleSubpaths() {
  const manifest = JSON.parse(readFileSync(join(CHAT_PACKAGE_ROOT, "package.json"), "utf8"));
  return new Map(
    Object.entries(manifest.exports).map(([subpath, target]) => [
      resolve(CHAT_PACKAGE_ROOT, target),
      subpath.slice("./".length),
    ]),
  );
}

/** The runtime export names of one chat module, as esbuild reads them (type-only exports erased). */
async function chatModuleValueExports(path) {
  const result = await build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [path],
    bundle: false,
    write: false,
    metafile: true,
    format: "esm",
    platform: "neutral",
    jsx: "preserve",
    logLevel: "silent",
  });
  return sortedUnique(Object.values(result.metafile.outputs).flatMap((output) => output.exports));
}

/**
 * A project export other than `karst/chat` (`karst/helm`) imports
 * chat through `karst/chat`'s `chatInternals` instead of bundling it, so a page holds one copy of
 * chat's module state (the conversation channel, question claims, the hydration gate, contexts).
 * Every `@karst/chat` module the build reaches, by package subpath or relative path, loads as a
 * module that re-exports that module's runtime names from the external `karst/chat`. The module
 * keeps its source path, so the build cache keys the unit on the chat source it read. A chat
 * module `chatInternals` does not carry, or one with a reassignable export (which a copied
 * binding would freeze), fails the build.
 */
export function chatInternalsReferencePlugin() {
  return {
    name: "karst-release-chat-internals-reference",
    setup(api) {
      const subpaths = chatModuleSubpaths();
      api.onResolve({ filter: /^karst\/chat$/ }, () => ({
        path: CHAT_SPECIFIER,
        external: true,
      }));
      api.onLoad(
        { filter: /[\\/]packages[\\/]chat[\\/]src[\\/].*\.[cm]?[jt]sx?$/ },
        async (args) => {
          const path = resolve(args.path);
          if (!path.startsWith(`${CHAT_SOURCE_ROOT}${sep}`)) return undefined;
          const subpath = subpaths.get(path);
          const source = normalize(relative(REPO_ROOT, path));
          if (subpath === undefined) {
            throw new TypeError(
              `${source} is not a @karst/chat package export, so ${CHAT_SPECIFIER}'s chatInternals does not carry it`,
            );
          }
          if (/^export\s+(?:let|var)\b/mu.test(await readFile(path, "utf8"))) {
            throw new TypeError(
              `${source} exports a reassignable binding, which ${CHAT_SPECIFIER}'s chatInternals cannot carry`,
            );
          }
          const names = await chatModuleValueExports(path);
          return {
            contents: [
              `import { chatInternals } from ${JSON.stringify(CHAT_SPECIFIER)};`,
              `const chatModule = chatInternals[${JSON.stringify(subpath)}];`,
              `if (chatModule === undefined) throw new TypeError(${JSON.stringify(`${CHAT_SPECIFIER} carries no chat module ${subpath}`)});`,
              ...names.map((name) => `export const ${name} = chatModule.${name};`),
              "",
            ].join("\n"),
            loader: "js",
            resolveDir: dirname(path),
          };
        },
      );
    },
  };
}

/** Whether a metafile input is chat source bundled whole rather than read through `chatInternals`. */
function bundledChatSource(path, input) {
  return (
    /(?:^|\/)packages\/chat\/src\//u.test(normalize(path)) &&
    !(
      input.imports.length === 1 &&
      input.imports[0].path === CHAT_SPECIFIER &&
      input.imports[0].external === true
    )
  );
}

/** The exported app's database bindings, which share `karst/db`'s server collection runtime. */
const STANDALONE_SPECIFIERS = new Set([
  "karst/db/postgres",
  "karst/db/sqlite",
  "karst/db/d1",
  "karst/db/durable-object",
]);

/** The Workers runtime module, which only the Cloudflare database bindings import. */
const WORKERS_RUNTIME = "cloudflare:workers";
const WORKERS_RUNTIME_SPECIFIERS = new Set(["karst/db/d1", "karst/db/durable-object"]);

/** Keep the browser refusal separate and route the connector to the one Node binding. */
function collectionRuntimeReferencePlugin(specifier) {
  return {
    name: "karst-release-collection-runtime-reference",
    setup(api) {
      api.onResolve(
        { filter: /(?:^@karst\/db\/collection-runtime$|collection-runtime(?:\.js)?$)/ },
        (args) => {
          if (STANDALONE_SPECIFIERS.has(specifier)) return { path: "./server.js", external: true };
          if (specifier === "karst/db" && args.importer.endsWith("collection-authoring.ts")) {
            return { path: join(REPO_ROOT, "packages/db/src/collection-unbound.ts") };
          }
          return undefined;
        },
      );
    },
  };
}

/**
 * The generated root (`karst/helm`) reaches the panel only through `helm-root.tsx`'s `import()`,
 * which stays a literal `import("karst/helm/panel")`. The library partition links it as a lazy edge
 * to that root's modules, so the root's first render loads no panel code and the shell's load of
 * the same root reaches the same instances.
 */
export function helmPanelReferencePlugin() {
  return {
    name: "karst-release-helm-panel-reference",
    setup(api) {
      api.onResolve({ filter: /^\.\/helm-panel$/ }, (args) =>
        args.kind === "dynamic-import" ? { path: "karst/helm/panel", external: true } : undefined,
      );
    },
  };
}

/**
 * esbuild options for one `projectExports` row; shared by assembly and its focused tests. The
 * browser variant's exports run in the sandbox, so they select `@karst/crypto`'s browser binding.
 */
export function projectExportBuildOptions(census, row, source, outfile, variant = "node") {
  return {
    absWorkingDir: REPO_ROOT,
    entryPoints: [source],
    outfile,
    bundle: true,
    platform: row.platform ?? "browser",
    format: "esm",
    target: "es2022",
    conditions:
      row.platform === "node"
        ? ["node", "import"]
        : row.specifier === "karst/catalog"
          ? ["solid", "browser", "import"]
          : ["browser", "import"],
    legalComments: "none",
    sourcemap: false,
    metafile: true,
    ...(WORKERS_RUNTIME_SPECIFIERS.has(row.specifier) ? { external: [WORKERS_RUNTIME] } : {}),
    plugins: [
      ...(variant === "browser" ? [cacheablePlugin(browserCryptoAliasPlugin())] : []),
      ...(row.specifier === "karst/helm" ? [cacheablePlugin(helmPanelReferencePlugin())] : []),
      // Before the JSX transform: its `onLoad` would otherwise load chat's `.tsx` sources whole.
      ...(row.specifier === CHAT_SPECIFIER || row.specifier === "karst/catalog"
        ? []
        : [cacheablePlugin(chatInternalsReferencePlugin())]),
      cacheablePlugin(solidJsxPlugin("dom", row.specifier === "karst/catalog")),
      ...(row.specifier === "karst/db" || STANDALONE_SPECIFIERS.has(row.specifier)
        ? [cacheablePlugin(collectionRuntimeReferencePlugin(row.specifier))]
        : []),
      ...(row.specifier === "karst/catalog"
        ? []
        : [cacheablePlugin(publicCatalogReferencePlugin())]),
      cacheablePlugin(exactExternalPlugin(census), {
        externals: census.exactInstalledDependencies.map((dependency) => dependency.name),
      }),
      cacheablePlugin(catalogSourceAliasPlugin()),
    ],
  };
}

/** Node selects a server variant; the catalog compiles its ecosystem JSX for SSR. */
export function projectExportServerBuildOptions(census, row, outfile, variant = "node") {
  const options = projectExportBuildOptions(
    census,
    row,
    resolve(REPO_ROOT, row.server.path),
    outfile,
    variant,
  );
  if (row.specifier !== "karst/catalog")
    return {
      ...options,
      platform: "node",
      conditions: ["node", "import"],
      plugins: projectExportBuildOptions(
        census,
        { ...row, specifier: `${row.specifier} (server)` },
        resolve(REPO_ROOT, row.server.path),
        outfile,
        variant,
      ).plugins,
    };
  // Bundle the UI libraries selected through their `solid` JSX condition. Keep Solid and Lucide
  // external: the server worker maps those imports to its one fork runtime and hydration context,
  // and to Lucide's generated modules, so catalog and project icons share one context.
  const bundled = new Set(row.emittedPackageReferences);
  const serverCensus = {
    ...census,
    exactInstalledDependencies: census.exactInstalledDependencies.filter(
      ({ name }) =>
        !bundled.has(name) ||
        name === "solid-js" ||
        name === "@solidjs/web" ||
        name === "@solidjs/router" ||
        name === LUCIDE_PACKAGE,
    ),
  };
  return {
    ...options,
    platform: "node",
    conditions: ["solid", "node", "import"],
    plugins: [
      ...(variant === "browser" ? [cacheablePlugin(browserCryptoAliasPlugin())] : []),
      cacheablePlugin(solidJsxPlugin("ssr")),
      cacheablePlugin(exactExternalPlugin(serverCensus), {
        externals: serverCensus.exactInstalledDependencies.map(({ name }) => name),
      }),
      cacheablePlugin(catalogSourceAliasPlugin()),
    ],
  };
}

/**
 * A server variant exports exactly its row's runtime roster and imports neither the catalog nor
 * any other `karst` subpath, so the server render never loads browser-only modules.
 */
export function assertProjectExportServerVariant(row, metafile) {
  // A split variant (the catalog's) also emits module entries and chunks: only its barrel, the
  // output of `row.server.path`, carries the roster. Without one, every output is the variant.
  const outputs = Object.values(metafile.outputs);
  const entry = row.server === undefined ? undefined : resolve(REPO_ROOT, row.server.path);
  const barrel = outputs.filter(
    ({ entryPoint }) => entryPoint !== undefined && resolve(REPO_ROOT, entryPoint) === entry,
  );
  assertRuntimeExportRoster(
    `${row.specifier} (server)`,
    row.server?.runtimeExports ?? row.runtimeExports,
    (barrel.length > 0 ? barrel : outputs).flatMap((output) => output.exports),
  );
  const self = metafileExternalImports(metafile).filter((specifier) =>
    specifier.startsWith("karst/"),
  );
  if (self.length > 0)
    throw new TypeError(`${row.specifier} server variant imports ${self.join(",")}`);
  const browserOnly = Object.keys(metafile.inputs).filter((path) => /\.[jt]sx$/u.test(path));
  if (row.specifier !== "karst/catalog" && browserOnly.length > 0) {
    throw new TypeError(
      `${row.specifier} server variant bundles JSX modules: ${browserOnly.join(",")}`,
    );
  }
}

/**
 * Catalog source any export may bundle, as it has no runtime identity: the generated component
 * tables, frozen data whose roots Helm's move planner bundles, the icons Helm and chat draw
 * (`@karst/catalog/icons`), plain SVG components, and Karst's own shared pieces outside the public
 * catalog (`@karst/catalog/internal`), constants and plain SVG components.
 */
const CATALOG_DATA_SOURCE =
  /(?:^|\/)packages\/catalog\/src\/(?:component-classes\.gen\.ts|icons(?:\.gen)?\.tsx|internal\/(?:constants\.ts|internal\.tsx))$/u;
/**
 * Catalog source the `karst/helm/panel` export alone may also bundle: for Settings' Appearance,
 * the theme list (data only) and the app mode module, which keeps no state of its own so that
 * each copy (the shell's, an app's, Helm's) agrees; for Helm's own appearance, Helm's look
 * (`helm-look.js`), pure functions the launcher view also bundles.
 */
const HELM_PANEL_CATALOG_SOURCE =
  /(?:^|\/)packages\/catalog\/src\/(?:(?:themes\.gen|color-mode)\.ts|helm-look\/helm-look\.js)$/u;

/**
 * External `karst/<subpath>` imports are self-references into this package. They must name a
 * built project export, and a non-catalog export must not also bundle catalog source.
 */
export function assertProjectExportSelfReferences(census, row, metafile) {
  const specifiers = new Set(census.projectExports.map((candidate) => candidate.specifier));
  const external = metafileExternalImports(metafile);
  const self = external.filter((specifier) => specifier.startsWith("karst/"));
  const relativeReferences = external.filter((specifier) => specifier.startsWith("."));
  for (const specifier of relativeReferences) {
    const database = census.projectExports.find((candidate) => candidate.specifier === "karst/db");
    if (
      !STANDALONE_SPECIFIERS.has(row.specifier) ||
      specifier !== "./server.js" ||
      database?.server?.output === undefined ||
      row.output === undefined ||
      normalize(join(dirname(row.output), specifier)) !== database.server.output
    ) {
      throw new TypeError(`${row.specifier} imports unbuilt relative export ${specifier}`);
    }
  }
  const unknown = self.filter(
    (specifier) => !specifiers.has(specifier) || specifier === row.specifier,
  );
  if (unknown.length > 0) {
    throw new TypeError(`${row.specifier} imports unbuilt karst subpath(s): ${unknown.join(",")}`);
  }
  if (row.specifier !== CHAT_SPECIFIER) {
    const bundledChat = Object.entries(metafile.inputs)
      .filter(([path, input]) => bundledChatSource(path, input))
      .map(([path]) => normalize(path));
    if (bundledChat.length > 0) {
      throw new TypeError(
        `${row.specifier} bundled chat source instead of importing ${CHAT_SPECIFIER}: ${bundledChat.join(",")}`,
      );
    }
  }
  if (row.specifier !== "karst/catalog") {
    // Only the `karst/templates` row may bundle its own marker source, and `karst/catalog/logic`
    // its own helpers. Any row may bundle the generated component tables, and `karst/helm/panel`
    // the theme list, app mode module, mark geometry and Helm's look.
    const forbidden =
      row.specifier === "karst/templates"
        ? /(?:^|\/)packages\/catalog\/(?!src\/templates\/)/u
        : row.specifier === "karst/catalog/logic"
          ? /(?:^|\/)packages\/catalog\/(?!src\/logic\/)/u
          : /(?:^|\/)packages\/catalog\//u;
    const bundledCatalog = Object.keys(metafile.inputs)
      .map(normalize)
      .filter(
        (path) =>
          forbidden.test(path) &&
          !CATALOG_DATA_SOURCE.test(path) &&
          !(row.specifier === "karst/helm/panel" && HELM_PANEL_CATALOG_SOURCE.test(path)),
      );
    if (bundledCatalog.length > 0) {
      throw new TypeError(
        `${row.specifier} bundled catalog source instead of importing karst/catalog: ${bundledCatalog.join(",")}`,
      );
    }
  }
  return [...self, ...relativeReferences];
}

/** One esbuild build, reused from `cache` (a `ReleaseBuildCache`) when given. */
function releaseBuild(cache, unit, options) {
  return cache === undefined ? build(options) : cache.esbuild(unit, options);
}

/** The build cache unit of one `projectExports` row's build. */
export function exportUnit(specifier, suffix = "") {
  return `export-${specifier.replaceAll("/", "-")}${suffix}`;
}

/** Turn esbuild's import/export wrapper into a barrel with no initialization or bare imports. */
function catalogRuntimeBarrel(text) {
  const source = ts.createSourceFile(
    "catalog.js",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const bindings = new Map();
  const lines = [];
  const imported = new Set();
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause === undefined) continue;
      const specifier = statement.moduleSpecifier.text;
      if (clause.name !== undefined) bindings.set(clause.name.text, { name: "default", specifier });
      if (clause.namedBindings !== undefined) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          bindings.set(clause.namedBindings.name.text, { name: "*", specifier });
        } else
          for (const element of clause.namedBindings.elements) {
            bindings.set(element.name.text, {
              name: (element.propertyName ?? element.name).text,
              specifier,
            });
          }
      }
      continue;
    }
    if (
      !ts.isExportDeclaration(statement) ||
      statement.moduleSpecifier !== undefined ||
      statement.exportClause === undefined ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      throw new TypeError(
        "karst/catalog runtime barrel contains initialization instead of re-exports",
      );
    }
    for (const element of statement.exportClause.elements) {
      const binding = bindings.get((element.propertyName ?? element.name).text);
      if (binding === undefined)
        throw new TypeError(`karst/catalog barrel has no import for ${element.name.text}`);
      imported.add(binding.specifier);
      lines.push(
        binding.name === "*"
          ? `export * as ${element.name.text} from ${JSON.stringify(binding.specifier)};`
          : `export { ${binding.name}${binding.name === element.name.text ? "" : ` as ${element.name.text}`} } from ${JSON.stringify(binding.specifier)};`,
      );
    }
  }
  return { text: `${lines.join("\n")}\n`, imported };
}

/**
 * Keep every catalog source module as a release entry, sharing embedded dependencies through
 * esbuild chunks. The downstream installed compiler can then reach one component without keeping
 * unrelated context initializers. Dependency-only chunks keep their side effects; catalog library
 * modules initialize only the components/utilities they export and have no bare-effect imports.
 * The server variant (`server`, built from `row.server.path` into `row.server.output`) is split
 * the same way under `server/`, so a server bundle of one component keeps that component's
 * modules, not Shiki, chart.js or the crypto binding.
 */
export async function buildCatalogProjectExport(
  census,
  row,
  source,
  outfile,
  cache,
  variant = "node",
  server = false,
) {
  const options = server
    ? projectExportServerBuildOptions(census, row, outfile, variant)
    : projectExportBuildOptions(census, row, source, outfile, variant);
  const prefix = server ? "server/" : "";
  const discover = async () => {
    const graph = await build({ ...options, write: false });
    if (server) assertProjectExportServerVariant(row, graph.metafile);
    else
      assertRuntimeExportRoster(
        row.specifier,
        row.runtimeExports,
        Object.values(graph.metafile.outputs).flatMap((output) => output.exports),
      );
    return {
      inputs: Object.keys(graph.metafile.inputs),
      value: Object.keys(graph.metafile.inputs)
        .filter((path) => normalize(path).startsWith("packages/catalog/src/"))
        .sort(compare),
    };
  };
  const modules =
    cache === undefined
      ? (await discover()).value
      : await cache.memo(
          exportUnit(row.specifier, server ? "-server-graph" : "-graph"),
          { row, source },
          discover,
        );
  const { outfile: _outfile, ...common } = options;
  const result = await releaseBuild(cache, exportUnit(row.specifier, server ? "-server" : ""), {
    ...common,
    entryPoints: [
      { in: source, out: basename(outfile, ".js") },
      ...modules.map((path) => ({
        in: path,
        out: `${prefix}modules/${normalize(relative(join(REPO_ROOT, "packages/catalog/src"), resolve(REPO_ROOT, path))).replace(/\.[jt]sx?$/u, "")}`,
      })),
    ],
    outdir: dirname(outfile),
    chunkNames: `${prefix}chunks/[name]-[hash]`,
    splitting: true,
  });
  const [entryPath, entry] =
    Object.entries(result.metafile.outputs).find(
      ([path]) => resolve(REPO_ROOT, path) === outfile,
    ) ?? [];
  if (entry === undefined) throw new TypeError("karst/catalog build has no runtime barrel output");
  const barrel = catalogRuntimeBarrel(await readFile(outfile, "utf8"));
  await writeFile(outfile, barrel.text, "utf8");
  const retainedImports = new Set(
    [...barrel.imported].map((specifier) =>
      specifier.startsWith(".")
        ? normalize(relative(REPO_ROOT, resolve(dirname(outfile), specifier)))
        : specifier,
    ),
  );
  result.metafile.outputs[entryPath] = {
    ...entry,
    bytes: Buffer.byteLength(barrel.text),
    imports: entry.imports.filter(({ path }) => retainedImports.has(path)),
  };
  // The root manifest carries this exact roster into installed acquisition. CSS remains
  // effectful, as do embedded dependency chunks whose initialization an imported component may
  // require even without using an export of that chunk.
  const effectful = Object.entries(result.metafile.outputs)
    .filter(([, output]) => {
      const inputs = Object.keys(output.inputs);
      return (
        inputs.length > 0 &&
        inputs.every(
          (path) => normalize(path).includes("/node_modules/") || path.startsWith("node_modules/"),
        )
      );
    })
    .map(([path]) => localModuleSpecifier(outfile, resolve(REPO_ROOT, path)));
  for (const path of Object.keys(result.metafile.outputs)) {
    assertSolidCatalogOutput(await readFile(resolve(REPO_ROOT, path), "utf8"));
  }
  return {
    ...result,
    catalogEffectfulFiles: sortedUnique([
      ...(server ? [] : ["./theme.css", "./themes/*.css"]),
      ...effectful,
    ]).map((path) => normalize(join(dirname(row.output), path))),
  };
}

/** `declarationCheckState` is `emitDeclarationTexts`'s kept directory for incremental type checking. */
export async function buildProjectExports(
  staging,
  census,
  commit = git(["rev-parse", "HEAD"]),
  cache,
  declarationCheckState,
  variant = "node",
  untrackedInputs,
) {
  const imports = [];
  const origins = [];
  const sources = new Map();
  let catalogEffectfulFiles;
  for (const row of census.projectExports) {
    const source = await projectExportEntry(row.specifier);
    sources.set(row.specifier, source);
    const outfile = join(staging, row.output);
    const result =
      row.specifier === "karst/catalog"
        ? await buildCatalogProjectExport(census, row, source, outfile, cache, variant)
        : await releaseBuild(
            cache,
            exportUnit(row.specifier),
            projectExportBuildOptions(census, row, source, outfile, variant),
          );
    if (variant === "browser")
      assertNoNodeCryptoBinding(`browser ${row.specifier}`, result.metafile);
    await asciiJavaScriptFiles(Object.keys(result.metafile.outputs));
    if (row.specifier === "karst/catalog") {
      catalogEffectfulFiles = result.catalogEffectfulFiles;
      assertSolidCatalogOutput(await readFile(join(staging, row.output), "utf8"));
      // The catalog theme ships byte for byte: the catalog style contract pins these bytes.
      await copyFile(join(REPO_ROOT, CATALOG_THEME.source), join(staging, CATALOG_THEME.output));
      await copyCatalogThemes(staging);
    }
    assertRuntimeExportRoster(
      row.specifier,
      row.runtimeExports,
      Object.entries(result.metafile.outputs)
        .filter(([path]) => resolve(REPO_ROOT, path) === outfile)
        .flatMap(([, output]) => output.exports),
    );
    const selfReferences = new Set(assertProjectExportSelfReferences(census, row, result.metafile));
    // The Cloudflare bindings' Workers runtime import is the platform's, not a dependency.
    const platform = WORKERS_RUNTIME_SPECIFIERS.has(row.specifier) ? WORKERS_RUNTIME : undefined;
    imports.push(
      ...metafileExternalImports(result.metafile).filter(
        (specifier) => !selfReferences.has(specifier) && specifier !== platform,
      ),
    );
    origins.push(
      ...(await assertPrivateInputOrigins(result.metafile, census, commit, untrackedInputs)),
    );
    if (row.server !== undefined) {
      const serverOutfile = join(staging, row.server.output);
      let server;
      if (row.specifier === "karst/catalog") {
        server = await buildCatalogProjectExport(
          census,
          row,
          resolve(REPO_ROOT, row.server.path),
          serverOutfile,
          cache,
          variant,
          true,
        );
        catalogEffectfulFiles = [...catalogEffectfulFiles, ...server.catalogEffectfulFiles];
      } else
        server = await releaseBuild(
          cache,
          exportUnit(row.specifier, "-server"),
          projectExportServerBuildOptions(census, row, serverOutfile, variant),
        );
      assertProjectExportServerVariant(row, server.metafile);
      await asciiJavaScriptFiles(Object.keys(server.metafile.outputs));
      if (variant === "browser")
        assertNoNodeCryptoBinding(`browser ${row.specifier} (server)`, server.metafile);
      imports.push(...metafileExternalImports(server.metafile));
      origins.push(
        ...(await assertPrivateInputOrigins(server.metafile, census, commit, untrackedInputs)),
      );
    }
  }
  await emitProjectDeclarations(staging, census, sources, cache, declarationCheckState);
  return Object.freeze({
    imports: sortedUnique(imports),
    origins: sortedUnique(origins),
    catalogEffectfulFiles,
  });
}

function localModuleSpecifier(from, to) {
  const specifier = normalize(relative(dirname(from), to));
  return specifier.startsWith(".") ? specifier : `./${specifier}`;
}

export function assertEmbeddedKernelImports(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const inspect = (node) => {
    const specifier =
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
        ? node.moduleSpecifier.text
        : ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments.length === 1 &&
            ts.isStringLiteral(node.arguments[0])
          ? node.arguments[0].text
          : undefined;
    if (specifier !== undefined) {
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        throw new TypeError(`${path} retains a non-relative module specifier: ${specifier}`);
      }
      if (/\.[cm]?tsx?$/u.test(specifier)) {
        throw new TypeError(`${path} retains a TypeScript module specifier`);
      }
    }
    ts.forEachChild(node, inspect);
  };
  inspect(source);
  if (source.parseDiagnostics.length > 0) {
    throw new TypeError(
      `${path} is not valid JavaScript: ${source.parseDiagnostics.map(diagnosticText).join("; ")}`,
    );
  }
}

/** Rewrite only real ESM source literals, then prove the emitted kernel is closed JavaScript. */
export function rewriteEmbeddedKernelImports(path, text, replacements) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (source.parseDiagnostics.length > 0) {
    throw new TypeError(
      `${path} is not valid JavaScript: ${source.parseDiagnostics.map(diagnosticText).join("; ")}`,
    );
  }
  const edits = [];
  const inspect = (node) => {
    const literal =
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments.length === 1 &&
            ts.isStringLiteral(node.arguments[0])
          ? node.arguments[0]
          : undefined;
    if (literal !== undefined) {
      const replacement = replacements.get(literal.text);
      if (replacement !== undefined) {
        edits.push({
          start: literal.getStart(source),
          end: literal.getEnd(),
          text: JSON.stringify(replacement),
        });
      }
    }
    ts.forEachChild(node, inspect);
  };
  inspect(source);
  let rewritten = text;
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    rewritten = `${rewritten.slice(0, edit.start)}${edit.text}${rewritten.slice(edit.end)}`;
  }
  assertEmbeddedKernelImports(path, rewritten);
  return rewritten;
}

/**
 * Transpile the kernel into `<staging>/<runtimeDir>/solid-kernel`. `dev` keeps the development
 * and observe branches; release assembly always bakes them out.
 */
export async function transpileSolidKernel(
  staging,
  { dev = false, runtimeDir = "dist/runtime" } = {},
) {
  const roots = ["solid/src", "signals/src"];
  const entryPoints = [];
  for (const root of roots) {
    const directory = join(REPO_ROOT, "packages/solid-kernel", root);
    const walk = async (at) => {
      for (const entry of await readdir(at, { withFileTypes: true })) {
        const path = join(at, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (entry.isFile() && path.endsWith(".ts") && !path.endsWith(".d.ts"))
          entryPoints.push(path);
      }
    };
    await walk(directory);
  }
  entryPoints.push(join(REPO_ROOT, "packages/solid-kernel/web/delegated-event-slot.ts"));
  await build({
    absWorkingDir: join(REPO_ROOT, "packages/solid-kernel"),
    entryPoints,
    outbase: join(REPO_ROOT, "packages/solid-kernel"),
    outdir: join(staging, runtimeDir, "solid-kernel"),
    bundle: false,
    platform: "browser",
    format: "esm",
    target: "es2022",
    define: { __DEV__: String(dev), __OBSERVE__: String(dev), __TEST__: "false" },
    plugins: [solidBuildTokensPlugin(dev)],
    legalComments: "none",
    sourcemap: false,
  });
  const outputRoot = join(staging, runtimeDir, "solid-kernel");
  await mkdir(join(outputRoot, "upstream"), { recursive: true });
  await copyFile(
    join(REPO_ROOT, "packages/solid-kernel/upstream/UPSTREAM.json"),
    join(outputRoot, "upstream/UPSTREAM.json"),
  );
  const signalsEntry = join(outputRoot, "signals/src/index.js");
  const solidEntry = join(outputRoot, "solid/src/index.js");
  // Every package specifier the kernel answers to: the fork's own exports as `solid-js/*`, plus
  // the signals tree's upstream spelling. A new upstream subpath needs only a package.json export.
  const kernelExports = JSON.parse(
    await readFile(join(REPO_ROOT, "packages/solid-kernel/package.json"), "utf8"),
  ).exports;
  const kernelTargets = new Map([
    ...Object.entries(kernelExports).map(([key, target]) => [
      key === "." ? "solid-js" : `solid-js/${key.slice(2)}`,
      join(outputRoot, target.replace(/\.ts$/u, ".js")),
    ]),
    ["@solidjs/signals", signalsEntry],
    ["@solidjs/signals/attribution", join(outputRoot, "signals/src/attribution.js")],
  ]);
  const kernelImports = (from) =>
    new Map(
      [...kernelTargets].map(([specifier, target]) => [
        specifier,
        localModuleSpecifier(from, target),
      ]),
    );
  for (const source of entryPoints) {
    const output = join(
      outputRoot,
      relative(join(REPO_ROOT, "packages/solid-kernel"), source),
    ).replace(/\.ts$/u, ".js");
    const rewritten = rewriteEmbeddedKernelImports(
      normalize(relative(staging, output)),
      await readFile(output, "utf8"),
      kernelImports(output),
    );
    await writeFile(output, rewritten, "utf8");
  }
  const webOutput = join(outputRoot, "web/web.js");
  const refreshEntry = join(outputRoot, "solid/src/refresh/index.js");
  const web = rewriteEmbeddedKernelImports(
    normalize(relative(staging, webOutput)),
    await readFile(join(REPO_ROOT, "packages/solid-kernel/web/web.js"), "utf8"),
    new Map([
      ...kernelImports(webOutput),
      ["./delegated-event-slot.ts", "./delegated-event-slot.js"],
    ]),
  );
  await writeFile(webOutput, web, "utf8");
  // The server renderer copy keeps its bare imports: the worker's Solid runtime build binds them
  // (`solid-js` to the kernel's server entry, `seroval` from the installed `@solidjs/web`).
  await copyFile(
    join(REPO_ROOT, "packages/solid-kernel/web/server.js"),
    join(outputRoot, "web/server.js"),
  );
  await asciiJavaScriptFiles([
    ...entryPoints.map((source) =>
      join(outputRoot, relative(join(REPO_ROOT, "packages/solid-kernel"), source)).replace(
        /\.ts$/u,
        ".js",
      ),
    ),
    webOutput,
    join(outputRoot, "web/server.js"),
  ]);
  for (const entry of [signalsEntry, solidEntry, refreshEntry, webOutput]) {
    await runFile(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `await import(${JSON.stringify(pathToFileURL(entry).href)})`,
      ],
      { encoding: "utf8" },
    );
  }
}

/** Embed the browser runtime consumed by client-library assembly as one closed JS module. */
export async function bundleClientExecutorRuntime(staging, cache) {
  const output = join(staging, "dist/runtime/client-executor.js");
  // Checkout-relative specifiers keep the build's metadata free of checkout paths.
  const runtime = "./src/image/index.ts";
  const admittedServerOperation = "./src/image/admitted-server-operation.ts";
  const web = "./src/image/web-backend.ts";
  const journal = "./src/image/reactive-journal.ts";
  await releaseBuild(cache, "client-executor-runtime", {
    absWorkingDir: REPO_ROOT,
    stdin: {
      contents: [
        `export * from ${JSON.stringify(runtime)};`,
        `export { createGeneratedSolidServerReference } from ${JSON.stringify(admittedServerOperation)};`,
        `export * from ${JSON.stringify(web)};`,
        `export { emitClientReactiveJournalDiagnostic, installClientReactiveJournal, registerClientReactiveJournal } from ${JSON.stringify(journal)};`,
        'export * from "@solidjs/web/server-functions/client";',
        'export { clearFlashCookie, getServerFunctionMetadata, hasFlashCookie, isServerFunction, REVALIDATE_HEADER } from "@solidjs/web/server-functions/client";',
      ].join("\n"),
      resolveDir: join(REPO_ROOT, "packages/client-runtime"),
      sourcefile: "client-executor-runtime-entry.js",
      loader: "js",
    },
    outfile: output,
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    plugins: [
      cacheablePlugin({
        name: "exact-solid-runtime-externals",
        setup(api) {
          // `solid-js/internal/container-trace` (reached by the lazy `@solidjs/web/frames/trace`
          // tier) imports the kernel's `client/hydration.js` relatively: bundled here it would be a
          // second hydration module. Client-library assembly resolves it to the kernel's own file.
          api.onResolve(
            {
              filter:
                /^(?:solid-js|solid-js\/signals|solid-js\/instrument|solid-js\/internal\/container-trace|@solidjs\/signals|@solidjs\/web)$/,
            },
            (args) => ({ path: args.path, external: true }),
          );
        },
      }),
    ],
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
    minifyWhitespace: true,
    legalComments: "none",
    sourcemap: false,
    metafile: true,
  });
  await runFile(process.execPath, ["--check", output], { encoding: "utf8" });
}

/** The packaged executor's prebuilt runtime root, beside its Solid kernel (`releaseModuleRuntimeRoot`). */
export const RELEASE_MODULE_RUNTIME_DIR = "dist/runtime/module-runtime";

/**
 * Write the module executor's `node-async-local` runtime groups under `outRoot` with the packaged
 * host child at `packageRoot`, whose dependencies must resolve from there. The groups depend only
 * on the release's files, so its hosts copy them into each generation instead of building them.
 */
export async function produceReleaseModuleRuntime(packageRoot, outRoot) {
  const env = { ...process.env };
  // A selected browser profile would produce the image's groups instead.
  delete env.KARST_RUNTIME_PROFILE;
  await runFile(
    process.execPath,
    [
      join(packageRoot, "dist/project-service-host-child.js"),
      "--project-service-child",
      "--produce-module-runtime",
      outRoot,
    ],
    { encoding: "utf8", env },
  );
  await asciiJavaScriptFiles(
    (await readdir(outRoot, { recursive: true })).map((path) => join(outRoot, path)),
  );
}

/** The Node release's Lucide assets (`buildLucideAssets`), read in place by the server loader. */
export const LUCIDE_ASSETS_DIR = "frozen/lucide";
const LUCIDE_ASSET_FILES = Object.freeze(["core.mjs", "generate.mjs", "icons.bin", "read.mjs"]);

const SOLID_EXTERNALS = Object.freeze(["solid-js", "solid-js/*", "@solidjs/web", "@solidjs/web/*"]);

/** Packages a bundled tool loads from their install: native bindings and the bundlers. */
// esbuild filters are Go regular expressions: no flags.
const INSTALLED_TOOL_EXTERNALS =
  /^(?:rolldown|@rolldown\/|esbuild|@esbuild\/|typescript|@typescript\/)/;

/** Bundles a TypeScript helper for assembly; `contents` re-exports what the caller needs. */
async function installedToolModule(directory, name, contents) {
  const output = join(directory, `${name}.mjs`);
  await build({
    absWorkingDir: REPO_ROOT,
    stdin: { contents, resolveDir: REPO_ROOT, sourcefile: `${name}.ts`, loader: "ts" },
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    banner: { js: NODE_ESM_REQUIRE_BANNER },
    legalComments: "none",
    sourcemap: false,
    plugins: [
      {
        name: "external-installed-tools",
        setup(api) {
          api.onResolve({ filter: INSTALLED_TOOL_EXTERNALS }, async (args) => {
            if (args.pluginData?.resolving === true) return undefined;
            const resolved = await api.resolve(args.path, {
              kind: args.kind,
              importer: args.importer,
              resolveDir: args.resolveDir,
              pluginData: { resolving: true },
            });
            if (resolved.errors.length > 0) return { errors: resolved.errors };
            return { path: pathToFileURL(resolved.path).href, external: true };
          });
        },
      },
    ],
  });
  return import(pathToFileURL(output).href);
}

/** `icons.bin`, from the installed package: extraction refuses any source shape it does not know. */
async function writeLucideIcons(packageRoot, outfile) {
  const temporary = await mkdtemp(join(tmpdir(), "release-lucide-tools-"));
  try {
    const { diskFileStore, extractLucide, lucideIconsFile } = await installedToolModule(
      temporary,
      "release-lucide-tools",
      [
        `export { extractLucide, lucideIconsFile } from ${JSON.stringify(join(REPO_ROOT, "packages/client-compiler/src/compile/lucide-extract.ts"))};`,
        `export { diskFileStore } from ${JSON.stringify(join(REPO_ROOT, "packages/dependencies/src/files-node.ts"))};`,
      ].join("\n"),
    );
    await writeFile(outfile, lucideIconsFile(await extractLucide(diskFileStore(), packageRoot)));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/**
 * Lucide for server Workers, which generate its modules when read (lucide-generator.ts):
 * - `core.mjs`: `Icon` and the context compiled for hydratable SSR, Solid and Web external (the
 *   Worker maps them to its one Solid runtime);
 * - `icons.bin`: the index line, then each icon's literal back to back (`lucideIconsFile`);
 * - `generate.mjs`: the generator, which the Worker's loader hooks import;
 * - `read.mjs`: the `icons.bin` reader, which the hooks and the server factory share.
 * The browser release has none: the browser runtime refuses server-rendered UI.
 */
export async function buildLucideAssets(staging, census = releaseInputs, cache) {
  const row = census.exactInstalledDependencies.find(({ name }) => name === LUCIDE_PACKAGE);
  if (row === undefined) throw new TypeError(`release inputs do not install ${LUCIDE_PACKAGE}`);
  const packageRoot = await exactInstalledPackageRoot(row.name, row.version);
  const outdir = join(staging, LUCIDE_ASSETS_DIR);
  await mkdir(outdir, { recursive: true });
  const options = {
    absWorkingDir: REPO_ROOT,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    legalComments: "none",
    sourcemap: false,
    metafile: true,
  };
  await Promise.all([
    releaseBuild(cache, "lucide-core", {
      ...options,
      stdin: {
        contents: [
          'export { default as Icon } from "./Icon.jsx";',
          'export { LucideContext, LucideProvider } from "./context.jsx";',
        ].join("\n"),
        resolveDir: join(packageRoot, "dist/source"),
        sourcefile: "lucide-core.js",
        loader: "js",
      },
      outfile: join(outdir, "core.mjs"),
      external: [...SOLID_EXTERNALS],
      plugins: [cacheablePlugin(solidJsxPlugin("ssr"))],
    }),
    releaseBuild(cache, "lucide-generator", {
      ...options,
      entryPoints: [join(REPO_ROOT, "packages/client-compiler/src/compile/lucide-generator.ts")],
      outfile: join(outdir, "generate.mjs"),
    }),
    releaseBuild(cache, "lucide-reader", {
      ...options,
      entryPoints: [join(REPO_ROOT, "packages/client-compiler/src/compile/lucide-read.ts")],
      outfile: join(outdir, "read.mjs"),
    }),
    writeLucideIcons(packageRoot, join(outdir, `icons.bin`)),
  ]);
}

function runFile(command, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error !== null) {
        rejectRun(
          new Error(`${command} failed: ${stderr || stdout || error.message}`, { cause: error }),
        );
        return;
      }
      resolveRun({ stdout, stderr });
    });
  });
}

async function frozenAssetTools(directory) {
  const output = join(directory, "frozen-asset-tools.mjs");
  const esbuildUrl = pathToFileURL(requireFromPackage.resolve("esbuild")).href;
  await build({
    absWorkingDir: REPO_ROOT,
    stdin: {
      contents: [
        `export { buildClientLibrary } from ${JSON.stringify(join(REPO_ROOT, "packages/client-compiler/src/compile/library-bundle.ts"))};`,
        `export { hashCanonicalId } from ${JSON.stringify(join(REPO_ROOT, "packages/crypto/src/node.ts"))};`,
      ].join("\n"),
      resolveDir: REPO_ROOT,
      sourcefile: "frozen-asset-tools.ts",
      loader: "ts",
    },
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    banner: { js: NODE_ESM_REQUIRE_BANNER },
    legalComments: "none",
    sourcemap: false,
    plugins: [
      {
        name: "external-build-api",
        setup(api) {
          api.onResolve({ filter: /^esbuild$/ }, () => ({ path: esbuildUrl, external: true }));
        },
      },
    ],
  });
  return import(pathToFileURL(output).href);
}

/** The library partition a created project installs; the service reads it, never compiles one. */
const LIBRARY_PARTITION_PATH = "frozen/library-partition.bin";

function releaseLibraryPartitionTools(directory) {
  return installedToolModule(
    directory,
    "release-library-partition-tools",
    [
      `export { releaseLibraryPartitionRecord } from ${JSON.stringify(join(REPO_ROOT, "packages/project-service/src/release-library-partition.ts"))};`,
      `export { starterDependencies } from ${JSON.stringify(join(REPO_ROOT, "packages/cli/src/create-templates.ts"))};`,
    ].join("\n"),
  );
}

const BROWSER_CYCLE_PREBUNDLE = "packages/browser-runtime/scripts/cycle-prebundle.mjs";

async function releasePartitionClosureKey(browser) {
  const sources = {};
  for (const path of [
    "pnpm-lock.yaml",
    "packages/project-service/src/release-library-partition.ts",
    ...(browser ? [BROWSER_CYCLE_PREBUNDLE, "packages/catalog/src/solid-ecosystem.gen.ts"] : []),
  ]) {
    sources[path] = sha256(await readFile(join(REPO_ROOT, path)));
  }
  return sha256(JSON.stringify({ browser, node: process.version, sources }));
}

/** The browser prebundle's ESM cycle check on the staged release alone. */
async function browserReleaseKarstCycles(nodeModulesRoot) {
  const { reachableEsmCycles } = await import(
    pathToFileURL(join(REPO_ROOT, BROWSER_CYCLE_PREBUNDLE)).href
  );
  const cycles = await reachableEsmCycles(nodeModulesRoot, ["karst"]);
  if (cycles.length > 0) {
    throw new TypeError(`browser image has unbundled ESM cycles: ${JSON.stringify(cycles)}`);
  }
}

/**
 * Compile the partition from the staged package and its exactly pinned dependencies through the
 * Karst resolver, as a source checkout compiles its own; the lockfile's release check holds a
 * created project to the same versions.
 */
export async function writeReleaseLibraryPartition(
  directory,
  compiler,
  browser = false,
  closureCacheDirectory,
) {
  const temporary = await mkdtemp(join(tmpdir(), "karst-release-partition-tools-"));
  try {
    const [{ releaseLibraryPartitionRecord, starterDependencies }, library] = await Promise.all([
      releaseLibraryPartitionTools(temporary),
      readFile(join(directory, "frozen/client-library.json"), "utf8").then(JSON.parse),
    ]);
    const { bytes, pins } = await releaseLibraryPartitionRecord({
      karstRoot: directory,
      // A requirement this platform lacks is optional or refused by the compiler.
      locate: (name, version) => exactInstalledPackageRoot(name, version).catch(() => undefined),
      // The project `karst create` writes depends on exactly these besides karst.
      starterDependencies: Object.fromEntries(
        Object.entries(starterDependencies("")).filter(([name]) => name !== "karst"),
      ),
      // The browser payload collapses measured ESM-cycle packages (`cycle-prebundle.mjs`) in the
      // starter it installs, so this variant's partition is compiled from the collapsed bytes.
      ...(browser
        ? {
            prepareModules: async (nodeModulesRoot) => {
              const { prepareBrowserStarterModules } = await import(
                pathToFileURL(join(REPO_ROOT, BROWSER_CYCLE_PREBUNDLE)).href
              );
              return prepareBrowserStarterModules(nodeModulesRoot);
            },
          }
        : {}),
      // The closure's third-party packages, copied and prepared, depend on these files and Node.
      ...(closureCacheDirectory === undefined
        ? {}
        : {
            closureCache: {
              directory: closureCacheDirectory,
              key: await releasePartitionClosureKey(browser),
              ...(browser ? { check: browserReleaseKarstCycles } : {}),
            },
          }),
      // The installation resolves the executor's runtime inputs as an installed release does.
      ...(browser
        ? {}
        : {
            useInstallation: (karstRoot) =>
              produceReleaseModuleRuntime(karstRoot, join(directory, RELEASE_MODULE_RUNTIME_DIR)),
          }),
      library: { url: library.url, hash: library.hash },
      compiler,
    });
    await writeFile(join(directory, LIBRARY_PARTITION_PATH), bytes);
    // `karst create` writes these as overrides, so a created project installs these files.
    return Object.freeze({ path: LIBRARY_PARTITION_PATH, pins });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** The installed roots of the release's dependency closure; Kit is a build input, not an installed root. */
export async function releaseDependencyRoots(census) {
  return Object.freeze([
    ...new Set(
      await externalPackageClosure({
        ...census,
        exactInstalledDependencies: census.exactInstalledDependencies.filter(
          ({ name }) => name !== "drizzle-kit",
        ),
      }),
    ),
  ]);
}

/**
 * An install-script approval must name a package the release installs: one of the release's
 * dependency roots (`releaseDependencyRoots`). Returns the sorted installed package names.
 * The standalone distribution harness applies the same rule to the staged release.
 */
export async function assertLifecyclePackagesInstalled(census, packageRoots) {
  const installed = new Set();
  for (const root of packageRoots) {
    installed.add(JSON.parse(await readFile(join(root, "package.json"), "utf8")).name);
  }
  for (const phase of ["bootstrap", "generatedProject"]) {
    for (const name of census.lifecycleScripts[phase]) {
      if (!installed.has(name)) {
        throw new TypeError(
          `${phase} lifecycle policy names a package the release does not install: ${name}`,
        );
      }
    }
  }
  return Object.freeze([...installed].sort(compare));
}

export async function writeReleasePackage(
  directory,
  census,
  commit,
  catalogEffectfulFiles,
  browser = false,
) {
  // Written after the manifest: the partition and, for the Node release, the Lucide assets and the
  // runtime groups the partition's installation produces.
  const reserved = [
    LIBRARY_PARTITION_PATH,
    RUNTIME_ARCHIVE_PATH,
    "package.json",
    "release-metadata.json",
    ...(browser ? [] : [LUCIDE_ASSETS_DIR, RELEASE_MODULE_RUNTIME_DIR]),
  ];
  for (const path of reserved) {
    try {
      await lstat(join(directory, path));
      throw new TypeError(`release output already contains ${path}`);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  const files = await inventoryDirectory(directory);
  const manifest = createDistManifest(
    census,
    commit,
    [...files.map((row) => row.path), ...reserved],
    catalogEffectfulFiles,
  );
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return manifest;
}

const SHELL_INDEX_HTML = "packages/browser-shell/src/index.html";

/**
 * The browser shell's frozen assets under `<staging>/frozen`. Returns `inputs`: the checkout files
 * they were built from (bundle inputs and the files read whole), repository-relative.
 */
export async function buildFrozenAssets(staging) {
  const temporary = await mkdtemp(join(tmpdir(), "karst-frozen-"));
  const inputs = new Set();
  // esbuild names inputs relative to the working directory it built in.
  const recordInputs = (result) => {
    for (const path of Object.keys(result.metafile?.inputs ?? {})) {
      const file = relative(REPO_ROOT, resolve(process.cwd(), path)).split(sep).join("/");
      if (
        !file.startsWith("../") &&
        !file.includes(":") &&
        !file.split("/").includes("node_modules")
      )
        inputs.add(file);
    }
  };
  try {
    const frozen = join(staging, "frozen");
    const projectBrowser = join(frozen, "project-browser");
    await Promise.all([
      mkdir(frozen, { recursive: true }),
      mkdir(projectBrowser, { recursive: true }),
    ]);
    const [{ buildClientLibrary, hashCanonicalId }, shell] = await Promise.all([
      frozenAssetTools(temporary),
      import(pathToFileURL(join(REPO_ROOT, "packages/browser-shell/build.mjs")).href),
    ]);
    const shellBundle = async (entry, outfile) => {
      const result = await build({
        ...shell.browserShellBuildOptions,
        entryPoints: [join(REPO_ROOT, "packages/browser-shell", entry)],
        write: false,
        outfile,
      });
      recordInputs(result);
      const text = result.outputFiles?.[0]?.text;
      if (text === undefined || text.length === 0)
        throw new TypeError(`${entry} produced no browser-shell bytes`);
      return text;
    };
    const [library, shellJs, bootGuardJs, projectShell] = await Promise.all([
      buildClientLibrary({
        dev: false,
        inputs: {
          runtimeRoot: join(staging, "dist/runtime"),
          clientExecutorModule: join(staging, "dist/runtime/client-executor.js"),
        },
      }),
      shellBundle("src/entry.ts", join(frozen, "shell.js")),
      shellBundle("src/boot-guard.ts", join(frozen, "boot-guard.js")),
      shell.buildProjectBrowserBundle({
        assetsDirectory: projectBrowser,
        manifestPath: join(projectBrowser, "project-shell-assets.v5.json"),
      }),
    ]);
    const encodedLibrary = `${JSON.stringify({
      hash: library.hash,
      url: library.url,
      bytesBase64: Buffer.from(library.bytes).toString("base64"),
      mapBase64: Buffer.from(library.map).toString("base64"),
      exports: library.exports,
    })}\n`;
    const files = new Map([
      ["index.html", await readFile(join(REPO_ROOT, SHELL_INDEX_HTML), "utf8")],
      ["shell.js", shellJs],
      ["boot-guard.js", bootGuardJs],
      ["shell.css", "#host-root { display: block; }\n"],
      ["client-library.json", encodedLibrary],
    ]);
    await Promise.all(
      [...files].map(([name, content]) => writeFile(join(frozen, name), content, "utf8")),
    );
    const digests = Object.fromEntries(
      [...files]
        .sort(([left], [right]) => compare(left, right))
        .map(([name, content]) => [
          name,
          hashCanonicalId("b3:", new TextEncoder().encode(content)),
        ]),
    );
    await writeFile(
      join(frozen, "frozen-manifest.json"),
      `${JSON.stringify({ revision: 1, files: digests })}\n`,
      "utf8",
    );
    for (const result of [
      projectShell.result,
      projectShell.highlighter,
      projectShell.graph,
      projectShell.programRuntime,
    ]) {
      recordInputs(result);
    }
    inputs.add(SHELL_INDEX_HTML);
    inputs.add(relative(REPO_ROOT, shell.UI_STYLESHEET).split(sep).join("/"));
    return { inputs: [...inputs].sort() };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function packageRootsFromMetafile(metafile) {
  const roots = new Set();
  for (const path of Object.keys(metafile.inputs)) {
    const normalized = normalize(resolve(REPO_ROOT, path));
    const marker = "/node_modules/";
    const markerAt = normalized.lastIndexOf(marker);
    if (markerAt < 0) continue;
    const after = normalized.slice(markerAt + marker.length).split("/");
    const count = after[0]?.startsWith("@") ? 2 : 1;
    const name = after.slice(0, count).join("/");
    if (name === "" || name.startsWith("@karst/")) continue;
    roots.add(normalized.slice(0, markerAt + marker.length) + name);
  }
  return roots;
}

async function exactInstalledPackageRoot(name, version) {
  const encoded = name.startsWith("@") ? name.replace("/", "+") : name;
  const prefix = `${encoded}@${version}`;
  const store = join(REPO_ROOT, "node_modules/.pnpm");
  const candidates = (await readdir(store))
    .filter((entry) => entry === prefix || entry.startsWith(`${prefix}_`))
    .sort(compare);
  for (const entry of candidates) {
    const root = join(store, entry, "node_modules", name);
    try {
      const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
      if (manifest.name === name && manifest.version === version) return root;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  throw new TypeError(`exact release dependency is not installed: ${name}@${version}`);
}

async function externalPackageClosure(census) {
  const required = [];
  const optional = [];
  for (const row of census.exactInstalledDependencies) {
    (row.optional === true ? optional : required).push(
      await exactInstalledPackageRoot(row.name, row.version),
    );
  }
  return installedPackageClosure(required, optional);
}

/**
 * Walk installed roots, including dependencies bundled inside a published package. Edges are
 * dependencies, optional dependencies and peers not marked optional, which npm installs. A
 * package is required when a path of required edges from a required root reaches it; npm and
 * pnpm skip an optional package and everything below it on a host that cannot install it. A
 * required package restricted to an os, cpu or libc refuses: it fails the install on every other
 * host. A native binding is its wrapper's optional dependency. A peer that a root provides
 * resolves to that root, as npm satisfies it from the release's top-level copy.
 */
export async function installedPackageClosure(requiredRoots, optionalRoots = []) {
  // Required packages are walked first, so a package is required exactly when its first visit is.
  const pending = { required: [...requiredRoots], optional: [...optionalRoots] };
  const rootsByName = new Map(
    [...requiredRoots, ...optionalRoots].map((path) => {
      const normalized = normalize(path);
      return [
        normalized.slice(normalized.lastIndexOf("/node_modules/") + "/node_modules/".length),
        path,
      ];
    }),
  );
  const closure = new Set();
  while (pending.required.length > 0 || pending.optional.length > 0) {
    const required = pending.required.length > 0;
    const root = await realpath((required ? pending.required : pending.optional).shift());
    if (closure.has(root)) continue;
    closure.add(root);
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    if (
      required &&
      (manifest.os !== undefined || manifest.cpu !== undefined || manifest.libc !== undefined)
    ) {
      throw new TypeError(
        `${manifest.name}@${manifest.version} is restricted to a platform and required in the release closure; depend on its wrapper`,
      );
    }
    const optional = new Set(Object.keys(manifest.optionalDependencies ?? {}));
    const peers = new Set(
      Object.keys(manifest.peerDependencies ?? {}).filter(
        (peer) =>
          manifest.peerDependenciesMeta?.[peer]?.optional !== true &&
          manifest.dependencies?.[peer] === undefined &&
          !optional.has(peer),
      ),
    );
    const normalizedRoot = normalize(root);
    const nodeModulesAt = normalizedRoot.lastIndexOf("/node_modules/");
    if (nodeModulesAt < 0)
      throw new TypeError(`installed package has no node_modules owner: ${root}`);
    const resolutionRoot = normalizedRoot.slice(0, nodeModulesAt + "/node_modules/".length);
    for (const dependency of sortedUnique([
      ...Object.keys(manifest.dependencies ?? {}),
      ...peers,
      ...optional,
    ])) {
      try {
        let child = peers.has(dependency) ? rootsByName.get(dependency) : undefined;
        if (child === undefined) {
          try {
            child = await realpath(join(root, "node_modules", dependency));
          } catch (error) {
            if (error?.code !== "ENOENT") throw error;
            child = await realpath(join(resolutionRoot, dependency));
          }
        }
        (required && !optional.has(dependency) ? pending.required : pending.optional).push(child);
      } catch (error) {
        if (error?.code === "ENOENT" && optional.has(dependency)) continue;
        if (error?.code === "ENOENT") {
          throw new TypeError(
            `${manifest.name}@${manifest.version} is missing dependency ${dependency}`,
          );
        }
        throw error;
      }
    }
  }
  return closure;
}

export async function generateNotices(staging, census, metafile) {
  const sections = [];
  for (const path of [...census.noticeInput.karstFiles].sort(compare)) {
    sections.push(`# ${path}\n\n${(await readFile(join(REPO_ROOT, path), "utf8")).trim()}\n`);
  }
  // The shell's frozen assets carry the DM Sans font files; their OFL licence ships with them.
  const shell = await import(
    pathToFileURL(join(REPO_ROOT, "packages/browser-shell/build.mjs")).href
  );
  const roots = new Set([
    ...packageRootsFromMetafile(metafile),
    ...(await externalPackageClosure(census)),
    ...SPELLING_DATA_PACKAGES.map(spellingDataPackageRoot),
    shell.sansFontPackageRoot(),
    // `dist/typescript/`, copied rather than bundled.
    releaseTypeScriptSource(),
  ]);
  const packages = new Map();
  for (const root of roots) {
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    packages.set(`${manifest.name}@${manifest.version}`, root);
  }
  for (const [key, root] of [...packages].sort(([left], [right]) => compare(left, right))) {
    const files = (await readdir(root))
      .filter((file) =>
        /^(?:licen[cs]e|notice|copying|thirdpartynotice\w*)(?:[._-].*)?$/iu.test(file),
      )
      .sort(compare);
    for (const file of files) {
      sections.push(`# ${key} — ${file}\n\n${(await readFile(join(root, file), "utf8")).trim()}\n`);
    }
    const attribution = NOTICE_ATTRIBUTIONS[key.slice(0, key.lastIndexOf("@"))];
    if (attribution !== undefined) sections.push(`# ${key} — attribution\n\n${attribution}\n`);
  }
  await writeFile(join(staging, "THIRD_PARTY_NOTICES.md"), `${sections.join("\n")}\n`, "utf8");
}

export async function inventoryDirectory(root, excluded = new Set()) {
  const rows = [];
  const walk = async (at) => {
    for (const entry of (await readdir(at, { withFileTypes: true })).sort((a, b) =>
      compare(a.name, b.name),
    )) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const name = normalize(relative(root, path));
        if (!excluded.has(name))
          rows.push(Object.freeze({ path: name, digest: sha256(await readFile(path)) }));
      } else {
        throw new TypeError(
          `release staging contains a non-file entry: ${normalize(relative(root, path))}`,
        );
      }
    }
  };
  await walk(root);
  return rows;
}

export function assertNoForbiddenStageFiles(files) {
  const failures = [];
  for (const file of files) {
    const segments = normalize(file).split("/");
    if (segments[0] === STARTERS_DIRECTORY) {
      // A starter's `public/` takes any asset name, but never staged-out source or maps.
      if (
        !STARTER_SOURCE_FILE.test(normalize(file)) ||
        (segments[2] === "public" && FORBIDDEN_STAGE_EXTENSIONS.has(extname(file)))
      )
        failures.push(file);
      continue;
    }
    if (!file.endsWith(".d.ts") && FORBIDDEN_STAGE_EXTENSIONS.has(extname(file)))
      failures.push(file);
    else if (segments.some((segment) => FORBIDDEN_STAGE_SEGMENTS.has(segment))) failures.push(file);
    else if (/^(?:tsconfig|vitest\.config|vite\.config)(?:\.|$)/u.test(basename(file)))
      failures.push(file);
  }
  if (failures.length > 0) throw new TypeError(`forbidden release file(s): ${failures.join(", ")}`);
}

const INSTALLED_READ_OWNERS = Object.freeze([
  // Upgrade owns installation replacement and verification before runtime authority acquisition.
  "packages/cli/src/upgrade.ts",
  // Reads the running and recorded releases' `package.json` versions to place and prune the
  // per-release Node compile cache.
  "packages/cli/src/release-compile-cache-dir.ts",
  // Node's package lookup of an installed package.
  "packages/project-service/src/installed-input.ts",
  // The dependency installs, which read and write `node_modules` and the
  // lockfile.
  "packages/project-service/src/dependency-browser-runtime.ts",
  "packages/project-service/src/dependency-transaction.ts",
  // Creation and upgrade warm the compile cache from the installed `karst`.
  "packages/project-service/src/release-compile-cache.ts",
  "packages/project-service/src/installed-checker-authority.ts",
  "packages/ts-checker/src/installed-checker-lsp-verdict.ts",
  // Loads the compiler at the directory the Strada authority names (`--compiler-directory`).
  "packages/ts-checker/src/strada-lsp-server.ts",
  "packages/app-host/src/module-executor.ts",
  // Reads the installed Pi agent core's manifest before loading the release's patched loop for it.
  "packages/project-service/src/pi-library.ts",
  // The selected browser profile pins and verifies these installed provider files before initialization.
  "packages/browser-runtime/src/providers.ts",
  "packages/os/src/browser-sqlite.ts",
  // The Cloudflare tab build bundles the exported tree's packages: the package view reads the
  // lockfile's instances from the image and the project's install, and the guest loads the
  // image's compilers, the native build the project's.
  "packages/project-service/src/cloudflare/build/packages.ts",
  "packages/project-service/src/cloudflare/build/guest.ts",
  "packages/project-service/src/cloudflare/build/native.ts",
]);

const INSTALLED_READS = Object.freeze([
  /\b(?:readFile(?:Sync)?|readUtf8|readPackageManifest)\s*\([^)]{0,240}(?:package\.json|package-lock\.json|pnpm-lock\.yaml|node_modules)/su,
  /\b(?:join|resolve)\s*\([^)]{0,240}(?:package\.json|package-lock\.json|pnpm-lock\.yaml|node_modules)/su,
  /\brequire\.resolve\s*\([^)]{0,240}package\.json/su,
]);
const INSTALLED_PATH_NON_READS = Object.freeze([
  {
    // The source-tree host launch passes a package resolution root to its child; no read occurs here.
    path: "packages/project-service/src/local-process-lifecycle.ts",
    pattern:
      /\bprojectPackageRoot\s*:\s*join\s*\(\s*this\.options\.project\.root\s*,\s*["']node_modules["']\s*\)/gu,
  },
  {
    // Source text of the generated npm postinstall script; Karst never runs it.
    path: "packages/cli/src/create-templates.ts",
    pattern: /\bconst\s+NPM_PATCH_APPLIER_SOURCE\s*=\s*`(?:[^`\\]|\\[\s\S])*`;/gu,
  },
  {
    // Source text of the export's generated `karst/lucide-imports.ts`, which reads the exported
    // app's own `@lucide/solid`; Karst never runs it.
    path: "packages/cli/src/eject-v5.ts",
    pattern:
      /\bconst\s+NATIVE_LUCIDE_IMPORTS_TS\s*=(?:\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')\s*\+)*\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')\s*;/gu,
  },
  {
    // Native eject reads which lockfile its own staging directory holds, not an installed tree.
    path: "packages/cli/src/eject-command.ts",
    pattern: /\bexistsSync\s*\(\s*join\s*\(\s*stage\s*,\s*["']pnpm-lock\.yaml["']\s*\)\s*\)/gu,
  },
  {
    path: "packages/cli/src/create.ts",
    pattern:
      /\brm\s*\(\s*(?:join|resolve)\s*\([^()]{0,240}["']node_modules["']\s*\)\s*,\s*\{\s*recursive\s*:\s*true\s*,\s*force\s*:\s*true\s*\}\s*\)/gu,
  },
  {
    path: "packages/app-host/src/module-executor.ts",
    pattern:
      /\bwriteFile\s*\(\s*join\s*\(\s*moduleRoot\s*,\s*["']package\.json["']\s*\)\s*,\s*["']\{[\\"]type[\\"]:[\\"]module[\\"]\}\\n["']\s*,\s*["']utf8["']\s*\)/gu,
  },
  {
    path: "packages/app-host/src/module-executor.ts",
    pattern:
      /\bconst\s+destination\s*=\s*join\s*\(\s*moduleRoot\s*,\s*["']node_modules["']\s*,\s*\.\.\.segments\s*\)\s*;/gu,
  },
]);

function installedReadSource(path, text) {
  let inspected = text;
  const normalized = normalize(path);
  for (const exception of INSTALLED_PATH_NON_READS) {
    if (normalized === exception.path) inspected = inspected.replace(exception.pattern, "");
  }
  return inspected;
}

/** Installed graph reads belong to authority acquisition or explicit installation replacement. */
export function assertProductionInstalledReadClosure(sources, checkout = REPO_ROOT) {
  for (const [path, text] of Object.entries(sources)) {
    if (text.includes(checkout)) throw new TypeError(`${path} contains the selected checkout path`);
    if (/\bNODE_PATH\b/u.test(text))
      throw new TypeError(`${path} retains ambient NODE_PATH authority`);
    if (/tsx[\\/]esm[\\/]api/u.test(text)) {
      throw new TypeError(`${path} retains a source-time tsx loader`);
    }
    const inspected = installedReadSource(path, text);
    const installedRead = INSTALLED_READS.some((pattern) => pattern.test(inspected));
    if (
      installedRead &&
      !INSTALLED_READ_OWNERS.some((owner) => normalize(path).startsWith(owner))
    ) {
      throw new TypeError(
        `${path} performs an undeclared installed-tree read outside installed authority`,
      );
    }
  }
}

async function productionSources(metafile) {
  const entries = await Promise.all(
    Object.keys(metafile.inputs)
      .map(normalize)
      .filter((path) => path.startsWith("packages/"))
      .map(async (path) => [path, await readFile(join(REPO_ROOT, path), "utf8")]),
  );
  return Object.fromEntries(entries);
}

async function verifyTargets(staging, census, browser) {
  const required = [
    ...census.productionEntries.map((row) => row.output),
    ...census.projectExports.flatMap((row) => [row.output, row.declarations]),
    ...census.projectExports.flatMap((row) =>
      row.server === undefined ? [] : [row.server.output],
    ),
    CATALOG_THEME.output,
    "frozen/frozen-manifest.json",
    "frozen/project-browser/project-shell-assets.v5.json",
    "dist/runtime/client-executor.js",
    ...(browser
      ? []
      : [
          `${RELEASE_MODULE_RUNTIME_DIR}/node-async-local/worker/__karst/runtime.js`,
          ...LUCIDE_ASSET_FILES.map((file) => `${LUCIDE_ASSETS_DIR}/${file}`),
        ]),
    ...SPELLING_DATA_FILES.map((file) => `${SPELLING_DATA_DIRECTORY}/${file.name}`),
    `${RELEASE_TYPESCRIPT_DIRECTORY}/lib/typescript.js`,
    // The browser image loads its own patched Pi bundle (`browser-pi-library.ts`).
    ...(browser ? [] : [`${RELEASE_PI_AGENT_LOOP_DIRECTORY}/agent-loop.js`]),
    "THIRD_PARTY_NOTICES.md",
    ...(browser
      ? []
      : (await starterNames()).map((name) => `${STARTERS_DIRECTORY}/${name}/src/app.tsx`)),
  ];
  for (const target of required) {
    if (!(await stat(join(staging, target))).isFile())
      throw new TypeError(`release target is absent: ${target}`);
  }
  const javaScriptTargets = [
    ...census.productionEntries.map((entry) => entry.output),
    ...census.projectExports.map((entry) => entry.output),
    ...census.projectExports.flatMap((entry) =>
      entry.server === undefined ? [] : [entry.server.output],
    ),
  ];
  const nodeTargets = new Set(census.productionEntries.map((entry) => entry.output));
  for (const target of javaScriptTargets) {
    const path = join(staging, target);
    await runFile(process.execPath, ["--check", path], { encoding: "utf8" });
    const text = await readFile(path, "utf8");
    if (nodeTargets.has(target)) assertNodeEsmRequireBridge(text, target);
  }
}

/** Edge's ESM loader rejects Node shebangs; preserve line positions in browser executables. */
export async function commentBrowserExecutableShebangs(staging, census = releaseInputs) {
  for (const { output } of census.productionEntries) {
    const path = join(staging, output);
    const source = await readFile(path, "utf8");
    if (source.startsWith("#!")) {
      await writeFile(path, `//${source.slice(2)}`, "utf8");
    }
  }
}

/** The runtime-only `karst` archive inside the release, which every native export embeds. */
export const RUNTIME_ARCHIVE_PATH = "runtime/karst.tgz";

/**
 * Build the runtime-only package from the assembled release and keep its archive at
 * `RUNTIME_ARCHIVE_PATH`. Its file plan names only the app-facing entries, so the archive is not in it.
 * Returns the metadata row: the archive's path, sha256 content hash, sha512 integrity and entries.
 */
async function releaseRuntimePackage(output) {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-out-"));
  try {
    const row = await buildRuntimePackage({ release: output, destination: temporary });
    const bytes = await readFile(join(temporary, row.file));
    await mkdir(join(output, dirname(RUNTIME_ARCHIVE_PATH)), { recursive: true });
    await writeFile(join(output, RUNTIME_ARCHIVE_PATH), bytes);
    return Object.freeze({
      path: RUNTIME_ARCHIVE_PATH,
      contentHash: row.contentHash,
      integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      entries: row.entries,
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/**
 * `buildCache` (`{ directory, toolchain }`) selects a `ReleaseBuildCache`: commit-independent units
 * (project exports, declarations, the client executor runtime, installed reference facts) are
 * reused from earlier assemblies whose inputs match, with byte-identical results. It requires this
 * module to run from a fresh clone of the selected commit with a frozen install by `toolchain`
 * (`{ node, npm, pnpm }`), as the browser payload build prepares; keys read that commit's blobs.
 * `progress(label)` is called as each assembly phase starts.
 */
export async function assembleRelease({
  staging,
  commit: requestedCommit,
  variant = "node",
  buildCache,
  progress = () => {},
} = {}) {
  if (typeof staging !== "string" || staging === "") throw new TypeError("--staging is required");
  if (!RELEASE_VARIANTS.has(variant)) throw new TypeError(`unknown release variant ${variant}`);
  const browser = variant === "browser";
  if (!isSupportedNodeRuntimeVersion(process.versions.node)) {
    throw new TypeError(
      `release assembly requires Node >=24.15.0 <25 or 26.x; found ${process.versions.node}`,
    );
  }
  const output = resolve(staging);
  if (output === REPO_ROOT || output.startsWith(`${REPO_ROOT}${sep}`)) {
    throw new TypeError("release staging must be outside the Karst checkout");
  }
  await assertFreshDirectory(output);
  const commit = await selectedCommit(requestedCommit);
  // Taken when assembly starts: the archive's installs resolve nothing published after it.
  const resolutionCutoff = new Date().toISOString();
  const census = releaseInputs;
  await mkdir(output, { recursive: false });
  const cacheDirectory = buildCache === undefined ? undefined : resolve(buildCache.directory);
  if (
    cacheDirectory !== undefined &&
    (cacheDirectory === REPO_ROOT || cacheDirectory.startsWith(`${REPO_ROOT}${sep}`))
  ) {
    throw new TypeError("release build cache must be outside the Karst checkout");
  }
  const cache =
    cacheDirectory === undefined
      ? undefined
      : await openReleaseBuildCache({
          directory: cacheDirectory,
          repository: REPO_ROOT,
          commit,
          staging: output,
          esbuild,
          toolchain: buildCache.toolchain,
        });
  progress("bundle executables");
  const executableMetafile = await buildExecutables(
    output,
    census,
    commit,
    {},
    browser ? [cacheablePlugin(browserPlatformAliasPlugin())] : [],
    cache,
  );
  if (browser) {
    assertBrowserPlatformBundled(executableMetafile);
    await commentBrowserExecutableShebangs(output, census);
  }
  assertProductionInstalledReadClosure(await productionSources(executableMetafile));
  progress("build project exports, Solid kernel, client runtime");
  const [project] = await Promise.all([
    buildProjectExports(output, census, commit, cache, undefined, variant),
    transpileSolidKernel(output),
    bundleClientExecutorRuntime(output, cache),
  ]);
  progress("build frozen assets");
  await buildFrozenAssets(output);
  progress("copy spelling data and starters");
  await copySpellingData(output);
  // The browser image carries no starter: karstbox opens a starter bundle.
  if (!browser) await copyStarters(output);
  const outputExternalImports = sortedUnique([
    ...metafileExternalImports(executableMetafile),
    ...project.imports,
  ]);
  assertOutputImports(outputExternalImports, exactMap(census.exactInstalledDependencies));
  const origins = sortedUnique([...privateOrigins(executableMetafile), ...project.origins]);
  const expectedOrigins = sortedUnique(census.privateWorkspaceOrigins);
  const exportDonorOrigins = new Set(
    census.projectExports.flatMap((row) =>
      row.sources.flatMap((source) => {
        const match = /^packages\/([^/]+)\//u.exec(source.path);
        return match === null ? [] : [match[1]];
      }),
    ),
  );
  const missingOrigins = expectedOrigins.filter((name) => !origins.includes(name));
  const unexplainedMissingOrigins = missingOrigins.filter((name) => !exportDonorOrigins.has(name));
  if (unexplainedMissingOrigins.length > 0) {
    throw new TypeError(
      `private workspace origin drift: unexplained missing ${unexplainedMissingOrigins.join(",")}; ` +
        `found ${origins.join(",")}`,
    );
  }
  progress("generate notices");
  await generateNotices(output, census, executableMetafile);
  progress("write package manifest");
  const installedPackages = await assertLifecyclePackagesInstalled(
    census,
    await releaseDependencyRoots(census),
  );
  const manifest = await writeReleasePackage(
    output,
    census,
    commit,
    project.catalogEffectfulFiles,
    browser,
  );
  progress("build icon assets");
  if (!browser) await buildLucideAssets(output, census, cache);
  progress("write library partition");
  const libraryPartition = await writeReleaseLibraryPartition(
    output,
    manifest.version,
    browser,
    cacheDirectory === undefined
      ? undefined
      : join(dirname(cacheDirectory), "release-partition-closure"),
  );
  progress("verify targets");
  await verifyTargets(output, census, browser);
  progress("build runtime package");
  const runtimePackage = await releaseRuntimePackage(output);
  progress("write release metadata");
  const files = await inventoryDirectory(output);
  assertNoForbiddenStageFiles(files.map((row) => row.path));
  const metadata = {
    schema: "karst.standalone-release.v1",
    ...(browser ? { variant } : {}),
    ...(browser
      ? {
          browserTransforms: [
            "solid-roster-self-structured-clone/1",
            "executable-shebang-comment/1",
          ],
        }
      : {}),
    name: "karst",
    version: releaseVersion(commit),
    commit,
    resolutionCutoff,
    origins: [
      ...census.privateWorkspaceOrigins.map((name) => ({
        package: `@karst/${name}`,
        commit,
        disposition: origins.includes(name) ? "bundled-input" : "project-export-donor",
      })),
    ],
    entries: census.productionEntries.map(({ id, output, disposition }) => ({
      id,
      output,
      disposition,
    })),
    projectExports: census.projectExports.map(({ specifier, output, declarations }) => ({
      specifier,
      output,
      declarations,
    })),
    nonStaticReachability: {
      dynamicImports: census.dynamicImports.map(([source, target]) => ({ source, target })),
      runtimeInputs: census.runtimeFileInputs.map(
        ({ id, files: inputs, disposition, successorTask }) => ({
          id,
          inputs,
          disposition,
          successorTask,
        }),
      ),
    },
    externals: {
      imports: outputExternalImports,
      dependencies: census.exactInstalledDependencies.filter(({ name }) => name !== "drizzle-kit"),
      nativeInputs: census.exactInstalledDependencies.filter(
        (row) => row.rule === "native-platform-execution",
      ),
      // Every package the release's dependency closure installs; lifecycle approvals name only these.
      installedPackages,
    },
    libraryPartition,
    runtimePackage,
    notices: {
      output: "THIRD_PARTY_NOTICES.md",
      digest: files.find((row) => row.path === "THIRD_PARTY_NOTICES.md")?.digest,
      input: census.noticeInput,
    },
    lifecycleScripts: census.lifecycleScripts,
    runtimeAssets: files.filter(
      (row) => row.path.startsWith("frozen/") || row.path.startsWith("dist/runtime/"),
    ),
    files,
  };
  await writeFile(
    join(output, "release-metadata.json"),
    `${JSON.stringify(metadata, null, 2)}\n`,
    "utf8",
  );
  const finalFiles = await inventoryDirectory(output);
  assertNoForbiddenStageFiles(finalFiles.map((row) => row.path));
  const resultDigest = sha256(
    Buffer.from(finalFiles.map((row) => `${row.path}\0${row.digest}`).join("\n")),
  );
  if (!SHA256.test(resultDigest)) throw new TypeError("release result digest is invalid");
  await cache?.prune();
  return Object.freeze({
    staging: output,
    commit,
    version: manifest.version,
    resultDigest,
    files: finalFiles,
  });
}

function parseArgs(argv) {
  let staging;
  let commit;
  let variant;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--staging") staging = argv[++index];
    else if (flag === "--commit") commit = argv[++index];
    else if (flag === "--variant") variant = argv[++index];
    else throw new TypeError(`unknown release assembly argument ${flag}`);
  }
  return { staging, commit, variant };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assembleRelease(parseArgs(process.argv.slice(2))).then(
    (result) => process.stdout.write(`${JSON.stringify(result)}\n`),
    (error) => {
      process.stderr.write(
        `karst-release: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}
