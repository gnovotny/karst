/**
 * On-disk reuse of release build units across assemblies of different commits (the browser image
 * rebuilds its release after every source edit).
 *
 * A unit (one esbuild build, the declaration emit) is reused only when its key matches. The key
 * covers everything that can change the unit's output:
 *
 * - the Git mode and blob of every input the previous build read (esbuild metafile inputs,
 *   TypeScript program files); installed inputs under `node_modules` are covered by the install
 *   key below;
 * - the name listing of every tracked ancestor directory of those inputs, so a file added beside
 *   or above an input (which can change module resolution) invalidates the unit;
 * - every tracked `package.json`, `tsconfig*.json` and `jsconfig*.json` (resolution, conditions,
 *   `sideEffects`, `paths`), the lockfile, workspace and npm config and patches (which fix
 *   `node_modules`), every tracked symlink, the assembly scripts, the JSX plugin they import and
 *   the release census (which define plugins and options);
 * - the build options with checkout and staging paths normalized, each plugin's declared
 *   configuration (`cacheablePlugin`), the caller's toolchain (Node, npm, pnpm), and the esbuild
 *   and platform identity.
 *
 * Blobs come from the selected commit; release assembly runs only on a clean checkout of it. A
 * build of a working tree (`openWorkingTreeBuildCache`) keys the same units on the files as they
 * are on disk, and stores a unit only when its inputs are still the files it was opened with.
 * A unit whose inputs or outputs cannot be keyed (an untracked input, an absolute checkout or
 * staging path in its output, a glob import whose match set the inputs do not record) is rebuilt
 * and reported, never stored. A damaged entry (stored files or value) is reported and rebuilt. The cache keeps one entry per unit; `prune` drops units an assembly did not use.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, readlink, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const SCHEMA = "karst.release-build-cache.v1";
const UNIT = /^[a-z0-9][a-z0-9._-]*$/u;
const CONFIG_FILE = /(?:^|\/)(?:package\.json|[tj]sconfig[^/]*\.json)$/u;
const INSTALL_FILES = new Set(["pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"]);
const TOOL_PREFIXES = ["patches/", "packages/karst/scripts/"];
// Release assembly imports ascii-javascript.mjs from the root scripts/ (no package owns it).
const TOOL_FILES = new Set([
  "packages/karst/release-input-census.json",
  "scripts/ascii-javascript.mjs",
]);
const pluginConfigs = new WeakMap();

/** Declare the configuration a plugin's closure carries; a cached build refuses undeclared plugins. */
export function cacheablePlugin(plugin, config = {}) {
  pluginConfigs.set(plugin, config);
  return plugin;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function git(repository, args) {
  return new Promise((done, fail) =>
    execFile(
      "git",
      args,
      { cwd: repository, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error === null
          ? done(stdout)
          : fail(new Error(`git ${args.join(" ")}: ${stderr || error.message}`)),
    ),
  );
}

function slash(path) {
  return path.split(sep).join("/");
}

class Uncacheable extends Error {}

/** A build's inputs, with its stdin module (whose contents are an option) as `<stdin>`. */
export function esbuildInputs(options, metafile) {
  const stdin =
    options.stdin?.sourcefile === undefined
      ? undefined
      : slash(
          relative(
            options.absWorkingDir,
            resolve(options.stdin.resolveDir ?? options.absWorkingDir, options.stdin.sourcefile),
          ),
        );
  return Object.keys(metafile.inputs).map((path) => (path === stdin ? "<stdin>" : path));
}

export class ReleaseBuildCache {
  #directory;
  #repository;
  #staging;
  #blobs;
  #children;
  #listings = new Map();
  #base;
  #build;
  #used = new Set();
  #current;

  /** `current(path)` reads a file's mode and blob as it is now, for inputs that can change mid-build. */
  constructor({ directory, repository, staging, blobs, base, build, current }) {
    this.#current = current;
    this.#directory = directory;
    this.#repository = repository;
    this.#staging = staging;
    this.#blobs = blobs;
    this.#base = base;
    this.#build = build;
    this.#children = new Map();
    for (const path of blobs.keys()) {
      const parts = path.split("/");
      for (let index = 0; index < parts.length; index += 1) {
        const parent = parts.slice(0, index).join("/");
        let names = this.#children.get(parent);
        if (names === undefined) this.#children.set(parent, (names = new Set()));
        names.add(index === parts.length - 1 ? parts[index] : `${parts[index]}/`);
      }
    }
  }

  /** Reuse or run one esbuild build whose outputs all lie under the staging directory. */
  async esbuild(unit, options) {
    if (options.metafile !== true || options.write === false) {
      throw new TypeError(`release build cache unit ${unit} needs a written build with a metafile`);
    }
    const plugins = (options.plugins ?? []).map((plugin) => {
      if (!pluginConfigs.has(plugin)) {
        throw new TypeError(
          `release build cache: plugin ${plugin.name} declares no cache configuration`,
        );
      }
      return { name: plugin.name, config: pluginConfigs.get(plugin) };
    });
    if (options.absWorkingDir !== this.#repository) {
      throw new TypeError(`release build cache unit ${unit} must build from the selected checkout`);
    }
    const digest = this.#optionsDigest({ kind: "esbuild", options: { ...options, plugins } });
    const workingDirectory = options.absWorkingDir;
    const hit = await this.#lookup(unit, digest);
    if (hit !== undefined) {
      await Promise.all(
        hit.record.files.map(async ({ path }) => {
          const target = join(this.#staging, path);
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, hit.files.get(path));
        }),
      );
      return {
        metafile: this.#metafile(hit.record.value, (path) =>
          slash(relative(workingDirectory, join(this.#staging, path))),
        ),
      };
    }
    const result = await this.#build({ ...options, write: false });
    await Promise.all(
      result.outputFiles.map(async (file) => {
        await mkdir(dirname(file.path), { recursive: true });
        await writeFile(file.path, file.contents);
      }),
    );
    await this.#store(unit, digest, esbuildInputs(options, result.metafile), () => {
      // A glob import (`import(`./data/${name}.js`)`) reads every match; a later match in a
      // directory with no current match would not change any keyed listing.
      const glob = Object.values(result.metafile.inputs)
        .flatMap((input) => input.imports)
        .find((row) => row.path.includes("*"));
      if (glob !== undefined) throw new Uncacheable(`glob import ${glob.path} cannot be keyed`);
      return {
        value: this.#metafile(result.metafile, (path) =>
          this.#stagingPath(resolve(workingDirectory, path)),
        ),
        files: new Map(
          result.outputFiles.map((file) => [this.#stagingPath(file.path), file.contents]),
        ),
      };
    });
    return { metafile: result.metafile };
  }

  /**
   * Reuse or compute a JSON value. `compute` returns `{ inputs, value }`: every file it read
   * (absolute or checkout-relative) and a value free of checkout and staging paths.
   */
  async memo(unit, parameters, compute) {
    const digest = this.#optionsDigest({ kind: "memo", parameters });
    const hit = await this.#lookup(unit, digest);
    if (hit !== undefined) return hit.record.value;
    const { inputs, value } = await compute();
    await this.#store(unit, digest, inputs, () => ({ value, files: new Map() }));
    return value;
  }

  /**
   * Compute a JSON value from the previous one: `compute(previous)` receives the value last stored
   * for `unit` when its key still matches (else undefined) and returns `{ inputs, value }`. For
   * computations that reuse only parts of a previous result they verify themselves.
   */
  async refine(unit, parameters, compute) {
    const digest = this.#optionsDigest({ kind: "refine", parameters });
    const hit = await this.#lookup(unit, digest);
    const { inputs, value } = await compute(hit?.record.value);
    await this.#store(unit, digest, inputs, () => ({ value, files: new Map() }));
    return value;
  }

  /** Remove units this assembly did not use and abandoned partial entries. */
  async prune() {
    for (const entry of await readdir(this.#directory)) {
      if (!this.#used.has(entry))
        await rm(join(this.#directory, entry), { recursive: true, force: true });
    }
  }

  #stagingPath(path) {
    const rel = relative(this.#staging, path);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
      throw new Uncacheable(`output ${path} is outside staging`);
    return slash(rel);
  }

  #metafile(metafile, mapOutput) {
    return {
      inputs: metafile.inputs,
      outputs: Object.fromEntries(
        Object.entries(metafile.outputs).map(([path, output]) => [
          mapOutput(path),
          {
            ...output,
            imports: output.imports.map((row) =>
              row.external === true ? row : { ...row, path: mapOutput(row.path) },
            ),
          },
        ]),
      ),
    };
  }

  #normalize(value) {
    if (typeof value === "string") {
      return value
        .replaceAll(this.#staging, "<staging>")
        .replaceAll(this.#repository, "<checkout>");
    }
    if (typeof value === "function")
      throw new TypeError("release build cache options contain a function");
    if (Array.isArray(value)) return value.map((member) => this.#normalize(member));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .flatMap((key) => {
          return value[key] === undefined ? [] : [[key, this.#normalize(value[key])]];
        }),
    );
  }

  #optionsDigest(value) {
    return sha256(JSON.stringify(this.#normalize(value)));
  }

  #listing(directory) {
    let digest = this.#listings.get(directory);
    if (digest === undefined) {
      digest = sha256([...(this.#children.get(directory) ?? [])].sort().join("\0"));
      this.#listings.set(directory, digest);
    }
    return digest;
  }

  /** `strict` refuses inputs the key cannot cover; a lookup keys them as absent instead. */
  #key(unit, digest, inputs, strict) {
    const rows = [];
    const directories = new Set();
    for (const input of inputs) {
      const path = isAbsolute(input) ? slash(relative(this.#repository, input)) : slash(input);
      const blob = this.#blobs.get(path);
      if (blob !== undefined) {
        rows.push(`${path}\0${blob}`);
        const parts = path.split("/");
        for (let index = 0; index < parts.length; index += 1)
          directories.add(parts.slice(0, index).join("/"));
      } else if (path.split("/").includes("node_modules") && !path.startsWith("../")) {
        rows.push(`${path}\0installed`);
      } else if (
        /^(?:[a-z][\w-]*|\(disabled\)):/u.test(path) ||
        path === "<stdin>" ||
        /^<define:[^>]+>$/u.test(path)
      ) {
        // A plugin's module, the stdin module or a `define` value: each is part of the build options.
        rows.push(`${path}\0virtual`);
      } else if (strict) {
        throw new Uncacheable(
          `input ${input} is neither tracked at the selected commit nor installed`,
        );
      } else {
        rows.push(`${path}\0absent`);
      }
    }
    for (const directory of [...directories].sort())
      rows.push(`${directory}/\0${this.#listing(directory)}`);
    return sha256([SCHEMA, unit, this.#base, digest, ...rows.sort()].join("\n"));
  }

  async #lookup(unit, digest) {
    if (!UNIT.test(unit)) throw new TypeError(`release build cache unit name is invalid: ${unit}`);
    if (this.#used.has(unit)) throw new TypeError(`release build cache unit ${unit} is used twice`);
    this.#used.add(unit);
    const root = join(this.#directory, unit);
    let record;
    try {
      record = JSON.parse(await readFile(join(root, "record.json"), "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT")
        this.#report(unit, `entry is unreadable (${error.message}); rebuilding`);
      return undefined;
    }
    if (
      record?.schema !== SCHEMA ||
      !Array.isArray(record.inputs) ||
      !Array.isArray(record.files) ||
      typeof record.valueSha256 !== "string"
    ) {
      this.#report(unit, "entry is malformed; rebuilding");
      return undefined;
    }
    if (this.#key(unit, digest, record.inputs, false) !== record.key) return undefined;
    if (sha256(JSON.stringify(record.value)) !== record.valueSha256) {
      this.#report(unit, "stored value is damaged; rebuilding");
      return undefined;
    }
    const files = new Map();
    for (const { path, sha256: expected } of record.files) {
      const bytes = await readFile(join(root, "files", path)).catch(() => undefined);
      if (bytes === undefined || sha256(bytes) !== expected) {
        this.#report(unit, `stored output ${path} is missing or damaged; rebuilding`);
        return undefined;
      }
      files.set(path, bytes);
    }
    return { record, files };
  }

  async #store(unit, digest, inputs, content) {
    let key;
    let value;
    let files;
    try {
      key = this.#key(unit, digest, inputs, true);
      // The build may have read an input after it changed; its output then belongs to no key.
      for (const input of this.#current === undefined ? [] : inputs) {
        const path = isAbsolute(input) ? slash(relative(this.#repository, input)) : slash(input);
        const blob = this.#blobs.get(path);
        if (blob !== undefined && (await this.#current(path)) !== blob) {
          throw new Uncacheable(`input ${path} changed during the build`);
        }
      }
      ({ value, files } = content());
      for (const [path, bytes] of [["record", Buffer.from(JSON.stringify(value))], ...files]) {
        const data = Buffer.from(bytes);
        if (data.includes(this.#repository) || data.includes(this.#staging)) {
          throw new Uncacheable(`${path} contains an absolute checkout or staging path`);
        }
      }
    } catch (error) {
      if (!(error instanceof Uncacheable)) throw error;
      this.#report(unit, `not stored: ${error.message}`);
      return;
    }
    const partial = join(this.#directory, `.partial-${globalThis.crypto.randomUUID()}`);
    try {
      for (const [path, bytes] of files) {
        await mkdir(dirname(join(partial, "files", path)), { recursive: true });
        await writeFile(join(partial, "files", path), bytes);
      }
      await mkdir(partial, { recursive: true });
      const record = {
        schema: SCHEMA,
        key,
        inputs: [...inputs]
          .map((input) => (isAbsolute(input) ? slash(relative(this.#repository, input)) : input))
          .sort(),
        files: [...files]
          .map(([path, bytes]) => ({ path, sha256: sha256(bytes) }))
          .sort((a, b) => (a.path < b.path ? -1 : 1)),
        valueSha256: sha256(JSON.stringify(value)),
        value,
      };
      await writeFile(join(partial, "record.json"), JSON.stringify(record));
      await rm(join(this.#directory, unit), { recursive: true, force: true });
      await rename(partial, join(this.#directory, unit));
    } catch (error) {
      this.#report(unit, `not stored: ${error.message}`);
      await rm(partial, { recursive: true, force: true });
    }
  }

  #report(unit, message) {
    process.stderr.write(`release build cache: ${unit}: ${message}\n`);
  }
}

function toolchainIdentity(toolchain) {
  if (
    typeof toolchain?.node !== "string" ||
    typeof toolchain.npm !== "string" ||
    typeof toolchain.pnpm !== "string"
  ) {
    throw new TypeError("release build cache needs the Node, npm and pnpm versions");
  }
  return toolchain;
}

async function open({ directory, repository, staging, esbuild, toolchain, blobs, current }) {
  const shaping = [...blobs]
    .filter(
      ([path, entry]) =>
        CONFIG_FILE.test(path) ||
        INSTALL_FILES.has(path) ||
        TOOL_FILES.has(path) ||
        TOOL_PREFIXES.some((prefix) => path.startsWith(prefix)) ||
        entry.startsWith("120000 "),
    )
    .map(([path, blob]) => `${path}\0${blob}`)
    .sort();
  const base = sha256(
    JSON.stringify({
      node: process.version,
      toolchain,
      platform: process.platform,
      arch: process.arch,
      esbuild: esbuild.version,
      env: { NODE_ENV: process.env.NODE_ENV ?? null, BABEL_ENV: process.env.BABEL_ENV ?? null },
      shaping,
    }),
  );
  await mkdir(directory, { recursive: true });
  return new ReleaseBuildCache({
    directory,
    repository,
    staging,
    blobs,
    base,
    build: esbuild.build,
    current,
  });
}

const rows = (listing) => listing.split("\0").filter((row) => row !== "");

/**
 * Open the cache for one assembly of `commit` from `repository`, a fresh clone of that commit, into
 * `staging`. `esbuild` is the checkout's esbuild module; `toolchain` names the Node, npm and pnpm
 * versions that prepared the checkout and its installs.
 */
export async function openReleaseBuildCache({
  directory,
  repository,
  commit,
  staging,
  esbuild,
  toolchain,
}) {
  toolchainIdentity(toolchain);
  const blobs = new Map();
  for (const row of rows(await git(repository, ["ls-tree", "-r", "-z", "--full-tree", commit]))) {
    const tab = row.indexOf("\t");
    const [mode, , blob] = row.slice(0, tab).split(" ");
    blobs.set(row.slice(tab + 1), `${mode} ${blob}`);
  }
  return open({ directory, repository, staging, esbuild, toolchain, blobs });
}

/**
 * Open the cache for a build of `repository`'s working tree into `staging`: every tracked file as
 * it is on disk, and the untracked files Git does not ignore under the `untracked` pathspecs. A
 * file keeps the id Git gives its bytes, so committing an edit does not change its key.
 */
export async function openWorkingTreeBuildCache({
  directory,
  repository,
  staging,
  esbuild,
  toolchain,
  untracked = [],
}) {
  toolchainIdentity(toolchain);
  const [index, modified, others, format] = await Promise.all([
    git(repository, ["ls-files", "-s", "-z"]),
    // Files whose bytes or presence differ from the index; the index holds every other file's id.
    git(repository, ["ls-files", "-m", "-z"]),
    untracked.length === 0
      ? ""
      : git(repository, ["ls-files", "-o", "--exclude-standard", "-z", "--", ...untracked]),
    git(repository, ["rev-parse", "--show-object-format"]),
  ]);
  const blobs = new Map();
  for (const row of rows(index)) {
    const tab = row.indexOf("\t");
    const [mode, blob] = row.slice(0, tab).split(" ");
    blobs.set(row.slice(tab + 1), `${mode} ${blob}`);
  }
  const id = (bytes) =>
    createHash(format.trim())
      .update(`blob ${String(bytes.length)}\0`)
      .update(bytes)
      .digest("hex");
  /** A file's mode and blob as it is on disk; undefined when it is absent. */
  const current = async (path) => {
    try {
      const info = await lstat(join(repository, path));
      if (info.isSymbolicLink())
        return `120000 ${id(Buffer.from(await readlink(join(repository, path))))}`;
      if (info.isFile())
        return `${(info.mode & 0o111) === 0 ? "100644" : "100755"} ${id(await readFile(join(repository, path)))}`;
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
    }
    return undefined;
  };
  for (const path of new Set([...rows(modified), ...rows(others)])) {
    const blob = await current(path);
    if (blob === undefined) blobs.delete(path);
    else blobs.set(path, blob);
  }
  return open({ directory, repository, staging, esbuild, toolchain, blobs, current });
}
