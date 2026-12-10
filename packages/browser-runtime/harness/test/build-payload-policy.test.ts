import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { parse } from "yaml";

import {
  packageManagerPolicy,
  starterDependencies,
  starterDevDependencies,
} from "../../../cli/src/create-templates.js";
import { PATCHED_JSDOC_SCANNER_LOOP } from "../../../karst/scripts/assemble-release.mjs";
import {
  adoptRootLockEntries,
  assertBrowserPayloadReleaseCommit,
  assertOnePatchedTypeScript,
  assertRootPinnedNpmLock,
  browserPayloadPnpmBuildPolicy,
  browserPayloadSourceCommit,
  rootLockPins,
  rootPinnedHookSource,
  rootPinnedOverrides,
} from "../../scripts/build-payload.mjs";
import { imageVersion, readPins } from "../../src/image.js";

it("pins the browser image's optional PGlite ws edge and denies unnecessary Pi scripts", () => {
  const generated = packageManagerPolicy("pnpm", undefined, [
    "bufferutil",
    "esbuild",
    "protobufjs",
    "utf-8-validate",
  ]).find((file) => file.path === "pnpm-workspace.yaml")?.content;
  if (generated === undefined) throw new Error("generated pnpm policy is absent");
  const browser = browserPayloadPnpmBuildPolicy(generated);
  expect(browser.match(/^packageExtensions:/gmu)).toHaveLength(1);
  expect(browser).toContain(
    "packageExtensions:\n  '@electric-sql/pglite@0.5.13':\n" +
      "    optionalDependencies:\n      ws: 8.22.0\n",
  );
  expect(browser).toContain("  '@google/genai': false\n");
  expect(generated).toContain("  protobufjs: true\n");
  expect(browser).toContain("  protobufjs: false\n");
  expect(browser).not.toContain("  protobufjs: true\n");
  expect(browser.match(/^  '@google\/genai':/gmu)).toHaveLength(1);
  expect(browser.match(/^  protobufjs:/gmu)).toHaveLength(1);
  expect(() =>
    browserPayloadPnpmBuildPolicy(
      generated.replace("'@google/genai': false", "'@google/genai': true"),
    ),
  ).toThrow(/changed shape/u);
  for (const name of ["bufferutil", "esbuild", "utf-8-validate"]) {
    expect(browser).toContain(`  ${name}: true\n`);
  }
  expect(browser).not.toContain("dangerouslyAllowAllBuilds");
  expect(browser).not.toContain("unknown-package:");
  expect(browserPayloadPnpmBuildPolicy(browser)).toBe(browser);
  expect(() => browserPayloadPnpmBuildPolicy(browser.replace("ws: 8.22.0", "ws: 8.21.0"))).toThrow(
    /changed shape/u,
  );
});

it("refuses a frozen lock that installs a different Karst release into the starter", () => {
  const selected = { commit: "selected", variant: "browser" };
  expect(() => assertBrowserPayloadReleaseCommit("selected", selected, selected)).not.toThrow();
  expect(() =>
    assertBrowserPayloadReleaseCommit("selected", selected, {
      commit: "previous",
      variant: "browser",
    }),
  ).toThrow(/installed starter differs/u);
  expect(() =>
    assertBrowserPayloadReleaseCommit("selected", selected, {
      commit: "selected",
      variant: "native",
    }),
  ).toThrow(/installed starter differs/u);
});

const rootLock = parse(
  await readFile(new URL("../../../../pnpm-lock.yaml", import.meta.url), "utf8"),
) as {
  packages: Record<string, unknown>;
};

it("finds every starter template dependency in the root lockfile, which pins the browser starter", () => {
  const declared = Object.entries({
    ...starterDependencies("file:x.tgz"),
    ...starterDevDependencies(),
  }).filter(([name]) => name !== "karst");
  expect(
    declared.filter(([name, version]) => rootLock.packages[`${name}@${version}`] === undefined),
  ).toEqual([]);
  // The template's PGlite ws edge is the workspace's only ws, so the starter installs one copy.
  const policy = packageManagerPolicy("pnpm", undefined, []).find(
    (file) => file.path === "pnpm-workspace.yaml",
  )?.content;
  const pinned = policy?.match(/^ {6}ws: (\S+)$/mu)?.[1];
  expect(Object.keys(rootLock.packages).filter((key) => key.startsWith("ws@"))).toEqual([
    `ws@${pinned}`,
  ]);
});

it("pins each package's dependencies and required peers to the root lock's resolution", () => {
  const pins = rootLockPins({
    snapshots: {
      "a@1.0.0(p@3.1.0)": {
        dependencies: {
          b: "2.0.0(q@1.0.0)",
          c: "string-width@4.2.3",
          d: "1.0.0",
          p: "3.1.0",
          k: "link:packages/k",
        },
      },
      "a@1.0.0(p@3.2.0)": {
        dependencies: { b: "2.0.0", d: "1.1.0", p: "3.1.0" },
        optionalDependencies: { o: "9.0.0" },
      },
    },
  });
  expect(pins).toEqual({
    "a@1.0.0": { b: "2.0.0", c: "string-width@4.2.3", d: null, p: "3.1.0", o: "9.0.0" },
  });
  const module = { exports: {} as { hooks: { readPackage(pkg: unknown): unknown } } };
  new Function("module", rootPinnedHookSource(pins))(module);
  expect(
    module.exports.hooks.readPackage({
      name: "a",
      version: "1.0.0",
      dependencies: { b: "^2", c: "npm:string-width@^4", d: "^1", k: "^1" },
      optionalDependencies: { o: "^9" },
      peerDependencies: { p: ">=3", q: "*" },
      peerDependenciesMeta: { q: { optional: true } },
    }),
  ).toEqual({
    name: "a",
    version: "1.0.0",
    dependencies: { b: "2.0.0", c: "npm:string-width@4.2.3", d: "^1", k: "^1" },
    optionalDependencies: { o: "9.0.0" },
    peerDependencies: { p: "3.1.0", q: "*" },
    peerDependenciesMeta: { q: { optional: true } },
  });
  const other = { name: "z", version: "1.0.0", dependencies: { b: "^2" } };
  expect(module.exports.hooks.readPackage(other)).toEqual({
    name: "z",
    version: "1.0.0",
    dependencies: { b: "^2" },
  });
});

it("takes every payload lock entry from the root lock and refuses a package the root lock lacks", () => {
  const root = {
    packages: {
      "a@1.0.0": { resolution: { integrity: "sha512-root" }, peerDependencies: { p: ">=3" } },
    },
  };
  const local = {
    resolution: { integrity: "sha512-local", tarball: "file:.karst-release/karst.tgz" },
  };
  expect(
    adoptRootLockEntries(
      {
        lockfileVersion: "9.0",
        pnpmfileChecksum: "sha256-x",
        packages: {
          "a@1.0.0": { resolution: { integrity: "sha512-root" }, peerDependencies: { p: "3.1.0" } },
          "karst@file:.karst-release/karst.tgz": local,
        },
      },
      root,
    ),
  ).toEqual({
    lockfileVersion: "9.0",
    packages: {
      "a@1.0.0": root.packages["a@1.0.0"],
      "karst@file:.karst-release/karst.tgz": local,
    },
  });
  expect(() => adoptRootLockEntries({ packages: { "a@1.0.0": {}, "b@2.0.0": {} } }, root)).toThrow(
    /root lockfile lacks: b@2\.0\.0/u,
  );
});

// npm's `semver.intersects("^2.0.0-next.2", "2.0.0-next.2")` is false, so a version-keyed rule
// misses a caret edge to a prerelease; the starter's root pins are keyed by bare name.
it("writes the root lock's resolution as bare-name npm overrides, nesting names held at several versions", () => {
  const root = {
    packages: { "a@1.0.0": {}, "b@2.0.0": {}, "b@3.0.0": {}, "c@1.0.0-next.2": {}, "d@4.0.0": {} },
  };
  const pins = {
    "a@1.0.0": { b: "2.0.0", c: "1.0.0-next.2" },
    "b@2.0.0": { d: "4.0.0" },
    "d@4.0.0": { b: "3.0.0" },
  };
  const template = { "a@1.0.0": { c: "1.0.0-next.2" }, ws: "8.22.0", c: "1.0.0-next.2" };
  const overrides = rootPinnedOverrides(template, root, pins);
  expect(overrides).toEqual({
    "a@1.0.0": { c: "1.0.0-next.2" },
    ws: "8.22.0",
    c: "1.0.0-next.2",
    a: { ".": "1.0.0", b: "2.0.0" },
    d: { ".": "4.0.0", b: "3.0.0" },
  });
  expect(template, "the template rules are copied, not changed").toEqual({
    "a@1.0.0": { c: "1.0.0-next.2" },
    ws: "8.22.0",
    c: "1.0.0-next.2",
  });
});

it("refuses an npm starter lock whose instances or edges differ from the root lock", () => {
  const root = {
    packages: {
      "a@1.0.0": { resolution: { integrity: "sha512-a" } },
      "b@2.0.0": { resolution: { integrity: "sha512-b2" } },
      "b@3.0.0": { resolution: { integrity: "sha512-b3" } },
    },
  };
  const pins = { "a@1.0.0": { b: "2.0.0" } };
  const lock = (b: string, integrity = `sha512-b${b[0]}`) => ({
    packages: {
      "": { dependencies: { a: "1.0.0", karst: "file:t.tgz" } },
      "node_modules/karst": { version: "0.1.0", resolved: "file:t.tgz" },
      "node_modules/a": {
        version: "1.0.0",
        integrity: "sha512-a",
        dependencies: { b: "^2.0.0 || ^3.0.0" },
      },
      "node_modules/a/node_modules/b": { version: b, integrity },
      "node_modules/b": { version: "3.0.0", integrity: "sha512-b3" },
    },
  });
  expect(() => assertRootPinnedNpmLock(lock("2.0.0"), root, pins)).not.toThrow();
  expect(() => assertRootPinnedNpmLock(lock("3.0.0"), root, pins)).toThrow(
    "node_modules/a: b resolves to 3.0.0, the root lockfile to 2.0.0",
  );
  expect(() => assertRootPinnedNpmLock(lock("2.0.0", "sha512-other"), root, pins)).toThrow(
    "node_modules/a/node_modules/b: b@2.0.0 has another integrity",
  );
  expect(() => assertRootPinnedNpmLock(lock("2.5.0"), root, pins)).toThrow(
    "node_modules/a/node_modules/b: b@2.5.0 is not in the root lockfile",
  );
});

it("names the browser payload by its workspace tree, so only a source edit changes the browser image version", async () => {
  const repository = await mkdtemp(join(tmpdir(), "karst-payload-source-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    await mkdir(join(repository, "packages/a"), { recursive: true });
    await mkdir(join(repository, "docs"));
    await mkdir(join(repository, "packages/catalog/starters/empty/src"), { recursive: true });
    await writeFile(
      join(repository, "packages/catalog/starters/empty/src/app.tsx"),
      "export default 1;\n",
    );
    await writeFile(join(repository, "packages/a/index.ts"), "export const a = 1;\n");
    await writeFile(join(repository, "docs/NOW.md"), "now\n");
    await writeFile(join(repository, ".gitignore"), "ignored/\n");
    const web = join(repository, "packages/browser-runtime/web");
    await mkdir(web, { recursive: true });
    await writeFile(join(web, "protocol.js"), "export {};\n");
    await writeFile(join(web, "supervisor.js"), "export {};\n");
    await mkdir(join(repository, "packages/a/test"));
    await writeFile(join(repository, "packages/a/test/a.test.ts"), "1;\n");
    await mkdir(join(repository, "packages/browser-runtime/harness/test"), { recursive: true });
    await writeFile(join(repository, "packages/browser-runtime/harness/test/b.test.ts"), "1;\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
    const head = git("rev-parse", "HEAD");
    const index = await readFile(join(repository, ".git/index"));
    const pins = await readPins();
    const version = async () => {
      const source = await browserPayloadSourceCommit(repository);
      return { source, version: imageVersion(pins, "assembly", source) };
    };

    const base = await version();
    expect(base.source.commit).toMatch(/^[0-9a-f]{40}$/u);
    expect((await version()).version, "an unchanged tree reuses the image").toBe(base.version);
    // Excluded and ignored paths are not payload sources: docs and the starters, which reach the
    // karstbox as bundles.
    await writeFile(join(repository, "docs/NOW.md"), "later\n");
    await writeFile(
      join(repository, "packages/catalog/starters/empty/src/app.tsx"),
      "export default 2;\n",
    );
    await mkdir(join(repository, "ignored"));
    await writeFile(join(repository, "ignored/out.js"), "x\n");
    // So are tests, the harness and the page files the release does not bundle, edited or new.
    await writeFile(join(repository, "packages/a/test/a.test.ts"), "2;\n");
    await writeFile(join(repository, "packages/browser-runtime/harness/test/b.test.ts"), "2;\n");
    await writeFile(join(web, "supervisor.js"), "export const s = 1;\n");
    await writeFile(join(web, "new-page.js"), "export {};\n");
    expect((await version()).version).toBe(base.version);
    await rm(join(web, "new-page.js"));
    await writeFile(join(repository, "packages/a/test/a.test.ts"), "1;\n");
    await writeFile(join(repository, "packages/browser-runtime/harness/test/b.test.ts"), "1;\n");
    await writeFile(join(web, "supervisor.js"), "export {};\n");
    // A page file the release bundles is a source.
    await writeFile(join(web, "protocol.js"), "export const p = 1;\n");
    expect((await version()).version).not.toBe(base.version);
    await writeFile(join(web, "protocol.js"), "export {};\n");
    // A modified tracked file and a new untracked file are.
    await writeFile(join(repository, "packages/a/index.ts"), "export const a = 2;\n");
    const edited = await version();
    expect(edited.source.tree).not.toBe(base.source.tree);
    expect(edited.version).not.toBe(base.version);
    await writeFile(join(repository, "packages/a/index.ts"), "export const a = 1;\n");
    expect((await version()).version, "reverting the edit returns to the same image").toBe(
      base.version,
    );
    await writeFile(join(repository, "packages/a/new.ts"), "export {};\n");
    expect((await version()).version).not.toBe(base.version);
    await rm(join(repository, "packages/a/new.ts"));
    // The snapshot leaves the checkout's own index and HEAD untouched.
    expect(await readFile(join(repository, ".git/index"))).toEqual(index);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("status", "--porcelain").split("\n")).toEqual([
      "M docs/NOW.md",
      " M packages/catalog/starters/empty/src/app.tsx",
    ]);
    // The snapshot commit is a checkout of exactly the source tree, without the excluded paths.
    expect(git("ls-tree", "-r", "--name-only", base.source.commit).split("\n")).toEqual([
      ".gitignore",
      "packages/a/index.ts",
      "packages/browser-runtime/web/protocol.js",
    ]);
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
});

it("holds one TypeScript, the release's patched `dist/typescript` copy", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-payload-typescript-test-"));
  const release = join(root, "karst");
  const starter = join(root, "starter");
  const compiler = async (path: string, text: string) => {
    await mkdir(join(root, path, "lib"), { recursive: true });
    await writeFile(join(root, path, "lib/typescript.js"), text);
  };
  const patched = `scan();\n${PATCHED_JSDOC_SCANNER_LOOP}\n`;
  try {
    await compiler("karst/dist/typescript", patched);
    await compiler("starter/node_modules/karst/dist/typescript", patched);
    await expect(assertOnePatchedTypeScript(release, starter)).resolves.toBeUndefined();

    // An installed `typescript` package is a second TypeScript, unpatched under npm.
    await compiler("starter/node_modules/typescript", patched);
    await expect(assertOnePatchedTypeScript(release, starter)).rejects.toThrow(
      `browser payload holds a TypeScript besides the release's: ${join(starter, "node_modules/typescript/lib/typescript.js")}`,
    );
    await rm(join(starter, "node_modules/typescript"), { recursive: true });

    await compiler(
      "karst/dist/typescript",
      "while (pos < end && isIdentifierPart(char = codePointUnchecked(pos), languageVersion) || char === 45 /* minus */) pos += charSize(char);\n",
    );
    await expect(assertOnePatchedTypeScript(release, starter)).rejects.toThrow(
      "lacks patches/typescript@6.0.3.patch",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
