import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "vitest";

import {
  cacheablePlugin,
  openReleaseBuildCache,
  openWorkingTreeBuildCache,
} from "../scripts/release-build-cache.mjs";

const esbuild = createRequire(new URL("../package.json", import.meta.url))("esbuild");
const TOOLCHAIN = Object.freeze({ node: process.version, npm: "11.0.0", pnpm: "11.0.0" });

/** A Git checkout with an entry importing a sibling, and a counting esbuild. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "karst-release-build-cache-"));
  const checkout = join(root, "checkout");
  const files = {
    "package.json": '{"name":"fixture","type":"module"}\n',
    "src/entry.ts": 'import { value } from "./value";\nexport const doubled: number = value * 2;\n',
    "src/value.ts": "export const value = 21;\n",
    "other/note.ts": "export const note = 1;\n",
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(checkout, path)), { recursive: true });
    await writeFile(join(checkout, path), content);
  }
  const git = (...args) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
  git("init", "-q");
  const commit = () => {
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
    return git("rev-parse", "HEAD");
  };
  let builds = 0;
  /** Runs once, after a cache is opened and before its next build reads any file. */
  let beforeBuild;
  const counting = {
    version: esbuild.version,
    build: async (options) => {
      builds += 1;
      await beforeBuild?.();
      beforeBuild = undefined;
      return esbuild.build(options);
    },
  };
  let run = 0;
  const open = async (head, toolchain = TOOLCHAIN) => {
    run += 1;
    const staging = join(root, `staging-${run}`);
    const cache = await openReleaseBuildCache({
      directory: join(root, "cache"),
      repository: checkout,
      commit: head,
      staging,
      esbuild: counting,
      toolchain,
    });
    return { cache, staging };
  };
  const assemble = async (
    head,
    plugins = [cacheablePlugin({ name: "noop", setup() {} })],
    { entry = "src/entry.ts", toolchain, absWorkingDir = checkout, define } = {},
  ) => {
    const { cache, staging } = await open(head, toolchain);
    const before = builds;
    const result = await cache.esbuild("entry", {
      absWorkingDir,
      entryPoints: [join(checkout, entry)],
      outfile: join(staging, "dist/entry.js"),
      bundle: true,
      format: "esm",
      metafile: true,
      plugins,
      ...(define === undefined ? {} : { define }),
    });
    await cache.prune();
    return {
      built: builds > before,
      text: await readFile(join(staging, "dist/entry.js"), "utf8"),
      result,
      cache,
    };
  };
  /**
   * The same unit built from the working tree, with untracked files under `src` in scope.
   * `changeBeforeBuild` runs between opening the cache and the build.
   */
  const assembleWorkingTree = async (changeBeforeBuild) => {
    run += 1;
    const staging = join(root, `staging-${run}`);
    const cache = await openWorkingTreeBuildCache({
      directory: join(root, "cache"),
      repository: checkout,
      staging,
      esbuild: counting,
      toolchain: TOOLCHAIN,
      untracked: ["src"],
    });
    beforeBuild = changeBeforeBuild;
    const before = builds;
    await cache.esbuild("entry", {
      absWorkingDir: checkout,
      entryPoints: [join(checkout, "src/entry.ts")],
      outfile: join(staging, "dist/entry.js"),
      bundle: true,
      format: "esm",
      metafile: true,
      plugins: [cacheablePlugin({ name: "noop", setup() {} })],
    });
    return { built: builds > before, text: await readFile(join(staging, "dist/entry.js"), "utf8") };
  };
  return { root, checkout, commit, assemble, assembleWorkingTree, open };
}

test("reuses a bundle only while its inputs, their directories and shaping files are unchanged", async () => {
  const { root, checkout, commit, assemble } = await fixture();
  try {
    const first = await assemble(commit());
    assert.equal(first.built, true);
    const reused = await assemble(commit());
    assert.equal(reused.built, false);
    assert.equal(reused.text, first.text);
    assert.deepEqual(
      Object.keys(reused.result.metafile.outputs),
      Object.keys(first.result.metafile.outputs).map((path) =>
        path.replace("staging-1", "staging-2"),
      ),
    );

    // A file in an unrelated directory does not reach the bundle.
    await writeFile(join(checkout, "other/added.ts"), "export {};\n");
    assert.equal((await assemble(commit())).built, false);

    // An input edit rebuilds, with the new bytes.
    await writeFile(join(checkout, "src/value.ts"), "export const value = 22;\n");
    const edited = await assemble(commit());
    assert.equal(edited.built, true);
    assert.match(edited.text, /22/u);
    assert.equal((await assemble(commit())).built, false);

    // A file added beside an input can change resolution (`./value` would select value.tsx first).
    await writeFile(join(checkout, "src/value.tsx"), "export const value = 1;\n");
    const shadowed = await assemble(commit());
    assert.equal(shadowed.built, true);
    assert.doesNotMatch(shadowed.text, /22/u);

    // Any package manifest change rebuilds.
    await writeFile(join(checkout, "other/package.json"), '{"name":"other"}\n');
    assert.equal((await assemble(commit())).built, true);

    // An input's mode is keyed with its bytes.
    const head = commit();
    assert.equal((await assemble(head)).built, false);
    await chmod(join(checkout, "src/value.tsx"), 0o755);
    assert.equal((await assemble(commit())).built, true);

    // So are the toolchain and any tracked symlink.
    assert.equal(
      (await assemble(head, undefined, { toolchain: { ...TOOLCHAIN, pnpm: "11.0.1" } })).built,
      true,
    );
    assert.equal((await assemble(head)).built, true);
    assert.equal((await assemble(head)).built, false);
    await symlink("value.ts", join(checkout, "other/link.ts"));
    assert.equal((await assemble(commit())).built, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a working-tree cache keys files as they are on disk, committed or not", async () => {
  const { root, checkout, commit, assemble, assembleWorkingTree } = await fixture();
  try {
    const head = commit();
    assert.equal((await assembleWorkingTree()).built, true);
    assert.equal((await assembleWorkingTree()).built, false);

    // An uncommitted edit rebuilds with the new bytes; committing it changes no key, and the
    // unit a commit assembly would build is the one already stored.
    await writeFile(join(checkout, "src/value.ts"), "export const value = 22;\n");
    const edited = await assembleWorkingTree();
    assert.equal(edited.built, true);
    assert.match(edited.text, /22/u);
    assert.equal((await assembleWorkingTree()).built, false);
    const committed = commit();
    assert.notEqual(committed, head);
    assert.equal((await assembleWorkingTree()).built, false);
    assert.equal((await assemble(committed)).built, false);

    // An untracked file beside an input can change resolution; one outside the pathspecs is unseen.
    await writeFile(join(checkout, "other/untracked.ts"), "export {};\n");
    assert.equal((await assembleWorkingTree()).built, false);
    await writeFile(join(checkout, "src/value.tsx"), "export const value = 1;\n");
    const shadowed = await assembleWorkingTree();
    assert.equal(shadowed.built, true);
    assert.doesNotMatch(shadowed.text, /22/u);

    // Removing it restores the earlier resolution, and a mode change alone is keyed.
    await rm(join(checkout, "src/value.tsx"));
    assert.match((await assembleWorkingTree()).text, /22/u);
    await chmod(join(checkout, "src/value.ts"), 0o755);
    assert.equal((await assembleWorkingTree()).built, true);
    assert.equal((await assembleWorkingTree()).built, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a working-tree cache does not store a unit whose input changed after the cache was opened", async () => {
  const { root, checkout, commit, assembleWorkingTree } = await fixture();
  try {
    commit();
    // The build reads 23 while the cache was opened on 21.
    const mixed = await assembleWorkingTree(() =>
      writeFile(join(checkout, "src/value.ts"), "export const value = 23;\n"),
    );
    assert.match(mixed.text, /23/u);
    await writeFile(join(checkout, "src/value.ts"), "export const value = 21;\n");
    const restored = await assembleWorkingTree();
    assert.equal(restored.built, true);
    assert.match(restored.text, /21/u);
    assert.equal((await assembleWorkingTree()).built, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keys an object define by its value, as part of the build options", async () => {
  const { root, checkout, commit, assemble } = await fixture();
  try {
    await writeFile(
      join(checkout, "src/defined.ts"),
      "declare const SETTINGS: { limit: number };\nexport const limit = SETTINGS.limit;\n",
    );
    const head = commit();
    const build = (limit) =>
      assemble(head, undefined, {
        entry: "src/defined.ts",
        define: { SETTINGS: JSON.stringify({ limit }) },
      });
    const first = await build(3);
    assert.equal(first.built, true);
    assert.deepEqual(Object.keys(first.result.metafile.inputs).sort(), [
      "<define:SETTINGS>",
      "src/defined.ts",
    ]);
    assert.equal((await build(3)).built, false);
    const changed = await build(4);
    assert.equal(changed.built, true);
    assert.match(changed.text, /4/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("never stores a bundle with a glob import", async () => {
  const { root, checkout, commit, assemble } = await fixture();
  try {
    await mkdir(join(checkout, "data/a"), { recursive: true });
    await writeFile(join(checkout, "data/a/x.js"), "export default 1;\n");
    await writeFile(
      join(checkout, "src/glob.js"),
      "export const load = (name) => import(`../data/${name}.js`);\n",
    );
    assert.equal((await assemble(commit(), undefined, { entry: "src/glob.js" })).built, true);
    // A new match in a directory without prior matches changes no keyed listing.
    await mkdir(join(checkout, "data/b"), { recursive: true });
    await writeFile(join(checkout, "data/b/y.js"), "export default 2;\n");
    const second = await assemble(commit(), undefined, { entry: "src/glob.js" });
    assert.equal(second.built, true);
    assert.match(second.text, /data\/b\/y\.js/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses builds outside the selected checkout", async () => {
  const { root, commit, assemble } = await fixture();
  try {
    await assert.rejects(
      assemble(commit(), undefined, { absWorkingDir: root }),
      /must build from the selected checkout/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reuses memo values and passes refine its previous value only while inputs match", async () => {
  const { root, checkout, commit, open } = await fixture();
  try {
    const memo = async (head, parameters = { mode: "a" }) => {
      const { cache } = await open(head);
      let computed = false;
      const value = await cache.memo("declarations", parameters, async () => {
        computed = true;
        return {
          inputs: ["src/value.ts", join(checkout, "src/entry.ts")],
          value: [["src/value.ts", await readFile(join(checkout, "src/value.ts"), "utf8")]],
        };
      });
      await cache.prune();
      return { computed, value };
    };
    const head = commit();
    assert.equal((await memo(head)).computed, true);
    assert.deepEqual(await memo(head), {
      computed: false,
      value: [["src/value.ts", "export const value = 21;\n"]],
    });
    assert.equal((await memo(head, { mode: "b" })).computed, true);

    // A damaged stored value is reported and recomputed.
    const record = join(root, "cache/declarations/record.json");
    const stored = JSON.parse(await readFile(record, "utf8"));
    await writeFile(record, JSON.stringify({ ...stored, value: [["src/value.ts", "stale"]] }));
    assert.deepEqual(await memo(head, { mode: "b" }), {
      computed: true,
      value: [["src/value.ts", "export const value = 21;\n"]],
    });

    await writeFile(join(checkout, "src/value.ts"), "export const value = 23;\n");
    const edited = commit();
    assert.deepEqual(await memo(edited, { mode: "b" }), {
      computed: true,
      value: [["src/value.ts", "export const value = 23;\n"]],
    });

    const refine = async (headCommit) => {
      const { cache } = await open(headCommit);
      let seen;
      await cache.refine("facts", {}, (previous) => {
        seen = previous;
        return { inputs: ["src/entry.ts"], value: { generation: (previous?.generation ?? 0) + 1 } };
      });
      return seen;
    };
    assert.equal(await refine(edited), undefined);
    assert.deepEqual(await refine(edited), { generation: 1 });
    await writeFile(join(checkout, "src/entry.ts"), "export const doubled = 0;\n");
    assert.equal(await refine(commit()), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keys plugin configuration, refuses undeclared plugins and rebuilds damaged entries", async () => {
  const { root, commit, assemble } = await fixture();
  try {
    const head = commit();
    const plugin = (config) => cacheablePlugin({ name: "configured", setup() {} }, config);
    assert.equal((await assemble(head, [plugin({ variant: "a" })])).built, true);
    assert.equal((await assemble(head, [plugin({ variant: "a" })])).built, false);
    assert.equal((await assemble(head, [plugin({ variant: "b" })])).built, true);
    await assert.rejects(
      assemble(head, [{ name: "closure", setup() {} }]),
      /plugin closure declares no cache configuration/u,
    );

    const entry = join(root, "cache/entry/files/dist/entry.js");
    await writeFile(entry, "damaged\n");
    const repaired = await assemble(head, [plugin({ variant: "b" })]);
    assert.equal(repaired.built, true);
    assert.match(repaired.text, /21/u);
    assert.deepEqual(await readdir(join(root, "cache")), ["entry"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
