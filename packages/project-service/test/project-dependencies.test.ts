import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectSourceContentId } from "@karst/atlas";
import { sha384Sri } from "@karst/crypto";
import { encodeVendorLock } from "@karst/dependencies/vendor";
import { SOLID_ECOSYSTEM, RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import { DependencyRefusal } from "@karst/dependencies/diagnostics";
import { memoryFileStore } from "@karst/dependencies/files";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createAcceptedProjectHistory } from "../../authoring/src/accepted-project-history/history.js";
import { SqliteAcceptedHistoryStore } from "../../authoring/src/accepted-project-history/sqlite-store.js";
import {
  historyDependencyDerivations,
  type DependencyDerivationStore,
} from "../src/dependency-derivation.js";
import {
  dependencyContentIds,
  identifyDependencyFiles,
  readProjectDependencyFiles,
  type IdentifiedDependencyFilesV1,
} from "../src/dependency-files.js";
import { installAcceptedDependencyFiles } from "../src/dependency-transaction.js";
import { installedProgramDependencies } from "../src/program-assembly.js";

// Pass-through, counted: the content-id hashes a start performs.
vi.mock("@karst/atlas", async (importOriginal) => {
  const atlas = await importOriginal<typeof import("@karst/atlas")>();
  return { ...atlas, projectSourceContentId: vi.fn(atlas.projectSourceContentId) };
});
// Pass-through, counted: the vendored-file checks a read performs.
vi.mock("@karst/crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("@karst/crypto")>();
  return { ...crypto, sha384Sri: vi.fn(crypto.sha384Sri) };
});

import {
  bareImportRuleOf,
  clientImageIdOf,
  readProjectDependencies,
  readProjectDependenciesOf,
  runningReleaseDependencies,
  runtimeOnlyPackagesOf,
  startDependencyReader,
} from "../src/project-dependencies.js";
import { RELEASE_DIRECT_PACKAGES } from "../src/release-direct-packages.js";
import type { ReleaseMetadataV1 } from "../src/running-release.js";
import { writeProjectDependencies } from "./project-dependencies-fixture.js";

const SOLID = RELEASE_DIRECT_PACKAGES["solid-js"]!;
const LOCAL_KARST = "file:.karst-release/karst.tgz";
const PIN = { parent: "solid-js", parentVersion: SOLID, dependency: "seroval", version: "1.3.0" };

function metadata(
  pins: readonly object[] = [PIN],
  digest = `b3:${"1".repeat(32)}`,
): ReleaseMetadataV1 {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ version: "0.1.0", libraryPartition: { pins } }),
  );
  return { path: "/release/release-metadata.json", bytes, digest: digest as `b3:${string}` };
}

const MANIFEST = {
  name: "project",
  version: "0.0.0",
  scripts: { start: "karst start" },
  dependencies: { ...RELEASE_DIRECT_PACKAGES, karst: LOCAL_KARST },
};

/** The lock a created npm project holds for the release packages and one closure pin. */
function npmLock(versions: Readonly<Record<string, string>> = {}): string {
  const registry = (name: string, version: string) => ({
    version,
    resolved: `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`,
    integrity: `sha512-${name}-${version}`,
  });
  const packages: Record<string, object> = {
    "": { name: "project", version: "0.0.0", dependencies: MANIFEST.dependencies },
  };
  for (const [name, version] of Object.entries(RELEASE_DIRECT_PACKAGES)) {
    packages[`node_modules/${name}`] = registry(name, versions[name] ?? version);
  }
  packages["node_modules/solid-js"] = {
    ...registry("solid-js", versions["solid-js"] ?? SOLID),
    dependencies: { seroval: "^1.0.0" },
  };
  packages["node_modules/seroval"] = registry("seroval", versions.seroval ?? "1.3.0");
  packages["node_modules/karst"] = {
    version: "0.1.0",
    resolved: LOCAL_KARST,
    integrity: "sha512-karst",
  };
  return JSON.stringify({ name: "project", version: "0.0.0", lockfileVersion: 3, packages });
}

const ROOT = "/project";
const read = (files: Record<string, string>, release = runningReleaseDependencies(metadata())) =>
  readProjectDependencies({
    files: memoryFileStore(
      Object.fromEntries(
        Object.entries(files).map(([path, content]) => [`${ROOT}/${path}`, content]),
      ),
    ),
    root: ROOT,
    release,
  });
const refusal = async (pending: Promise<unknown>) => {
  const error = await pending.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(DependencyRefusal);
  return (error as DependencyRefusal).diagnostic;
};

describe("project dependency state", () => {
  const roots: string[] = [];
  afterAll(async () => {
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  });

  test("the running release's packages come from its metadata and the direct release packages", () => {
    const release = runningReleaseDependencies(metadata())!;
    expect(release.digest).toBe(`b3:${"1".repeat(32)}`);
    expect(release.packages.packages).toEqual({ ...RELEASE_DIRECT_PACKAGES, karst: "0.1.0" });
    expect(release.packages.pins).toEqual([PIN]);
    expect(release.packages.patches).toEqual(
      RELEASE_PATCHES.map(({ name, version }) => ({ name, version })),
    );
    expect(runningReleaseDependencies(undefined)).toBeNull();
    const broken = {
      ...metadata(),
      bytes: new TextEncoder().encode(JSON.stringify({ version: "0.1.0" })),
    };
    expect(() => runningReleaseDependencies(broken)).toThrow(/library partition pins/u);
  });

  test("a created project's files pass the release check", async () => {
    const state = await read({
      "package.json": JSON.stringify(MANIFEST),
      "package-lock.json": npmLock(),
    });
    expect(state.root).toBe(ROOT);
    expect(state.manifest.dependencies).toEqual(MANIFEST.dependencies);
    expect(state.lockfile()?.manager).toBe("npm");
    expect(state.release?.packages.packages.karst).toBe("0.1.0");
    expect(state.releasePackageNames.has("seroval")).toBe(true);
    expect(Object.isFrozen(state)).toBe(true);
  });

  test("refusals: release package mismatch, broken closure pin, both lockfiles", async () => {
    const files = {
      "package.json": JSON.stringify(MANIFEST),
      "package-lock.json": npmLock({ "solid-js": "0.0.1" }),
    };
    expect(await refusal(read(files))).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: { package: "solid-js", reason: "version" },
    });
    expect(
      await refusal(read({ ...files, "package-lock.json": npmLock({ seroval: "1.4.0" }) })),
    ).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: { package: "seroval", reason: "pin" },
    });
    expect(
      await refusal(read({ ...files, "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" })),
    ).toMatchObject({ code: "KST_MULTIPLE_LOCKFILES" });
  });

  test("Lucide is a direct release package at the catalog version: held by the release check, imported undeclared", async () => {
    const lucide = SOLID_ECOSYSTEM["@lucide/solid"];
    expect(RELEASE_DIRECT_PACKAGES["@lucide/solid"]).toBe(lucide);
    const files = { "package.json": JSON.stringify(MANIFEST), "package-lock.json": npmLock() };
    expect((await read(files)).release?.packages.packages["@lucide/solid"]).toBe(lucide);
    expect(
      await refusal(
        read({ ...files, "package-lock.json": npmLock({ "@lucide/solid": "1.58.0" }) }),
      ),
    ).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: { package: "@lucide/solid", reason: "version" },
    });
    // An icon subpath is a release import even where the manifest does not declare the package.
    const undeclared = Object.fromEntries(
      Object.entries(MANIFEST.dependencies).filter(([name]) => name !== "@lucide/solid"),
    );
    const rule = bareImportRuleOf(
      await read({
        "package.json": JSON.stringify({ ...MANIFEST, dependencies: undeclared }),
        "package-lock.json": npmLock(),
      }),
    );
    expect(rule("@lucide/solid/icons/bell")).toBeNull();
    expect(rule("@lucide/solid")).toBeNull();
  });

  test("karstbox's lowered starter packages join the release check, not import admission", async () => {
    // Without a closure pin, only the image's lowered copy makes `seroval` a checked package.
    const lowered = runningReleaseDependencies(metadata([]), { seroval: "1.3.0" })!;
    expect(lowered.checked.packages).toEqual({
      seroval: "1.3.0",
      ...RELEASE_DIRECT_PACKAGES,
      karst: "0.1.0",
    });
    expect(lowered.packages.packages).toEqual({ ...RELEASE_DIRECT_PACKAGES, karst: "0.1.0" });
    const files = { "package.json": JSON.stringify(MANIFEST), "package-lock.json": npmLock() };
    const state = await read(files, lowered);
    expect(state).toMatchObject({ release: lowered });
    // Not a release package for imports: undeclared it is refused, and eject keeps it the project's.
    expect(state.releasePackageNames.has("seroval")).toBe(false);
    // A change that moves a lowered package refuses as a release package would.
    expect(
      await refusal(
        read({ ...files, "package-lock.json": npmLock({ seroval: "1.4.0" }) }, lowered),
      ),
    ).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: { package: "seroval", reason: "version" },
    });
    expect(() => runningReleaseDependencies(metadata(), { "solid-js": "0.0.1" })).toThrow(
      /lowers solid-js@0\.0\.1/u,
    );
  });

  test("a source checkout reads without a release check; no dependency files read as empty", async () => {
    const files = {
      "package.json": JSON.stringify(MANIFEST),
      "package-lock.json": npmLock({ "solid-js": "0.0.1" }),
    };
    const source = await read(files, null);
    expect(source.release).toBeNull();
    expect(source.releasePackageNames).toEqual(
      new Set([...Object.keys(RELEASE_DIRECT_PACKAGES), "karst"]),
    );
    const empty = await read({}, null);
    expect(empty.lockfile()).toBeNull();
    expect(empty.manifest.dependencies).toEqual({});
    expect((await read({})).lockfile()).toBeNull();
  });

  test("source mode: a project's own packages read beside the runtime authority's, on a source start only", async () => {
    const own = {
      name: "project",
      version: "0.0.0",
      lockfileVersion: 3,
      packages: {
        "": { name: "project", version: "0.0.0", dependencies: { three: "0.183.2" } },
        "node_modules/three": { version: "0.183.2", integrity: "sha512-three" },
        "node_modules/seroval": { version: "1.5.0", integrity: "sha512-seroval-own" },
      },
    };
    const sourceRead = (
      runtimeLock: string,
      release = null as ReturnType<typeof metadata> | null,
    ) =>
      readProjectDependencies({
        files: memoryFileStore({
          [`${ROOT}/package.json`]: JSON.stringify({ dependencies: { three: "0.183.2" } }),
          [`${ROOT}/package-lock.json`]: JSON.stringify(own),
        }),
        root: ROOT,
        release: release === null ? null : runningReleaseDependencies(release),
        sourceRuntimeLock: new TextEncoder().encode(runtimeLock),
      });
    const state = await sourceRead(npmLock());
    const lock = state.lockfile()!;
    // The authority's karst and release packages, the project's packages, the project's row over a shared one.
    expect(lock.root).toMatchObject({
      karst: "node_modules/karst",
      "solid-js": "node_modules/solid-js",
      three: "node_modules/three",
    });
    expect(lock.instances.get("node_modules/seroval")?.version).toBe("1.5.0");
    expect(state.manifest.dependencies).toEqual({ three: "0.183.2" });
    // A release project declares what it imports: an authority package it does not declare refuses.
    const rule = bareImportRuleOf(state);
    expect(rule("three")).toBeNull();
    expect(rule("solid-js")).toBeNull();
    expect(rule("seroval")).toMatchObject({
      code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
      params: { reason: "transitive-only" },
    });
    // A restart over the same runtime reads the same identity; another runtime lock another.
    expect((await sourceRead(npmLock())).identity).toBe(state.identity);
    expect((await sourceRead(npmLock({ "solid-js": "0.0.1" }))).identity).not.toBe(state.identity);
    await expect(sourceRead(npmLock(), metadata())).rejects.toThrow(/only without a release/u);
  });

  test("an https tarball dependency reads with its integrity and is importable; without one it refuses KST_DEPENDENCY_SOURCE_UNSUPPORTED", async () => {
    const url = "https://pkg.pr.new/solid-three@dcd9e3d";
    const files = (row: object) => {
      const lock = JSON.parse(npmLock()) as { packages: Record<string, Record<string, unknown>> };
      lock.packages[""]!.dependencies = { ...MANIFEST.dependencies, "solid-three": url };
      lock.packages["node_modules/solid-three"] = {
        version: "0.3.0-next.12",
        resolved: url,
        ...row,
      };
      return {
        "package.json": JSON.stringify({
          ...MANIFEST,
          dependencies: { ...MANIFEST.dependencies, "solid-three": url },
        }),
        "package-lock.json": JSON.stringify(lock),
      };
    };
    const state = await read(files({ integrity: "sha512-solid-three" }));
    expect(state.lockfile()!.instances.get("node_modules/solid-three")).toMatchObject({
      version: "0.3.0-next.12",
      resolved: url,
      integrity: "sha512-solid-three",
    });
    expect(bareImportRuleOf(state)("solid-three")).toBeNull();
    expect(await refusal(read(files({})))).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "solid-three", specifier: url, reason: "no-integrity" },
    });
  });

  test("server code imports a direct dependency or a release package; a transitive-only package refuses KST_IMPORT_NOT_DIRECT_DEPENDENCY", async () => {
    const manifest = { ...MANIFEST, dependencies: { ...MANIFEST.dependencies, octokit: "^4.0.0" } };
    // A source checkout: seroval is only solid-js's dependency, not a release closure pin.
    const state = await read(
      { "package.json": JSON.stringify(manifest), "package-lock.json": npmLock() },
      null,
    );
    const rule = bareImportRuleOf(state);
    // A declared direct dependency comes from the project; a release package from the runtime.
    expect(rule("octokit")).toBeNull();
    expect(rule("@solidjs/router")).toBeNull();
    // Of `karst`'s entries a server loads only the catalog's helpers: a relaxed program's server
    // code may import them; publication refuses the others (KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE).
    expect(rule("karst/catalog/logic")).toBeNull();
    const programs = installedProgramDependencies(state);
    expect(programs.dependsOn("karst/catalog/logic", "server", "relaxed")).toBe(true);
    expect(programs.dependsOn("karst/catalog/logic", "server", "strict")).toBe(false);
    expect(programs.dependsOn("karst/catalog", "server", "relaxed")).toBe(false);
    expect(rule("seroval/subpath")).toEqual({
      code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
      fault: "user",
      params: { specifier: "seroval/subpath", package: "seroval", reason: "transitive-only" },
      repair: {
        id: "add-direct-dependency",
        params: { package: "seroval", specifier: "seroval/subpath" },
      },
    });
    expect(rule("left-pad")).toMatchObject({
      code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
      params: { reason: "not-installed" },
    });
  });

  test("server packages link from the runtime unless the project declares them; release packages always do", () => {
    const manifest = {
      dependencies: { "solid-js": SOLID, "@kobalte/core": "^0.13.0", zod: "^3.0.0" },
      devDependencies: {},
      optionalDependencies: {},
      peerDependencies: {},
      overrides: null,
      packageManager: null,
    };
    const releasePackageNames = new Set([
      ...Object.keys(RELEASE_DIRECT_PACKAGES),
      "karst",
      "@kobalte/core",
      "seroval",
    ]);
    expect(runtimeOnlyPackagesOf({ manifest, releasePackageNames })).toEqual(
      [...Object.keys(RELEASE_DIRECT_PACKAGES), "seroval", "karst"].sort(),
    );
  });

  test("identity follows the lockfile, the vendor lock and the release, not scripts", async () => {
    const files = { "package.json": JSON.stringify(MANIFEST), "package-lock.json": npmLock() };
    const base = (await read(files)).identity;
    expect(
      (await read({ ...files, "package.json": JSON.stringify({ ...MANIFEST, scripts: {} }) }))
        .identity,
    ).toBe(base);
    expect((await read({ ...files, "package-lock.json": `${npmLock()}\n` })).identity).not.toBe(
      base,
    );
    expect(
      (
        await read({
          ...files,
          ".karst/vendor/lock.json": JSON.stringify({ lockfileVersion: 1, modules: {} }),
        })
      ).identity,
    ).not.toBe(base);
    expect(
      (await read(files, runningReleaseDependencies(metadata([PIN], `b3:${"2".repeat(32)}`))))
        .identity,
    ).not.toBe(base);
    expect((await read(files, null)).identity).not.toBe(base);
  });

  test("the test builder writes the files to disk and reads them as a start does", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-project-dependencies-"));
    roots.push(root);
    const state = await writeProjectDependencies(root, {
      manifest: MANIFEST,
      npmLock: npmLock(),
      files: { "node_modules/seroval/package.json": '{"name":"seroval","version":"1.3.0"}' },
      release: runningReleaseDependencies(metadata()),
    });
    expect(state.root).toBe(root);
    expect(state.lockfile()?.instances.get("node_modules/seroval")?.version).toBe("1.3.0");
    expect(state.identity).toBe(
      (
        await read({
          "package.json": `${JSON.stringify(MANIFEST, null, 2)}\n`,
          "package-lock.json": npmLock(),
        })
      ).identity,
    );
  });

  test("the dependency state of captured file bytes is the state of the folder that held them", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-project-dependencies-"));
    roots.push(root);
    const release = runningReleaseDependencies(metadata());
    const state = await writeProjectDependencies(root, {
      manifest: MANIFEST,
      npmLock: npmLock(),
      release,
    });
    const files = await readProjectDependencyFiles(root);
    expect((await readProjectDependenciesOf(root, files, release)).identity).toBe(state.identity);
    const unlocked = await readProjectDependenciesOf(
      root,
      files.filter((file) => file.path !== "package-lock.json"),
      release,
    );
    expect(unlocked.lockfile()).toBeNull();
    expect(unlocked).toMatchObject({ styleNatives: null, installedPackageNames: new Set() });
  });
});

describe("dependency identity keys", () => {
  test("the client image id names the dependency identity beside the module hashes", () => {
    const modules = [{ hash: `b3:${"a".repeat(32)}` }, { hash: `b3:${"b".repeat(32)}` }];
    const first = clientImageIdOf(`b3:${"1".repeat(64)}`, modules);
    expect(clientImageIdOf(`b3:${"1".repeat(64)}`, modules)).toBe(first);
    // A version-only edit under the same import roster can leave every built module equal.
    expect(clientImageIdOf(`b3:${"2".repeat(64)}`, modules)).not.toBe(first);
    expect(clientImageIdOf(`b3:${"1".repeat(64)}`, modules.slice(0, 1))).not.toBe(first);
  });

  test("the bare import rule carries the dependency identity", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-rule-identity-"));
    try {
      const dependencies = await writeProjectDependencies(root, {
        manifest: MANIFEST,
        npmLock: npmLock(),
      });
      expect(bareImportRuleOf(dependencies).identity).toBe(dependencies.identity);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("stored dependency derivation", () => {
  let parses = 0;
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  beforeEach(() => {
    parses = 0;
    global.__karstWorkSinkV1 = {
      count: () => undefined,
      span: (name: string) => {
        if (name === "dependencies.lockfile-parse") parses += 1;
      },
      mark: () => undefined,
    };
  });
  afterEach(() => {
    delete global.__karstWorkSinkV1;
  });
  /** A history's store: one retained row, as `writeDependencyDerivation` keeps. */
  const memoryStore = () => {
    const rows = new Map<string, Uint8Array>();
    const writes: string[] = [];
    const store: DependencyDerivationStore = {
      read: async (identity) => rows.get(identity),
      write: async (identity, bytes) => {
        rows.clear();
        rows.set(identity, bytes);
        writes.push(identity);
      },
    };
    return { store, rows, writes };
  };
  const encode = (text: string) => new TextEncoder().encode(text);
  const rows = (lock: string) => [
    { path: "package.json", bytes: encode(JSON.stringify(MANIFEST)) },
    { path: "package-lock.json", bytes: encode(lock) },
  ];
  // Without a closure pin `seroval` is no release package, so it is transitive-only.
  const release = runningReleaseDependencies(metadata([]));

  test("a start with a stored derivation for its identity parses nothing and skips the release check; an edit's consumers parse nothing", async () => {
    const { store, writes } = memoryStore();
    const parsed = await readProjectDependenciesOf(ROOT, rows(npmLock()), release);
    expect(parses).toBe(1);
    // Only a start without a store asks to keep the encoded derivation, for the history the
    // session creates; any other read encodes none.
    expect(parsed.unstoredDerivation).toBeUndefined();
    const kept = await readProjectDependenciesOf(ROOT, rows(npmLock()), release, {
      keepDerivation: true,
    });
    expect(kept.unstoredDerivation).toBeInstanceOf(Uint8Array);
    expect(parses).toBe(2);
    parses = 0;

    const first = await readProjectDependenciesOf(ROOT, rows(npmLock()), release, {
      derivations: store,
    });
    expect(parses).toBe(1);
    expect(writes).toEqual([first.identity]);
    expect(first.unstoredDerivation).toBeUndefined();

    // Restart on the same bytes and release.
    const restarted = await readProjectDependenciesOf(ROOT, rows(npmLock()), release, {
      derivations: store,
    });
    expect(parses).toBe(1);
    expect(writes).toHaveLength(1);
    expect(restarted.identity).toBe(parsed.identity);
    expect(restarted.installedPackageNames).toEqual(parsed.installedPackageNames);
    expect(restarted.installedPackageNames.has("seroval")).toBe(true);
    expect(restarted.styleNatives).toEqual(parsed.styleNatives);

    // An ordinary edit's consumers: bare import admission and program dependencies.
    const rule = bareImportRuleOf(restarted);
    expect(rule("seroval")).toMatchObject({ params: { reason: "transitive-only" } });
    expect(rule("left-pad")).toMatchObject({ params: { reason: "not-installed" } });
    const programs = installedProgramDependencies(restarted);
    expect(programs.dependsOn("solid-js", "client", "relaxed")).toBe(true);
    expect(programs.dependsOn("seroval", "server", "strict")).toBe(false);
    expect(parses).toBe(1);

    // A rare consumer parses once for this dependency state.
    expect(restarted.lockfile()).toEqual(parsed.lockfile());
    expect(restarted.lockfile()).toBe(restarted.lockfile());
    expect(parses).toBe(2);
  });

  test("a changed lockfile parses and stores; stored bytes that do not decode parse", async () => {
    const { store, rows: stored, writes } = memoryStore();
    const before = await readProjectDependenciesOf(ROOT, rows(npmLock()), release, {
      derivations: store,
    });
    const changed = await readProjectDependenciesOf(
      ROOT,
      rows(npmLock().replace("sha512-seroval-1.3.0", "sha512-seroval-other")),
      release,
      { derivations: store },
    );
    expect(parses).toBe(2);
    expect(changed.identity).not.toBe(before.identity);
    expect(writes).toEqual([before.identity, changed.identity]);

    stored.set(changed.identity, encode("not a derivation"));
    const reparsed = await readProjectDependenciesOf(
      ROOT,
      rows(npmLock().replace("sha512-seroval-1.3.0", "sha512-seroval-other")),
      release,
      { derivations: store },
    );
    expect(parses).toBe(3);
    expect(reparsed.installedPackageNames).toEqual(changed.installedPackageNames);
    expect(writes).toHaveLength(3);
  });

  test("another release reruns the release check on the same bytes, and a refused check stores nothing", async () => {
    const { store, writes } = memoryStore();
    const passed = await readProjectDependenciesOf(ROOT, rows(npmLock()), release, {
      derivations: store,
    });
    expect(parses).toBe(1);

    // A new release digest is a new identity: these bytes parse and are checked again.
    const pinned = runningReleaseDependencies(
      metadata([{ ...PIN, version: "1.4.0" }], `b3:${"2".repeat(32)}`),
    );
    expect(
      await refusal(
        readProjectDependenciesOf(ROOT, rows(npmLock()), pinned, { derivations: store }),
      ),
    ).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: { package: "seroval", reason: "pin" },
    });
    expect(parses).toBe(2);
    expect(writes).toEqual([passed.identity]);

    // Same digest, other checked packages (a karstbox image's lowered copy): the stored verdict
    // is not for this check, so it runs and refuses.
    const lowered = runningReleaseDependencies(metadata([]), { seroval: "9.9.9" });
    expect(
      await refusal(
        readProjectDependenciesOf(ROOT, rows(npmLock()), lowered, { derivations: store }),
      ),
    ).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: { package: "seroval", reason: "version" },
    });
    expect(parses).toBe(3);
    expect(writes).toEqual([passed.identity]);
  });

  test("a stored derivation stands for the vendored-file check; a changed vendored file reruns it", async () => {
    const { store } = memoryStore();
    const url = "https://example.com/a.js";
    const vendorLock = encodeVendorLock({
      modules: new Map([
        [
          url,
          {
            path: "example.com/a.js",
            integrity: sha384Sri(encode("export const a = 1;\n")),
            file: sha384Sri(encode("export const a = 1;\n")),
          },
        ],
      ]),
    });
    const V1 = "export const a = 1;\n";
    const files = (vendored: string, lock = npmLock()) => [
      ...rows(lock),
      { path: ".karst/vendor/lock.json", bytes: vendorLock },
      { path: ".karst/vendor/example.com/a.js", bytes: encode(vendored) },
    ];
    const checks = vi.mocked(sha384Sri);
    const hashes = vi.mocked(projectSourceContentId);
    const counts = () => ({
      parses,
      checks: checks.mock.calls.length,
      hashes: hashes.mock.calls.length,
    });
    const clear = () => {
      parses = 0;
      checks.mockClear();
      hashes.mockClear();
    };
    // The ids a service keeps across its reads (`dependencyContentIds`).
    const ids = dependencyContentIds();
    const read = (vendored: string, lock = npmLock()) =>
      readProjectDependenciesOf(ROOT, files(vendored, lock), release, {
        contentIds: ids,
        derivations: store,
      });
    clear();
    await read(V1);
    // The lockfile, the vendor lock and the vendored file each hash once; the check runs once.
    expect(counts()).toEqual({ parses: 1, checks: 1, hashes: 3 });

    // Restart with the ids accepted history names: no parse, no vendored check, no hash.
    const known = files(V1);
    const history = new Map(
      await Promise.all(
        known.map(async (file) => [file.path, await projectSourceContentId(file.bytes)] as const),
      ),
    );
    clear();
    await readProjectDependenciesOf(ROOT, files(V1), release, {
      contentIds: dependencyContentIds({ files: known, contentIds: history }),
      derivations: store,
    });
    expect(counts()).toEqual({ parses: 0, checks: 0, hashes: 0 });

    // A transaction's candidate with another lockfile: only that file hashes; the identity is
    // new, so the lockfile parses and the vendored file is checked again.
    clear();
    await read(V1, npmLock().replace("sha512-seroval-1.3.0", "sha512-seroval-other"));
    expect(counts()).toEqual({ parses: 1, checks: 1, hashes: 1 });

    // An edited vendored file is another identity: the check runs and refuses. The original
    // lockfile is still known, so only the edited file hashes.
    clear();
    expect(await refusal(read("export const a = 2;\n"))).toMatchObject({
      code: "KST_VENDORED_FILE_MISMATCH",
      params: { url, reason: "changed" },
    });
    expect(counts()).toEqual({ parses: 1, checks: 1, hashes: 1 });
  });

  test("a restart over unchanged files and release parses no lockfile and hashes no dependency file", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-dependency-restart-"));
    try {
      // `karst create`'s pair: the archive, and the lock entry naming it by its integrity.
      const archive = new TextEncoder().encode("release archive");
      await mkdir(join(root, ".karst-release"));
      await writeFile(join(root, ".karst-release/karst.tgz"), archive);
      await writeProjectDependencies(root, {
        manifest: MANIFEST,
        npmLock: npmLock().replace(
          "sha512-karst",
          `sha512-${createHash("sha512").update(archive).digest("base64")}`,
        ),
      });
      await mkdir(join(root, "node_modules"));
      const historyRoot = join(root, ".karst", "history");
      SqliteAcceptedHistoryStore.create(historyRoot, {
        sessionId: "dependency-restart",
        walEpoch: "epoch",
        mode: "offline",
      }).close();
      // The head's files with the ids its loaded tree names (`loadHeadDependencyFiles`).
      const head = await identifyDependencyFiles(await readProjectDependencyFiles(root));
      let runs = 0;
      // The start: install the head's files, then read their state, on the service's history
      // (none before the session first creates it).
      const start = async (accepted: IdentifiedDependencyFilesV1, withHistory = true) => {
        const history = createAcceptedProjectHistory({
          store: SqliteAcceptedHistoryStore.open(historyRoot),
        });
        try {
          const read = startDependencyReader(
            root,
            release,
            withHistory ? historyDependencyDerivations(history) : undefined,
            dependencyContentIds(),
          );
          const state = await read(
            await installAcceptedDependencyFiles({
              root,
              accepted,
              runManager: async () => {
                runs += 1;
              },
              check: read,
            }),
          );
          // The session's fresh opening stores what a start without a history kept.
          if (state.unstoredDerivation !== undefined)
            await history.writeDependencyDerivation(state.identity, state.unstoredDerivation);
          return state;
        } finally {
          await history.close();
        }
      };
      const hashes = vi.mocked(projectSourceContentId);
      hashes.mockClear();
      parses = 0;
      // First start, before any history: no install record yet, so the files install; the
      // check parses once, the read after the install takes its state, and the derivation is kept
      // for the history the session creates.
      const first = await start(head, false);
      expect({ runs, parses, hashes: hashes.mock.calls.length }).toEqual({
        runs: 1,
        parses: 1,
        hashes: 0,
      });
      expect(first.unstoredDerivation).toBeInstanceOf(Uint8Array);

      parses = 0;
      const restarted = await start(head);
      expect({ runs, parses, hashes: hashes.mock.calls.length }).toEqual({
        runs: 1,
        parses: 0,
        hashes: 0,
      });
      expect(restarted.identity).toBe(first.identity);
      expect(restarted.installedPackageNames).toEqual(first.installedPackageNames);
      // An ordinary edit's consumers after the restart parse nothing.
      expect(bareImportRuleOf(restarted)("seroval")).toMatchObject({
        params: { reason: "transitive-only" },
      });
      expect(
        installedProgramDependencies(restarted).dependsOn("solid-js", "client", "relaxed"),
      ).toBe(true);
      expect(parses).toBe(0);

      // A changed release digest is another identity: the restart parses and checks again.
      const next = runningReleaseDependencies(metadata([], `b3:${"3".repeat(32)}`));
      const history = createAcceptedProjectHistory({
        store: SqliteAcceptedHistoryStore.open(historyRoot),
      });
      try {
        const derivations = historyDependencyDerivations(history);
        await readProjectDependenciesOf(root, head.files, next, {
          contentIds: dependencyContentIds(head),
          derivations,
        });
        expect(parses).toBe(1);
        await readProjectDependenciesOf(root, head.files, next, {
          contentIds: dependencyContentIds(head),
          derivations,
        });
        expect(parses).toBe(1);
      } finally {
        await history.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
