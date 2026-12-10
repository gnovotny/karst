// The karstbox launch's frozen incremental install into the storage-backed
// `node_modules`. Locations the image's starter lock records identically are held (served from the
// image, never written); the others are installed, each as one pack the page serves; an unchanged
// launch writes nothing.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDependencyFileV1 } from "@karst/atlas";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";

import {
  installBrowserRuntimeDependencies,
  installStarterPackages,
  browserRuntimeDependencyInstaller,
  browserRuntimeExportLockfile,
  BROWSER_RUNTIME_INSTALL_RECORD,
  browserRuntimePackPath,
  prepareBrowserRuntimeDependencies,
} from "../src/dependency-browser-runtime.js";
import { identifyDependencyFiles, readProjectDependencyFiles } from "../src/dependency-files.js";
import {
  createDependencyTransactions,
  type DependencyTransactionsV1,
} from "../src/dependency-transaction.js";
import { diskFileStore } from "@karst/dependencies/files-node";
import type { FileStore } from "@karst/dependencies/files";
import { parseLockfile } from "@karst/dependencies/lockfile";
import { parseVendorLock } from "@karst/dependencies/vendor";
import type { ProjectDependencies } from "../src/project-dependencies.js";
import type { RunningReleaseDependencies } from "../src/project-dependencies.js";
import type { ValidatedProjectRoot } from "../src/project-root.js";
import { readStarter, withStarterManifest } from "@karst/catalog/starters";
import { STARTER_FIXTURES } from "./checkout-starters.js";

/**
 * The latest accepted revision's dependency files the service's history answers; null for no
 * history or revision. `read` counts the launch's reads.
 */
const accepted: {
  files: readonly ProjectDependencyFileV1[] | null;
  read: number;
} = { files: null, read: 0 };
const readAccepted = async () => {
  accepted.read += 1;
  return accepted.files === null ? null : identifyDependencyFiles(accepted.files);
};

const encoder = new TextEncoder();
const IMAGE = "a".repeat(64);

function archive(name: string, version: string): Uint8Array {
  const entry = (path: string, text: string) => {
    const body = encoder.encode(text);
    const header = new Uint8Array(512);
    const put = (offset: number, value: string) => header.set(encoder.encode(value), offset);
    put(0, path);
    put(100, "0000644\0");
    put(108, "0000000\0");
    put(116, "0000000\0");
    put(124, `${body.length.toString(8).padStart(11, "0")}\0`);
    put(136, "00000000000\0");
    put(148, "        ");
    put(156, "0");
    put(257, "ustar\u000000");
    put(
      148,
      `${header
        .reduce((sum, byte) => sum + byte, 0)
        .toString(8)
        .padStart(6, "0")}\0 `,
    );
    return [header, body, new Uint8Array((512 - (body.length % 512)) % 512)];
  };
  return gzipSync(
    Buffer.concat([
      ...entry("package/package.json", JSON.stringify({ name, version })),
      ...entry("package/index.js", `module.exports = "${name}@${version}";\n`),
      new Uint8Array(1024),
    ]),
  );
}

const REGISTRY = "https://registry.npmjs.org/";
const archives = new Map<string, Uint8Array>();
const row = (name: string, version: string) => {
  const resolved = `${REGISTRY}${name}/-/${name}-${version}.tgz`;
  const bytes = archive(name, version);
  archives.set(resolved, bytes);
  return {
    version,
    resolved,
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
  };
};
type Row = { version: string; resolved: string; integrity: string };
/** A lock of top-level `packages` and `nested` entries by full location; `root` is its root entry's declarations. */
const lock = (packages: Record<string, Row>, nested: Record<string, Row> = {}, root: object = {}) =>
  `${JSON.stringify(
    {
      name: "app",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { name: "app", ...root },
        ...Object.fromEntries(
          Object.entries(packages).map(([name, entry]) => [`node_modules/${name}`, entry]),
        ),
        ...nested,
      },
    },
    null,
    2,
  )}\n`;
/** Registry metadata the fake fetch serves, by package name. */
const metadata = new Map<string, object>();
const publish = (name: string, version: string) => {
  const entry = row(name, version);
  metadata.set(name, {
    name,
    "dist-tags": { latest: version },
    versions: {
      [version]: { name, version, dist: { tarball: entry.resolved, integrity: entry.integrity } },
    },
  });
  return entry;
};
const RELEASE: RunningReleaseDependencies = Object.freeze({
  digest: "b3:test",
  packages: { packages: {}, pins: [], patches: [] },
  checked: { packages: {}, pins: [], patches: [] },
});

const roots: string[] = [];
afterEach(async () => {
  accepted.files = null;
  accepted.read = 0;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(
  image: string,
  projectLock: string,
  manifests: { image?: object; project?: object } = {},
) {
  const base = await mkdtemp(join(tmpdir(), "karst-browser-runtime-install-"));
  roots.push(base);
  await mkdir(join(base, "runtime", "starter"), { recursive: true });
  await writeFile(join(base, "runtime", "starter", "package-lock.json"), image);
  await writeFile(
    join(base, "runtime", "starter", "package.json"),
    JSON.stringify(manifests.image ?? { name: "app" }),
  );
  const root = join(base, "workspace");
  await mkdir(root);
  await writeFile(join(root, "package-lock.json"), projectLock);
  if (manifests.project !== undefined)
    await writeFile(join(root, "package.json"), JSON.stringify(manifests.project));
  const fetched: string[] = [];
  const fetch = (async (url: string) => {
    fetched.push(url.slice(url.lastIndexOf("/") + 1));
    const bytes = archives.get(url);
    if (bytes !== undefined) return new Response(Buffer.from(bytes));
    const document = metadata.get(decodeURIComponent(url.slice(REGISTRY.length)));
    return document === undefined ? new Response("{}", { status: 404 }) : Response.json(document);
  }) as typeof globalThis.fetch;
  const profile = {
    bootConfigPath: join(base, "runtime", "boot.json"),
    imageVersion: IMAGE,
    loweredPackages: {},
  } as unknown as BrowserRuntimeProfile;
  const project = { root, karstDirectory: join(root, ".karst") } as ValidatedProjectRoot;
  return {
    root,
    fetched,
    fetch,
    profile,
    install: () => installBrowserRuntimeDependencies({ root, profile, fetch }),
    prepare: () =>
      prepareBrowserRuntimeDependencies(project, readAccepted, profile, fetch, RELEASE),
    installer: browserRuntimeDependencyInstaller({ root, profile, release: RELEASE, fetch }),
  };
}

const record = async (root: string) =>
  JSON.parse(await readFile(join(root, BROWSER_RUNTIME_INSTALL_RECORD), "utf8"));

/** The text of `path` in the pack installed at `location`; undefined when there is no such pack. */
async function installed(
  root: string,
  location: string,
  path: string,
): Promise<string | undefined> {
  let pack: Buffer;
  try {
    pack = await readFile(join(root, browserRuntimePackPath(location)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const length = pack.readUInt32BE(0);
  const header = JSON.parse(pack.subarray(4, 4 + length).toString("utf8")) as {
    files: [string, number][];
  };
  let offset = 4 + length;
  for (const [name, size] of header.files) {
    if (name === path) return pack.subarray(offset, offset + size).toString("utf8");
    offset += size;
  }
  throw new Error(`the pack of ${location} has no ${path}`);
}

describe("karstbox launch install", () => {
  it("installs only what the image does not hold, then writes nothing on an unchanged launch", async () => {
    const solid = row("solid", "1.0.0");
    const { root, fetched, install } = await fixture(
      lock({ solid, old: row("old", "1.0.0") }),
      lock({ solid, octokit: row("octokit", "2.0.0") }),
    );
    const first = await install();
    expect(first?.written).toEqual(["node_modules/octokit"]);
    expect(fetched).toEqual(["octokit-2.0.0.tgz"]);
    expect(await installed(root, "node_modules/octokit", "index.js")).toBe(
      'module.exports = "octokit@2.0.0";\n',
    );
    expect(await installed(root, "node_modules/solid", "index.js")).toBeUndefined();
    expect(await record(root)).toEqual({
      schema: "karst.node-modules-install.v1",
      image: IMAGE,
      held: ["node_modules/solid"],
      lockfile: await readFile(join(root, "package-lock.json"), "utf8"),
      install: expect.any(String),
    });

    const before = (await stat(join(root, BROWSER_RUNTIME_INSTALL_RECORD))).mtimeMs;
    expect(await install()).toBeNull();
    expect(fetched).toHaveLength(1);
    expect((await stat(join(root, BROWSER_RUNTIME_INSTALL_RECORD))).mtimeMs).toBe(before);
  });

  it("installs a held package that changed, and everything not held after an interrupted install", async () => {
    const { root, fetched, install } = await fixture(
      lock({ solid: row("solid", "1.0.0") }),
      lock({ solid: row("solid", "1.1.0") }),
    );
    expect((await install())?.written).toEqual(["node_modules/solid"]);
    expect((await record(root)).held).toEqual([]);
    // An install that stopped before its last write left lockfile null: the folder's state is unknown.
    await writeFile(
      join(root, BROWSER_RUNTIME_INSTALL_RECORD),
      JSON.stringify({
        schema: "karst.node-modules-install.v1",
        image: IMAGE,
        held: [],
        lockfile: null,
      }),
    );
    await writeFile(join(root, "node_modules/stray"), "x");
    expect((await install())?.written).toEqual(["node_modules/solid"]);
    await expect(stat(join(root, "node_modules/stray"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(fetched).toEqual(["solid-1.1.0.tgz", "solid-1.1.0.tgz"]);
  });

  it("drops the folder's copy of a package the image holds again", async () => {
    const own = row("solid", "1.1.0");
    const solid = row("solid", "1.0.0");
    const { root, install } = await fixture(lock({ solid }), lock({ solid: own }));
    await install();
    await writeFile(join(root, "package-lock.json"), lock({ solid }));
    expect((await install())?.written).toEqual([]);
    expect((await record(root)).held).toEqual(["node_modules/solid"]);
    expect(await installed(root, "node_modules/solid", "index.js")).toBeUndefined();
  });

  it("installs everything not held under another image's record or an unreadable one", async () => {
    const solid = row("solid", "1.0.0");
    const octokit = row("octokit", "2.0.0");
    const { root, fetched, install } = await fixture(lock({ solid }), lock({ solid, octokit }));
    for (const recorded of [
      JSON.stringify({
        schema: "karst.node-modules-install.v1",
        image: "b".repeat(64),
        held: ["node_modules/solid"],
        lockfile: lock({ solid, octokit }),
      }),
      "{",
    ]) {
      await mkdir(join(root, "node_modules"), { recursive: true });
      await writeFile(join(root, BROWSER_RUNTIME_INSTALL_RECORD), recorded);
      expect((await install())?.written).toEqual(["node_modules/octokit"]);
      expect((await record(root)).held).toEqual(["node_modules/solid"]);
    }
    expect(fetched).toEqual(["octokit-2.0.0.tgz", "octokit-2.0.0.tgz"]);
  });

  it("removes a packed package by its pack under a new image's launch", async () => {
    // The page's mount (browser-runtime `web/node-modules.js`) shows each packed package as a
    // directory, and refuses a change to one file of it: a pack changes only whole. The guest's
    // `fs.promises.rm(dir, { recursive })` is node's rimraf, which unlinks file by file. The store
    // models both: packs stand as directories, and a removal at or above a location whose pack
    // stands refuses EROFS.
    const solid = row("solid", "1.0.0");
    const octokit = row("octokit", "2.0.0");
    const { root, profile, fetch, install } = await fixture(
      lock({ solid }),
      lock({ solid, octokit }),
    );
    await install();
    expect(await installed(root, "node_modules/octokit", "index.js")).toBeDefined();
    const disk = diskFileStore();
    const packs = join(root, "node_modules/.karst-packs");
    const standing = async () =>
      (await readdir(packs).catch(() => [] as string[])).map(decodeURIComponent);
    const under = (location: string, at: string) =>
      location === at || location.startsWith(`${at}/`);
    const guest: FileStore = {
      ...disk,
      async stat(path) {
        const at = relative(root, path);
        if ((await standing()).some((location) => under(location, at)))
          return { kind: "directory", size: 0 };
        return disk.stat(path);
      },
      async list(path) {
        const at = relative(root, path);
        const own = (await disk.stat(path)) === undefined ? [] : await disk.list(path);
        const names = new Set(own.map((entry) => entry.name));
        const packed = (await standing())
          .filter((location) => location.startsWith(`${at}/`))
          .map((location) => location.slice(at.length + 1).split("/")[0]!)
          .filter((name) => !names.has(name));
        return [
          ...own,
          ...[...new Set(packed)].map((name) => ({ name, kind: "directory" as const })),
        ];
      },
      async remove(path) {
        const at = relative(root, path);
        if ((await standing()).some((location) => under(location, at)))
          throw Object.assign(new Error(`EROFS: unlink '${path}'`), { code: "EROFS" });
        return disk.remove(path);
      },
    };
    // The next image's starter no longer holds `solid`, so neither package is held.
    const next = { ...profile, imageVersion: "c".repeat(64) } as BrowserRuntimeProfile;
    await writeFile(
      join(dirname(profile.bootConfigPath), "starter", "package-lock.json"),
      lock({ solid: row("solid", "1.1.0") }),
    );
    const result = await installBrowserRuntimeDependencies({
      root,
      profile: next,
      fetch,
      files: guest,
    });
    expect(result?.written).toEqual(["node_modules/octokit", "node_modules/solid"]);
    expect(await installed(root, "node_modules/octokit", "index.js")).toBe(
      'module.exports = "octokit@2.0.0";\n',
    );
    expect((await record(root)).image).toBe("c".repeat(64));
  });

  it("writes no record when a download fails before any change", async () => {
    const solid = row("solid", "1.0.0");
    const { root, profile } = await fixture(
      lock({ solid }),
      lock({ solid, octokit: row("octokit", "2.0.0") }),
    );
    const offline = (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    await expect(
      installBrowserRuntimeDependencies({ root, profile, fetch: offline }),
    ).rejects.toThrow();
    // Still a fresh folder: the next launch holds the image's tree and installs only what differs.
    await expect(stat(join(root, BROWSER_RUNTIME_INSTALL_RECORD))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("removes nested entries the lock lacks under a held package when the installed state is unknown", async () => {
    const solid = row("solid", "1.0.0");
    const { root, install } = await fixture(lock({ solid }), lock({ solid }));
    await mkdir(join(root, "node_modules/solid/node_modules/stale"), { recursive: true });
    await writeFile(join(root, "node_modules/solid/node_modules/stale/index.js"), "stale");
    await writeFile(
      join(root, BROWSER_RUNTIME_INSTALL_RECORD),
      JSON.stringify({
        schema: "karst.node-modules-install.v1",
        image: IMAGE,
        held: ["node_modules/solid"],
        lockfile: null,
      }),
    );
    expect((await install())?.written).toEqual([]);
    await expect(stat(join(root, "node_modules/solid/node_modules/stale"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("launch: recovers the accepted files, rebases their release entries to the running image, then installs", async () => {
    const karst = (integrity: string) => ({
      version: "0.1.0",
      resolved: "file:.karst-release/karst.tgz",
      integrity,
    });
    const solid = row("solid", "1.0.0");
    const octokit = row("octokit", "2.0.0");
    const image = lock(
      { karst: karst("sha512-v2"), solid },
      {},
      { dependencies: { karst: "file:.karst-release/karst.tgz", solid: "1.0.0" } },
    );
    const { root, fetched, prepare } = await fixture(
      image,
      lock(
        { karst: karst("sha512-v2"), solid },
        {},
        { dependencies: { karst: "file:.karst-release/karst.tgz", solid: "1.0.0" } },
      ),
      {
        image: {
          name: "app",
          dependencies: { karst: "file:.karst-release/karst.tgz", solid: "1.0.0" },
        },
        project: {
          name: "app",
          dependencies: { karst: "file:.karst-release/karst.tgz", solid: "1.0.0" },
        },
      },
    );
    // The accepted revision of an older image: its own release archive, and an added package.
    const v1 = {
      name: "app",
      dependencies: {
        karst: "file:.karst-release/karst-old.tgz",
        solid: "1.0.0",
        octokit: "2.0.0",
      },
    };
    const file = (path: string, text: string) => ({
      path,
      kind: "dependency" as const,
      bytes: encoder.encode(text),
    });
    // Canonical path order, as accepted history holds them.
    accepted.files = [
      file(
        "package-lock.json",
        lock(
          { karst: karst("sha512-v1"), solid, octokit },
          {},
          {
            dependencies: {
              karst: "file:.karst-release/karst-old.tgz",
              solid: "1.0.0",
              octokit: "2.0.0",
            },
          },
        ),
      ),
      file("package.json", JSON.stringify(v1)),
    ];
    // The launch answers the root's files after recovery, rebase and resolution, read once.
    expect((await prepare())?.files).toEqual(await readProjectDependencyFiles(root));
    expect(accepted.read).toBe(1);
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(manifest.dependencies).toEqual({
      karst: "file:.karst-release/karst.tgz",
      solid: "1.0.0",
      octokit: "2.0.0",
    });
    const locked = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
    expect(locked.packages["node_modules/karst"]).toEqual(karst("sha512-v2"));
    expect(locked.packages["node_modules/octokit"]).toEqual(octokit);
    // The release archive is held (never fetched, so its old integrity cannot fail); the added package is installed.
    expect(fetched).toEqual(["octokit-2.0.0.tgz"]);
    expect((await record(root)).held).toEqual(["node_modules/solid", "node_modules/karst"].sort());
  });

  it("launch: the starter's Solid compilers and their platform builds take the image's versions", async () => {
    // The Cloudflare tab build compiles with the image's Solid compilers and refuses an export that
    // locks another version (KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE).
    const compilers = (version: string) => {
      // npm locks a platform build `optional`.
      const platform = { ...row("@solidjs/compiler-linux-x64-gnu", version), optional: true };
      return {
        "@solidjs/babel-plugin": row("@solidjs/babel-plugin", version),
        "@solidjs/compiler": {
          ...row("@solidjs/compiler", version),
          optionalDependencies: { "@solidjs/compiler-linux-x64-gnu": version },
        },
        "@solidjs/compiler-linux-x64-gnu": platform,
      };
    };
    const declared = (version: string) => ({
      "@solidjs/babel-plugin": version,
      "@solidjs/compiler": version,
    });
    const files = (version: string) => ({
      lock: lock(compilers(version), {}, { devDependencies: declared(version) }),
      manifest: { name: "app", devDependencies: declared(version) },
    });
    const image = files("2.0.3");
    const project = files("2.0.0");
    const { root, fetched, prepare } = await fixture(image.lock, project.lock, {
      image: image.manifest,
      project: project.manifest,
    });
    await prepare();
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(manifest.devDependencies).toEqual(declared("2.0.3"));
    const locked = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
    expect(locked.packages).toEqual(JSON.parse(image.lock).packages);
    // Each is the image's entry, so nothing installs: the folder keeps no record, which holds the
    // image's tree.
    expect(fetched).toEqual([]);
    await expect(readFile(join(root, BROWSER_RUNTIME_INSTALL_RECORD))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

describe("a starter bundle's packages", () => {
  /** Every file under `root` as `[path, inode, sha256]`, in path order. */
  async function tree(root: string): Promise<[string, number, string][]> {
    const found: [string, number, string][] = [];
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await walk(path);
        else {
          const bytes = await readFile(path);
          found.push([
            relative(root, path),
            (await stat(path)).ino,
            createHash("sha256").update(bytes).digest("hex"),
          ]);
        }
      }
    };
    await walk(root);
    return found.sort(([left], [right]) => (left < right ? -1 : 1));
  }

  it("replaces and removes image-linked packages in the copy without changing the image's tree", async () => {
    // The image's lock holds `solid` (kept and held), `dep@1.0.0` (the starter's package needs
    // `dep@2.0.0` at the same location: rewritten) and `old` (reached by nothing: removed). Only
    // the rewrite and the removal touch files the copy shares with the image.
    const solid = row("solid", "1.0.0");
    const dep1 = row("dep", "1.0.0");
    const dep2 = row("dep", "2.0.0");
    const old = row("old", "1.0.0");
    const needs = row("needs-dep", "1.0.0");
    metadata.set("dep", {
      name: "dep",
      "dist-tags": { latest: "2.0.0" },
      versions: {
        "1.0.0": {
          name: "dep",
          version: "1.0.0",
          dist: { tarball: dep1.resolved, integrity: dep1.integrity },
        },
        "2.0.0": {
          name: "dep",
          version: "2.0.0",
          dist: { tarball: dep2.resolved, integrity: dep2.integrity },
        },
      },
    });
    metadata.set("needs-dep", {
      name: "needs-dep",
      "dist-tags": { latest: "1.0.0" },
      versions: {
        "1.0.0": {
          name: "needs-dep",
          version: "1.0.0",
          dependencies: { dep: "2.0.0" },
          dist: { tarball: needs.resolved, integrity: needs.integrity },
        },
      },
    });
    const imageManifest = { name: "app", dependencies: { solid: "1.0.0" } };
    const imageLock = lock({ solid, dep: dep1, old }, {}, { dependencies: { solid: "1.0.0" } });
    const { root, fetch, profile } = await fixture(imageLock, imageLock, {
      image: imageManifest,
      project: imageManifest,
    });
    const image = join(dirname(profile.bootConfigPath), "starter");
    for (const [name, version] of [
      ["solid", "1.0.0"],
      ["dep", "1.0.0"],
      ["old", "1.0.0"],
    ]) {
      await mkdir(join(image, "node_modules", name), { recursive: true });
      await writeFile(
        join(image, "node_modules", name, "package.json"),
        JSON.stringify({ name, version }),
      );
      await writeFile(join(image, "node_modules", name, "index.js"), `${name}@${version}\n`);
    }
    const before = await tree(image);
    const copy = join(dirname(root), "starter-copy");
    await promisify(execFile)("cp", ["-al", image, copy]);
    const starter = { name: "linked", dependencies: { "needs-dep": "1.0.0" } };
    await rm(join(copy, "package.json"));
    await writeFile(
      join(copy, "package.json"),
      withStarterManifest(JSON.stringify(imageManifest), starter),
    );
    await installStarterPackages({ root: copy, profile, release: RELEASE, fetch });

    const locked = JSON.parse(await readFile(join(copy, "package-lock.json"), "utf8"));
    expect(locked.packages["node_modules/dep"]).toEqual(dep2);
    expect(locked.packages["node_modules/old"]).toBeUndefined();
    expect(await readFile(join(copy, "node_modules/dep/index.js"), "utf8")).toBe(
      'module.exports = "dep@2.0.0";\n',
    );
    await expect(stat(join(copy, "node_modules/old"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await tree(image)).toEqual(before);
  });

  it("installs only the starter's packages into a hard-linked copy, and the launch installs that lock frozen", async () => {
    const starter = readStarter("asset-starter", STARTER_FIXTURES);
    const [[name, version]] = Object.entries(starter.dependencies) as [[string, string]];
    const pLimit = publish(name, version);
    const solid = row("solid", "1.0.0");
    const imageManifest = { name: "app", dependencies: { solid: "1.0.0" } };
    const imageLock = lock({ solid }, {}, { dependencies: { solid: "1.0.0" } });
    const { root, fetched, fetch, profile, prepare } = await fixture(imageLock, imageLock, {
      image: imageManifest,
      project: imageManifest,
    });
    // The image's starter as the image holds it, and the bundle builder's hard-linked copy of it
    // with the starter's manifest written anew (`starter-bundles.ts`).
    const image = join(dirname(profile.bootConfigPath), "starter");
    await mkdir(join(image, "node_modules/solid"), { recursive: true });
    await writeFile(join(image, "node_modules/solid/index.js"), "solid\n");
    const copy = join(dirname(root), "starter-copy");
    await promisify(execFile)("cp", ["-al", image, copy]);
    const manifest = withStarterManifest(JSON.stringify(imageManifest), starter);
    await rm(join(copy, "package.json"));
    await writeFile(join(copy, "package.json"), manifest);
    await installStarterPackages({ root: copy, profile, release: RELEASE, fetch });
    const resolved = await readFile(join(copy, "package-lock.json"), "utf8");
    const locked = JSON.parse(resolved);
    expect(locked.packages[""].dependencies).toEqual({ solid: "1.0.0", [name]: version });
    expect(locked.packages[`node_modules/${name}`]).toMatchObject(pLimit);
    expect(locked.packages["node_modules/solid"]).toEqual(solid);
    expect(await readFile(join(copy, `node_modules/${name}/index.js`), "utf8")).toBe(
      `module.exports = "${name}@${version}";\n`,
    );
    expect(fetched.splice(0)).toEqual([name, `${name}-${version}.tgz`]);
    // The held package is the image's own file; the image's starter is unchanged.
    expect((await stat(join(copy, "node_modules/solid/index.js"))).ino).toBe(
      (await stat(join(image, "node_modules/solid/index.js"))).ino,
    );
    expect(await readFile(join(image, "package-lock.json"), "utf8")).toBe(imageLock);
    expect(JSON.parse(await readFile(join(image, "package.json"), "utf8"))).toEqual(imageManifest);
    await expect(stat(join(image, `node_modules/${name}`))).rejects.toMatchObject({
      code: "ENOENT",
    });

    // The seed head records both files, so the launch's lock satisfies its manifest: no registry
    // resolution, only the package's archive.
    accepted.files = [
      { path: "package-lock.json", kind: "dependency", bytes: encoder.encode(resolved) },
      { path: "package.json", kind: "dependency", bytes: encoder.encode(manifest) },
    ];
    expect((await prepare())?.files).toEqual(await readProjectDependencyFiles(root));
    expect(await readFile(join(root, "package-lock.json"), "utf8")).toBe(resolved);
    expect(fetched).toEqual([`${name}-${version}.tgz`]);
    expect(await installed(root, `node_modules/${name}`, "index.js")).toBe(
      `module.exports = "${name}@${version}";\n`,
    );
    expect((await record(root)).held).toEqual(["node_modules/solid"]);
  });
});

describe("karstbox launch without a history", () => {
  it("installs the files on disk when the history records no revision", async () => {
    const solid = row("solid", "1.0.0");
    const octokit = row("octokit", "2.0.0");
    const { root, fetched, prepare } = await fixture(
      lock({ solid }),
      lock({ solid, octokit }, {}, { dependencies: { solid: "1.0.0", octokit: "2.0.0" } }),
      { project: { name: "app", dependencies: { solid: "1.0.0", octokit: "2.0.0" } } },
    );
    expect((await prepare())?.files).toEqual(await readProjectDependencyFiles(root));
    expect(fetched).toEqual(["octokit-2.0.0.tgz"]);
    expect((await record(root)).held).toEqual(["node_modules/solid"]);
  });

  it("a launch parses the project and image locks once each; an unchanged one installs nothing", async () => {
    const solid = row("solid", "1.0.0");
    const octokit = row("octokit", "2.0.0");
    const imageLock = lock({ solid });
    const projectLock = lock(
      { solid, octokit },
      {},
      {
        dependencies: { solid: "1.0.0", octokit: "2.0.0" },
      },
    );
    const { fetched, prepare } = await fixture(imageLock, projectLock, {
      project: { name: "app", dependencies: { solid: "1.0.0", octokit: "2.0.0" } },
    });
    // The launch's own JSON reads of the project and image locks. The frozen install's plan
    // (`installFrozen`) builds its lockfile model of the new and previous lock on its own.
    const original = JSON.parse;
    let parsed: unknown[] = [];
    const parse = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
      if (!(new Error().stack ?? "").includes("installer-frozen")) parsed.push(text);
      return original(text, reviver) as unknown;
    });
    const launchParses = async () => {
      parsed = [];
      await prepare();
      return [projectLock, imageLock].map((text) => parsed.filter((row) => row === text).length);
    };
    try {
      // A launch that installs: the rebase's parses also give the install's rows.
      expect(await launchParses()).toEqual([1, 1]);
      expect(fetched).toEqual(["octokit-2.0.0.tgz"]);
      // An unchanged launch ends at the install record.
      expect(await launchParses()).toEqual([1, 1]);
    } finally {
      parse.mockRestore();
    }
    expect(fetched).toHaveLength(1);
  });
});

describe("karstbox dependency transaction installer", () => {
  const manifest = (dependencies: Record<string, string>) => ({ name: "app", dependencies });

  it("adds a package at ^latest, resolving and installing only what changed", async () => {
    const solid = row("solid", "1.0.0");
    const octokit = publish("octokit", "2.0.0");
    const { root, fetched, installer } = await fixture(
      lock({ solid }),
      lock({ solid }, {}, { dependencies: { solid: "1.0.0" } }),
      { project: manifest({ solid: "1.0.0" }) },
    );
    await installer.installAsFound(await readProjectDependencyFiles(root));
    expect(fetched).toEqual([]);
    await installer.apply(
      await readProjectDependencyFiles(root),
      { kind: "add", name: "octokit" },
      new Set(["solid"]),
    );
    expect(JSON.parse(await readFile(join(root, "package.json"), "utf8")).dependencies).toEqual({
      octokit: "^2.0.0",
      solid: "1.0.0",
    });
    const locked = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
    expect(locked.packages["node_modules/octokit"]).toMatchObject(octokit);
    expect(locked.packages["node_modules/solid"]).toMatchObject(solid);
    expect(fetched).toEqual(["octokit", "octokit-2.0.0.tgz"]);
    expect(await installed(root, "node_modules/octokit", "index.js")).toBe(
      'module.exports = "octokit@2.0.0";\n',
    );
    expect(await record(root)).toMatchObject({
      held: ["node_modules/solid"],
      lockfile: await readFile(join(root, "package-lock.json"), "utf8"),
    });
  });

  it("adds an https tarball by URL: the lock records the archive's version and sha512, and the install fetches it", async () => {
    const solid = row("solid", "1.0.0");
    const url = "https://pkg.pr.new/solid-three@dcd9e3d";
    const bytes = archive("solid-three", "0.3.0-next.12");
    archives.set(url, bytes);
    const { root, fetched, installer, install } = await fixture(
      lock({ solid }),
      lock({ solid }, {}, { dependencies: { solid: "1.0.0" } }),
      { project: manifest({ solid: "1.0.0" }) },
    );
    await installer.installAsFound(await readProjectDependencyFiles(root));
    await installer.apply(
      await readProjectDependencyFiles(root),
      { kind: "add", name: "solid-three", range: url },
      new Set(["solid"]),
    );
    expect(JSON.parse(await readFile(join(root, "package.json"), "utf8")).dependencies).toEqual({
      "solid-three": url,
      solid: "1.0.0",
    });
    const locked = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
    expect(locked.packages["node_modules/solid-three"]).toEqual({
      version: "0.3.0-next.12",
      resolved: url,
      integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    });
    // Resolution reads the archive for its manifest and digest; the install fetches and checks it.
    expect(fetched).toEqual(["solid-three@dcd9e3d", "solid-three@dcd9e3d"]);
    expect(await installed(root, "node_modules/solid-three", "index.js")).toBe(
      'module.exports = "solid-three@0.3.0-next.12";\n',
    );

    // A lock entry for the tarball without an integrity refuses before any fetch.
    delete locked.packages["node_modules/solid-three"].integrity;
    await writeFile(join(root, "package-lock.json"), JSON.stringify(locked));
    await expect(install()).rejects.toMatchObject({
      diagnostic: {
        code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
        params: {
          package: "solid-three",
          reason: "no-integrity",
          entry: "node_modules/solid-three",
        },
      },
    });
    expect(fetched).toHaveLength(2);
  });

  it("approval pass: writes the candidate files and leaves node_modules; the confirmed install completes it", async () => {
    const solid = row("solid", "1.0.0");
    publish("octokit", "2.0.0");
    const { root, fetched, installer } = await fixture(
      lock({ solid }),
      lock({ solid }, {}, { dependencies: { solid: "1.0.0" } }),
      { project: manifest({ solid: "1.0.0" }) },
    );
    await installer.resolveOnly(
      await readProjectDependencyFiles(root),
      { kind: "add", name: "octokit", range: "2.0.0" },
      new Set(["solid"]),
    );
    expect(
      JSON.parse(await readFile(join(root, "package-lock.json"), "utf8")).packages[
        "node_modules/octokit"
      ],
    ).toBeDefined();
    expect(await installed(root, "node_modules/octokit", "index.js")).toBeUndefined();
    expect(fetched).toEqual(["octokit"]);
    await installer.installAsFound(await readProjectDependencyFiles(root));
    expect(fetched).toEqual(["octokit", "octokit-2.0.0.tgz"]);
    expect(await installed(root, "node_modules/octokit", "index.js")).toBe(
      'module.exports = "octokit@2.0.0";\n',
    );
  });

  it("after a stopped install, installing either lockfile compares against the other", async () => {
    const solid = row("solid", "1.0.0");
    const octokit = row("octokit", "2.0.0");
    const kept = lock({ solid, octokit });
    const candidate = lock({
      solid,
      octokit: row("octokit", "2.1.0"),
      extra: row("extra", "1.0.0"),
    });
    const { root, fetched, install } = await fixture(lock({ solid }), kept);
    await install();
    expect(fetched).toEqual(["octokit-2.0.0.tgz"]);
    // The candidate's install wrote `extra` and stopped before octokit: the record names both lockfiles.
    await mkdir(join(root, "node_modules/extra"), { recursive: true });
    await writeFile(join(root, "node_modules/extra/index.js"), "partial");
    await writeFile(
      join(root, BROWSER_RUNTIME_INSTALL_RECORD),
      JSON.stringify({
        schema: "karst.node-modules-install.v1",
        image: IMAGE,
        held: ["node_modules/solid"],
        lockfile: null,
        from: kept,
        to: candidate,
      }),
    );
    // Recovery writes the kept files back: the entries the two differ in are rewritten, the rest kept.
    const result = await install();
    expect(result).toMatchObject({
      written: ["node_modules/octokit"],
      removed: ["node_modules/extra"],
    });
    expect(fetched).toEqual(["octokit-2.0.0.tgz", "octokit-2.0.0.tgz"]);
    await expect(stat(join(root, "node_modules/extra"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await record(root)).toEqual({
      schema: "karst.node-modules-install.v1",
      image: IMAGE,
      held: ["node_modules/solid"],
      lockfile: kept,
      install: expect.any(String),
    });
  });

  it("resolves a lockfile for a project that has none", async () => {
    publish("octokit", "2.0.0");
    const { root, fetched, installer } = await fixture(lock({}), lock({}), {
      project: manifest({ octokit: "^2.0.0" }),
    });
    await rm(join(root, "package-lock.json"));
    await installer.installAsFound(await readProjectDependencyFiles(root));
    expect(
      JSON.parse(await readFile(join(root, "package-lock.json"), "utf8")).packages[
        "node_modules/octokit"
      ].version,
    ).toBe("2.0.0");
    expect(fetched).toEqual(["octokit", "octokit-2.0.0.tgz"]);
  });

  it("a pnpm project refuses the launch and every dependency change with the convert repair (KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED)", async () => {
    const { root, prepare, installer } = await fixture(lock({}), lock({}), {
      project: manifest({}),
    });
    await rm(join(root, "package-lock.json"));
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const refusal = (phase: string) => ({
      code: "KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED",
      repair: { id: "convert-to-package-lock", params: { phase } },
    });
    await expect(prepare()).rejects.toMatchObject(refusal("launch"));
    const files = await readProjectDependencyFiles(root);
    expect(() => installer.check(files)).toThrow(expect.objectContaining(refusal("change")));
    await expect(
      installer.apply(files, { kind: "add", name: "octokit" }, new Set()),
    ).rejects.toMatchObject(refusal("change"));
  });
});

describe("karstbox dependency transaction", () => {
  const opened: DependencyTransactionsV1[] = [];
  afterEach(async () => {
    for (const transactions of opened.splice(0)) await transactions.close();
  });

  /** The transaction over the karstbox installer, with a fake session that accepts every admission. */
  async function transactionOver(
    fixed: Awaited<ReturnType<typeof fixture>>,
    approval: "none" | "explicit",
    files?: FileStore,
  ) {
    let accepted = await readProjectDependencyFiles(fixed.root);
    const resolve = async (found: readonly ProjectDependencyFileV1[]) => {
      const lock = found.find((file) => file.path === "package-lock.json")!.bytes;
      const lockfile = parseLockfile({ "package-lock.json": lock })!;
      return {
        root: fixed.root,
        identity: `b3:${createHash("sha256").update(lock).digest("hex")}`,
        lockfile: () => lockfile,
        installedPackageNames: new Set([...lockfile.instances.values()].map((row) => row.name)),
        vendor: parseVendorLock(null),
        releasePackageNames: new Set<string>(),
      } as unknown as ProjectDependencies;
    };
    let identity = (await resolve(accepted)).identity;
    const transactions = createDependencyTransactions({
      root: fixed.root,
      release: RELEASE,
      approval: () => approval,
      emit: () => undefined,
      resolve,
      installer: browserRuntimeDependencyInstaller({
        root: fixed.root,
        profile: fixed.profile,
        release: RELEASE,
        fetch: fixed.fetch,
        ...(files === undefined ? {} : { files }),
      }),
      maintainers: async () => [],
      session: {
        acceptedFiles: async () => accepted,
        currentIdentity: () => identity,
        deferral: async () => undefined,
        exclusive: (operation) =>
          operation({
            admit: async ({ files: admitted, dependencies }) => {
              accepted = admitted;
              identity = dependencies.identity;
              return {
                kind: "accepted",
                acceptedRevisionId: "apr2_b3:1",
                deliver: async () => undefined,
              };
            },
            adopt: async () => ({
              host: "host",
              derivationContext: "context",
              deliver: async () => {
                throw new Error("unused");
              },
              keep: async () => undefined,
              revert: async () => undefined,
            }),
          }),
      },
    });
    opened.push(transactions);
    return transactions;
  }

  it("holds an observed edit that adds a package for approval, resolved from the files on disk", async () => {
    const solid = row("solid", "1.0.0");
    publish("octokit", "2.0.0");
    const fixed = await fixture(
      lock({ solid }),
      lock({ solid }, {}, { dependencies: { solid: "1.0.0" } }),
      { project: { name: "app", dependencies: { solid: "1.0.0" } } },
    );
    await fixed.install();
    const transactions = await transactionOver(fixed, "explicit");
    // A hand edit of `package.json` alone: the lockfile does not yet satisfy it.
    await writeFile(
      join(fixed.root, "package.json"),
      JSON.stringify({ name: "app", dependencies: { solid: "1.0.0", octokit: "2.0.0" } }),
    );
    await transactions.check(true);
    expect(transactions.status().pending).toMatchObject({
      outcome: "confirmation-required",
      origin: "observed",
      newPackages: [{ name: "octokit", versions: ["2.0.0"] }],
    });
    // The lockfile-only pass wrote the candidate lockfile; nothing was installed.
    const locked = JSON.parse(
      await readFile(join(fixed.root, "package-lock.json"), "utf8"),
    ).packages;
    expect(locked["node_modules/octokit"]).toMatchObject({ version: "2.0.0" });
    expect(await installed(fixed.root, "node_modules/octokit", "index.js")).toBeUndefined();
    expect(fixed.fetched).toEqual(["octokit"]);
  });

  it("a part-way install records the candidate as `from`/`to`, and the write-back installs against it", async () => {
    const solid = row("solid", "1.0.0");
    publish("octokit", "2.0.0");
    const fixed = await fixture(
      lock({ solid }),
      lock({ solid }, {}, { dependencies: { solid: "1.0.0" } }),
      { project: { name: "app", dependencies: { solid: "1.0.0" } } },
    );
    await fixed.install();
    const kept = await readFile(join(fixed.root, "package-lock.json"), "utf8");
    // The first write into octokit fails after the install began: `node_modules` lies between the lockfiles.
    const disk = diskFileStore();
    let stopped: { lockfile: unknown; from?: unknown; to?: string } | undefined;
    const failing: FileStore = {
      ...disk,
      writeFile: async (path, bytes) => {
        if (
          stopped === undefined &&
          path.endsWith(browserRuntimePackPath("node_modules/octokit"))
        ) {
          stopped = await record(fixed.root);
          throw new Error("disk full");
        }
        await disk.writeFile(path, bytes);
      },
    };
    const transactions = await transactionOver(fixed, "none", failing);
    const result = await transactions.run({ kind: "add", name: "octokit" });
    expect(result.outcome).toBe("refused");
    expect(stopped).toMatchObject({ lockfile: null, from: kept });
    expect(JSON.parse(stopped!.to!).packages["node_modules/octokit"]).toMatchObject({
      version: "2.0.0",
    });
    // The kept files went back, and their install, compared against the candidate, removed what it wrote.
    expect(await readFile(join(fixed.root, "package-lock.json"), "utf8")).toBe(kept);
    expect(await record(fixed.root)).toEqual({
      schema: "karst.node-modules-install.v1",
      image: IMAGE,
      held: ["node_modules/solid"],
      lockfile: kept,
      install: expect.any(String),
    });
    expect(await installed(fixed.root, "node_modules/octokit", "index.js")).toBeUndefined();
  });

  // Design held-start-repair stage 4: on a held karstbox start nothing serves, so an agent's
  // dependency change runs. One the source still refuses stays installed (the session keeps it and
  // its files are the next change's basis); one it passes is handed to the session, which lifts.
  it("a held start keeps an update its source still refuses installed, then hands over the one that passes", async () => {
    const solid = row("solid", "1.0.0");
    const greet = row("greet", "1.0.0");
    const fixed = await fixture(
      lock({ solid }),
      lock({ solid, greet }, {}, { dependencies: { solid: "1.0.0", greet: "1.0.0" } }),
      { project: { name: "app", dependencies: { solid: "1.0.0", greet: "1.0.0" } } },
    );
    await fixed.install();
    let basis = await readProjectDependencyFiles(fixed.root);
    const resolve = async (found: readonly ProjectDependencyFileV1[]) => {
      const bytes = found.find((file) => file.path === "package-lock.json")!.bytes;
      const lockfile = parseLockfile({ "package-lock.json": bytes })!;
      return {
        root: fixed.root,
        identity: `b3:${createHash("sha256").update(bytes).digest("hex")}`,
        lockfile: () => lockfile,
        installedPackageNames: new Set([...lockfile.instances.values()].map((entry) => entry.name)),
        vendor: parseVendorLock(null),
        releasePackageNames: new Set<string>(),
      } as unknown as ProjectDependencies;
    };
    let identity = (await resolve(basis)).identity;
    /** The greet version the held source passes under. */
    const passes = "2.0.0";
    const handed: string[] = [];
    const transactions = createDependencyTransactions({
      root: fixed.root,
      release: RELEASE,
      approval: () => "none",
      emit: () => undefined,
      resolve,
      installer: browserRuntimeDependencyInstaller({
        root: fixed.root,
        profile: fixed.profile,
        release: RELEASE,
        fetch: fixed.fetch,
      }),
      maintainers: async () => [],
      session: {
        acceptedFiles: async () => basis,
        currentIdentity: () => identity,
        deferral: async () => undefined,
        exclusive: (operation) =>
          operation({
            admit: async ({ files: admitted, dependencies }) => {
              basis = admitted;
              identity = dependencies.identity;
              const version = [...dependencies.lockfile()!.instances.values()].find(
                (entry) => entry.name === "greet",
              )!.version;
              if (version !== passes)
                return {
                  kind: "kept",
                  diagnostics: [
                    { code: "KST_STARTUP_UPGRADE_HELD", fault: "user", message: "held" },
                    { code: "KST_TYPE_ERROR", fault: "user", message: `greet@${version}` },
                  ],
                };
              handed.push(version);
              return {
                kind: "accepted",
                acceptedRevisionId: "apr2_b3:1",
                deliver: async () => undefined,
              };
            },
            adopt: async () => {
              throw new Error("unused");
            },
          }),
      },
    });
    opened.push(transactions);
    publish("greet", "1.1.0");
    const launched = fixed.fetched.length;
    const kept = await transactions.run({ kind: "update", name: "greet", range: "^1.1.0" });
    expect(kept).toMatchObject({
      outcome: "held",
      dependencyIdentity: identity,
      diagnostics: [{ code: "KST_STARTUP_UPGRADE_HELD" }, { code: "KST_TYPE_ERROR" }],
    });
    // Nothing went back: the candidate is the installed state, and no kept files were installed.
    const keptLock = await readFile(join(fixed.root, "package-lock.json"), "utf8");
    expect(JSON.parse(keptLock).packages["node_modules/greet"]).toMatchObject({ version: "1.1.0" });
    expect(await record(fixed.root)).toMatchObject({ lockfile: keptLock });
    expect(await installed(fixed.root, "node_modules/greet", "index.js")).toBe(
      'module.exports = "greet@1.1.0";\n',
    );
    expect(fixed.fetched.slice(launched)).toEqual(["greet", "greet-1.1.0.tgz"]);
    // The next change starts from the kept state and passes: the session takes its revision.
    publish("greet", passes);
    const accepted = await transactions.run({ kind: "update", name: "greet", range: "^2.0.0" });
    expect(accepted).toMatchObject({ outcome: "accepted", acceptedRevisionId: "apr2_b3:1" });
    expect(handed).toEqual([passes]);
    expect(await installed(fixed.root, "node_modules/greet", "index.js")).toBe(
      'module.exports = "greet@2.0.0";\n',
    );
  });

  it("lists the accepted direct dependencies after an add, an update and a remove", async () => {
    const solid = row("solid", "1.0.0");
    publish("octokit", "2.0.0");
    publish("ms", "2.1.3");
    const fixed = await fixture(
      lock({ solid }),
      lock({ solid }, {}, { dependencies: { solid: "1.0.0" } }),
      { project: { name: "app", dependencies: { solid: "1.0.0" } } },
    );
    await fixed.install();
    const transactions = await transactionOver(fixed, "none");
    const entry = (name: string, range: string, version: string, dev = false) => ({
      name,
      range,
      version,
      dev,
      release: false,
    });
    const first = await transactions.direct();
    expect(first).toEqual([entry("solid", "1.0.0", "1.0.0")]);
    // An unchanged accepted revision answers the list it read.
    expect(await transactions.direct()).toBe(first);
    expect((await transactions.run({ kind: "add", name: "octokit" })).outcome).toBe("accepted");
    expect((await transactions.run({ kind: "add", name: "ms", dev: true })).outcome).toBe(
      "accepted",
    );
    expect(await transactions.direct()).toEqual([
      entry("ms", "^2.1.3", "2.1.3", true),
      entry("octokit", "^2.0.0", "2.0.0"),
      entry("solid", "1.0.0", "1.0.0"),
    ]);
    publish("octokit", "2.1.0");
    expect((await transactions.run({ kind: "update", name: "octokit" })).outcome).toBe("accepted");
    expect((await transactions.run({ kind: "remove", name: "ms" })).outcome).toBe("accepted");
    expect(await transactions.direct()).toEqual([
      entry("octokit", "^2.0.0", "2.1.0"),
      entry("solid", "1.0.0", "1.0.0"),
    ]);
  });
});

describe("a native export's lockfile in the browser runtime", () => {
  const RUNTIME = ".karst-release/karst-runtime.tgz";
  const sha512 = (bytes: Uint8Array) =>
    `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  const fetching = () => {
    const fetched: string[] = [];
    const fetch = (async (url: string) => {
      fetched.push(url.slice(url.lastIndexOf("/") + 1));
      const bytes = archives.get(url);
      if (bytes !== undefined) return new Response(Buffer.from(bytes));
      const document = metadata.get(decodeURIComponent(url.slice(REGISTRY.length)));
      return document === undefined ? new Response("{}", { status: 404 }) : Response.json(document);
    }) as typeof globalThis.fetch;
    return { fetched, fetch };
  };

  it("names the runtime archive, drops the full release's packages, keeps every other row and fetches only the added", async () => {
    const solid = row("solid", "1.0.0");
    // The full release's own dependency, which the runtime archive does not declare.
    const full = row("full-only", "1.0.0");
    const octokit = publish("octokit", "2.0.0");
    const accepted = lock(
      {
        karst: {
          version: "0.1.0",
          resolved: "file:.karst-release/karst.tgz",
          integrity: "sha512-full",
          dependencies: { "full-only": "1.0.0" },
        } as unknown as Row,
        "full-only": full,
        solid,
      },
      {},
      { dependencies: { karst: "file:.karst-release/karst.tgz", solid: "1.0.0" } },
    );
    const runtime = archive("karst", "0.1.0");
    const manifest = {
      name: "app",
      dependencies: { karst: `file:${RUNTIME}`, octokit: "2.0.0", solid: "1.0.0" },
    };
    const { fetched, fetch } = fetching();
    const resolved = await browserRuntimeExportLockfile({ release: RELEASE, fetch })({
      manifest: encoder.encode(JSON.stringify(manifest)),
      lockfile: encoder.encode(accepted),
      archives: new Map([[RUNTIME, runtime]]),
    });
    const packages = (
      JSON.parse(new TextDecoder().decode(resolved)) as {
        packages: Record<string, Record<string, unknown>>;
      }
    ).packages;
    expect(packages["node_modules/karst"]).toMatchObject({
      version: "0.1.0",
      resolved: `file:${RUNTIME}`,
      integrity: sha512(runtime),
    });
    expect(packages).not.toHaveProperty(["node_modules/full-only"]);
    expect(packages["node_modules/solid"]).toEqual(solid);
    expect(packages["node_modules/octokit"]).toEqual(octokit);
    expect(packages[""]).toMatchObject({ dependencies: manifest.dependencies });
    // Only the added package's metadata: the lock row takes its integrity from there.
    expect(fetched).toEqual(["octokit"]);
  });

  it("names a runtime archive at an https: URL by the served bytes' integrity, fetching it once", async () => {
    const url = "https://karstbox.example/runtime/karst-b3-0123abcd.tgz";
    const served = archive("karst", "0.2.0");
    archives.set(url, served);
    const solid = row("solid", "1.0.0");
    const accepted = lock(
      {
        karst: {
          version: "0.1.0",
          resolved: "file:.karst-release/karst.tgz",
          integrity: "sha512-full",
        },
        solid,
      },
      {},
      { dependencies: { karst: "file:.karst-release/karst.tgz", solid: "1.0.0" } },
    );
    const { fetched, fetch } = fetching();
    const resolved = await browserRuntimeExportLockfile({ release: RELEASE, fetch })({
      manifest: encoder.encode(
        JSON.stringify({ name: "app", dependencies: { karst: url, solid: "1.0.0" } }),
      ),
      lockfile: encoder.encode(accepted),
      archives: new Map(),
    });
    const packages = (
      JSON.parse(new TextDecoder().decode(resolved)) as {
        packages: Record<string, Record<string, unknown>>;
      }
    ).packages;
    expect(packages["node_modules/karst"]).toMatchObject({
      version: "0.2.0",
      resolved: url,
      integrity: sha512(served),
    });
    expect(packages["node_modules/solid"]).toEqual(solid);
    expect(fetched).toEqual(["karst-b3-0123abcd.tgz"]);
  });

  it("refuses coded when an added package cannot be fetched, and outside a running release", async () => {
    const manifest = encoder.encode(
      JSON.stringify({ name: "app", dependencies: { absent: "1.0.0" } }),
    );
    const { fetch } = fetching();
    await expect(
      browserRuntimeExportLockfile({ release: RELEASE, fetch })({
        manifest,
        lockfile: null,
        archives: new Map(),
      }),
    ).rejects.toMatchObject({ diagnostic: { code: expect.stringMatching(/^KST_[A-Z0-9_]+$/u) } });
    await expect(
      browserRuntimeExportLockfile({ release: null, fetch })({
        manifest,
        lockfile: null,
        archives: new Map(),
      }),
    ).rejects.toThrow(TypeError);
  });
});
