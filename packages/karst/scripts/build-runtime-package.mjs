#!/usr/bin/env node
/**
 * The runtime-only `karst` package an exported (`karst eject --native`) app
 * depends on. It carries only the app-facing entries of an assembled release, copied byte for
 * byte, and none of the CLI, project service, compiler or reference facts.
 * `karst/db/postgres` installs exported collection operations against PostgreSQL,
 * `karst/db/sqlite` against a `node:sqlite` file, `karst/db/d1` and `karst/db/durable-object` against a
 * Cloudflare Worker's D1 database or SQLite Durable Object, and
 * `karst/db/schema-emit` regenerates the export's schema from its declarations. Auth and storage
 * retain their coded refusals.
 *
 * `karst/db/schema` ships the release's empty module. Its table exports are per project, so
 * `karst eject --native` writes them into the export and aliases the specifier there.
 *
 * The catalog theme is the one file not copied byte for byte: it gains the catalog's class
 * candidates (`catalogThemeCandidates`).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { builtinModules, createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * Exported-app entries. Inside Karst, `./db/standalone`, `./db/standalone-sqlite` and `./db/schema-emit` are refused by
 * publication.
 */
export const RUNTIME_PACKAGE_ENTRIES = Object.freeze([
  "./catalog",
  "./catalog/logic",
  "./reactive-data",
  "./programs",
  "./chat",
  "./templates",
  "./db",
  "./db/schema",
  "./db/postgres",
  "./db/sqlite",
  "./db/d1",
  "./db/durable-object",
  "./db/schema-emit",
  "./auth",
  "./storage",
]);
/** The files that import the Workers runtime module: the Cloudflare database bindings. */
const WORKERS_RUNTIME_FILES = new Set(["dist/db/d1.js", "dist/db/durable-object.js"]);
/** The catalog theme stylesheet entry, carried from the release with its `style`/`default` targets. */
export const RUNTIME_PACKAGE_STYLE_ENTRY = "./catalog/theme.css";
/** The catalog themes' subpath pattern, carried from the release with its `style`/`default` targets. */
const RUNTIME_PACKAGE_THEMES_ENTRY = "./catalog/themes/*.css";
const NOTICES = "THIRD_PARTY_NOTICES.md";
/** A candidate `@source inline("...")` carries verbatim: Tailwind splits the list on spaces and expands braces. */
const INLINE_CANDIDATE = /^[^\s"\\{}]+$/u;
const CSS_IMPORT = /@import\s+(?:url\(\s*)?["']([^"']+)["']/gu;
const ts = createRequire(import.meta.url)("@typescript/typescript6");
const compare = (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right));
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The repository-pinned npm (root devDependency), run through its declared bin as the
 * standalone-distribution harness does, so the archive bytes do not depend on the PATH npm. */
async function repositoryNpm() {
  const packageRoot = join(REPOSITORY_ROOT, "node_modules", "npm");
  const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.npm;
  if (manifest.name !== "npm" || typeof bin !== "string")
    throw new TypeError("repository npm has no npm bin entry");
  const path = resolve(packageRoot, bin);
  if (!path.startsWith(`${packageRoot}/`))
    throw new TypeError("repository npm bin escapes its package root");
  return path;
}

function packageName(specifier) {
  return specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
}

const AMD_HELPERS = new Set(["require", "exports", "module"]);

function moduleSpecifiers(text, file) {
  const imports = ts.preProcessFile(text, true, true).importedFiles;
  if (!imports.some(({ fileName }) => AMD_HELPERS.has(fileName))) {
    return imports.map(({ fileName }) => fileName);
  }
  // TypeScript also reports AMD's injected helpers as imports. Exempt only their
  // literal positions in define([deps], factory) or define(name, [deps], factory),
  // so an actual import/require of the same name still undergoes closure checks.
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const helperPositions = new Set();
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "define"
    ) {
      const [first, second] = node.arguments;
      const dependencies = first && ts.isStringLiteral(first) ? second : first;
      if (dependencies && ts.isArrayLiteralExpression(dependencies)) {
        for (const dependency of dependencies.elements) {
          if (ts.isStringLiteral(dependency) && AMD_HELPERS.has(dependency.text)) {
            helperPositions.add(dependency.getStart(source));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return imports.filter(({ pos }) => !helperPositions.has(pos)).map(({ fileName }) => fileName);
}

function run(command, args) {
  return new Promise((resolveRun, rejectRun) => {
    execFile(
      command,
      args,
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null) {
          rejectRun(
            new Error(
              `${command} ${args.join(" ")} failed: ${(stderr || stdout || error.message).trim()}`,
            ),
          );
          return;
        }
        resolveRun(stdout);
      },
    );
  });
}

async function listFiles(root, at = root) {
  const rows = [];
  for (const entry of (await readdir(at, { withFileTypes: true })).sort((a, b) =>
    compare(a.name, b.name),
  )) {
    const path = join(at, entry.name);
    if (entry.isDirectory()) rows.push(...(await listFiles(root, path)));
    else if (entry.isFile())
      rows.push(posix.normalize(path.slice(root.length + 1).replaceAll("\\", "/")));
    else throw new TypeError(`release contains a non-file entry: ${path}`);
  }
  return rows;
}

/**
 * The release's `sideEffects` entries that name a runtime file. The release lists every file but
 * the catalog's side-effect-free chunks, so an exported app's bundler drops the catalog components
 * a page does not use; without the field it keeps every catalog module the page reaches. A release
 * without the field leaves it out here too, so every file stays effectful.
 */
function runtimeSideEffects(release, files) {
  if (release === undefined) return undefined;
  if (!Array.isArray(release) || release.some((entry) => typeof entry !== "string"))
    throw new TypeError("assembled release sideEffects is not a list of paths");
  const matches = (entry) => {
    const path = posix.normalize(entry);
    if (!path.includes("*")) return files.has(path);
    const pattern = new RegExp(
      `^${path
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, "\\$&"))
        .join("[^/]*")}$`,
      "u",
    );
    return [...files].some((file) => pattern.test(file));
  };
  return release.filter(matches);
}

/**
 * Select the entry files and derive the manifest. Each chosen export's directory is copied whole
 * (the catalog's declarations live under `dist/catalog/internal/`); every relative reference must
 * stay inside the copied set and every bare one must be a release dependency, a peer, or a
 * self-reference to a copied entry.
 */
export async function runtimePackagePlan(release) {
  const manifest = JSON.parse(await readFile(join(release, "package.json"), "utf8"));
  if (
    manifest.name !== "karst" ||
    typeof manifest.version !== "string" ||
    manifest.exports === undefined
  ) {
    throw new TypeError("runtime package input is not an assembled karst release");
  }
  const exports = {};
  const directories = new Set();
  // Files only a server resolves: each entry's `node` target and the modules and chunks under the
  // directory named after it (the catalog's `server/`), the standalone database bindings and the
  // schema emitter `db:schema` runs.
  const serverOnly = new Set([
    "dist/db/postgres.js",
    "dist/db/sqlite.js",
    "dist/db/d1.js",
    "dist/db/durable-object.js",
    "dist/db/schema-emit.js",
  ]);
  const serverDirectories = [];
  for (const entry of RUNTIME_PACKAGE_ENTRIES) {
    const target = manifest.exports[entry];
    if (typeof target?.import !== "string" || typeof target?.types !== "string") {
      throw new TypeError(`assembled release does not export ${entry}`);
    }
    // A Cloudflare Worker build resolves `workerd`, never `node`: its server render and the
    // database bindings (which install into `karst/db`'s server file) need the same server file.
    exports[entry] = {
      types: target.types,
      ...(target.node === undefined ? {} : { workerd: target.node, node: target.node }),
      import: target.import,
    };
    if (target.node !== undefined) {
      serverOnly.add(posix.normalize(target.node));
      serverDirectories.push(posix.normalize(target.node).replace(/\.js$/u, "/"));
      directories.add(posix.dirname(posix.normalize(target.node)));
    }
    directories.add(posix.dirname(posix.normalize(target.import)));
    directories.add(posix.dirname(posix.normalize(target.types)));
  }
  // The catalog theme lives in the copied catalog directory; an exported app's Tailwind build
  // resolves `@import "karst/catalog/theme.css"` through this entry.
  const theme = manifest.exports[RUNTIME_PACKAGE_STYLE_ENTRY];
  if (
    typeof theme?.style !== "string" ||
    theme.default !== theme.style ||
    !directories.has(posix.dirname(posix.normalize(theme.style)))
  ) {
    throw new TypeError(
      `assembled release does not export ${RUNTIME_PACKAGE_STYLE_ENTRY} beside the catalog`,
    );
  }
  exports[RUNTIME_PACKAGE_STYLE_ENTRY] = { style: theme.style, default: theme.default };
  // The catalog themes (`karst/catalog/themes/<id>.css`) live under the same catalog directory.
  const themes = manifest.exports[RUNTIME_PACKAGE_THEMES_ENTRY];
  if (
    typeof themes?.style !== "string" ||
    themes.default !== themes.style ||
    !directories.has(posix.dirname(posix.dirname(posix.normalize(themes.style))))
  ) {
    throw new TypeError(
      `assembled release does not export ${RUNTIME_PACKAGE_THEMES_ENTRY} beside the catalog`,
    );
  }
  exports[RUNTIME_PACKAGE_THEMES_ENTRY] = { style: themes.style, default: themes.default };
  const files = new Set([NOTICES]);
  for (const directory of directories) {
    if (directory === "." || directory === "dist")
      throw new TypeError(`runtime entry is not in its own directory: ${directory}`);
    for (const file of await listFiles(join(release, directory))) files.add(`${directory}/${file}`);
  }
  for (const file of files)
    if (serverDirectories.some((directory) => file.startsWith(directory))) serverOnly.add(file);
  const selfEntries = new Set(RUNTIME_PACKAGE_ENTRIES.map((entry) => `karst/${entry.slice(2)}`));
  const peers = manifest.peerDependencies ?? {};
  const dependencies = manifest.dependencies ?? {};
  const usedDependencies = new Set();
  const usedPeers = new Set();
  for (const file of files) {
    if (!/\.(?:js|d\.ts|css)$/u.test(file)) continue;
    const text = await readFile(join(release, file), "utf8");
    // A stylesheet's `@import` resolves like a module import in the app's Tailwind build.
    const specifiers = file.endsWith(".css")
      ? [...text.matchAll(CSS_IMPORT)].map((match) => match[1])
      : moduleSpecifiers(text, file);
    for (const specifier of specifiers) {
      if (specifier.startsWith(".")) {
        const base = posix.normalize(posix.join(posix.dirname(file), specifier));
        const candidates = [
          base,
          base.replace(/\.js$/u, ".d.ts"),
          `${base}.d.ts`,
          `${base}/index.d.ts`,
        ];
        if (!candidates.some((candidate) => files.has(candidate))) {
          throw new TypeError(`${file} references ${specifier} outside the runtime package`);
        }
      } else if (specifier.startsWith("karst/")) {
        if (!selfEntries.has(specifier))
          throw new TypeError(`${file} references excluded entry ${specifier}`);
      } else if (
        (specifier.startsWith("node:") || builtinModules.includes(specifier)) &&
        serverOnly.has(file)
      ) {
        // Server-only files may use Node builtins (`@karst/crypto`'s Node binding uses
        // `node:crypto`); browser entries remain portable.
        continue;
      } else if (specifier === "cloudflare:workers" && WORKERS_RUNTIME_FILES.has(file)) {
        // The Cloudflare database bindings read their binding and base class from the runtime.
        continue;
      } else if (
        specifier.startsWith("#") ||
        specifier.startsWith("node:") ||
        builtinModules.includes(specifier)
      ) {
        throw new TypeError(
          `${file} references ${specifier}, which the runtime package does not carry`,
        );
      } else {
        const name = packageName(specifier);
        if (Object.hasOwn(peers, name)) usedPeers.add(name);
        else if (Object.hasOwn(dependencies, name)) usedDependencies.add(name);
        else throw new TypeError(`${file} references undeclared package ${specifier}`);
      }
    }
  }
  const pick = (source, names) =>
    Object.fromEntries([...names].sort(compare).map((name) => [name, source[name]]));
  const sideEffects = runtimeSideEffects(manifest.sideEffects, files);
  const runtimeManifest = {
    name: "karst",
    version: manifest.version,
    private: false,
    type: "module",
    license: manifest.license,
    exports,
    // The package directory holds only these files, so top-level names select the same set; a
    // per-file list makes npm pack match every file against every pattern (~10 s).
    files: [...new Set([...files].map((path) => path.split("/")[0]))].sort(compare),
    ...(sideEffects === undefined ? {} : { sideEffects }),
    dependencies: pick(dependencies, usedDependencies),
    peerDependencies: pick(peers, usedPeers),
  };
  return Object.freeze({
    manifest: runtimeManifest,
    files: Object.freeze([...files].sort(compare)),
  });
}

/**
 * The classes the catalog's components use, from the catalog style contract: the candidates Karst
 * compiles the catalog stylesheet from.
 */
async function catalogContractCandidates() {
  const { GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT } =
    await import("../../style-engine/src/catalog-style-contract.gen.ts");
  return GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT.candidates;
}

/**
 * The runtime package's catalog theme: the release's, then an `@source inline(...)` of the catalog's
 * class candidates. An exported app's Tailwind build scans the app's own sources and skips
 * `node_modules`, so without it the catalog components' classes (`inline-flex`, `px-4`) have no
 * rules. Inside Karst the catalog contract supplies them, and Karst reads the release's theme, which
 * stays as it is. The candidates are listed rather than scanned from the package (`@source "./"`):
 * a scan would also read the strings the contract leaves out, such as protocol names in the bundled
 * runtime, and Karst refuses `@source` paths.
 */
export function catalogThemeCandidates(theme, candidates) {
  if (candidates.length === 0) throw new TypeError("the catalog has no class candidates");
  const invalid = candidates.find((candidate) => !INLINE_CANDIDATE.test(candidate));
  if (invalid !== undefined)
    throw new TypeError(`catalog candidate ${JSON.stringify(invalid)} cannot be listed inline`);
  return (
    `${theme}${theme.endsWith("\n") ? "" : "\n"}\n` +
    "/* The classes the catalog's components use, which an app's Tailwind build does not scan for in node_modules. */\n" +
    `@source inline("${candidates.join(" ")}");\n`
  );
}

/**
 * Build, pack and content-address the runtime package. Writes `<hex>.tgz` into `destination`
 * (created if absent; an existing archive of the same name must hold the same bytes) and returns
 * the metadata row `{ contentHash, file, entries }`.
 */
export async function buildRuntimePackage({
  release,
  destination,
  catalogCandidates = catalogContractCandidates,
}) {
  if (typeof release !== "string" || typeof destination !== "string") {
    throw new TypeError("runtime package build requires a release and a destination directory");
  }
  const releaseRoot = resolve(release);
  const plan = await runtimePackagePlan(releaseRoot);
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-"));
  try {
    const root = join(temporary, "package");
    for (const file of plan.files) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await copyFile(join(releaseRoot, file), join(root, file));
    }
    const theme = join(
      root,
      posix.normalize(plan.manifest.exports[RUNTIME_PACKAGE_STYLE_ENTRY].style),
    );
    await writeFile(
      theme,
      catalogThemeCandidates(await readFile(theme, "utf8"), await catalogCandidates()),
      "utf8",
    );
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify(plan.manifest, null, 2)}\n`,
      "utf8",
    );
    // npm pack keeps each file's mode (masked by 022 only), so a release copied or written under
    // another umask would change the archive bytes and its content hash. Pin every mode.
    for (const file of [...plan.files, "package.json"]) {
      await chmod(join(root, file), 0o644);
    }
    const packed = join(temporary, "packed");
    await mkdir(packed);
    await run(process.execPath, [
      await repositoryNpm(),
      "pack",
      root,
      "--ignore-scripts",
      "--pack-destination",
      packed,
    ]);
    const archives = await readdir(packed);
    if (archives.length !== 1 || !archives[0].endsWith(".tgz")) {
      throw new TypeError(`npm pack produced ${archives.length} files instead of one archive`);
    }
    const bytes = await readFile(join(packed, archives[0]));
    const hex = createHash("sha256").update(bytes).digest("hex");
    const file = `${hex}.tgz`;
    await mkdir(destination, { recursive: true });
    const target = join(destination, file);
    try {
      const existing = await readFile(target);
      if (!existing.equals(bytes)) throw new TypeError(`${target} exists with different bytes`);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      await rename(join(packed, archives[0]), target).catch(async (renameError) => {
        if (renameError?.code !== "EXDEV") throw renameError;
        await copyFile(join(packed, archives[0]), target);
      });
    }
    if ((await stat(target)).size !== bytes.length)
      throw new TypeError(`${target} was not written completely`);
    return Object.freeze({
      contentHash: `sha256:${hex}`,
      file,
      entries: Object.freeze(RUNTIME_PACKAGE_ENTRIES.map((entry) => `karst/${entry.slice(2)}`)),
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--release") options.release = argv[++index];
    else if (flag === "--out") options.destination = argv[++index];
    else throw new TypeError(`unknown runtime package argument ${flag}`);
  }
  return options;
}

/**
 * Standalone: rebuild from an assembled release and refuse unless the archive equals the one the
 * release metadata records.
 */
async function main(options) {
  const row = await buildRuntimePackage(options);
  const metadata = JSON.parse(
    await readFile(join(resolve(options.release), "release-metadata.json"), "utf8"),
  );
  if (metadata.runtimePackage?.contentHash !== row.contentHash) {
    throw new TypeError(
      `runtime package ${row.contentHash} differs from the release record ` +
        `${metadata.runtimePackage?.contentHash ?? "(none)"}`,
    );
  }
  return row;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(parseArgs(process.argv.slice(2))).then(
    (row) => process.stdout.write(`${JSON.stringify(row)}\n`),
    (error) => {
      process.stderr.write(
        `karst-runtime-package: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}
