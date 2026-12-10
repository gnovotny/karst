import { builtinModules, createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { cp, readdir, readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { SOLID_ECOSYSTEM } from "../../catalog/src/solid-ecosystem.gen.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(HERE, "../package.json"));
const esbuild = require("esbuild");
const ts = require("@typescript/typescript6");
const SCRIPT = new Set([".js", ".mjs"]);
const MEASURED_CYCLIC_PACKAGES = Object.freeze({
  "@solidjs/signals": SOLID_ECOSYSTEM["@solidjs/signals"],
  // The `karst` release depends on tsrs (native checker only); its unused JS API has cycles.
  tsrs: "0.23.0-ts7.1.0-beta",
  typebox: "1.3.27",
});
const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const PI_VERSION = "1.7.0";
/** Pi's shipped bundle entries: its executables `cli-runtime.js` (`pi`) and `rpc-entry.js`, and its library. */
const PI_SHIPPED_ENTRIES = Object.freeze([
  "dist/bundle/cli-runtime.js",
  "dist/bundle/index.js",
  "dist/bundle/rpc-entry.js",
]);
/** The library entry, the one bundle entry the image keeps: the Pi Worker imports it. */
const PI_LIBRARY_ENTRY = "dist/bundle/index.js";
/** The rebuilt library's code, which `PI_LIBRARY_ENTRY` re-exports (`rebundleBrowserPi`). */
const PI_LIBRARY_CHUNK = "chunks/library.js";
/**
 * Pi's executables in its shipped bundle, `bin.pi`'s shim included. No browser runtime path runs
 * Pi as a process, so the image leaves them out.
 */
const PI_EXECUTABLES = Object.freeze([
  "dist/bundle/cli.js",
  "dist/bundle/cli-runtime.js",
  "dist/bundle/rpc-entry.js",
]);
const PI_CODEMODE_WORKER = "dist/bundle/chunks/codemode-worker.js";
const QUICKJS_VERSION = "3.6.2";
/** Unbundled output under Pi's dist/ that the bundle does not read; export-html's scripts are page assets. */
const PI_UNBUNDLED =
  /^dist\/(?!bundle\/|core\/export-html\/(?:template\.js$|vendor\/)).*\.(?:js|d\.ts)$/u;

function inside(root, file) {
  const path = relative(root, file);
  return path !== ".." && !path.startsWith(`..${sep}`) && !path.startsWith("/");
}

function exportedScripts(value, found = new Set()) {
  if (typeof value === "string") {
    if (value.startsWith("./") && SCRIPT.has(extname(value))) found.add(value);
  } else if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (key !== "types" && !key.includes("*")) exportedScripts(nested, found);
    }
  }
  return found;
}

function entries(root, manifest) {
  const scripts = exportedScripts(manifest.exports);
  for (const value of [manifest.main, manifest.module]) {
    if (typeof value === "string" && SCRIPT.has(extname(value))) scripts.add(value);
  }
  if (scripts.size === 0 && existsSync(join(root, "index.js"))) scripts.add("./index.js");
  return [...scripts]
    .map((path) => resolve(root, path))
    .filter((path) => inside(root, path) && existsSync(path));
}

function staticRelativeImports(file) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const imports = [];
  for (const statement of source.statements) {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text.startsWith(".")
    ) {
      imports.push(statement.moduleSpecifier.text);
    }
  }
  return imports;
}

function resolvedScript(from, specifier, root) {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, `${base}.js`, `${base}.mjs`, join(base, "index.js")]) {
    if (inside(root, candidate) && existsSync(candidate) && statSync(candidate).isFile())
      return candidate;
  }
  throw new TypeError(`browser image ESM import is missing: ${from} -> ${specifier}`);
}

async function installedPackageRoots(nodeModulesRoot) {
  const roots = [];
  const walk = async (modules) => {
    if (!existsSync(modules)) return;
    for (const row of await readdir(modules, { withFileTypes: true })) {
      if (!row.isDirectory() || row.name.startsWith(".")) continue;
      const path = join(modules, row.name);
      if (row.name.startsWith("@")) {
        for (const scoped of await readdir(path, { withFileTypes: true })) {
          if (scoped.isDirectory()) {
            const packageRoot = join(path, scoped.name);
            roots.push(packageRoot);
            await walk(join(packageRoot, "node_modules"));
          }
        }
      } else {
        roots.push(path);
        await walk(join(path, "node_modules"));
      }
    }
  };
  await walk(nodeModulesRoot);
  return roots;
}

/**
 * Report cycles reachable from each installed package's public JavaScript entries, or only from the
 * package roots `only` names (paths relative to `nodeModulesRoot`).
 */
export async function reachableEsmCycles(nodeModulesRoot, only) {
  const cycles = [];
  const visitPackage = async (root) => {
    const manifestPath = join(root, "package.json");
    if (!existsSync(manifestPath)) return;
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const visiting = new Map();
    const visited = new Set();
    const visit = (file, stack) => {
      if (
        visited.has(file) ||
        !SCRIPT.has(extname(file)) ||
        (extname(file) === ".js" && manifest.type !== "module")
      )
        return;
      const at = visiting.get(file);
      if (at !== undefined) {
        cycles.push({
          package: manifest.name,
          root: relative(nodeModulesRoot, root),
          files: stack.slice(at).map((path) => relative(root, path)),
        });
        return;
      }
      visiting.set(file, stack.length);
      const next = [...stack, file];
      for (const specifier of staticRelativeImports(file))
        visit(resolvedScript(file, specifier, root), next);
      visiting.delete(file);
      visited.add(file);
    };
    for (const entry of entries(root, manifest)) visit(entry, []);
  };
  const roots =
    only === undefined
      ? await installedPackageRoots(nodeModulesRoot)
      : [...only].map((root) => join(nodeModulesRoot, root));
  for (const root of roots) await visitPackage(root);
  return cycles;
}

/** Collapse each public entry of a measured pinned package without changing its exported paths. */
async function prebundleMeasuredPackageAt(root, name) {
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const pin = MEASURED_CYCLIC_PACKAGES[name];
  if (manifest.name !== name || manifest.version !== pin) {
    throw new TypeError(`browser image ${name} differs from the measured cycle pin`);
  }
  const entryPoints = entries(root, manifest);
  let outputs = 0;
  // esbuild defaults both .js and .mjs entry outputs to .js; separate groups preserve both exports.
  for (const extension of SCRIPT) {
    // A .js file in a package without type:module may be a CommonJS path.
    if (extension === ".js" && manifest.type !== "module") continue;
    const selected = entryPoints.filter((path) => extname(path) === extension);
    if (selected.length === 0) continue;
    const result = await esbuild.build({
      entryPoints: selected,
      absWorkingDir: root,
      outbase: root,
      outdir: root,
      entryNames: "[dir]/[name]",
      chunkNames: "dist/karst-chunks/[name]-[hash]",
      outExtension: { ".js": extension },
      bundle: true,
      splitting: true,
      packages: "external",
      platform: "neutral",
      format: "esm",
      write: false,
      logLevel: "silent",
    });
    for (const output of result.outputFiles) {
      if (!inside(root, output.path))
        throw new TypeError(`${name} prebundle escaped its package root`);
      await mkdir(dirname(output.path), { recursive: true });
      // pnpm can hardlink installed entries to its shared store. Replace the inode, never rewrite it.
      const temporary = `${output.path}.karst-${globalThis.crypto.randomUUID()}`;
      try {
        await writeFile(temporary, output.contents);
        await rename(temporary, output.path);
      } finally {
        await rm(temporary, { force: true });
      }
      outputs++;
    }
  }
  return Object.freeze({ package: manifest.name, version: manifest.version, outputs });
}

async function replaceFile(path, contents) {
  // pnpm can hardlink installed entries to its shared store. Replace the inode, never rewrite it.
  const temporary = `${path}.karst-${globalThis.crypto.randomUUID()}`;
  try {
    await writeFile(temporary, contents);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function packageFiles(root, directory = root) {
  const files = [];
  for (const row of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, row.name);
    if (row.isDirectory()) files.push(...(await packageFiles(root, path)));
    else files.push(relative(root, path).split(sep).join("/"));
  }
  return files;
}

function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Literal package loads, including the shipped Codemode executor's createRequire(...).resolve. */
const LITERAL_PACKAGE_LOAD =
  /(?<![\w$.])(?:(?:__)?require\d*(?:\.resolve)?|createRequire\(import\.meta\.url\)\.resolve|import)\(\s*"((?:@[\w.-]+\/)?\w[\w.-]*(?:\/[\w./-]*)?)"\s*\)/gu;

async function assertPiRuntimeAssets(pi) {
  if (!existsSync(join(pi, PI_CODEMODE_WORKER))) {
    throw new TypeError("browser Pi Codemode worker is missing");
  }
  const requireFromPi = createRequire(join(pi, "package.json"));
  const quickjs = JSON.parse(
    await readFile(requireFromPi.resolve("quickjs-wasi/package.json"), "utf8"),
  );
  if (
    quickjs.version !== QUICKJS_VERSION ||
    !existsSync(requireFromPi.resolve("quickjs-wasi/quickjs.wasm"))
  ) {
    throw new TypeError("browser Pi QuickJS assets differ from the selected package pin");
  }
}

/** The bundle's module graph from `entries`, packages external: static and literal dynamic imports. */
async function piBundleGraph(pi, entries) {
  const result = await esbuild.build({
    entryPoints: entries.map((path) => join(pi, path)),
    absWorkingDir: pi,
    outdir: join(pi, ".karst-scan"),
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  return result.metafile;
}

const PI_AGENT = "@earendil-works/pi-coding-agent";
const PI_AI = "@earendil-works/pi-ai";

/**
 * A module of the given export names, each a value that refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE
 * `module-unavailable` when called, constructed or used as an object (the Node layer's refusal
 * shape: on use, never at import). `subject` names the module and what the browser runtime lacks.
 */
function refusingModule(subject, names) {
  return `// Karst browser image: ${subject}.
const subject = ${JSON.stringify(subject)};
function refuse() {
  const params = { component: "browser-node-layer", reason: "module-unavailable", subject };
  const repair = { id: "report-system-fault", params };
  throw Object.assign(
    new Error("KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide module-unavailable " + subject),
    { code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE", fault: "system", params, repair, metadata: { fault: "system", params, repair } },
  );
}
const unavailable = new Proxy(refuse, {
  get: (target, key) => (key === "then" || typeof key === "symbol" ? undefined : refuse),
});
export { ${names.map((name) => `unavailable as ${name}`).join(", ")} };
`;
}

/** A stub for `module` (a package path) that refuses: `feature` is unavailable in the browser runtime. */
function unavailableModule(module, feature, names) {
  return refusingModule(`${module}: ${feature} is unavailable in the browser runtime`, names);
}

/**
 * Modules the browser image replaces when it rebundles Pi, by package path. highlight.js serves
 * only Pi's TUI, which the browser never runs (the Pi Worker imports the library). undici serves only Pi's global dispatcher, whose `fetch` would replace the
 * runtime's; without it Pi's requests use the runtime's fetch. The others are code only an unadmitted
 * provider, the TUI or an unbundled Pi reaches; each loads only by dynamic import and refuses on use:
 * the Mistral, Google Vertex and Azure OpenAI APIs (only the `mistral`, `google-vertex` and `azure`
 * providers' models use them; `karstboxProviderPolicy` admits none), llama.cpp's
 * classifier (Pi's `llama` extension provider), the TUI's 3D easter egg, Pi's unbundled extension
 * loader (a bundled Pi loads extensions, Karst's included, through `jiti-static-loader`) and the
 * proxy agent gaxios loads only when a proxy is configured (proxy settings have no effect here).
 */
const PI_BROWSER_REPLACEMENTS = Object.freeze({
  [`${PI_AGENT}/dist/utils/syntax-highlight.js`]: `// Karst browser image: plain text in place of highlight.js.
import { decodeHtmlEntityAt } from "./html.js";
export function loadAllHighlightLanguages() {
  return Promise.resolve();
}
function plain(text, theme) {
  const format = theme.default;
  return format ? text.split("\\n").map((line) => (line ? format(line) : line)).join("\\n") : text;
}
export function renderHighlightedHtml(html, theme = {}) {
  let text = "";
  for (let index = 0; index < html.length; ) {
    const tag = /^<\\/?span[^>]*>/.exec(html.slice(index, index + 256));
    if (tag) {
      index += tag[0].length;
      continue;
    }
    const decoded = html[index] === "&" ? decodeHtmlEntityAt(html, index) : undefined;
    text += decoded ? decoded.text : html[index];
    index += decoded ? decoded.length : 1;
  }
  return plain(text, theme);
}
export function highlight(code, options = {}) {
  return plain(code, options.theme ?? {});
}
export function supportsLanguage() {
  return false;
}
export function getHighlightLanguageCount() {
  return 0;
}
`,
  [`${PI_AGENT}/dist/core/http-dispatcher.js`]: `// Karst browser image: the runtime's fetch carries Pi's requests; no undici dispatcher.
export const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000;
export const HTTP_IDLE_TIMEOUT_CHOICES = [
  { label: "30 sec", timeoutMs: 30_000 },
  { label: "1 min", timeoutMs: 60_000 },
  { label: "2 min", timeoutMs: 120_000 },
  { label: "5 min", timeoutMs: 300_000 },
  { label: "disabled", timeoutMs: 0 },
];
export function parseHttpIdleTimeoutMs(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.toLowerCase() === "disabled") return 0;
    if (trimmed.length === 0) return undefined;
    return parseHttpIdleTimeoutMs(Number(trimmed));
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}
export function formatHttpIdleTimeoutMs(timeoutMs) {
  const choice = HTTP_IDLE_TIMEOUT_CHOICES.find((item) => item.timeoutMs === timeoutMs);
  return choice ? choice.label : \`\${timeoutMs / 1000} sec\`;
}
export function applyHttpProxySettings() {}
export function configureHttpDispatcher(timeoutMs = DEFAULT_HTTP_IDLE_TIMEOUT_MS) {
  if (parseHttpIdleTimeoutMs(timeoutMs) === undefined) {
    throw new Error(\`Invalid HTTP idle timeout: \${String(timeoutMs)}\`);
  }
}
`,
  [`${PI_AI}/dist/api/mistral-conversations.js`]: unavailableModule(
    `${PI_AI}/dist/api/mistral-conversations.js`,
    "the Mistral API",
    ["stream", "streamSimple"],
  ),
  [`${PI_AI}/dist/api/google-vertex.js`]: unavailableModule(
    `${PI_AI}/dist/api/google-vertex.js`,
    "the Google Vertex API",
    ["stream", "streamSimple"],
  ),
  [`${PI_AI}/dist/api/azure-openai-responses.js`]: unavailableModule(
    `${PI_AI}/dist/api/azure-openai-responses.js`,
    "the Azure OpenAI API",
    ["stream", "streamSimple"],
  ),
  [`${PI_AI}/dist/api/llama-cpp-classify.js`]: unavailableModule(
    `${PI_AI}/dist/api/llama-cpp-classify.js`,
    "the llama.cpp classifier",
    [
      "answerFromProbabilities",
      "classify",
      "labelProbabilities",
      "llamaServerRoot",
      "peakConfidence",
      "renderQuestion",
    ],
  ),
  [`${PI_AGENT}/dist/modes/interactive/components/easter-egg-3d.js`]: unavailableModule(
    `${PI_AGENT}/dist/modes/interactive/components/easter-egg-3d.js`,
    "the TUI's 3D easter egg",
    ["EasterEgg3dAnimation", "playEasterEgg3d"],
  ),
  [`${PI_AGENT}/dist/core/extensions/jiti-loader.js`]: unavailableModule(
    `${PI_AGENT}/dist/core/extensions/jiti-loader.js`,
    "Pi's unbundled extension loader",
    ["createJiti"],
  ),
});

/** The proxy agent Pi's https-proxy-agent plugin loads; the browser image swaps it the same way. */
const PI_BROWSER_PROXY_AGENT = unavailableModule("https-proxy-agent", "an HTTP proxy", [
  "HttpsProxyAgent",
]);

/**
 * Pi's shipped lazy entries the main chunks load by computed path that the browser runtime never
 * reaches, replaced in place: the Amazon Bedrock API (the `amazon-bedrock` provider) and the
 * OAuth flow `KARSTBOX_LOGINS` does not name (Radius).
 */
const PI_BROWSER_LAZY_STUBS = Object.freeze({
  "bedrock-converse-stream.js": ["the Amazon Bedrock API", ["stream", "streamSimple"]],
  "radius.js": ["Radius sign-in", ["createRadiusOAuth"]],
});

/** Packages the rebundled browser Pi must not contain. */
const PI_BROWSER_DROPPED_PACKAGES = Object.freeze(["highlight.js", "undici"]);

/** Packages Pi's bundle script lets its bundle import at runtime; all are optional except jiti. */
const PI_ALLOWED_EXTERNALS = Object.freeze(
  new Set([
    "@silvia-odwyer/photon-node",
    "jiti",
    "bufferutil",
    "utf-8-validate",
    "kerberos",
    "supports-color",
  ]),
);

/**
 * Packages Pi's shipped bundle leaves external. Pi's script names only photon-node; its build
 * cannot resolve the optional native ones, which a hoisted or pnpm install may hold.
 */
const PI_EXTERNALS = Object.freeze([
  "@silvia-odwyer/photon-node",
  "bufferutil",
  "utf-8-validate",
  "kerberos",
]);

/** Pi's own bundle options (Pi's `scripts/build-coding-agent-bundle.mjs`, main build). */
function piBundleOptions(pi) {
  return {
    absWorkingDir: pi,
    banner: {
      js: 'import { createRequire as __piCreateRequire } from "node:module"; const require = __piCreateRequire(import.meta.url);',
    },
    bundle: true,
    define: { PI_BUNDLED_NODE: "true" },
    external: [...PI_EXTERNALS],
    format: "esm",
    legalComments: "none",
    logLevel: "warning",
    metafile: true,
    minifySyntax: true,
    minifyWhitespace: true,
    platform: "node",
    sourcemap: false,
    target: "node22.19",
    tsconfigRaw: { compilerOptions: {} },
    write: false,
  };
}

/** Pi's plugins, plus the browser replacements; `replaced` records each replacement used. */
function piBundlePlugins(replaced) {
  const replacement = (path) => {
    const normalized = path.split(sep).join("/");
    return Object.keys(PI_BROWSER_REPLACEMENTS).find((key) =>
      normalized.endsWith(`/node_modules/${key}`),
    );
  };
  return [
    {
      name: "karst-browser-pi-replacements",
      setup(build) {
        const root = build.initialOptions.absWorkingDir;
        build.onResolve({ filter: /^\.\.?\// }, (args) => {
          const path = resolve(args.resolveDir, args.path);
          const key = replacement(path);
          if (key === undefined) return undefined;
          if (!existsSync(path)) throw new TypeError(`browser Pi module ${key} is missing`);
          // esbuild hashes a plugin module's path into its chunk name, so the path is relative to
          // the build's directory: the same Pi in another directory names the same chunks.
          return {
            path: relative(root, path).split(sep).join("/"),
            namespace: "karst-browser-pi",
            pluginData: { key, resolveDir: dirname(path) },
          };
        });
        build.onLoad({ filter: /.*/, namespace: "karst-browser-pi" }, (args) => {
          replaced.add(args.pluginData.key);
          return {
            contents: PI_BROWSER_REPLACEMENTS[args.pluginData.key],
            loader: "js",
            resolveDir: args.pluginData.resolveDir,
          };
        });
      },
    },
    // Pi loads jiti only when it imports an extension.
    {
      name: "lazy-jiti-transform",
      setup(build) {
        build.onResolve({ filter: /^jiti\/static$/ }, () => ({
          namespace: "lazy-jiti",
          path: "jiti/static",
        }));
        build.onLoad({ filter: /.*/, namespace: "lazy-jiti" }, () => ({
          contents: `import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let createJitiImpl;
export function createJiti(...args) {
  createJitiImpl ??= require("jiti").createJiti;
  return createJitiImpl(...args);
}
`,
          loader: "js",
        }));
      },
    },
    {
      name: "https-proxy-agent-named-export",
      setup(build) {
        build.onResolve({ filter: /^https-proxy-agent$/ }, (args) =>
          args.kind === "dynamic-import"
            ? {
                namespace: "https-proxy-agent-named-export",
                path: args.path,
                pluginData: args.resolveDir,
              }
            : undefined,
        );
        // Pi's plugin re-exports the package's HttpsProxyAgent; the browser image refuses it.
        build.onLoad(
          { filter: /^https-proxy-agent$/, namespace: "https-proxy-agent-named-export" },
          (args) => {
            replaced.add("https-proxy-agent");
            return { contents: PI_BROWSER_PROXY_AGENT, loader: "js", resolveDir: args.pluginData };
          },
        );
      },
    },
  ];
}

/**
 * Rebuilds Pi's library bundle (`index.js`, `PI_LIBRARY_CHUNK` and its chunks) from Pi's published unbundled `dist/`
 * with Pi's own options and `PI_BROWSER_REPLACEMENTS`, in place of Pi's shipped bundle entries
 * and their chunks; `PI_EXECUTABLES` leave. Pi's lazy entries (OAuth flows, Bedrock, the
 * image-resize and Codemode workers) are self-contained files the main chunks load by computed
 * path; they stay as shipped, except `PI_BROWSER_LAZY_STUBS`. A replaced module or lazy entry Pi
 * no longer has fails the build. Returns `dist/bundle`'s bytes before and after.
 */
export async function rebundleBrowserPi(pi) {
  if (!existsSync(join(pi, "dist/index.js"))) {
    throw new TypeError("browser Pi rebundle input dist/index.js is missing; Pi changed");
  }
  const lazy = dirname(join(pi, PI_CODEMODE_WORKER));
  for (const file of Object.keys(PI_BROWSER_LAZY_STUBS)) {
    if (!existsSync(join(lazy, file))) {
      throw new TypeError(`browser Pi lazy entry ${file} is missing; Pi changed`);
    }
  }
  const bundle = join(pi, "dist/bundle");
  const before = directoryBytes(bundle);
  // A rebuilt bundle has only the library entry; a shipped one has its executables too.
  const entries = PI_SHIPPED_ENTRIES.filter((path) => existsSync(join(pi, path)));
  const shipped = Object.keys((await piBundleGraph(pi, entries)).inputs).map((path) =>
    join(pi, path),
  );
  const replaced = new Set();
  const result = await esbuild.build({
    ...piBundleOptions(pi),
    plugins: piBundlePlugins(replaced),
    // The one entry's code goes under `chunks/`: with no second entry to split from, esbuild would
    // otherwise put it in `index.js`, away from the lazy entries it loads by relative path.
    entryNames: "chunks/[name]",
    entryPoints: { [basename(PI_LIBRARY_CHUNK, ".js")]: join(pi, "dist/index.js") },
    outdir: bundle,
    chunkNames: "chunks/[name]-[hash]",
    splitting: true,
  });
  const unused = [...Object.keys(PI_BROWSER_REPLACEMENTS), "https-proxy-agent"].filter(
    (key) => !replaced.has(key),
  );
  if (unused.length > 0) {
    throw new TypeError(`browser Pi rebundle did not reach ${unused.join(", ")}; Pi changed`);
  }
  const builtins = new Set(builtinModules);
  // `<runtime>` and the like are esbuild's own helper modules, always inlined.
  const unexpected = Object.entries(result.metafile.inputs)
    .flatMap(([importer, input]) => input.imports.map((row) => ({ importer, ...row })))
    .filter(
      (row) =>
        row.external &&
        !row.path.startsWith("<") &&
        !row.path.startsWith("node:") &&
        !builtins.has(row.path) &&
        !PI_ALLOWED_EXTERNALS.has(row.path),
    )
    .map((row) => `${row.path} (from ${row.importer})`);
  if (unexpected.length > 0) {
    throw new TypeError(
      `browser Pi rebundle left unexpected external imports: ${[...new Set(unexpected)].sort().join(", ")}`,
    );
  }
  const inputs = Object.keys(result.metafile.inputs);
  for (const name of PI_BROWSER_DROPPED_PACKAGES) {
    if (inputs.some((path) => path.includes(`node_modules/${name}/`))) {
      throw new TypeError(`browser Pi rebundle still contains ${name}`);
    }
  }
  for (const path of shipped) {
    if (!inside(bundle, path)) throw new TypeError("browser Pi bundle reaches outside its bundle");
    await rm(path);
  }
  await removePiExecutables(pi);
  for (const output of result.outputFiles) {
    if (!inside(bundle, output.path)) throw new TypeError("browser Pi rebundle escaped its bundle");
    await mkdir(dirname(output.path), { recursive: true });
    await replaceFile(output.path, output.contents);
  }
  await replaceFile(join(pi, PI_LIBRARY_ENTRY), `export * from "./${PI_LIBRARY_CHUNK}";\n`);
  for (const [file, [feature, names]] of Object.entries(PI_BROWSER_LAZY_STUBS)) {
    const module = `${PI_AGENT}/dist/bundle/chunks/${file}`;
    await replaceFile(join(lazy, file), unavailableModule(module, feature, names));
  }
  return Object.freeze({ before, after: directoryBytes(bundle) });
}

async function removePiExecutables(pi) {
  for (const path of PI_EXECUTABLES) await rm(join(pi, path), { force: true });
}

function directoryBytes(directory) {
  let bytes = 0;
  for (const row of readdirSync(directory, { withFileTypes: true, recursive: true })) {
    if (row.isFile()) bytes += statSync(join(row.parentPath, row.name)).size;
  }
  return bytes;
}

/** Replaces Pi's `dist/bundle` with `from`'s, a same-version Pi whose bundle was rebuilt. */
export async function adoptBrowserPiBundle(pi, from) {
  const version = JSON.parse(await readFile(join(from, "package.json"), "utf8")).version;
  if (version !== PI_VERSION || existsSync(join(from, "dist/config.js"))) {
    throw new TypeError("browser Pi bundle source is not a prepared Pi of the measured version");
  }
  const bundle = join(pi, "dist/bundle");
  await rm(bundle, { recursive: true });
  await cp(join(from, "dist/bundle"), bundle, { recursive: true });
}

/**
 * Package names Pi's bundle loads: static imports from its module graph, plus literal
 * loads in any bundle file, including through the `require` it creates with createRequire and
 * chunks it imports by computed path, which esbuild does not follow.
 */
async function piBundleImports(pi) {
  const metafile = await piBundleGraph(pi, [PI_LIBRARY_ENTRY]);
  const specifiers = Object.values(metafile.outputs)
    .flatMap((output) => output.imports)
    .filter((row) => row.external)
    .map((row) => row.path);
  const bundleFiles = (await packageFiles(pi)).filter(
    (path) => path.startsWith("dist/bundle/") && SCRIPT.has(extname(path)),
  );
  for (const path of bundleFiles) {
    const source = await readFile(join(pi, path), "utf8");
    for (const match of source.matchAll(LITERAL_PACKAGE_LOAD)) specifiers.push(match[1]);
  }
  const builtins = new Set(builtinModules);
  return [
    ...new Set(
      specifiers
        .filter((path) => !path.startsWith("node:") && !builtins.has(packageName(path)))
        .map(packageName),
    ),
  ].sort();
}

/**
 * Installed package directories `seeds` (`[from directory, name]`) reach by Node resolution over
 * dependencies, optionalDependencies and peerDependencies, skipping `skipped`. Absent packages
 * (unselected optional ones) are not reached.
 */
async function installedClosure(projectRoot, seeds, skipped) {
  const reached = new Set();
  const queue = [...seeds];
  while (queue.length > 0) {
    const [from, name] = queue.pop();
    if (name === skipped) continue;
    let directory;
    for (let base = from; inside(projectRoot, base); base = dirname(base)) {
      const candidate = join(base, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) {
        directory = candidate;
        break;
      }
    }
    if (directory === undefined || reached.has(directory)) continue;
    reached.add(directory);
    const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const dependency of Object.keys(manifest[field] ?? {}))
        queue.push([directory, dependency]);
    }
  }
  return reached;
}

/**
 * The image ships one Pi build in `dist/bundle`: Pi's library bundle rebuilt without highlight.js
 * and undici (`rebundleBrowserPi`; `rebundle: false` keeps Pi's own), beside Pi's shipped lazy
 * entries, and none of Pi's executables (`PI_EXECUTABLES`). With `bundleFrom` (another
 * installation this prepared) it takes that installation's bundle instead: a rebuild embeds
 * installation-layout paths, and identical files let the image's packs store Pi once. Pi's
 * unbundled output then leaves, its `.` entry re-exports the bundle, and packages reachable only
 * through Pi that the bundle does not import leave the installation. Pi reads its theme,
 * export-html and asset files from `dist/` at runtime; those stay.
 */
export async function useBrowserPiBundle(nodeModulesRoot, { rebundle = true, bundleFrom } = {}) {
  const pi = join(nodeModulesRoot, PI_PACKAGE);
  if (!existsSync(join(pi, "package.json"))) return undefined;
  const manifest = JSON.parse(await readFile(join(pi, "package.json"), "utf8"));
  if (
    manifest.version !== PI_VERSION ||
    manifest.exports?.["."]?.import !== "./dist/index.js" ||
    !existsSync(join(pi, PI_LIBRARY_ENTRY))
  ) {
    throw new TypeError("browser Pi package differs from the measured shipped bundle");
  }
  await assertPiRuntimeAssets(pi);
  let bundleBytes;
  if (bundleFrom !== undefined) await adoptBrowserPiBundle(pi, join(bundleFrom, PI_PACKAGE));
  else if (rebundle) bundleBytes = await rebundleBrowserPi(pi);
  else await removePiExecutables(pi);
  const imports = await piBundleImports(pi);
  let removedFiles = 0;
  for (const path of await packageFiles(pi)) {
    if (!PI_UNBUNDLED.test(path)) continue;
    await rm(join(pi, path));
    removedFiles++;
  }
  await replaceFile(join(pi, "dist/index.js"), 'export * from "./bundle/index.js";\n');

  const projectRoot = dirname(nodeModulesRoot);
  const project = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8"));
  const declared = ["dependencies", "devDependencies", "optionalDependencies"]
    .flatMap((field) => Object.keys(project[field] ?? {}))
    .map((name) => [projectRoot, name]);
  const all = await installedClosure(projectRoot, declared, undefined);
  const kept = new Set([
    ...(await installedClosure(projectRoot, declared, PI_PACKAGE)),
    pi,
    ...(await installedClosure(
      projectRoot,
      imports.map((name) => [pi, name]),
      undefined,
    )),
  ]);
  const removed = [...all].filter((directory) => !kept.has(directory)).sort();
  for (const directory of removed) {
    if ([...kept].some((path) => inside(directory, path))) {
      throw new TypeError(
        `browser Pi-only package holds a retained package: ${relative(nodeModulesRoot, directory)}`,
      );
    }
  }
  for (const directory of removed) await rm(directory, { recursive: true, force: true });
  await assertPiRuntimeAssets(pi);
  return Object.freeze({
    ...(bundleBytes === undefined ? {} : { bundleBytes }),
    imports,
    removedFiles,
    removedPackages: removed.map((directory) =>
      relative(nodeModulesRoot, directory).split(sep).join("/"),
    ),
  });
}

export async function prebundleSignals(nodeModulesRoot) {
  return prebundleMeasuredPackageAt(
    join(nodeModulesRoot, "@solidjs", "signals"),
    "@solidjs/signals",
  );
}

export async function prepareBrowserStarterModules(
  nodeModulesRoot,
  { requireSignals = true, rebundlePi = true, piBundleFrom } = {},
) {
  const pi = await useBrowserPiBundle(nodeModulesRoot, {
    rebundle: rebundlePi,
    bundleFrom: piBundleFrom,
  });
  const before = await reachableEsmCycles(nodeModulesRoot);
  if (requireSignals && !before.some((cycle) => cycle.package === "@solidjs/signals")) {
    throw new TypeError("measured signals ESM cycle was not found in the starter installation");
  }
  const unmeasured = before.filter((cycle) => !(cycle.package in MEASURED_CYCLIC_PACKAGES));
  if (unmeasured.length > 0) {
    throw new TypeError(`browser image has unbundled ESM cycles: ${JSON.stringify(unmeasured)}`);
  }
  const roots = await installedPackageRoots(nodeModulesRoot);
  const collapsed = [];
  const cyclicRoots = new Set(before.map((cycle) => cycle.root));
  for (const root of roots) {
    if (!cyclicRoots.has(relative(nodeModulesRoot, root))) continue;
    const name = JSON.parse(await readFile(join(root, "package.json"), "utf8")).name;
    collapsed.push(await prebundleMeasuredPackageAt(root, name));
  }
  // Prebundling changed only the cyclic packages; every other package was already cycle-free.
  const remaining = await reachableEsmCycles(nodeModulesRoot, cyclicRoots);
  if (remaining.length > 0) {
    throw new TypeError(`browser image has unbundled ESM cycles: ${JSON.stringify(remaining)}`);
  }
  return Object.freeze({
    pi,
    collapsed,
    cyclesBefore: before.length,
    cyclesAfter: remaining.length,
  });
}
