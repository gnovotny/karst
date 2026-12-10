import { describe, expect, test } from "vitest";

import { DependencyRefusal, type DependencyDiagnostic } from "../src/diagnostics.js";
import { bindingIdentity, dependencyIdentity } from "../src/identity.js";
import {
  parseLockfile,
  parseProjectManifest,
  type Lockfile,
  type LockfileFiles,
} from "../src/lockfile.js";
import {
  checkBareImport,
  installedPackageNames,
  checkReleasePackages,
  releasePackageNames,
  type ReleasePackages,
} from "../src/release.js";

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text);
const LOCAL = "file:.karst-release/karst.tgz";

const MANIFEST = {
  name: "app",
  version: "0.0.0",
  scripts: { start: "karst start" },
  dependencies: { "@s/e": "^1.0.0", a: "^1.0.0", "solid-js": "2.0.0", karst: LOCAL },
  devDependencies: { d: "^1.0.0" },
  optionalDependencies: { fsevents: "^2.3.0" },
};
const manifestBytes = (value: object = MANIFEST) => bytes(JSON.stringify(value, null, 2));

type NpmRows = Record<string, Record<string, unknown>>;
const NPM_ROWS: NpmRows = {
  "": {
    name: "app",
    version: "0.0.0",
    dependencies: MANIFEST.dependencies,
    devDependencies: MANIFEST.devDependencies,
    optionalDependencies: MANIFEST.optionalDependencies,
  },
  "node_modules/@s/e": { version: "1.0.0", integrity: "sha512-e1" },
  "node_modules/a": {
    version: "1.0.0",
    integrity: "sha512-a1",
    hasInstallScript: true,
    dependencies: { b: "^2.0.0", c: "^1.0.0" },
  },
  "node_modules/a/node_modules/b": {
    version: "2.0.0",
    integrity: "sha512-b2",
    dependencies: { c: "^1.0.0" },
  },
  "node_modules/b": { version: "1.0.0", integrity: "sha512-b1", dev: true },
  "node_modules/c": { version: "1.0.0", integrity: "sha512-c1" },
  "node_modules/d": {
    version: "1.0.0",
    integrity: "sha512-d1",
    dev: true,
    dependencies: { b: "^1.0.0" },
  },
  "node_modules/fsevents": {
    version: "2.3.3",
    integrity: "sha512-fse",
    optional: true,
    os: ["darwin"],
  },
  "node_modules/seroval": { version: "1.1.0", integrity: "sha512-seroval" },
  "node_modules/solid-js": {
    version: "2.0.0",
    integrity: "sha512-solid",
    dependencies: { seroval: "^1.0.0" },
  },
  "node_modules/karst": {
    version: "0.1.0",
    resolved: LOCAL,
    integrity: "sha512-karst",
    peerDependencies: { "solid-js": "2.0.0" },
  },
};
const npmBytes = (rows: NpmRows = NPM_ROWS, lockfileVersion: unknown = 3) =>
  bytes(
    JSON.stringify(
      { name: "app", version: "0.0.0", lockfileVersion, requires: true, packages: rows },
      null,
      2,
    ),
  );
const npmWith = (change: (rows: NpmRows) => void): Uint8Array => {
  const rows = structuredClone(NPM_ROWS);
  change(rows);
  return npmBytes(rows);
};

const PNPM_LOCK = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

patchedDependencies:
  solid-js@2.0.0:
    hash: abc123
    path: patches/solid-js@2.0.0.patch

importers:

  .:
    dependencies:
      '@s/e':
        specifier: ^1.0.0
        version: 1.0.0
      a:
        specifier: ^1.0.0
        version: 1.0.0
      solid-js:
        specifier: 2.0.0
        version: 2.0.0(patch_hash=abc123)
      karst:
        specifier: file:.karst-release/karst.tgz
        version: file:.karst-release/karst.tgz(solid-js@2.0.0(patch_hash=abc123))
    devDependencies:
      d:
        specifier: ^1.0.0
        version: 1.0.0
    optionalDependencies:
      fsevents:
        specifier: ^2.3.0
        version: 2.3.3

packages:

  '@s/e@1.0.0':
    resolution: {integrity: sha512-e1}

  a@1.0.0:
    resolution: {integrity: sha512-a1}

  b@1.0.0:
    resolution: {integrity: sha512-b1}

  b@2.0.0:
    resolution: {integrity: sha512-b2}

  c@1.0.0:
    resolution: {integrity: sha512-c1}

  d@1.0.0:
    resolution: {integrity: sha512-d1}

  fsevents@2.3.3:
    resolution: {integrity: sha512-fse}
    os: [darwin]

  seroval@1.1.0:
    resolution: {integrity: sha512-seroval}

  solid-js@2.0.0:
    resolution: {integrity: sha512-solid}

  karst@file:.karst-release/karst.tgz:
    resolution: {integrity: sha512-karst, tarball: file:.karst-release/karst.tgz}
    version: 0.1.0
    peerDependencies:
      solid-js: 2.0.0

snapshots:

  '@s/e@1.0.0': {}

  a@1.0.0:
    dependencies:
      b: 2.0.0
      c: 1.0.0

  b@1.0.0: {}

  b@2.0.0:
    dependencies:
      c: 1.0.0

  c@1.0.0: {}

  d@1.0.0:
    dependencies:
      b: 1.0.0

  fsevents@2.3.3:
    optional: true

  seroval@1.1.0: {}

  solid-js@2.0.0(patch_hash=abc123):
    dependencies:
      seroval: 1.1.0

  karst@file:.karst-release/karst.tgz(solid-js@2.0.0(patch_hash=abc123)):
    dependencies:
      solid-js: 2.0.0(patch_hash=abc123)
`;
const pnpmWith = (from: string, to: string): Uint8Array => {
  if (!PNPM_LOCK.includes(from)) throw new Error(`fixture lacks ${from}`);
  return bytes(PNPM_LOCK.replace(from, to));
};

const RELEASE: ReleasePackages = {
  packages: { "solid-js": "2.0.0", karst: "0.1.0" },
  pins: [{ parent: "solid-js", parentVersion: "2.0.0", dependency: "seroval", version: "1.1.0" }],
  patches: [{ name: "solid-js", version: "2.0.0" }],
};

/** The real starter's pins: `event-listener` is a closure parent at two versions (release metadata 2026-10-18). */
const PRIMITIVES_LOCK = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      '@solid-primitives/focus':
        specifier: 1.0.0-next.4
        version: 1.0.0-next.4
      '@solid-primitives/keyboard':
        specifier: 2.0.0-next.5
        version: 2.0.0-next.5

packages:

  '@solid-primitives/event-listener@3.0.0-next.3':
    resolution: {integrity: sha512-el3}

  '@solid-primitives/event-listener@3.0.0-next.5':
    resolution: {integrity: sha512-el5}

  '@solid-primitives/focus@1.0.0-next.4':
    resolution: {integrity: sha512-focus}

  '@solid-primitives/keyboard@2.0.0-next.5':
    resolution: {integrity: sha512-keyboard}

  '@solid-primitives/utils@7.0.0-next.4':
    resolution: {integrity: sha512-utils4}

  '@solid-primitives/utils@7.0.0-next.5':
    resolution: {integrity: sha512-utils5}

snapshots:

  '@solid-primitives/event-listener@3.0.0-next.3':
    dependencies:
      '@solid-primitives/utils': 7.0.0-next.4

  '@solid-primitives/event-listener@3.0.0-next.5':
    dependencies:
      '@solid-primitives/utils': 7.0.0-next.4

  '@solid-primitives/focus@1.0.0-next.4':
    dependencies:
      '@solid-primitives/event-listener': 3.0.0-next.3
      '@solid-primitives/utils': 7.0.0-next.4

  '@solid-primitives/keyboard@2.0.0-next.5':
    dependencies:
      '@solid-primitives/event-listener': 3.0.0-next.5

  '@solid-primitives/utils@7.0.0-next.4': {}

  '@solid-primitives/utils@7.0.0-next.5': {}
`;
const PRIMITIVE_PINS: ReleasePackages["pins"] = [
  {
    parent: "@solid-primitives/event-listener",
    parentVersion: "3.0.0-next.3",
    dependency: "@solid-primitives/utils",
    version: "7.0.0-next.4",
  },
  {
    parent: "@solid-primitives/event-listener",
    parentVersion: "3.0.0-next.5",
    dependency: "@solid-primitives/utils",
    version: "7.0.0-next.4",
  },
  {
    parent: "@solid-primitives/focus",
    parentVersion: "1.0.0-next.4",
    dependency: "@solid-primitives/event-listener",
    version: "3.0.0-next.3",
  },
];

/** pnpm with `packageManager` set: the manager's own lock first, then the project's (real pnpm 12.3.4 output, trimmed). */
const TWO_DOCUMENT_LOCK = `---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}
    packageManagerDependencies:
      pnpm:
        specifier: 12.3.4
        version: 12.3.4

packages:

  pnpm@12.3.4:
    resolution: {integrity: sha512-pnpm}
    engines: {node: '>=18.*'}
    hasBin: true

snapshots:

  pnpm@12.3.4: {}

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      ms:
        specifier: 2.1.3
        version: 2.1.3

packages:

  ms@2.1.3:
    resolution: {integrity: sha512-ms}

snapshots:

  ms@2.1.3: {}
`;

const npm = (lock: Uint8Array = npmBytes()) => parseLockfile({ "package-lock.json": lock })!;
const pnpm = (lock: Uint8Array = bytes(PNPM_LOCK)) => parseLockfile({ "pnpm-lock.yaml": lock })!;

function refusal(run: () => unknown): DependencyDiagnostic {
  try {
    run();
  } catch (error) {
    if (error instanceof DependencyRefusal) return error.diagnostic;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** What a build of `name` reaches when every import follows a lock edge. */
function reached(lock: Lockfile, root: string) {
  const instances = new Set<string>();
  const edges: [string, string, string][] = [];
  for (const pending = [root]; pending.length > 0;) {
    const key = pending.pop()!;
    if (instances.has(key)) continue;
    instances.add(key);
    for (const [name, to] of Object.entries(lock.instances.get(key)!.dependencies)) {
      edges.push([key, name, to]);
      pending.push(to);
    }
  }
  return { root, instances: [...instances], edges };
}

const binding = (
  lock: Lockfile,
  specifier = "a",
  input: { library?: string; dev?: boolean } = {},
) =>
  bindingIdentity(lock, {
    specifier,
    ...reached(lock, lock.root[specifier.split("/")[0]!]!),
    library: input.library ?? "/library.js",
    dev: input.dev ?? false,
  });

describe("package-lock.json v3", () => {
  test("reads instances by location with Node lookup edges and the lock's flags", () => {
    const lock = npm();
    expect(lock.manager).toBe("npm");
    expect(lock.root).toEqual({
      "@s/e": "node_modules/@s/e",
      a: "node_modules/a",
      d: "node_modules/d",
      fsevents: "node_modules/fsevents",
      "solid-js": "node_modules/solid-js",
      karst: "node_modules/karst",
    });
    expect(lock.instances.get("node_modules/a")).toMatchObject({
      name: "a",
      version: "1.0.0",
      integrity: "sha512-a1",
      hasInstallScript: true,
      dev: false,
      dependencies: { b: "node_modules/a/node_modules/b", c: "node_modules/c" },
    });
    expect(lock.instances.get("node_modules/a/node_modules/b")).toMatchObject({
      name: "b",
      version: "2.0.0",
      dependencies: { c: "node_modules/c" },
    });
    expect(lock.instances.get("node_modules/b")).toMatchObject({
      dev: true,
      hasInstallScript: false,
    });
    expect(lock.instances.get("node_modules/fsevents")).toMatchObject({
      optional: true,
      os: ["darwin"],
      cpu: [],
    });
    expect(lock.instances.get("node_modules/karst")).toMatchObject({
      version: "0.1.0",
      resolved: LOCAL,
      peerDependencies: { "solid-js": "2.0.0" },
      dependencies: { "solid-js": "node_modules/solid-js" },
    });
  });

  test("refuses a lock missing a required edge", () => {
    expect(
      refusal(() =>
        npm(
          npmWith((rows) => {
            delete rows["node_modules/c"];
          }),
        ),
      ),
    ).toMatchObject({
      code: "KST_DEPENDENCY_FILE_MALFORMED",
      params: { file: "package-lock.json", reason: "lockfile-malformed" },
    });
  });
});

describe("pnpm-lock.yaml v9", () => {
  test("reads instances by snapshot key, peer and patch suffix included", () => {
    const lock = pnpm();
    expect(lock.manager).toBe("pnpm");
    const karst = "karst@file:.karst-release/karst.tgz(solid-js@2.0.0(patch_hash=abc123))";
    expect(lock.root).toEqual({
      "@s/e": "@s/e@1.0.0",
      a: "a@1.0.0",
      d: "d@1.0.0",
      fsevents: "fsevents@2.3.3",
      "solid-js": "solid-js@2.0.0(patch_hash=abc123)",
      karst,
    });
    expect(lock.instances.get("a@1.0.0")).toMatchObject({
      name: "a",
      version: "1.0.0",
      integrity: "sha512-a1",
      hasInstallScript: null,
      dev: false,
      dependencies: { b: "b@2.0.0", c: "c@1.0.0" },
    });
    expect(lock.instances.get("@s/e@1.0.0")).toMatchObject({ name: "@s/e", version: "1.0.0" });
    expect(lock.instances.get("b@1.0.0")).toMatchObject({ dev: true });
    expect(lock.instances.get("d@1.0.0")).toMatchObject({ dev: true });
    expect(lock.instances.get("fsevents@2.3.3")).toMatchObject({ optional: true, os: ["darwin"] });
    expect(lock.instances.get(karst)).toMatchObject({
      name: "karst",
      version: "0.1.0",
      resolved: LOCAL,
      dependencies: { "solid-js": "solid-js@2.0.0(patch_hash=abc123)" },
    });
    expect(lock.patches).toEqual(["solid-js@2.0.0"]);
  });

  test("reads the project's document of a two-document lock", () => {
    const lock = pnpm(bytes(TWO_DOCUMENT_LOCK));
    expect(lock.root).toEqual({ ms: "ms@2.1.3" });
    expect([...lock.instances.keys()]).toEqual(["ms@2.1.3"]);
  });

  test("refuses a workspace lock with other importers", () => {
    expect(
      refusal(() =>
        pnpm(pnpmWith("packages:\n", "  packages/x:\n    dependencies: {}\n\npackages:\n")),
      ),
    ).toMatchObject({
      code: "KST_DEPENDENCY_FILE_MALFORMED",
      params: { reason: "lockfile-workspace", detail: "importers[packages/x]" },
    });
  });

  test("refuses a dependency value with no snapshot", () => {
    expect(refusal(() => pnpm(pnpmWith("  c@1.0.0: {}\n", "")))).toMatchObject({
      code: "KST_DEPENDENCY_FILE_MALFORMED",
      params: { file: "pnpm-lock.yaml", reason: "lockfile-malformed" },
    });
  });
});

describe("refusals", () => {
  test("both lockfiles present", () => {
    const files: LockfileFiles = {
      "package-lock.json": npmBytes(),
      "pnpm-lock.yaml": bytes(PNPM_LOCK),
    };
    expect(refusal(() => parseLockfile(files))).toEqual({
      code: "KST_MULTIPLE_LOCKFILES",
      fault: "user",
      params: { lockfiles: ["package-lock.json", "pnpm-lock.yaml"] },
      repair: {
        id: "remove-lockfile",
        params: { lockfiles: ["package-lock.json", "pnpm-lock.yaml"] },
      },
    });
    expect(parseLockfile({})).toBeNull();
  });

  test("unsupported lockfile versions and malformed files", () => {
    expect(refusal(() => npm(npmBytes(NPM_ROWS, 2)))).toMatchObject({
      code: "KST_DEPENDENCY_FILE_MALFORMED",
      params: { file: "package-lock.json", reason: "lockfile-version", detail: "2" },
      repair: { id: "fix-dependency-file" },
    });
    expect(
      refusal(() => pnpm(pnpmWith("lockfileVersion: '9.0'", "lockfileVersion: '6.0'"))),
    ).toMatchObject({
      code: "KST_DEPENDENCY_FILE_MALFORMED",
      params: { reason: "lockfile-version", detail: "6.0" },
    });
    expect(refusal(() => npm(bytes("{")))).toMatchObject({
      code: "KST_DEPENDENCY_FILE_MALFORMED",
      params: { reason: "lockfile-malformed" },
    });
    expect(refusal(() => parseProjectManifest(bytes("[]")))).toMatchObject({
      code: "KST_DEPENDENCY_FILE_MALFORMED",
      params: { file: "package.json", reason: "manifest-malformed" },
    });
  });

  test("npm aliases in the manifest and in either lockfile", () => {
    expect(
      refusal(() => parseProjectManifest(manifestBytes({ dependencies: { x: "npm:y@^1.0.0" } }))),
    ).toEqual({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      fault: "user",
      params: {
        package: "x",
        specifier: "npm:y@^1.0.0",
        reason: "npm-alias",
        file: "package.json",
        entry: "dependencies.x",
      },
      repair: {
        id: "use-registry-dependency",
        params: { package: "x", specifier: "npm:y@^1.0.0", reason: "npm-alias" },
      },
    });
    expect(
      refusal(() =>
        npm(
          npmWith((rows) => {
            rows["node_modules/c"]!.name = "real-c";
          }),
        ),
      ),
    ).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "c", reason: "npm-alias", entry: "node_modules/c" },
    });
    expect(
      refusal(() => pnpm(pnpmWith("      b: 2.0.0\n", "      b: real-b@2.0.0\n"))),
    ).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "b", specifier: "npm:real-b@2.0.0", reason: "npm-alias" },
    });
  });

  test("file:, link: and git sources other than the release's karst archives", () => {
    const declared = (specifier: string) =>
      refusal(() => parseProjectManifest(manifestBytes({ dependencies: { x: specifier } }))).params;
    expect(declared("file:../x")).toMatchObject({ reason: "local" });
    expect(declared("link:../x")).toMatchObject({ reason: "local" });
    expect(declared("github:owner/x")).toMatchObject({ reason: "git" });
    expect(declared("owner/x#main")).toMatchObject({ reason: "git" });
    expect(declared("git+https://example.com/x.git")).toMatchObject({ reason: "git" });
    expect(
      refusal(() =>
        parseProjectManifest(manifestBytes({ dependencies: { karst: "file:./other.tgz" } })),
      ).params,
    ).toMatchObject({ package: "karst", reason: "local" });
    expect(parseProjectManifest(manifestBytes()).dependencies.karst).toBe(LOCAL);
    // A native export's karst: the runtime-only archive it embeds. Only `karst` takes either.
    const runtime = "file:.karst-release/karst-runtime.tgz";
    expect(
      parseProjectManifest(manifestBytes({ dependencies: { karst: runtime } })).dependencies.karst,
    ).toBe(runtime);
    expect(declared(runtime)).toMatchObject({ reason: "local" });

    expect(
      refusal(() =>
        npm(
          npmWith((rows) => {
            rows["node_modules/c"]!.resolved = "file:../c";
          }),
        ),
      ),
    ).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "c", reason: "local" },
    });
    // Real npm output for `"localpkg": "file:./localdir"`: the link row sorts after its target row.
    expect(
      refusal(() =>
        npm(
          npmWith((rows) => {
            rows["localdir"] = { name: "localpkg", version: "1.2.3" };
            rows["node_modules/localpkg"] = { resolved: "localdir", link: true };
          }),
        ),
      ),
    ).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "localpkg", specifier: "file:localdir", reason: "local" },
    });
    expect(
      refusal(() =>
        npm(
          npmWith((rows) => {
            rows["node_modules/c"]!.resolved = "git+ssh://git@github.com/o/c.git#abc";
          }),
        ),
      ),
    ).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "c", reason: "git" },
    });
    expect(
      refusal(() =>
        pnpm(
          pnpmWith(
            "        version: 1.0.0\n      solid-js:",
            "        version: link:../a\n      solid-js:",
          ),
        ),
      ),
    ).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "a", reason: "local" },
    });
    expect(
      refusal(() =>
        pnpm(
          pnpmWith(
            "    resolution: {integrity: sha512-c1}",
            "    resolution: {commit: abc, repo: https://github.com/o/c, type: git}",
          ),
        ),
      ),
    ).toMatchObject({
      code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      params: { package: "c", reason: "git" },
    });
  });

  test("an https tarball reads with its recorded integrity; http: and a tarball without one refuse", () => {
    // Real npm 11 and pnpm 12 output for `"t": "https://pkg.pr.new/t@abc1234"` (shape of
    // solid-three's PR build, 2026-11-17): the version is the archive's, not the URL's.
    const url = "https://pkg.pr.new/t@abc1234";
    expect(parseProjectManifest(manifestBytes({ dependencies: { t: url } })).dependencies.t).toBe(
      url,
    );
    const npmTarball = (row: Record<string, unknown>, specifier = url) =>
      npmWith((rows) => {
        rows[""]!.dependencies = { ...MANIFEST.dependencies, t: specifier };
        rows["node_modules/t"] = { version: "0.3.0-next.12", resolved: url, ...row };
      });
    expect(
      npm(npmTarball({ integrity: "sha512-t1" })).instances.get("node_modules/t"),
    ).toMatchObject({ name: "t", version: "0.3.0-next.12", resolved: url, integrity: "sha512-t1" });
    expect(refusal(() => npm(npmTarball({}))).params).toMatchObject({
      package: "t",
      specifier: url,
      reason: "no-integrity",
      entry: "node_modules/t",
    });

    const peer = "(solid-js@2.0.0(patch_hash=abc123))";
    const pnpmTarball = (resolution: string, specifier = url) =>
      bytes(
        `${PNPM_LOCK.replace(
          "    devDependencies:\n",
          `      t:\n        specifier: ${specifier}\n        version: ${url}${peer}\n    devDependencies:\n`,
        ).replace(
          "\nsnapshots:\n",
          `\n  t@${url}:\n    resolution: ${resolution}\n    version: 0.3.0-next.12\n` +
            "    peerDependencies:\n      solid-js: '*'\n\nsnapshots:\n",
        )}\n  t@${url}${peer}:\n    dependencies:\n      solid-js: 2.0.0(patch_hash=abc123)\n`,
      );
    const pnpmLock = pnpm(pnpmTarball(`{integrity: sha512-t1, tarball: ${url}}`));
    expect(pnpmLock.root.t).toBe(`t@${url}${peer}`);
    expect(pnpmLock.instances.get(`t@${url}${peer}`)).toMatchObject({
      name: "t",
      version: "0.3.0-next.12",
      resolved: url,
      integrity: "sha512-t1",
      dependencies: { "solid-js": "solid-js@2.0.0(patch_hash=abc123)" },
    });
    expect(refusal(() => pnpm(pnpmTarball(`{tarball: ${url}}`))).params).toMatchObject({
      package: "t",
      reason: "no-integrity",
      entry: `t@${url}`,
    });
    // The binding identity of a tarball instance names its integrity.
    const tarballBinding = (lock: Uint8Array) => binding(npm(lock), "t");
    expect(tarballBinding(npmTarball({ integrity: "sha512-t1" }))).not.toBe(
      tarballBinding(npmTarball({ integrity: "sha512-t2" })),
    );

    const insecure = "http://example.com/t-1.0.0.tgz";
    expect(
      refusal(() => parseProjectManifest(manifestBytes({ dependencies: { t: insecure } }))).params,
    ).toMatchObject({ package: "t", specifier: insecure, reason: "http" });
    expect(
      refusal(() => npm(npmTarball({ integrity: "sha512-t1" }, insecure))).params,
    ).toMatchObject({ package: "t", reason: "http", entry: 'packages[""].dependencies.t' });
    expect(
      refusal(() =>
        npm(
          npmWith((rows) => {
            rows["node_modules/c"]!.resolved = insecure;
          }),
        ),
      ).params,
    ).toMatchObject({ package: "c", reason: "http", entry: "node_modules/c" });
    expect(
      refusal(() => pnpm(pnpmTarball(`{integrity: sha512-t1, tarball: ${url}}`, insecure))).params,
    ).toMatchObject({ package: "t", reason: "http", entry: "importers[.].dependencies.t" });
    // The registry the caller names admits its own archives, `http:` included (a local registry).
    const local = npmWith((rows) => {
      rows["node_modules/c"]!.resolved = "http://127.0.0.1:4873/c/-/c-1.0.0.tgz";
      delete rows["node_modules/c"]!.integrity;
    });
    expect(
      parseLockfile({ "package-lock.json": local }, { registry: "http://127.0.0.1:4873/" }),
    ).not.toBeNull();
    // Real pnpm output for a GitHub dependency.
    expect(
      refusal(() =>
        pnpm(
          pnpmWith(
            "    resolution: {integrity: sha512-c1}",
            "    resolution: {gitHosted: true, integrity: sha512-c1, tarball: https://codeload.github.com/o/c/tar.gz/68e8cc7}",
          ),
        ),
      ).params,
    ).toMatchObject({ package: "c", reason: "git" });
  });

  test("release check: missing, second entry and moved version name both entries", () => {
    expect(checkReleasePackages(npm(), RELEASE)).toBeNull();
    expect(checkReleasePackages(pnpm(), RELEASE)).toBeNull();

    const nested = npmWith((rows) => {
      rows["node_modules/a/node_modules/solid-js"] = { version: "1.9.0", integrity: "sha512-old" };
    });
    expect(checkReleasePackages(npm(nested), RELEASE)).toEqual({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      fault: "user",
      params: {
        package: "solid-js",
        expected: "2.0.0",
        reason: "duplicate",
        entries: [
          { key: "node_modules/a/node_modules/solid-js", version: "1.9.0" },
          { key: "node_modules/solid-js", version: "2.0.0" },
        ],
      },
      repair: {
        id: "keep-release-package",
        params: {
          package: "solid-js",
          expected: "2.0.0",
          reason: "duplicate",
          entries: [
            { key: "node_modules/a/node_modules/solid-js", version: "1.9.0" },
            { key: "node_modules/solid-js", version: "2.0.0" },
          ],
        },
      },
    });
    const moved = npmWith((rows) => {
      rows["node_modules/solid-js"]!.version = "2.0.1";
    });
    expect(checkReleasePackages(npm(moved), RELEASE)).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: {
        package: "solid-js",
        expected: "2.0.0",
        reason: "version",
        entries: [{ key: "node_modules/solid-js", version: "2.0.1" }],
      },
    });
    expect(
      checkReleasePackages(npm(), {
        ...RELEASE,
        packages: { ...RELEASE.packages, "@solidjs/router": "1.0.0" },
      }),
    ).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: { package: "@solidjs/router", reason: "missing", entries: [] },
    });
  });

  test("release check: pins are edges, so a closure parent may sit at two versions", () => {
    const release: ReleasePackages = { packages: {}, pins: PRIMITIVE_PINS, patches: [] };
    expect(releasePackageNames(release)).toEqual(
      new Set([
        "@solid-primitives/event-listener",
        "@solid-primitives/utils",
        "@solid-primitives/focus",
      ]),
    );
    // utils@7.0.0-next.5 is an unrelated second copy of a closure package.
    expect(checkReleasePackages(pnpm(bytes(PRIMITIVES_LOCK)), release)).toBeNull();

    const broken = PRIMITIVES_LOCK.replace(
      "  '@solid-primitives/event-listener@3.0.0-next.5':\n    dependencies:\n      '@solid-primitives/utils': 7.0.0-next.4",
      "  '@solid-primitives/event-listener@3.0.0-next.5':\n    dependencies:\n      '@solid-primitives/utils': 7.0.0-next.5",
    );
    expect(checkReleasePackages(pnpm(bytes(broken)), release)).toEqual({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      fault: "user",
      params: {
        package: "@solid-primitives/utils",
        expected: "7.0.0-next.4",
        reason: "pin",
        parent: "@solid-primitives/event-listener@3.0.0-next.5",
        parentEntry: "@solid-primitives/event-listener@3.0.0-next.5",
        entries: [{ key: "@solid-primitives/utils@7.0.0-next.5", version: "7.0.0-next.5" }],
      },
      repair: {
        id: "keep-release-package",
        params: {
          package: "@solid-primitives/utils",
          expected: "7.0.0-next.4",
          reason: "pin",
          parent: "@solid-primitives/event-listener@3.0.0-next.5",
          parentEntry: "@solid-primitives/event-listener@3.0.0-next.5",
          entries: [{ key: "@solid-primitives/utils@7.0.0-next.5", version: "7.0.0-next.5" }],
        },
      },
    });
    const absent = { ...release, pins: [{ ...PRIMITIVE_PINS[0]!, parentVersion: "3.0.0-next.4" }] };
    expect(checkReleasePackages(pnpm(bytes(PRIMITIVES_LOCK)), absent)).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: {
        reason: "pin",
        parent: "@solid-primitives/event-listener@3.0.0-next.4",
        parentEntry: null,
        entries: [],
      },
    });
    const movedPin = npmWith((rows) => {
      rows["node_modules/seroval"]!.version = "1.2.0";
    });
    expect(checkReleasePackages(npm(movedPin), RELEASE)).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: {
        package: "seroval",
        expected: "1.1.0",
        reason: "pin",
        parent: "solid-js@2.0.0",
        parentEntry: "node_modules/solid-js",
        entries: [{ key: "node_modules/seroval", version: "1.2.0" }],
      },
    });
  });

  test("release check: karst is the local archive or the release's registry version", () => {
    const registry = (version: string) =>
      npm(
        npmWith((rows) => {
          rows["node_modules/karst"] = { version, integrity: "sha512-karst" };
        }),
      );
    expect(checkReleasePackages(registry("0.1.0"), RELEASE)).toBeNull();
    expect(checkReleasePackages(registry("0.0.9"), RELEASE)).toMatchObject({
      code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
      params: { package: "karst", reason: "version" },
    });
    const otherArchive = npm(
      npmWith((rows) => {
        rows["node_modules/karst"]!.version = "0.0.9";
      }),
    );
    expect(checkReleasePackages(otherArchive, RELEASE)).toBeNull();
  });

  test("project-added pnpm patch", () => {
    const patched = pnpmWith(
      "importers:",
      "  c@1.0.0:\n    hash: def456\n    path: patches/c@1.0.0.patch\n\nimporters:",
    );
    expect(checkReleasePackages(pnpm(patched), RELEASE)).toEqual({
      code: "KST_PROJECT_PATCH_UNSUPPORTED",
      fault: "user",
      params: { patches: ["c@1.0.0"] },
      repair: { id: "remove-project-patch", params: { patches: ["c@1.0.0"] } },
    });
  });

  test("authored bare imports name a direct dependency or a release package", () => {
    const manifest = parseProjectManifest(manifestBytes());
    const releasePackages = releasePackageNames(RELEASE);
    for (const lockfile of [npm(), pnpm()]) {
      const check = (specifier: string) =>
        checkBareImport(specifier, {
          manifest,
          installedPackageNames: installedPackageNames(lockfile),
          releasePackages,
        });
      expect(check("a")).toBeNull();
      expect(check("a/sub/path")).toBeNull();
      expect(check("@s/e/sub")).toBeNull();
      expect(check("d")).toBeNull();
      expect(check("solid-js/web")).toBeNull();
      expect(check("seroval")).toBeNull();
      expect(check("c/x")).toEqual({
        code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
        fault: "user",
        params: { specifier: "c/x", package: "c", reason: "transitive-only" },
        repair: { id: "add-direct-dependency", params: { package: "c", specifier: "c/x" } },
      });
      expect(check("nope")).toMatchObject({
        code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
        params: { reason: "not-installed" },
      });
    }
  });
});

describe("identities", () => {
  test("binding identity ignores unrelated additions and follows a changed edge", () => {
    const npmAdded = npm(
      npmWith((rows) => {
        rows[""]!.dependencies = { ...MANIFEST.dependencies, z: "^1.0.0" };
        rows["node_modules/z"] = {
          version: "1.0.0",
          integrity: "sha512-z1",
          dependencies: { c: "^1.0.0" },
        };
      }),
    );
    const npmEdge = npm(
      npmWith((rows) => {
        rows["node_modules/a"]!.dependencies = { b: "^2.0.0" };
      }),
    );
    expect(binding(npmAdded)).toBe(binding(npm()));
    expect([...npmEdge.instances.keys()]).toEqual([...npm().instances.keys()]);
    expect(binding(npmEdge)).not.toBe(binding(npm()));

    const pnpmAdded = pnpm(
      bytes(
        PNPM_LOCK.replace(
          "    devDependencies:\n",
          "      z:\n        specifier: ^1.0.0\n        version: 1.0.0\n    devDependencies:\n",
        )
          .replace(
            "  c@1.0.0:\n    resolution",
            "  z@1.0.0:\n    resolution: {integrity: sha512-z1}\n\n  c@1.0.0:\n    resolution",
          )
          .replace(
            "  c@1.0.0: {}\n",
            "  c@1.0.0: {}\n\n  z@1.0.0:\n    dependencies:\n      c: 1.0.0\n",
          ),
      ),
    );
    const pnpmEdge = pnpm(
      pnpmWith(
        "    dependencies:\n      b: 2.0.0\n      c: 1.0.0\n",
        "    dependencies:\n      b: 2.0.0\n",
      ),
    );
    expect(pnpmAdded.instances.has("z@1.0.0")).toBe(true);
    expect(binding(pnpmAdded)).toBe(binding(pnpm()));
    expect(binding(pnpmEdge)).not.toBe(binding(pnpm()));
  });

  test("binding identity names the specifier, held-root exports, base library and build mode", () => {
    const lock = npm();
    const base = binding(lock);
    expect(binding(lock, "a/sub")).not.toBe(base);
    expect(binding(lock, "a", { library: "/other.js" })).not.toBe(base);
    expect(binding(lock, "a", { dev: true })).not.toBe(base);
    const held = (exports: readonly string[]) =>
      bindingIdentity(lock, {
        specifier: "c",
        root: "node_modules/c",
        instances: ["node_modules/c"],
        edges: [],
        exports,
        library: "/library.js",
        dev: false,
      });
    expect(held(["x", "y"])).toBe(held(["y", "x"]));
    expect(held(["x"])).not.toBe(held(["x", "y"]));
    // Only instances the build reached enter; a key the lockfile lacks or an edge out of them is refused.
    const a = reached(lock, "node_modules/a");
    expect(
      bindingIdentity(lock, {
        specifier: "a",
        ...a,
        instances: [...a.instances, "node_modules/d"],
        library: "/library.js",
        dev: false,
      }),
    ).not.toBe(base);
    expect(() =>
      bindingIdentity(lock, {
        specifier: "a",
        ...a,
        instances: [...a.instances, "node_modules/x"],
        library: "/library.js",
        dev: false,
      }),
    ).toThrow(TypeError);
    expect(() =>
      bindingIdentity(lock, {
        specifier: "a",
        ...a,
        edges: [...a.edges, ["node_modules/a", "d", "node_modules/d"]],
        library: "/library.js",
        dev: false,
      }),
    ).toThrow(TypeError);
  });

  test("dependency identity follows dependency fields and files, not scripts", () => {
    const lockfile = { fileName: "package-lock.json" as const, contentId: "src1_b3:lock" };
    const identity = (
      manifest: object,
      overrides: Partial<Parameters<typeof dependencyIdentity>[0]> = {},
    ) =>
      dependencyIdentity({
        manifest: parseProjectManifest(manifestBytes(manifest)),
        lockfile,
        vendorLock: null,
        vendoredFiles: [],
        release: "sha256:release",
        ...overrides,
      });
    const base = identity(MANIFEST);
    expect(identity({ ...MANIFEST, scripts: { dev: "vite" }, description: "edited" })).toBe(base);
    expect(identity({ ...MANIFEST, devDependencies: { d: "^1.1.0" } })).not.toBe(base);
    expect(identity({ ...MANIFEST, overrides: { c: "1.0.0" } })).not.toBe(base);
    expect(identity({ ...MANIFEST, packageManager: "npm@11.0.0" })).not.toBe(base);
    expect(
      identity(MANIFEST, { lockfile: { ...lockfile, contentId: "src1_b3:other-lock" } }),
    ).not.toBe(base);
    expect(identity(MANIFEST, { vendorLock: "src1_b3:vendor" })).not.toBe(base);
    const vendored = identity(MANIFEST, {
      vendorLock: "src1_b3:vendor",
      vendoredFiles: [{ path: "esm.sh/a.js", contentId: "src1_b3:a" }],
    });
    expect(
      identity(MANIFEST, {
        vendorLock: "src1_b3:vendor",
        vendoredFiles: [{ path: "esm.sh/a.js", contentId: "src1_b3:edited" }],
      }),
    ).not.toBe(vendored);
    expect(
      identity(MANIFEST, {
        vendorLock: "src1_b3:vendor",
        vendoredFiles: [{ path: "esm.sh/a.js", contentId: null }],
      }),
    ).not.toBe(vendored);
    expect(identity(MANIFEST, { release: "sha256:other" })).not.toBe(base);
  });
});
