import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

import semver from "semver";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { DependencyRefusal, type DependencyDiagnostic } from "../src/diagnostics.js";
import { memoryFileStore, readText, type FileStore } from "../src/files.js";
import { diskFileStore } from "../src/files-node.js";
import { npmClosurePinOverrides } from "../src/release.js";
import {
  changeDependencies,
  installFrozen,
  resolveLockfile,
  type DependencyChange,
  type InstallHost,
  type ReleasePolicy,
} from "../src/installer.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const run = promisify(execFile);

// ---------------------------------------------------------------------------------------------
// A registry served over local HTTP from package definitions; archives are built here.

interface Definition {
  readonly name: string;
  readonly version: string;
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly peerDependenciesMeta?: Record<string, { optional: boolean }>;
  readonly os?: readonly string[];
  readonly hasInstallScript?: boolean;
  readonly files?: Record<string, string>;
  readonly symlink?: string;
  /** Extra archive entries by full archive path. */
  readonly raw?: Record<string, string>;
  readonly scripts?: Record<string, string>;
}

function tarHeader(path: string, size: number, type: string, linkname = ""): Uint8Array {
  const header = new Uint8Array(512);
  const put = (offset: number, length: number, value: string) =>
    header.set(encoder.encode(value).subarray(0, length), offset);
  put(0, 100, path);
  put(100, 8, "0000644\0");
  put(108, 8, "0000000\0");
  put(116, 8, "0000000\0");
  put(124, 12, `${size.toString(8).padStart(11, "0")}\0`);
  put(136, 12, "00000000000\0");
  put(148, 8, "        ");
  put(156, 1, type);
  put(157, 100, linkname);
  put(257, 8, "ustar\u000000");
  const sum = header.reduce((total, byte) => total + byte, 0);
  put(148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return header;
}

function archiveOf(definition: Definition): Uint8Array {
  const { files, symlink, raw, hasInstallScript: _script, ...manifest } = definition;
  const entries: Uint8Array[] = [];
  const add = (path: string, text: string, prefix = "package/") => {
    const body = encoder.encode(text);
    entries.push(
      tarHeader(`${prefix}${path}`, body.length, "0"),
      body,
      new Uint8Array((512 - (body.length % 512)) % 512),
    );
  };
  add("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
  for (const [path, text] of Object.entries(
    files ?? { "index.js": `module.exports = ${JSON.stringify(definition.version)};\n` },
  ))
    add(path, text);
  for (const [path, text] of Object.entries(raw ?? {})) add(path, text, "");
  if (symlink !== undefined) entries.push(tarHeader(`package/${symlink}`, 0, "2", "index.js"));
  entries.push(new Uint8Array(1024));
  return gzipSync(Buffer.concat(entries));
}

const sri = (bytes: Uint8Array) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

class FixtureRegistry {
  readonly #packages = new Map<
    string,
    Map<string, { definition: Definition; archive: Uint8Array }>
  >();
  readonly #tampered = new Set<string>();
  readonly requests: string[] = [];
  #server: Server | undefined;
  url = "";

  async start(): Promise<void> {
    this.#server = createServer((request, response) => {
      const path = decodeURIComponent(request.url!.slice(1));
      this.requests.push(path);
      const archive = path.includes("/-/") ? this.#archive(path) : undefined;
      if (archive !== undefined) {
        response.writeHead(200, { "content-type": "application/octet-stream" }).end(archive);
        return;
      }
      const versions = this.#packages.get(path);
      if (versions === undefined) {
        response.writeHead(404).end("{}");
        return;
      }
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(this.#document(path, versions)));
    });
    await new Promise<void>((resolve) => this.#server!.listen(0, "127.0.0.1", resolve));
    const address = this.#server.address() as { port: number };
    this.url = `http://127.0.0.1:${address.port}/`;
  }

  async close(): Promise<void> {
    await new Promise((resolve) => this.#server?.close(resolve));
  }

  publish(...definitions: Definition[]): void {
    for (const definition of definitions) {
      const versions = this.#packages.get(definition.name) ?? new Map();
      versions.set(definition.version, { definition, archive: archiveOf(definition) });
      this.#packages.set(definition.name, versions);
    }
  }

  tarball(name: string, version: string): string {
    return `${this.url}${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;
  }

  /** Serves other bytes for this archive than its metadata's integrity names. */
  tamper(name: string, version: string): void {
    this.#tampered.add(`${name}@${version}`);
  }

  /** Names whose metadata was requested, in order, since `from`. */
  metadataRequests(from = 0): string[] {
    return this.requests.slice(from).filter((path) => !path.includes("/-/"));
  }

  #archive(path: string): Uint8Array | undefined {
    for (const [name, versions] of this.#packages) {
      for (const [version, entry] of versions) {
        if (this.tarball(name, version) !== `${this.url}${path}`) continue;
        return this.#tampered.has(`${name}@${version}`)
          ? archiveOf({ ...entry.definition, files: { "index.js": "tampered" } })
          : entry.archive;
      }
    }
    return undefined;
  }

  #document(name: string, versions: Map<string, { definition: Definition; archive: Uint8Array }>) {
    const latest = semver.maxSatisfying([...versions.keys()], "*")!;
    return {
      name,
      "dist-tags": { latest },
      versions: Object.fromEntries(
        [...versions].map(([version, { definition, archive }]) => {
          const {
            files: _files,
            symlink: _symlink,
            raw: _raw,
            scripts: _scripts,
            ...manifest
          } = definition;
          return [
            version,
            {
              ...manifest,
              dist: { tarball: this.tarball(name, version), integrity: sri(archive) },
            },
          ];
        }),
      ),
    };
  }
}

// ---------------------------------------------------------------------------------------------

const OTHER_PLATFORM = process.platform === "aix" ? "sunos" : "aix";
const SOLID_TYPES = "line1\nline2\nline3\n";
const SOLID_PATCH = [
  "diff --git a/types/index.d.ts b/types/index.d.ts",
  "--- a/types/index.d.ts",
  "+++ b/types/index.d.ts",
  "@@ -1,3 +1,4 @@",
  " line1",
  " line2",
  " line3",
  "+export {};",
  "",
].join("\n");

const RELEASE: ReleasePolicy = {
  packages: { "solid-js": "2.0.0" },
  pins: [{ parent: "solid-js", parentVersion: "2.0.0", dependency: "seroval", version: "1.0.0" }],
  patches: [
    {
      name: "solid-js",
      version: "2.0.0",
      path: "patches/solid-js@2.0.0.patch",
      content: SOLID_PATCH,
    },
  ],
  extensions: [{ name: "pg-lite", version: "1.0.0", optionalDependencies: { ws: "1.0.0" } }],
};
const NO_PATCHES: ReleasePolicy = { ...RELEASE, patches: [] };

const PACKAGES: Definition[] = [
  { name: "a", version: "1.0.0", dependencies: { b: "^1.0.0", "@s/util": "^1.0.0" } },
  { name: "b", version: "1.0.0" },
  { name: "b", version: "1.1.0" },
  { name: "b", version: "2.0.0" },
  { name: "@s/util", version: "1.0.0", files: { "lib/index.js": "export {};\n" } },
  { name: "c", version: "1.0.0", dependencies: { b: "^2.0.0" } },
  { name: "plugin", version: "1.0.0", peerDependencies: { host: "^1.0.0" } },
  { name: "host", version: "1.0.0" },
  {
    name: "solid-js",
    version: "2.0.0",
    dependencies: { seroval: "^1.0.0" },
    files: { "types/index.d.ts": SOLID_TYPES },
  },
  { name: "seroval", version: "1.0.0" },
  { name: "seroval", version: "1.1.0" },
  { name: "solid-lib", version: "1.0.0", peerDependencies: { "solid-js": "^1.8.0" } },
  { name: "e", version: "1.0.0", dependencies: { d: "^1.0.0" } },
  { name: "d", version: "1.0.0" },
  { name: "d", version: "1.2.0" },
  { name: "pg-lite", version: "1.0.0" },
  { name: "ws", version: "1.0.0" },
  { name: "devtool", version: "1.0.0" },
  { name: "fsx", version: "1.0.0", os: [OTHER_PLATFORM], hasInstallScript: true },
];

const MANIFEST = {
  name: "app",
  version: "1.0.0",
  dependencies: {
    a: "^1.0.0",
    c: "^1.0.0",
    e: "^1.0.0",
    "pg-lite": "^1.0.0",
    plugin: "^1.0.0",
    "solid-js": "2.0.0",
    "solid-lib": "^1.0.0",
  },
  devDependencies: { devtool: "^1.0.0" },
  optionalDependencies: { fsx: "^1.0.0" },
  overrides: { d: "1.0.0" },
};
const manifestBytes = (value: object) => encoder.encode(`${JSON.stringify(value, null, 2)}\n`);

type Rows = Record<string, Record<string, unknown>>;
const rowsOf = (lockfile: Uint8Array) =>
  (JSON.parse(decoder.decode(lockfile)) as { packages: Rows }).packages;
const versionsOf = (lockfile: Uint8Array) =>
  Object.fromEntries(
    Object.entries(rowsOf(lockfile))
      .filter(([location]) => location !== "")
      .map(([location, row]) => [location, row.version]),
  );

async function refusal(work: Promise<unknown>): Promise<DependencyDiagnostic> {
  const error = await work.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(DependencyRefusal);
  return (error as DependencyRefusal).diagnostic;
}

const registry = new FixtureRegistry();
beforeAll(async () => {
  await registry.start();
  registry.publish(...PACKAGES);
});
afterAll(() => registry.close());

describe("Karst installer against a fixture registry", () => {
  const root = "/project";
  let manifest: Uint8Array = manifestBytes(MANIFEST);
  const files: FileStore = memoryFileStore({ [`${root}/package.json`]: manifest });
  let lockfile: Uint8Array | null = null;

  const change = async (operation?: DependencyChange) => {
    const result = await changeDependencies({
      root,
      files,
      manifest,
      lockfile,
      change: operation,
      release: RELEASE,
      registry: registry.url,
    });
    manifest = result.manifest;
    lockfile = result.lockfile;
    return result;
  };

  test("resolves nesting, peers, overrides, pins, extensions and platform entries, then installs them", async () => {
    const result = await change();
    expect(versionsOf(result.lockfile)).toEqual({
      "node_modules/@s/util": "1.0.0",
      "node_modules/a": "1.0.0",
      "node_modules/b": "1.1.0",
      "node_modules/c": "1.0.0",
      "node_modules/c/node_modules/b": "2.0.0",
      "node_modules/d": "1.0.0",
      "node_modules/devtool": "1.0.0",
      "node_modules/e": "1.0.0",
      "node_modules/fsx": "1.0.0",
      "node_modules/host": "1.0.0",
      "node_modules/pg-lite": "1.0.0",
      "node_modules/plugin": "1.0.0",
      "node_modules/seroval": "1.0.0",
      "node_modules/solid-js": "2.0.0",
      "node_modules/solid-lib": "1.0.0",
      "node_modules/ws": "1.0.0",
    });
    const rows = rowsOf(result.lockfile);
    expect(rows[""]).toEqual({
      name: "app",
      version: "1.0.0",
      dependencies: MANIFEST.dependencies,
      devDependencies: MANIFEST.devDependencies,
      optionalDependencies: MANIFEST.optionalDependencies,
    });
    expect(rows["node_modules/host"]).toMatchObject({ peer: true });
    expect(rows["node_modules/devtool"]).toMatchObject({ dev: true });
    expect(rows["node_modules/ws"]).toMatchObject({ optional: true });
    expect(rows["node_modules/pg-lite"]!.optionalDependencies).toEqual({ ws: "1.0.0" });
    expect(Object.keys(rows["node_modules/fsx"]!)).toEqual([
      "version",
      "resolved",
      "integrity",
      "hasInstallScript",
      "optional",
      "os",
    ]);
    expect(rows["node_modules/fsx"]).toMatchObject({
      resolved: registry.tarball("fsx", "1.0.0"),
      hasInstallScript: true,
    });
    expect(
      decoder
        .decode(result.lockfile)
        .startsWith(
          '{\n  "name": "app",\n  "version": "1.0.0",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {\n    "": {',
        ),
    ).toBe(true);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: "KST_PEER_EXCLUDES_RELEASE_VERSION",
        params: {
          package: "solid-lib",
          location: "node_modules/solid-lib",
          peer: "solid-js",
          range: "^1.8.0",
          release: "2.0.0",
        },
      }),
    ]);

    // In the browser runtime no platform matches: the platform package is recorded but not installed.
    expect(result.install.skipped).toEqual(["node_modules/fsx"]);
    expect(result.install.written).toEqual(
      Object.keys(versionsOf(result.lockfile)).filter(
        (location) => location !== "node_modules/fsx",
      ),
    );
    expect(
      JSON.parse(await readText(files, `${root}/node_modules/c/node_modules/b/package.json`))
        .version,
    ).toBe("2.0.0");
    expect(await readText(files, `${root}/node_modules/@s/util/lib/index.js`)).toBe("export {};\n");
    expect(await readText(files, `${root}/node_modules/solid-js/types/index.d.ts`)).toBe(
      `${SOLID_TYPES}export {};\n`,
    );
    expect(await files.stat(`${root}/node_modules/fsx`)).toBeUndefined();
    expect(await files.stat(`${root}/node_modules/.bin`)).toBeUndefined();
    expect(decoder.decode(await files.readFile(`${root}/package-lock.json`))).toBe(
      decoder.decode(result.lockfile),
    );
  });

  test("add keeps unrelated versions and writes only the new entry", async () => {
    registry.publish(
      { name: "b", version: "1.2.0" },
      { name: "f", version: "1.0.0", dependencies: { b: "^1.0.0" } },
    );
    const from = registry.requests.length;
    const before = versionsOf(lockfile!);
    const result = await change({ kind: "add", name: "f" });
    expect(JSON.parse(decoder.decode(result.manifest)).dependencies.f).toBe("^1.0.0");
    expect(decoder.decode(await files.readFile(`${root}/package.json`))).toBe(
      decoder.decode(result.manifest),
    );
    expect(versionsOf(result.lockfile)).toEqual({ ...before, "node_modules/f": "1.0.0" });
    expect(result.install).toEqual({
      written: ["node_modules/f"],
      removed: [],
      skipped: ["node_modules/fsx"],
    });
    expect(registry.metadataRequests(from)).toEqual(["f"]);
  });

  test("update moves only the named package, and remove drops its entry", async () => {
    const updated = await change({ kind: "update", names: ["b"] });
    expect(versionsOf(updated.lockfile)).toMatchObject({
      "node_modules/b": "1.2.0",
      "node_modules/c/node_modules/b": "2.0.0",
      "node_modules/d": "1.0.0",
    });
    expect(updated.install.written).toEqual(["node_modules/b"]);

    const removed = await change({ kind: "remove", name: "f" });
    expect(JSON.parse(decoder.decode(removed.manifest)).dependencies.f).toBeUndefined();
    expect(removed.install).toEqual({
      written: [],
      removed: ["node_modules/f"],
      skipped: ["node_modules/fsx"],
    });
    expect(await files.stat(`${root}/node_modules/f`)).toBeUndefined();
  });

  test("a frozen install after newer versions are published installs the locked ones, with no metadata request", async () => {
    registry.publish({ name: "b", version: "1.3.0" }, { name: "d", version: "1.3.0" });
    const fresh = memoryFileStore();
    const from = registry.requests.length;
    await installFrozen({
      root,
      files: fresh,
      lockfile: lockfile!,
      previous: null,
      registry: registry.url,
      patches: RELEASE.patches,
    });
    expect(JSON.parse(await readText(fresh, `${root}/node_modules/b/package.json`)).version).toBe(
      "1.2.0",
    );
    expect(JSON.parse(await readText(fresh, `${root}/node_modules/d/package.json`)).version).toBe(
      "1.0.0",
    );
    expect(registry.metadataRequests(from)).toEqual([]);

    const again = await installFrozen({
      root,
      files: fresh,
      lockfile: lockfile!,
      previous: lockfile,
      registry: registry.url,
    });
    expect(again.written).toEqual([]);
  });

  test("a held release package is neither downloaded nor written", async () => {
    const fresh = memoryFileStore();
    const result = await installFrozen({
      root,
      files: fresh,
      lockfile: lockfile!,
      previous: null,
      registry: registry.url,
      held: (name, version) => name === "solid-js" && version === "2.0.0",
    });
    expect(result.written).not.toContain("node_modules/solid-js");
    expect(await fresh.stat(`${root}/node_modules/solid-js`)).toBeUndefined();
  });
});

describe("Karst installer failures", () => {
  const resolve = (manifest: object, operation?: DependencyChange, fetchImpl?: typeof fetch) =>
    resolveLockfile({
      manifest: manifestBytes(manifest),
      lockfile: null,
      change: operation,
      release: RELEASE,
      registry: registry.url,
      fetch: fetchImpl,
    });

  test("a package the registry does not have", async () => {
    expect(await refusal(resolve({ name: "app" }, { kind: "add", name: "missing" }))).toMatchObject(
      {
        code: "KST_PACKAGE_NOT_FOUND",
        params: { package: "missing", range: "latest", requiredBy: "" },
        repair: { id: "check-dependency-name" },
      },
    );
    expect(
      await refusal(resolve({ name: "app", dependencies: { a: "^1.0.0", gone: "^1.0.0" } })),
    ).toMatchObject({
      code: "KST_PACKAGE_NOT_FOUND",
      params: { package: "gone", range: "^1.0.0", requiredBy: "" },
    });
  });

  test("a range no published version satisfies", async () => {
    expect(
      await refusal(resolve({ name: "app" }, { kind: "add", name: "b", range: "^9.0.0" })),
    ).toMatchObject({
      code: "KST_NO_VERSION_SATISFIES_RANGE",
      params: { package: "b", range: "^9.0.0", requiredBy: "", latest: "2.0.0" },
    });
  });

  test("a network failure", async () => {
    const offline: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    expect(
      await refusal(resolve({ name: "app", dependencies: { a: "^1.0.0" } }, undefined, offline)),
    ).toMatchObject({
      code: "KST_REGISTRY_UNAVAILABLE",
      fault: "system",
      params: { package: "a", reason: "network", status: null },
    });
  });

  test("an archive whose bytes differ from the locked integrity writes nothing", async () => {
    registry.publish({ name: "tampered", version: "1.0.0" });
    const { lockfile } = await resolve({
      name: "app",
      dependencies: { e: "^1.0.0", tampered: "^1.0.0" },
    });
    registry.tamper("tampered", "1.0.0");
    const files = memoryFileStore();
    expect(
      await refusal(
        installFrozen({ root: "/p", files, lockfile, previous: null, registry: registry.url }),
      ),
    ).toMatchObject({
      code: "KST_ARCHIVE_INTEGRITY_MISMATCH",
      params: {
        package: "tampered",
        version: "1.0.0",
        location: "node_modules/tampered",
        url: registry.tarball("tampered", "1.0.0"),
        expected: rowsOf(lockfile)["node_modules/tampered"]!.integrity,
      },
    });
    expect(await files.stat("/p/node_modules")).toBeUndefined();
  });

  test("a release patch that does not apply to its verified archive", async () => {
    const { lockfile } = await resolve({ name: "app", dependencies: { "solid-js": "2.0.0" } });
    const patches = [{ ...RELEASE.patches[0]!, content: SOLID_PATCH.replace(" line2", " other") }];
    expect(
      await refusal(
        installFrozen({
          root: "/p",
          files: memoryFileStore(),
          lockfile,
          previous: null,
          registry: registry.url,
          patches,
        }),
      ),
    ).toMatchObject({
      code: "KST_RELEASE_PATCH_NOT_APPLICABLE",
      fault: "system",
      params: { package: "solid-js", version: "2.0.0", file: "types/index.d.ts" },
    });
  });

  test("an archive with a link entry", async () => {
    registry.publish({ name: "linky", version: "1.0.0", symlink: "alias.js" });
    const { lockfile } = await resolve({ name: "app", dependencies: { linky: "^1.0.0" } });
    expect(
      await refusal(
        installFrozen({
          root: "/p",
          files: memoryFileStore(),
          lockfile,
          previous: null,
          registry: registry.url,
        }),
      ),
    ).toMatchObject({
      code: "KST_ARCHIVE_ENTRY_UNSUPPORTED",
      params: { package: "linky", version: "1.0.0", entry: "package/alias.js", reason: "link" },
    });
  });
});

const NONE: ReleasePolicy = { packages: {}, pins: [], patches: [], extensions: [] };
const resolveWith = (
  dependencies: Record<string, string>,
  options: {
    lockfile?: Uint8Array | null;
    change?: DependencyChange;
    release?: ReleasePolicy;
  } = {},
) =>
  resolveLockfile({
    manifest: manifestBytes({ name: "app", dependencies }),
    lockfile: options.lockfile ?? null,
    change: options.change,
    release: options.release ?? NONE,
    registry: registry.url,
  });

/** Every file under `directory`, with its text. */
async function snapshot(files: FileStore, directory: string): Promise<Record<string, string>> {
  const stat = await files.stat(directory);
  if (stat === undefined) return {};
  if (stat.kind === "file") return { [directory]: decoder.decode(await files.readFile(directory)) };
  const out: Record<string, string> = {};
  for (const entry of await files.list(directory))
    Object.assign(out, await snapshot(files, `${directory}/${entry.name}`));
  return Object.fromEntries(Object.entries(out).sort(([left], [right]) => (left < right ? -1 : 1)));
}

describe("Karst installer placement and peers", () => {
  beforeAll(() => {
    registry.publish(
      { name: "h", version: "1.0.0" },
      { name: "h", version: "2.0.0" },
      { name: "plug", version: "1.0.0", peerDependencies: { h: "^1.0.0" } },
      {
        name: "plugo",
        version: "1.0.0",
        peerDependencies: { h: "^1.0.0" },
        peerDependenciesMeta: { h: { optional: true } },
      },
      { name: "lib", version: "1.0.0", dependencies: { h: "^2.0.0" } },
      { name: "sa", version: "1.0.0", dependencies: { sb: "^1.0.0" } },
      { name: "sa", version: "2.0.0", dependencies: { sb: "^2.0.0" } },
      { name: "sb", version: "1.0.0" },
      { name: "sb", version: "2.0.0" },
      { name: "solid-x", version: "2.0.0", dependencies: { serx: "^1.0.0" } },
      { name: "serx", version: "0.5.0" },
      { name: "serx", version: "1.0.0" },
      { name: "aaa-peer", version: "1.0.0", peerDependencies: { serx: "^0.5.0" } },
    );
  });

  test("a peer whose shared copy is outside its range refuses instead of nesting a private copy", async () => {
    expect(await refusal(resolveWith({ h: "^2.0.0", plug: "^1.0.0" }))).toMatchObject({
      code: "KST_PEER_CONFLICT",
      params: {
        package: "plug",
        location: "node_modules/plug",
        peer: "h",
        range: "^1.0.0",
        found: "2.0.0",
        foundLocation: "node_modules/h",
      },
      repair: {
        id: "resolve-peer-conflict",
        params: { package: "plug", peer: "h", range: "^1.0.0", found: "2.0.0" },
      },
    });
    expect(await refusal(resolveWith({ h: "^2.0.0", plugo: "^1.0.0" }))).toMatchObject({
      code: "KST_PEER_CONFLICT",
      params: { package: "plugo" },
    });
  });

  test("a new package's peers are placed beside it, so a later incompatible dependent nests (npm's placement)", async () => {
    const { lockfile } = await resolveWith({ lib: "^1.0.0", plug: "^1.0.0" });
    expect(versionsOf(lockfile)).toEqual({
      "node_modules/h": "1.0.0",
      "node_modules/lib": "1.0.0",
      "node_modules/lib/node_modules/h": "2.0.0",
      "node_modules/plug": "1.0.0",
    });
  });

  test("an absent peer on a release package takes the release's version whatever the processing order", async () => {
    const release: ReleasePolicy = {
      ...NONE,
      packages: { "solid-x": "2.0.0" },
      pins: [{ parent: "solid-x", parentVersion: "2.0.0", dependency: "serx", version: "1.0.0" }],
    };
    const result = await resolveWith({ "aaa-peer": "^1.0.0", "solid-x": "2.0.0" }, { release });
    expect(versionsOf(result.lockfile)).toEqual({
      "node_modules/aaa-peer": "1.0.0",
      "node_modules/serx": "1.0.0",
      "node_modules/solid-x": "2.0.0",
    });
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: "KST_PEER_EXCLUDES_RELEASE_VERSION",
        params: expect.objectContaining({ package: "aaa-peer", peer: "serx" }),
      }),
    ]);
  });

  test("a kept entry the root no longer reaches does not block hoisting", async () => {
    const { lockfile } = await resolveWith({ sa: "^1.0.0" });
    const edited = await resolveWith({ sa: "^2.0.0" }, { lockfile });
    expect(versionsOf(edited.lockfile)).toEqual({
      "node_modules/sa": "2.0.0",
      "node_modules/sb": "2.0.0",
    });
  });

  test("add with a dist-tag saves ^<version>", async () => {
    const result = await resolveWith({}, { change: { kind: "add", name: "sb", range: "latest" } });
    expect(JSON.parse(decoder.decode(result.manifest)).dependencies).toEqual({ sb: "^2.0.0" });
  });

  test("the release's file: archive resolves from the project folder as npm records it", async () => {
    const archive = archiveOf({
      name: "karst",
      version: "0.1.0",
      dependencies: { sb: "^1.0.0" },
      scripts: { postinstall: "node x" },
    });
    const files = memoryFileStore({
      "/t/package.json": "{}",
      "/t/.karst-release/karst.tgz": archive,
    });
    const result = await changeDependencies({
      root: "/t",
      files,
      manifest: manifestBytes({
        name: "app",
        dependencies: { karst: "file:.karst-release/karst.tgz" },
      }),
      lockfile: null,
      release: NONE,
      registry: registry.url,
    });
    expect(rowsOf(result.lockfile)["node_modules/karst"]).toEqual({
      version: "0.1.0",
      resolved: "file:.karst-release/karst.tgz",
      integrity: sri(archive),
      hasInstallScript: true,
      dependencies: { sb: "^1.0.0" },
    });
    expect(result.install.written).toEqual(["node_modules/sb", "node_modules/karst"].sort());
    expect(JSON.parse(await readText(files, "/t/node_modules/karst/package.json")).version).toBe(
      "0.1.0",
    );
  });
});

describe("Karst installer https tarballs", () => {
  // A tarball host outside the registry: its URL names no version, and the archive's is 0.3.0-next.12.
  const url = "https://pkg.example/tarball@abc1234";
  const definition: Definition = {
    name: "tarball",
    version: "0.3.0-next.12",
    dependencies: { sb: "^1.0.0" },
  };
  const served = { bytes: archiveOf(definition), requests: 0 };
  const hostFetch: typeof fetch = async (input, init) => {
    if (input !== url) return fetch(input, init);
    served.requests += 1;
    return new Response(Buffer.from(served.bytes));
  };
  const project = () => memoryFileStore({ "/t/package.json": "{}" });
  const add = (range: string, lockfile: Uint8Array | null = null, files = project()) =>
    changeDependencies({
      root: "/t",
      files,
      manifest: manifestBytes({ name: "app", dependencies: {} }),
      lockfile,
      change: { kind: "add", name: "tarball", range },
      release: NONE,
      registry: registry.url,
      fetch: hostFetch,
    });

  test("add by URL records the archive's version and sha512, and installs it with its registry dependencies", async () => {
    served.bytes = archiveOf(definition);
    served.requests = 0;
    const files = project();
    const result = await add(url, null, files);
    expect(JSON.parse(decoder.decode(result.manifest)).dependencies).toEqual({ tarball: url });
    expect(rowsOf(result.lockfile)["node_modules/tarball"]).toEqual({
      version: "0.3.0-next.12",
      resolved: url,
      integrity: sri(served.bytes),
      dependencies: { sb: "^1.0.0" },
    });
    expect(result.install.written).toEqual(["node_modules/sb", "node_modules/tarball"]);
    expect(JSON.parse(await readText(files, "/t/node_modules/tarball/package.json")).version).toBe(
      "0.3.0-next.12",
    );
    // Resolution reads the archive once for its manifest and digest; the install fetches it again.
    expect(served.requests).toBe(2);

    // A lockfile that already records the URL keeps its entry: no archive is fetched to resolve it.
    const again = await resolveLockfile({
      manifest: result.manifest,
      lockfile: result.lockfile,
      release: NONE,
      registry: registry.url,
      fetch: hostFetch,
    });
    expect(decoder.decode(again.lockfile)).toBe(decoder.decode(result.lockfile));
    expect(served.requests).toBe(2);

    // Other bytes at the URL than the recorded integrity refuse before anything is written.
    served.bytes = archiveOf({ ...definition, files: { "index.js": "tampered" } });
    const fresh = memoryFileStore();
    expect(
      await refusal(
        installFrozen({
          root: "/t",
          files: fresh,
          lockfile: result.lockfile,
          previous: null,
          registry: registry.url,
          fetch: hostFetch,
        }),
      ),
    ).toMatchObject({
      code: "KST_ARCHIVE_INTEGRITY_MISMATCH",
      params: {
        package: "tarball",
        version: "0.3.0-next.12",
        url,
        expected: rowsOf(result.lockfile)["node_modules/tarball"]!.integrity,
        actual: sri(served.bytes),
      },
    });
    expect(await fresh.stat("/t/node_modules")).toBeUndefined();
  });

  test("add moves a locked package between archives of the same version: URL to URL, then to the registry", async () => {
    served.bytes = archiveOf(definition);
    const other = "https://pkg.example/tarball@def5678";
    const otherBytes = archiveOf({ ...definition, files: { "index.js": "other build" } });
    const fetchBoth: typeof fetch = async (input, init) =>
      input === other ? new Response(Buffer.from(otherBytes)) : hostFetch(input, init);
    const files = project();
    const step = async (
      previous: { manifest: Uint8Array; lockfile: Uint8Array | null },
      range: string,
    ) => {
      const result = await changeDependencies({
        root: "/t",
        files,
        manifest: previous.manifest,
        lockfile: previous.lockfile,
        change: { kind: "add", name: "tarball", range },
        release: NONE,
        registry: registry.url,
        fetch: fetchBoth,
      });
      return { ...result, row: rowsOf(result.lockfile)["node_modules/tarball"]! };
    };
    const first = await step(
      { manifest: manifestBytes({ name: "app", dependencies: {} }), lockfile: null },
      url,
    );
    const moved = await step(first, other);
    expect(moved.row).toMatchObject({
      version: "0.3.0-next.12",
      resolved: other,
      integrity: sri(otherBytes),
    });
    expect(moved.install.written).toEqual(["node_modules/tarball"]);
    expect(await readText(files, "/t/node_modules/tarball/index.js")).toBe("other build");

    // The registry's copy at the version the tarball held satisfies the range, but `add` takes it.
    registry.publish(definition);
    const back = await step(moved, "0.3.0-next.12");
    expect(back.row).toMatchObject({
      version: "0.3.0-next.12",
      resolved: registry.tarball("tarball", "0.3.0-next.12"),
      integrity: sri(archiveOf(definition)),
    });
    expect(back.install.written).toEqual(["node_modules/tarball"]);
  });

  test("an http: URL refuses KST_DEPENDENCY_SOURCE_UNSUPPORTED before any fetch", async () => {
    served.requests = 0;
    expect(await refusal(add("http://pkg.example/tarball.tgz"))).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "tarball", reason: "http", file: "package.json" },
    });
    expect(served.requests).toBe(0);
  });
});

describe("Karst frozen install writes", () => {
  beforeAll(() => {
    registry.publish(
      { name: "sc", version: "1.0.0", dependencies: { sb: "^2.0.0" } },
      { name: "rc", version: "1.0.0", dependencies: { sb: "^1.0.0" } },
      { name: "rd", version: "1.0.0" },
      { name: "re", version: "1.0.0" },
      {
        name: "clash",
        version: "1.0.0",
        files: {},
        raw: { "package/a": "file", "package/a/b": "nested" },
      },
      { name: "slashes", version: "1.0.0", raw: { "package/..\\x": "x" } },
    );
  });
  const install = (
    files: FileStore,
    lockfile: Uint8Array,
    previous: Uint8Array | null,
    extra: { held?: (name: string, version: string, location: string) => boolean } = {},
  ) => installFrozen({ root: "/p", files, lockfile, previous, registry: registry.url, ...extra });

  test("parents are written before nested entries, so a slow parent replacement never removes a nested copy", async () => {
    const { lockfile } = await resolveWith({ sb: "^1.0.0", sc: "^1.0.0" });
    const memory = memoryFileStore();
    const slow: FileStore = {
      ...memory,
      remove: async (path) => {
        if (path.endsWith("node_modules/sc"))
          await new Promise((resolve) => setTimeout(resolve, 30));
        return memory.remove(path);
      },
    };
    await install(slow, lockfile, null);
    expect(
      JSON.parse(await readText(memory, "/p/node_modules/sc/node_modules/sb/package.json")).version,
    ).toBe("2.0.0");
  });

  test("a link at a package path is replaced by the package, and its target is kept", async () => {
    const { lockfile: before } = await resolveWith({ sb: "1.0.0" });
    const { lockfile } = await resolveWith({ sb: "2.0.0" });
    const files = memoryFileStore({
      "/target/index.js": "keep",
      "/p/node_modules/sb": { link: "/target" },
    });
    await install(files, lockfile, before);
    expect(await readText(files, "/target/index.js")).toBe("keep");
    expect(await files.realpath("/p/node_modules/sb")).toBe("/p/node_modules/sb");
    expect(JSON.parse(await readText(files, "/p/node_modules/sb/package.json")).version).toBe(
      "2.0.0",
    );
  });

  test("a held entry dropped from the lockfile is not removed", async () => {
    const { lockfile: before } = await resolveWith({ rd: "^1.0.0", sb: "^1.0.0" });
    const { lockfile } = await resolveWith({ rd: "^1.0.0" });
    const files = memoryFileStore();
    await install(files, before, null);
    const result = await install(files, lockfile, before, { held: (name) => name === "sb" });
    expect(result.removed).toEqual([]);
    expect(await files.stat("/p/node_modules/sb/package.json")).toBeDefined();
  });

  test("held is asked per lock location, and a full install keeps the modules directory's dot entries", async () => {
    const { lockfile } = await resolveWith({ sb: "^1.0.0", sc: "^1.0.0" });
    const files = memoryFileStore({
      "/p/node_modules/.record.json": "{}",
      "/p/node_modules/.bin/x": "x",
      "/p/node_modules/stale/package.json": "{}",
    });
    const asked: string[] = [];
    const result = await install(files, lockfile, null, {
      held: (name, version, location) => {
        asked.push(`${location} ${name}@${version}`);
        return location === "node_modules/sb";
      },
    });
    expect(asked).toContain("node_modules/sb sb@1.0.0");
    expect(asked).toContain("node_modules/sc/node_modules/sb sb@2.0.0");
    expect(result.written).toEqual(["node_modules/sc", "node_modules/sc/node_modules/sb"]);
    expect(await files.stat("/p/node_modules/sb")).toBeUndefined();
    expect(await files.stat("/p/node_modules/stale")).toBeUndefined();
    expect(await readText(files, "/p/node_modules/.record.json")).toBe("{}");
    expect(await readText(files, "/p/node_modules/.bin/x")).toBe("x");
  });

  test("after a failed install, the kept lockfile with the candidate as previous restores the tree exactly", async () => {
    const { lockfile: kept } = await resolveWith({ rc: "^1.0.0", rd: "^1.0.0", sa: "^1.0.0" });
    const { lockfile: candidate } = await resolveWith(
      { rc: "^1.0.0", re: "^1.0.0", sa: "^2.0.0" },
      { lockfile: kept },
    );
    const reference = memoryFileStore();
    await install(reference, kept, null);
    const expected = await snapshot(reference, "/p/node_modules");
    for (const failAt of [1, 3, 5]) {
      const memory = memoryFileStore();
      await install(memory, kept, null);
      let writes = 0;
      const failing: FileStore = {
        ...memory,
        writeFile: async (path, bytes) => {
          if (++writes === failAt) throw Object.assign(new Error("quota"), { code: "EQUOTA" });
          return memory.writeFile(path, bytes);
        },
      };
      await expect(install(failing, candidate, kept)).rejects.toThrow("quota");
      await install(memory, kept, candidate);
      expect(await snapshot(memory, "/p/node_modules")).toEqual(expected);
    }
  });

  test("an archive whose paths clash or hold a backslash is refused before anything is written", async () => {
    for (const [name, entry] of [
      ["clash", "package/a/b"],
      ["slashes", "package/..\\x"],
    ] as const) {
      const { lockfile } = await resolveWith({ [name]: "^1.0.0" });
      const files = memoryFileStore();
      expect(await refusal(install(files, lockfile, null))).toMatchObject({
        code: "KST_ARCHIVE_ENTRY_UNSUPPORTED",
        params: { package: name, entry, reason: "path" },
      });
      expect(await files.stat("/p/node_modules")).toBeUndefined();
    }
  });
});

describe("npm ci parity", () => {
  async function tree(directory: string, prefix = ""): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (path === "node_modules/.package-lock.json" || path === "node_modules/.bin") continue;
      if (entry.isDirectory()) Object.assign(out, await tree(directory, path));
      else
        out[path] = createHash("sha256")
          .update(await readFile(join(directory, path)))
          .digest("hex");
    }
    return out;
  }

  test("npm ci installs the same node_modules from a lockfile the installer wrote", async () => {
    const base = await mkdtemp(join(tmpdir(), "karst-installer-npm-"));
    try {
      const ours = join(base, "ours");
      const npm = join(base, "npm");
      const host: InstallHost = { os: process.platform, cpu: process.arch };
      const { dependencies } = MANIFEST;
      const manifest = manifestBytes({
        ...MANIFEST,
        dependencies: Object.fromEntries(
          Object.entries(dependencies).filter(([name]) => name !== "solid-lib"),
        ),
      });
      const disk = diskFileStore();
      await disk.mkdir(ours);
      await writeFile(join(ours, "package.json"), manifest);
      const result = await changeDependencies({
        root: ours,
        files: disk,
        manifest,
        lockfile: null,
        release: NO_PATCHES,
        registry: registry.url,
        host,
      });
      expect(result.warnings).toEqual([]);
      expect(result.install.skipped).toEqual(["node_modules/fsx"]);

      await disk.mkdir(npm);
      await writeFile(join(npm, "package.json"), result.manifest);
      await writeFile(join(npm, "package-lock.json"), result.lockfile);
      await writeFile(join(base, "npmrc"), "");
      try {
        await run(
          "npm",
          [
            "ci",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--registry",
            registry.url,
            "--cache",
            join(base, "cache"),
            "--userconfig",
            join(base, "npmrc"),
          ],
          { cwd: npm, timeout: 60_000 },
        );
      } catch (error) {
        throw new Error(`npm ci failed: ${String((error as { stderr?: string }).stderr ?? error)}`);
      }
      expect(decoder.decode(await readFile(join(npm, "package-lock.json")))).toBe(
        decoder.decode(result.lockfile),
      );
      const expected = await tree(npm);
      expect(Object.keys(expected)).toContain("node_modules/c/node_modules/b/package.json");
      expect(await tree(ours)).toEqual(expected);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // The live topology of 2026-11-17. `pin-shared` (like `@solid-primitives/rootless`) is outside
  // the closure, and its stable release asks for the stable `pin-child` (like
  // `@solid-primitives/utils@^7.0.0`) that the closure pins at a prerelease. `npm install` places
  // and resolves it in `pin-scroll`'s subtree; `pin-trunk` sorts after it in npm's queue, so the
  // edge from `pin-kit`'s subtree (like `@kobalte/core`'s, through `pin-trunk > pin-tail`) arrives
  // only after that. Rules scoped to a pin's parent then held `pin-shared > pin-child` in
  // `npm install`'s tree and not in `npm ci`'s, which failed with "Missing: pin-child@1.0.0 from
  // lock file". The top-level rules hold every pin along any path, and hold
  // `pin-shared > pin-child` at the pin too: the documented cost, which the installer reports with
  // KST_RELEASE_PIN_OUTSIDE_RANGE.
  const PIN_PACKAGES: Definition[] = [
    { name: "pin-child", version: "1.0.0-next.1" },
    { name: "pin-child", version: "1.0.0" },
    { name: "pin-leaf", version: "1.0.0-next.1" },
    { name: "pin-leaf", version: "1.0.0" },
    { name: "pin-shared", version: "2.0.0-next.1", dependencies: { "pin-child": "^1.0.0-next.1" } },
    { name: "pin-shared", version: "2.0.0", dependencies: { "pin-child": "^1.0.0" } },
    {
      name: "pin-scroll",
      version: "1.0.0-next.1",
      dependencies: { "pin-child": "^1.0.0-next.1", "pin-shared": "^2.0.0-next.1" },
    },
    { name: "pin-keys", version: "1.0.0-next.1", dependencies: { "pin-child": "^1.0.0-next.1" } },
    { name: "pin-tail", version: "1.0.0-next.1", dependencies: { "pin-shared": "^2.0.0-next.1" } },
    { name: "pin-trunk", version: "1.0.0", dependencies: { "pin-tail": "1.0.0-next.1" } },
    {
      name: "pin-kit",
      version: "1.0.0",
      dependencies: { "pin-trunk": "1.0.0", "pin-leaf": "^1.0.0-next.1" },
    },
  ];
  const PINS = [
    {
      parent: "pin-keys",
      parentVersion: "1.0.0-next.1",
      dependency: "pin-child",
      version: "1.0.0-next.1",
    },
    { parent: "pin-kit", parentVersion: "1.0.0", dependency: "pin-leaf", version: "1.0.0-next.1" },
    {
      parent: "pin-scroll",
      parentVersion: "1.0.0-next.1",
      dependency: "pin-child",
      version: "1.0.0-next.1",
    },
  ];
  const PIN_ROOTS = {
    "pin-keys": "1.0.0-next.1",
    "pin-kit": "1.0.0",
    "pin-scroll": "1.0.0-next.1",
  };
  const pinManifest = (dependencies: Record<string, string>) =>
    manifestBytes({
      name: "app",
      version: "1.0.0",
      dependencies,
      overrides: npmClosurePinOverrides(PINS),
    });

  /** Runs npm against the fixture registry with a scratch cache and no user configuration. */
  const npmIn = (base: string) => (directory: string, args: readonly string[]) =>
    run(
      "npm",
      [
        ...args,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--registry",
        registry.url,
        "--cache",
        join(base, "cache"),
        "--userconfig",
        join(base, "npmrc"),
      ],
      { cwd: directory, timeout: 60_000 },
    ).catch((error: unknown) => {
      throw new Error(
        `npm ${args.join(" ")} failed: ${String((error as { stderr?: string }).stderr)}`,
        {
          cause: error,
        },
      );
    });

  /** A scratch folder per package-lock check, with an empty npm user configuration. */
  async function withNpm(body: (npm: ReturnType<typeof npmIn>, base: string) => Promise<void>) {
    const base = await mkdtemp(join(tmpdir(), "karst-installer-npm-pin-"));
    try {
      await writeFile(join(base, "npmrc"), "");
      await body(npmIn(base), base);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }

  const project = async (base: string, name: string, files: Record<string, Uint8Array>) => {
    const directory = join(base, name);
    await mkdir(directory);
    for (const [path, bytes] of Object.entries(files))
      await writeFile(join(directory, path), bytes);
    return directory;
  };

  test("prerelease closure pins hold under npm, and npm ci accepts the lockfile npm install wrote", async () => {
    registry.publish(...PIN_PACKAGES);
    const manifest = pinManifest(PIN_ROOTS);
    // What each package resolves the named child to, walking up `node_modules` as Node does.
    const edges = [...PINS.map((pin) => [pin.parent, pin.dependency]), ["pin-shared", "pin-child"]];
    const resolutions = (lockfile: Uint8Array) => {
      const rows = rowsOf(lockfile);
      const resolve = (from: string, name: string) => {
        for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf("/node_modules/")))) {
          const row = rows[`${at === "" ? "" : `${at}/`}node_modules/${name}`];
          if (row !== undefined || at === "") return row?.version;
        }
      };
      return Object.fromEntries(
        edges.map(([parent, child]) => [
          `${parent}>${child}`,
          resolve(`node_modules/${parent}`, child!),
        ]),
      );
    };
    const expected = {
      "pin-keys>pin-child": "1.0.0-next.1",
      "pin-kit>pin-leaf": "1.0.0-next.1",
      "pin-scroll>pin-child": "1.0.0-next.1",
      "pin-shared>pin-child": "1.0.0-next.1",
    };
    await withNpm(async (npm, base) => {
      // npm's own install, then the check `karst create` runs: a frozen install accepts the lockfile.
      const installed = await project(base, "installed", { "package.json": manifest });
      await npm(installed, ["install", "--package-lock-only"]);
      await npm(installed, ["ci", "--dry-run"]);
      expect(resolutions(await readFile(join(installed, "package-lock.json")))).toEqual(expected);

      // The Karst installer resolves the same, warns, and its lockfile passes the same check.
      const ours = await resolveLockfile({
        manifest,
        lockfile: null,
        release: { ...NONE, pins: PINS },
        registry: registry.url,
      });
      expect(rowsOf(ours.lockfile)["node_modules/pin-shared"]?.version).toBe("2.0.0");
      expect(resolutions(ours.lockfile)).toEqual(expected);
      expect(ours.warnings).toEqual([
        expect.objectContaining({
          code: "KST_RELEASE_PIN_OUTSIDE_RANGE",
          params: {
            package: "pin-shared",
            location: "node_modules/pin-shared",
            dependency: "pin-child",
            range: "^1.0.0",
            pin: "1.0.0-next.1",
          },
        }),
      ]);
      const resolved = await project(base, "resolved", {
        "package.json": manifest,
        "package-lock.json": ours.lockfile,
      });
      await npm(resolved, ["ci", "--dry-run"]);
    });
  });

  test("a direct dependency on a pinned package: add saves the pin, which npm accepts; another range refuses KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY, as npm refuses it", async () => {
    registry.publish(...PIN_PACKAGES);
    const release = { ...NONE, pins: PINS };
    // `latest` is 1.0.0; `^1.0.0` meets the pin rule's `^1.0.0-next.1`, so add saves the pin.
    const added = await resolveLockfile({
      manifest: pinManifest(PIN_ROOTS),
      lockfile: null,
      change: { kind: "add", name: "pin-child" },
      release,
      registry: registry.url,
    });
    expect(JSON.parse(decoder.decode(added.manifest)).dependencies["pin-child"]).toBe(
      "1.0.0-next.1",
    );
    const conflicting = pinManifest({ ...PIN_ROOTS, "pin-child": "^1.0.0" });
    expect(
      await refusal(
        resolveLockfile({ manifest: conflicting, lockfile: null, release, registry: registry.url }),
      ),
    ).toEqual({
      code: "KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY",
      fault: "user",
      params: { package: "pin-child", range: "^1.0.0", override: "1.0.0-next.1" },
      repair: {
        id: "change-dependency-range",
        params: { package: "pin-child", range: "^1.0.0", override: "1.0.0-next.1" },
      },
    });

    await withNpm(async (npm, base) => {
      const accepted = await project(base, "accepted", {
        "package.json": added.manifest,
        "package-lock.json": added.lockfile,
      });
      await npm(accepted, ["ci", "--dry-run"]);
      const refused = await project(base, "refused", { "package.json": conflicting });
      await expect(npm(refused, ["install", "--package-lock-only"])).rejects.toThrow(/EOVERRIDE/u);
    });
  });

  // The live topology of 2026-11-27 (BUGS #1490): `@solidjs/babel-plugin` peers on
  // `@babel/core@^7.20.12 || ^8.0.0`, which places 8.x; its dependency `@babel/plugin-syntax-jsx`
  // then peers on `@babel/core@^7.0.0-0`. npm replaces the shared copy with 7.x, which every
  // dependent of the copy accepts, and drops what only 8.x needed.
  test("a peer outside the shared copy's version replaces it when every dependent of the copy accepts the replacement, as npm does", async () => {
    registry.publish(
      { name: "bab-gen", version: "7.0.0" },
      { name: "bab-gen", version: "8.0.0" },
      { name: "bab-core", version: "7.0.0", dependencies: { "bab-gen": "^7.0.0" } },
      { name: "bab-core", version: "8.0.0", dependencies: { "bab-gen": "^8.0.0" } },
      { name: "bab-jsx", version: "7.0.0", peerDependencies: { "bab-core": "^7.0.0-0" } },
      {
        name: "bab-plugin",
        version: "1.0.0",
        dependencies: { "bab-jsx": "^7.0.0" },
        peerDependencies: { "bab-core": "^7.0.0 || ^8.0.0" },
      },
      {
        name: "bab-vplugin",
        version: "1.0.0",
        peerDependencies: { "bab-core": "^7.0.0 || ^8.0.0" },
      },
    );
    const manifest = manifestBytes({
      name: "app",
      version: "1.0.0",
      devDependencies: { "bab-plugin": "^1.0.0", "bab-vplugin": "^1.0.0" },
    });
    const expected = {
      "node_modules/bab-core": "7.0.0",
      "node_modules/bab-gen": "7.0.0",
      "node_modules/bab-jsx": "7.0.0",
      "node_modules/bab-plugin": "1.0.0",
      "node_modules/bab-vplugin": "1.0.0",
    };
    const ours = await resolveLockfile({
      manifest,
      lockfile: null,
      release: NONE,
      registry: registry.url,
    });
    expect(versionsOf(ours.lockfile)).toEqual(expected);
    await withNpm(async (npm, base) => {
      const installed = await project(base, "installed", { "package.json": manifest });
      await npm(installed, ["install", "--package-lock-only"]);
      expect(versionsOf(await readFile(join(installed, "package-lock.json")))).toEqual(expected);
      const resolved = await project(base, "resolved", {
        "package.json": manifest,
        "package-lock.json": ours.lockfile,
      });
      await npm(resolved, ["ci", "--dry-run"]);
    });
    // A dependent that declares the shared copy's version keeps it: the conflict still refuses.
    expect(
      await refusal(
        resolveLockfile({
          manifest: manifestBytes({
            name: "app",
            devDependencies: { "bab-core": "^8.0.0", "bab-plugin": "^1.0.0" },
          }),
          lockfile: null,
          release: NONE,
          registry: registry.url,
        }),
      ),
    ).toMatchObject({
      code: "KST_PEER_CONFLICT",
      params: { package: "bab-jsx", peer: "bab-core", found: "8.0.0" },
    });
  });
});
