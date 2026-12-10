import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, test, vi } from "vitest";
import {
  compileLibraryPartition,
  decodeLibraryPartition,
  encodeLibraryPartition,
  libraryLinkModules,
  libraryPartitionLink,
} from "@karst/client-compiler/library-partition";
import { libraryExtensionCandidates } from "@karst/client-compiler/library-extension";
import {
  memoryFileStore,
  readText,
  type FileStore,
  type MemoryEntryInput,
} from "@karst/dependencies/files";
import { diskFileStore } from "@karst/dependencies/files-node";
import { hashCanonicalId } from "@karst/crypto";
import {
  libraryLinkWildcardFromBytes,
  RELEASE_MODULE_PREFIX,
  releaseModuleUrl,
} from "@karst/atlas";
import { BROWSER_RELEASE_MODULE_ROOT } from "@karst/os/browser-layout";

import {
  releaseClosurePins,
  releaseLibraryPartitionRecord,
  type Manifest,
} from "../src/release-library-partition.js";
import {
  changedSwappedLibraries,
  overlaidLibraryFileStore,
  projectLibraryPartitionV1,
  shippedLibraryPartitionBytes,
  writeSourceRuntimeLibraryPartition,
} from "../src/library-partition-store.js";
import { readProjectDependencies } from "../src/project-dependencies.js";

const ROOT = "/project";
const encode = (text: string) => new TextEncoder().encode(text);
const libraryHash = hashCanonicalId("b3:", encode("export {};\n"));
// The fixture packages import no Solid name.
const library = { hash: libraryHash, url: releaseModuleUrl(libraryHash), exports: [] };

interface Package {
  /** `1.0.0` when absent. */
  readonly version?: string;
  readonly exports?: unknown;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
}

/**
 * A project depending directly on `direct` with `packages` installed at the top of
 * `node_modules`, each `1.0.0`, and the npm lockfile that records them; `extra` adds entries.
 */
async function project(
  packages: Readonly<Record<string, Package>>,
  direct: readonly string[],
  extra: Readonly<Record<string, MemoryEntryInput>> = {},
) {
  const dependencies = Object.fromEntries(direct.map((name) => [name, "1.0.0"]));
  const entries: Record<string, string> = {
    [`${ROOT}/package.json`]: JSON.stringify({ name: "app", version: "0.0.0", dependencies }),
    [`${ROOT}/package-lock.json`]: JSON.stringify({
      name: "app",
      version: "0.0.0",
      lockfileVersion: 3,
      packages: {
        "": { name: "app", version: "0.0.0", dependencies },
        ...Object.fromEntries(
          Object.entries(packages).map(([name, pkg]) => [
            `node_modules/${name}`,
            {
              version: pkg.version ?? "1.0.0",
              integrity: `sha512-${name}`,
              ...(pkg.dependencies === undefined ? {} : { dependencies: pkg.dependencies }),
            },
          ]),
        ),
      },
    }),
  };
  for (const [name, pkg] of Object.entries(packages)) {
    entries[`${ROOT}/node_modules/${name}/package.json`] = JSON.stringify({
      name,
      version: pkg.version ?? "1.0.0",
      type: "module",
      ...(pkg.exports === undefined ? {} : { exports: pkg.exports }),
      ...(pkg.dependencies === undefined ? {} : { dependencies: pkg.dependencies }),
    });
    for (const [path, text] of Object.entries(pkg.files))
      entries[`${ROOT}/node_modules/${name}/${path}`] = text;
  }
  const files = memoryFileStore({ ...entries, ...extra });
  return {
    files,
    dependencies: await readProjectDependencies({ files, root: ROOT, release: null }),
  };
}

const karst = (files: Record<string, string>, dependencies?: Record<string, string>): Package => ({
  exports: {
    "./catalog": "./catalog.js",
    "./icons/*": "./icons/*.js",
    "./styles.css": "./styles.css",
  },
  files,
  ...(dependencies === undefined ? {} : { dependencies }),
});
const files = {
  "catalog.js": 'export { value } from "./shared.js";',
  "icons/a.js": 'export { value } from "./own.js";',
  "icons/b.js": 'export { value } from "../shared.js";',
  "icons/own.js": 'export const value = "a";',
  "shared.js": 'export const value = "shared";',
  "styles.css": "body {}",
};
/** `dependencies` as read under a release; only `release !== null` matters to the store. */
const released = (dependencies: Awaited<ReturnType<typeof readProjectDependencies>>) =>
  ({
    ...dependencies,
    release: { digest: `b3:${"0".repeat(32)}`, packages: null, checked: null },
  }) as never as typeof dependencies;
const shippedOf = async (packages: Readonly<Record<string, Package>>) => {
  const { files } = await project(packages, ["karst"]);
  return compileLibraryPartition({ source: { files, root: ROOT }, library, compiler: "release" });
};

describe("project library partition", () => {
  test("release library modules are addressed where the browser runtime serves them", () => {
    expect(RELEASE_MODULE_PREFIX).toBe(BROWSER_RELEASE_MODULE_ROOT);
  });

  test("candidates expand export subpaths and refuse targets that cannot execute", async () => {
    const { files: store } = await project({ karst: karst(files) }, ["karst"]);
    expect(
      await libraryExtensionCandidates({ files: store, root: ROOT }, ["karst", "absent"]),
    ).toEqual({
      specifiers: ["karst/catalog", "karst/icons/a", "karst/icons/b", "karst/icons/own"],
      wildcard: ["karst/icons/a", "karst/icons/b", "karst/icons/own"],
      exclusions: [
        {
          specifier: "absent",
          reason: "unresolved",
          file: "no node_modules/absent under the dependency root",
        },
        {
          specifier: "karst/styles.css",
          reason: "admission",
          file: "non-executable-export: ./styles.css",
        },
      ],
    });
    // A wildcard target without an extension (axios `./unsafe/*`) admits each executable file it matches.
    const { files: wild } = await project(
      {
        wild: {
          exports: { "./unsafe/*": "./lib/*", "./styles/*": "./css/*" },
          files: {
            "lib/a.js": "export const a = 1;",
            "lib/a.d.ts": "export {};",
            "lib/b.mjs": "export const b = 1;",
            "css/x.css": "body {}",
          },
        },
      },
      ["wild"],
    );
    expect(await libraryExtensionCandidates({ files: wild, root: ROOT }, ["wild"])).toEqual({
      specifiers: ["wild/unsafe/a.js", "wild/unsafe/b.mjs"],
      wildcard: ["wild/unsafe/a.js", "wild/unsafe/b.mjs"],
      exclusions: [
        { specifier: "wild/styles/*", reason: "admission", file: "non-executable-export: ./css/*" },
      ],
    });
  });

  test("a released project serves the shipped partition; a source checkout compiles its own", async () => {
    const { files: store, dependencies } = await project({ karst: karst(files) }, ["karst"]);
    const compiled = await projectLibraryPartitionV1(dependencies, store, library, undefined);
    expect(compiled.partition.roots.map((root) => root.specifier)).toEqual([
      "karst/catalog",
      "karst/icons/a",
      "karst/icons/b",
      "karst/icons/own",
    ]);
    expect(compiled.added.size).toBe(0);
    expect(await compiled.extension([])).toBeUndefined();
    // One compiled under another compiler name stands in for the shipped record, so serving it,
    // not compiling, is what returns its identity.
    const shipped = await shippedOf({ karst: karst(files) });
    expect(shipped.identity).not.toBe(compiled.partition.identity);
    expect(
      (
        await projectLibraryPartitionV1(
          dependencies,
          store,
          library,
          encodeLibraryPartition(shipped),
        )
      ).partition.identity,
    ).toBe(shipped.identity);
    const otherHash = hashCanonicalId("b3:", encode("export const other = 1;\n"));
    await expect(
      projectLibraryPartitionV1(
        dependencies,
        store,
        { hash: otherHash, url: releaseModuleUrl(otherHash), exports: [] },
        encodeLibraryPartition(shipped),
      ),
    ).rejects.toThrow(/different base library/u);
  });

  test("a package added after creation links as an extension of the shipped partition", async () => {
    const shipped = await shippedOf({ karst: karst(files) });
    const { files: store, dependencies } = await project(
      {
        karst: karst(files),
        added: {
          exports: { ".": "./index.js" },
          dependencies: { karst: "1.0.0" },
          files: {
            "index.js":
              'import { value } from "karst/catalog";\nexport const added = `added:${value}`;\n',
          },
        },
      },
      ["added", "karst"],
    );
    const linked = await projectLibraryPartitionV1(
      dependencies,
      store,
      library,
      encodeLibraryPartition(shipped),
    );
    expect(linked.partition.identity).toBe(shipped.identity);
    expect([...linked.added]).toEqual(["added"]);
    const extension = (await linked.extension([]))!;
    expect(extension.roots.map((row) => row.specifier)).toEqual(["added"]);
    const module = extension.modules.get(extension.roots[0]!.url)!;
    // The catalog is the partition's root, imported by URL, never a second copy.
    expect(module.externals).toEqual([
      shipped.roots.find((row) => row.specifier === "karst/catalog")!.url,
    ]);
    expect(new TextDecoder().decode(module.bytes)).not.toContain('"shared"');
    // The same dependency state, partition and roster reuse one build.
    const again = await projectLibraryPartitionV1(
      dependencies,
      store,
      library,
      encodeLibraryPartition(shipped),
    );
    expect(await again.extension([])).toBe(extension);
  });

  test("a revision importing a new wildcard-reached subpath gets the extension a cold opening of it builds", async () => {
    const shipped = await shippedOf({ karst: karst(files) });
    const { files: store, dependencies } = await project(
      {
        karst: karst(files),
        wild: {
          exports: { ".": "./index.js", "./parts/*": "./parts/*.js" },
          files: {
            "index.js": 'export const root = "root";\n',
            "parts/a.js": 'import { root } from "wild";\nexport const a = `a:${root}`;\n',
            "parts/b.js": 'export const b = "b";\n',
          },
        },
      },
      ["karst", "wild"],
    );
    const bytes = encodeLibraryPartition(shipped);
    const before = ["karst/catalog", "wild"];
    const after = ["karst/catalog", "wild", "wild/parts/a"];
    // Warm: one service process accepts a revision importing `wild`, then one adding `wild/parts/a`.
    const warm = await projectLibraryPartitionV1(dependencies, store, library, bytes);
    expect([...warm.added].sort()).toEqual(["wild", "wild/parts/a", "wild/parts/b"]);
    const first = (await warm.extension(before))!;
    expect(first.roots.map((row) => row.specifier)).toEqual(["wild"]);
    const second = (await warm.extension(after))!;
    expect(second.roots.map((row) => row.specifier)).toEqual(["wild", "wild/parts/a"]);
    // A new wildcard root changes the extension identity: the page reloads, as for a new package.
    expect(second.identity).not.toBe(first.identity);
    const warmLink = libraryPartitionLink(shipped, after, second).module;
    // Cold: a fresh process opens the second revision, with no build in memory.
    vi.resetModules();
    const fresh = await import("../src/library-partition-store.js");
    const cold = await fresh.projectLibraryPartitionV1(dependencies, store, library, bytes);
    const opened = (await cold.extension(after))!;
    expect(opened).not.toBe(second);
    expect(opened).toEqual(second);
    expect(libraryPartitionLink(shipped, after, opened).module.hash).toBe(warmLink.hash);
    // The link names its wildcard roots, so the link alone re-derives its extension.
    expect(libraryLinkWildcardFromBytes(warmLink.bytes)).toEqual(["wild/parts/a"]);
    const rederived = (await cold.extension(libraryLinkWildcardFromBytes(warmLink.bytes)))!;
    expect(libraryLinkModules(shipped, warmLink, rederived).length).toBeGreaterThan(0);
    // Dropping the import drops the root: the extension is again the first revision's.
    expect((await warm.extension(before))!.identity).toBe(first.identity);
    expect((await cold.extension(before))!.identity).toBe(first.identity);
  });

  test("keeps the eight most recently used extension builds", async () => {
    const shipped = encodeLibraryPartition(await shippedOf({ karst: karst(files) }));
    // Nine dependency states: each lockfile also records another unused package.
    const states = await Promise.all(
      [...Array(9).keys()].map(async (index) => {
        const { files: store, dependencies } = await project(
          {
            karst: karst(files),
            added: {
              exports: { ".": "./index.js" },
              files: { "index.js": "export const added = 1;\n" },
            },
            [`unused${index}`]: { files: {} },
          },
          ["added", "karst"],
        );
        return () =>
          projectLibraryPartitionV1(dependencies, store, library, shipped).then((linked) =>
            linked.extension([]),
          );
      }),
    );
    const built = [];
    for (const state of states) built.push(await state());
    // The newest eight are reused; the first was evicted when the ninth was built.
    expect(await states[8]!()).toBe(built[8]);
    expect(await states[1]!()).toBe(built[1]);
    const rebuilt = await states[0]!();
    expect(rebuilt).not.toBe(built[0]);
    expect(rebuilt!.identity).toBe(built[0]!.identity);
  });

  test("under a release a later start reuses the stored build; a truncated one is built again", async () => {
    const shipped = encodeLibraryPartition(await shippedOf({ karst: karst(files) }));
    const { files: store, dependencies: checkout } = await project(
      {
        karst: karst(files),
        stored: {
          exports: { ".": "./index.js" },
          files: { "index.js": "export const stored = 1;\n" },
        },
      },
      ["stored", "karst"],
    );
    let compiles = 0;
    const bundler = async () => {
      compiles += 1;
      return undefined;
    };
    /** A fresh service process: the store module's memory starts empty. */
    const start = async (dependencies = released(checkout)) => {
      vi.resetModules();
      const fresh = await import("../src/library-partition-store.js");
      return (
        await fresh.projectLibraryPartitionV1(dependencies, store, library, shipped, bundler)
      ).extension([]);
    };
    const directory = `${ROOT}/.karst/state/library-extensions`;
    // A source checkout stores nothing: its key names no compiler build.
    await start(checkout);
    expect(await store.stat(directory)).toBeUndefined();
    compiles = 0;
    const built = (await start())!;
    expect(compiles).toBe(1);
    const [stored] = (await store.list(directory))
      .map((entry) => entry.name)
      .filter((name) => name !== "index.json");
    expect(stored).toMatch(/\.bin$/u);
    const reused = (await start())!;
    expect(compiles, "the stored build is read, not compiled").toBe(1);
    expect(reused.identity).toBe(built.identity);
    expect([...reused.modules.keys()]).toEqual([...built.modules.keys()]);
    const bytes = await store.readFile(`${directory}/${stored}`);
    await store.writeFile(`${directory}/${stored}`, bytes.subarray(0, bytes.length - 1));
    expect((await start())!.identity).toBe(built.identity);
    expect(compiles).toBe(2);
  });

  test("stores at most eight builds", async () => {
    const shipped = encodeLibraryPartition(await shippedOf({ karst: karst(files) }));
    const directory = `${ROOT}/.karst/state/library-extensions`;
    let last: FileStore | undefined;
    const names: string[] = [];
    for (const index of [...Array(9).keys()]) {
      const { files: store, dependencies } = await project(
        {
          karst: karst(files),
          added: {
            exports: { ".": "./index.js" },
            files: { "index.js": "export const added = 1;\n" },
          },
          [`unused${index}`]: { files: {} },
        },
        ["added", "karst"],
      );
      // One store across the nine states, as one project's folder.
      if (last !== undefined) {
        for (const entry of await last.list(directory)) {
          await store.mkdir(directory);
          await store.writeFile(
            `${directory}/${entry.name}`,
            await last.readFile(`${directory}/${entry.name}`),
          );
        }
      }
      // A fresh process each time, so every build goes to the store.
      vi.resetModules();
      const fresh = await import("../src/library-partition-store.js");
      await (
        await fresh.projectLibraryPartitionV1(released(dependencies), store, library, shipped)
      ).extension([]);
      last = store;
      names.push(JSON.parse(await readText(store, `${directory}/index.json`))[0]);
    }
    const kept = (await last!.list(directory))
      .map((entry) => entry.name)
      .filter((name) => name !== "index.json")
      .sort();
    expect(kept).toEqual(names.slice(1).sort());
  });

  test("a direct dependency on a package the shipped partition holds links through its held root", async () => {
    // `shared.js` is in two roots' closures, so the chunk holding `held` is shared, not one root's entry.
    const withHeld = {
      ...files,
      "shared.js": 'import { count } from "held";\nexport const value = `shared:${count()}`;',
    };
    const held: Package = {
      exports: { ".": "./index.js" },
      files: {
        "index.js":
          "let calls = 0;\nexport function count() { return ++calls; }\nexport const unused = 1;\n",
      },
    };
    const shipped = await shippedOf({ karst: karst(withHeld, { held: "1.0.0" }), held });
    expect(shipped.held.map(({ file, exports }) => [file, exports])).toEqual([
      ["held@1.0.0:index.js", ["count"]],
    ]);
    const { files: store, dependencies } = await project(
      { karst: karst(withHeld, { held: "1.0.0" }), held },
      ["held", "karst"],
    );
    const linked = await projectLibraryPartitionV1(
      dependencies,
      store,
      library,
      encodeLibraryPartition(shipped),
    );
    // Depending on the held package directly keeps the shipped partition and compiles nothing.
    expect(linked.partition.identity).toBe(shipped.identity);
    const extension = (await linked.extension([]))!;
    expect(extension.roots).toEqual([
      { specifier: "held", url: shipped.held[0]!.url, exports: ["count"] },
    ]);
    expect(extension.modules.size).toBe(0);
  });

  test("from a source checkout a karst dependency the partition does not hold is no project package", async () => {
    // The source runtime's authority declares every package karst depends on: here `held`, which
    // the partition holds, and `server`, which it does not. `added` is the project's own.
    const withHeld = {
      ...files,
      "shared.js": 'import { count } from "held";\nexport const value = `shared:${count()}`;',
    };
    const runtime = { held: "1.0.0", server: "1.0.0" };
    const packages: Record<string, Package> = {
      karst: karst(withHeld, runtime),
      held: {
        exports: { ".": "./index.js" },
        files: { "index.js": "export function count() { return 1; }\n" },
      },
      server: {
        exports: { ".": "./index.js" },
        files: { "index.js": "export const server = 1;\n" },
      },
      added: { exports: { ".": "./index.js" }, files: { "index.js": "export const added = 1;\n" } },
    };
    const shipped = encodeLibraryPartition(await shippedOf(packages));
    const { files: store, dependencies } = await project(packages, [
      "added",
      "held",
      "karst",
      "server",
    ]);
    const checkout = await projectLibraryPartitionV1(dependencies, store, library, shipped);
    expect([...checkout.added].sort()).toEqual(["added", "held"]);
    expect((await checkout.extension([]))!.roots.map((row) => row.specifier)).toEqual([
      "added",
      "held",
    ]);
    // Under a release the project's manifest is its own, so every direct dependency counts.
    const release = await projectLibraryPartitionV1(
      released(dependencies),
      store,
      library,
      shipped,
    );
    expect([...release.added].sort()).toEqual(["added", "held", "server"]);
  });
});

test("pins each ranged closure edge to the version it resolves to, scoped to the exact parent", () => {
  const placed = new Map<string, Manifest>([
    [
      "node_modules/karst",
      {
        name: "karst",
        version: "1.0.0",
        dependencies: { ui: "^2.0.0", exact: "1.0.0", server: "^1.0.0", optional: "1.0.0" },
      },
    ],
    [
      "node_modules/ui",
      {
        name: "ui",
        version: "2.1.0",
        dependencies: { dom: "^1.0.0", listener: "^3.0.0" },
        peerDependencies: { "solid-js": "^2.0.0", optional: "^1.0.0" },
        peerDependenciesMeta: { optional: { optional: true } },
      },
    ],
    // Nested: resolution walks up from the requirer, so ui's listener is this one.
    ["node_modules/ui/node_modules/listener", { name: "listener", version: "3.0.5" }],
    ["node_modules/listener", { name: "listener", version: "3.0.1" }],
    ["node_modules/dom", { name: "dom", version: "1.7.6" }],
    ["node_modules/exact", { name: "exact", version: "1.0.0" }],
    ["node_modules/server", { name: "server", version: "1.2.0", dependencies: { dom: "^1.0.0" } }],
    ["node_modules/solid-js", { name: "solid-js", version: "2.0.0" }],
    ["node_modules/optional", { name: "optional", version: "1.0.0" }],
  ]);
  const closure = new Set([
    "karst@1.0.0",
    "ui@2.1.0",
    "listener@3.0.5",
    "dom@1.7.6",
    "exact@1.0.0",
    "solid-js@2.0.0",
    "optional@1.0.0",
  ]);
  expect(releaseClosurePins(placed, closure)).toEqual([
    { parent: "karst", parentVersion: "1.0.0", dependency: "ui", version: "2.1.0" },
    { parent: "ui", parentVersion: "2.1.0", dependency: "dom", version: "1.7.6" },
    { parent: "ui", parentVersion: "2.1.0", dependency: "listener", version: "3.0.5" },
    { parent: "ui", parentVersion: "2.1.0", dependency: "solid-js", version: "2.0.0" },
  ]);
  // The top-level listener has no declarer in the closure (server is outside it): a created
  // project would install whatever version the day resolves, so assembly refuses.
  expect(() => releaseClosurePins(placed, new Set([...closure, "listener@3.0.1"]))).toThrow(
    /release closure reads listener@3\.0\.1, which no exact edge or pin from it holds/u,
  );
  // A second closure package resolving `listener` to another closure copy: npm's one top-level
  // rule per dependency cannot hold both, so assembly refuses.
  placed.set("node_modules/server/node_modules/listener", { name: "listener", version: "3.0.1" });
  placed.set("node_modules/server", {
    name: "server",
    version: "1.2.0",
    dependencies: { listener: "^3.0.0" },
  });
  expect(() =>
    releaseClosurePins(placed, new Set([...closure, "server@1.2.0", "listener@3.0.1"])),
  ).toThrow(
    expect.objectContaining({
      diagnostic: expect.objectContaining({
        code: "KST_RELEASE_PIN_CONFLICT",
        params: { dependency: "listener", versions: ["3.0.1", "3.0.5"] },
      }),
    }),
  );
});

/**
 * The release record compiled from `packages` (name to manifest fields and files, each `1.0.0`
 * unless its fields say otherwise) installed flat under one `node_modules`, as karst's exact
 * requirements are located.
 */
async function releaseRecordOf(
  packages: Readonly<Record<string, readonly [Record<string, unknown>, Record<string, string>]>>,
) {
  const store = await mkdtemp(join(tmpdir(), "karst-release-closure-"));
  try {
    for (const [name, [manifest, sources]] of Object.entries(packages)) {
      const directory = join(store, "node_modules", name);
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify({ name, version: "1.0.0", type: "module", ...manifest }),
      );
      for (const [path, text] of Object.entries(sources))
        await writeFile(join(directory, path), text);
    }
    return await releaseLibraryPartitionRecord({
      karstRoot: join(store, "node_modules/karst"),
      locate: (name) => Promise.resolve(join(store, "node_modules", name)),
      starterDependencies: {},
      library: { url: library.url, hash: library.hash },
      compiler: "release",
    });
  } finally {
    await rm(store, { recursive: true, force: true });
  }
}

test("a release pins each ranged edge to a package its partition compile reads and drops", async () => {
  // `ui` imports side-effect-free `dropped` only for a name no root takes: no code of it reaches
  // the partition, but the build reads it, so a created project must install this version of it.
  const { bytes, pins } = await releaseRecordOf({
    karst: [
      { exports: { "./catalog": "./catalog.js" }, dependencies: { ui: "1.0.0" } },
      { "catalog.js": 'export { used } from "ui";' },
    ],
    ui: [
      { exports: "./index.js", dependencies: { dropped: "^1.0.0" } },
      {
        "index.js":
          'import { unused } from "dropped";\nexport const used = "used";\nexport const also = unused;\n',
      },
    ],
    dropped: [
      { exports: "./index.js", sideEffects: false },
      { "index.js": 'export const unused = "dropped";\n' },
    ],
  });
  const partition = decodeLibraryPartition(bytes);
  expect(partition.packages).toEqual(["karst@1.0.0", "ui@1.0.0"]);
  expect(partition.read).toEqual(["dropped@1.0.0", "karst@1.0.0", "ui@1.0.0"]);
  // karst's edge to ui is exact and needs no pin.
  expect(pins).toEqual([
    { parent: "ui", parentVersion: "1.0.0", dependency: "dropped", version: "1.0.0" },
  ]);
});

test("a release refuses a read package that only an undeclared import reaches", async () => {
  // `ui` imports `tslib` without declaring it; it resolves only because `server`, which no browser
  // file imports, declares `tslib@^2` and npm hoists it. No edge from the read packages fixes its
  // version, so a project created later could install another one and move the identity.
  await expect(
    releaseRecordOf({
      karst: [
        {
          exports: { "./catalog": "./catalog.js" },
          dependencies: { ui: "1.0.0", server: "1.0.0" },
        },
        { "catalog.js": 'export { used } from "ui";' },
      ],
      ui: [
        { exports: "./index.js" },
        {
          "index.js": 'import { helper } from "tslib";\nexport const used = helper("used");\n',
        },
      ],
      server: [
        { exports: "./index.js", dependencies: { tslib: "^2.0.0" } },
        { "index.js": 'export { helper } from "tslib";\n' },
      ],
      tslib: [
        { version: "2.1.0", exports: "./index.js" },
        { "index.js": "export const helper = (value) => value;\n" },
      ],
    }),
  ).rejects.toThrow(
    /release closure reads tslib@2\.1\.0, which no exact edge or pin from it holds/u,
  );
});

test("a running release without a shipped partition refuses instead of compiling", () => {
  const authority = {
    installedGraphIdentity: `b3:${"0".repeat(32)}`,
    packageRoot: "/nonexistent-karst-package",
  } as const;
  expect(shippedLibraryPartitionBytes(authority, false)).toBeUndefined();
  expect(() => shippedLibraryPartitionBytes(authority, true)).toThrow(
    /ships no library partition/u,
  );
});

test("a prepared source runtime serves the partition it compiled at preparation", async () => {
  const runtime = await mkdtemp(join(tmpdir(), "karst-source-partition-"));
  try {
    const authority = join(runtime, "authority");
    const packageRoot = join(runtime, "package");
    const written: Record<string, string> = {
      [`${packageRoot}/frozen/client-library.json`]: JSON.stringify(library),
      [`${authority}/node_modules/karst/package.json`]: JSON.stringify({
        name: "karst",
        version: "1.0.0",
        type: "module",
        exports: karst(files).exports,
      }),
      ...Object.fromEntries(
        Object.entries(files).map(([path, text]) => [
          `${authority}/node_modules/karst/${path}`,
          text,
        ]),
      ),
    };
    for (const [path, text] of Object.entries(written)) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    const path = join(runtime, "library-partition.bin");
    await writeSourceRuntimeLibraryPartition(authority, packageRoot, path);
    const bytes = shippedLibraryPartitionBytes(
      { installedGraphIdentity: `b3:${"0".repeat(32)}`, packageRoot, libraryPartitionPath: path },
      false,
    )!;
    const compiled = await compileLibraryPartition({
      source: { files: diskFileStore(), root: authority },
      library,
      compiler: "source-checkout",
    });
    expect(new TextDecoder().decode(bytes)).toBe(
      new TextDecoder().decode(encodeLibraryPartition(compiled)),
    );
  } finally {
    await rm(runtime, { recursive: true, force: true });
  }
});

describe("library swap overlay", () => {
  const distKarst = (catalog: string, helm: string): Package => ({
    exports: { "./catalog": "./dist/catalog/index.js", "./helm": "./dist/helm/index.js" },
    files: { "dist/catalog/index.js": catalog, "dist/helm/index.js": helm },
  });

  test("an overlay replaces the karst package's dist/helm and dist/catalog and changes the partition identity", async () => {
    const { files: store, dependencies } = await project(
      {
        karst: distKarst('export const catalog = "installed";', 'export const helm = "installed";'),
      },
      ["karst"],
    );
    const OVERLAY = "/overlay";
    await store.mkdir(`${OVERLAY}/dist/catalog`);
    await store.mkdir(`${OVERLAY}/dist/helm`);
    await store.writeFile(
      `${OVERLAY}/dist/catalog/index.js`,
      encode('export const catalog = "rebuilt";'),
    );
    await store.writeFile(
      `${OVERLAY}/dist/helm/index.js`,
      encode('export const helm = "installed";'),
    );
    // A file the partition does not read differs too; it names no change.
    await store.writeFile(
      `${OVERLAY}/dist/helm/unread.d.ts`,
      encode("export declare const unread: 1;"),
    );
    const karstRoot = `${ROOT}/node_modules/karst`;
    const reads = new Map<string, Uint8Array>();
    const overlaid = overlaidLibraryFileStore(store, karstRoot, OVERLAY, reads);

    expect(await readText(overlaid, `${karstRoot}/dist/catalog/index.js`)).toBe(
      'export const catalog = "rebuilt";',
    );
    // Files outside the swapped directories are the package's.
    expect(await readText(overlaid, `${karstRoot}/package.json`)).toBe(
      await readText(store, `${karstRoot}/package.json`),
    );
    reads.clear();
    const installed = await projectLibraryPartitionV1(dependencies, store, library, undefined);
    const swapped = await projectLibraryPartitionV1(dependencies, overlaid, library, undefined);
    expect(swapped.partition.identity).not.toBe(installed.partition.identity);

    // Only the files the partition read are compared: the catalog changed, Helm did not.
    expect([...reads.keys()].sort()).toEqual(["dist/catalog/index.js", "dist/helm/index.js"]);
    expect(await changedSwappedLibraries(store, reads, karstRoot)).toEqual(["catalog"]);
    expect(await changedSwappedLibraries(store, reads, OVERLAY)).toEqual([]);
  });
});

describe("a dependency change", () => {
  // `catalog.js` imports `dep`, a release closure dependency; `karst/icons/*` reach no package.
  const withDep = {
    ...files,
    "catalog.js": 'export { value } from "./shared.js";\nexport { dep } from "dep";',
  };
  const dep = (version: string, text = `export const dep = "${version}";`): Package => ({
    version,
    exports: { ".": "./index.js" },
    files: { "index.js": text },
  });
  const unrelated: Package = {
    exports: { ".": "./index.js" },
    files: { "index.js": "export const unrelated = 1;\n" },
  };
  /** The partition a fresh process compiles from the tree, with nothing reused. */
  const cold = async (state: Awaited<ReturnType<typeof project>>) => {
    vi.resetModules();
    const fresh = await import("../src/library-partition-store.js");
    return (
      await fresh.projectLibraryPartitionV1(state.dependencies, state.files, library, undefined)
    ).partition;
  };
  const serving = async () => {
    const state = await project({ karst: karst(withDep, { dep: "1.0.0" }), dep: dep("1.0.0") }, [
      "karst",
    ]);
    const compiled = await projectLibraryPartitionV1(
      state.dependencies,
      state.files,
      library,
      undefined,
    );
    expect(compiled.compiled?.reads?.size).toBeGreaterThan(0);
    return { state, compiled: compiled.compiled! };
  };

  test("a package the partition does not read keeps the serving partition, equal to a cold compile", async () => {
    const before = await serving();
    // The root manifest and lockfile list the new package; no file the partition read changed.
    const after = await project(
      {
        karst: karst(withDep, { dep: "1.0.0" }),
        dep: dep("1.0.0"),
        unrelated,
      },
      ["karst", "unrelated"],
    );
    expect(after.dependencies.identity).not.toBe(before.state.dependencies.identity);
    const warm = await projectLibraryPartitionV1(
      after.dependencies,
      after.files,
      library,
      undefined,
      undefined,
      before.compiled,
    );
    expect(warm.partition).toBe(before.compiled.partition);
    expect(warm.compiled).toBe(before.compiled);
    expect([...warm.added]).toEqual(["unrelated"]);
    const fresh = await cold(after);
    expect(fresh).not.toBe(warm.partition);
    expect(fresh.identity).toBe(warm.partition.identity);
    expect(encodeLibraryPartition(fresh)).toEqual(encodeLibraryPartition(warm.partition));
  });

  test.each([
    {
      shape: "a release closure dependency drifts to another version",
      packages: { karst: karst(withDep, { dep: "1.0.0" }), dep: dep("1.0.1"), unrelated },
    },
    {
      shape: "one byte of a file the partition read changes",
      packages: {
        karst: karst(
          { ...withDep, "shared.js": 'export const value = "shareD";' },
          { dep: "1.0.0" },
        ),
        dep: dep("1.0.0"),
        unrelated,
      },
    },
    {
      shape: "a file the partition read changes and keeps its size",
      packages: {
        karst: karst(withDep, { dep: "1.0.0" }),
        dep: dep("1.0.0", 'export const dep = "1.0.9";'),
        unrelated,
      },
    },
  ])("$shape: the partition is compiled again, equal to a cold compile", async ({ packages }) => {
    const before = await serving();
    const after = await project(packages, ["karst", "unrelated"]);
    const warm = await projectLibraryPartitionV1(
      after.dependencies,
      after.files,
      library,
      undefined,
      undefined,
      before.compiled,
    );
    expect(warm.compiled).not.toBe(before.compiled);
    expect(warm.partition.identity).not.toBe(before.compiled.partition.identity);
    const fresh = await cold(after);
    expect(fresh.identity).toBe(warm.partition.identity);
    expect(encodeLibraryPartition(fresh)).toEqual(encodeLibraryPartition(warm.partition));
    // The refused or replaced candidate leaves the serving record as it was: the serving tree
    // still reuses it.
    expect(
      (
        await projectLibraryPartitionV1(
          before.state.dependencies,
          before.state.files,
          library,
          undefined,
          undefined,
          before.compiled,
        )
      ).partition,
    ).toBe(before.compiled.partition);
  });

  test("a file added under a wildcard the partition lists is compiled again, equal to a cold compile", async () => {
    const before = await serving();
    // Only the listing of `icons/` answers differently: no file the partition read changed.
    const after = await project(
      {
        karst: karst({ ...withDep, "icons/c.js": 'export const value = "c";' }, { dep: "1.0.0" }),
        dep: dep("1.0.0"),
      },
      ["karst"],
    );
    const warm = await projectLibraryPartitionV1(
      after.dependencies,
      after.files,
      library,
      undefined,
      undefined,
      before.compiled,
    );
    expect(warm.compiled).not.toBe(before.compiled);
    expect(warm.partition.roots.map((root) => root.specifier)).toContain("karst/icons/c");
    expect(encodeLibraryPartition(await cold(after))).toEqual(
      encodeLibraryPartition(warm.partition),
    );
  });

  test("a package link moved to an equal copy at another real path is compiled again, equal to a cold compile", async () => {
    const copy = (at: string) => ({
      [`${at}/package.json`]: JSON.stringify({
        name: "dep",
        version: "1.0.0",
        type: "module",
        exports: { ".": "./index.js" },
      }),
      [`${at}/index.js`]: 'export const dep = "1.0.0";',
    });
    const linked = (target: string) =>
      project({ karst: karst(withDep) }, ["karst"], {
        ...copy("/store/a/dep"),
        ...copy("/store/b/dep"),
        [`${ROOT}/node_modules/dep`]: { link: target },
      });
    const before = await linked("/store/a/dep");
    const compiled = (
      await projectLibraryPartitionV1(before.dependencies, before.files, library, undefined)
    ).compiled!;
    // Both copies stay, so only the realpath of `node_modules/dep` answers differently.
    const after = await linked("/store/b/dep");
    const warm = await projectLibraryPartitionV1(
      after.dependencies,
      after.files,
      library,
      undefined,
      undefined,
      compiled,
    );
    expect(warm.compiled).not.toBe(compiled);
    expect(encodeLibraryPartition(await cold(after))).toEqual(
      encodeLibraryPartition(warm.partition),
    );
  });

  test("a package installed where a resolution found none is compiled again, equal to a cold compile", async () => {
    // `maybe` is absent: the root importing it is excluded, and its lookup is a recorded answer.
    const withMaybe = { ...files, "icons/b.js": 'export { value } from "maybe";' };
    const before = await project({ karst: karst(withMaybe) }, ["karst"]);
    const compiled = (
      await projectLibraryPartitionV1(before.dependencies, before.files, library, undefined)
    ).compiled!;
    expect(compiled.partition.exclusions.map((row) => row.specifier)).toContain("karst/icons/b");
    const after = await project(
      {
        karst: karst(withMaybe),
        maybe: { exports: { ".": "./index.js" }, files: { "index.js": "export const value = 1;" } },
      },
      ["karst", "maybe"],
    );
    const warm = await projectLibraryPartitionV1(
      after.dependencies,
      after.files,
      library,
      undefined,
      undefined,
      compiled,
    );
    expect(warm.compiled).not.toBe(compiled);
    expect(warm.partition.exclusions.map((row) => row.specifier)).not.toContain("karst/icons/b");
    expect(encodeLibraryPartition(await cold(after))).toEqual(
      encodeLibraryPartition(warm.partition),
    );
  });
});
