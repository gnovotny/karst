#!/usr/bin/env node
// scripts/solid-kernel-vendor.test.mjs — self-test for the solid-kernel vendor tool.
// Throwaway trees only. Never writes into the working package.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  cpSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  LAYOUT,
  OMITTED,
  RENAME,
  EXTRA_ALLOWLIST,
  stripHeader,
  renderHeader,
  stripWebHeader,
  renderWebHeader,
  layoutMap,
  check as checkTree,
  reconstruct,
  reconstructWebArtifact,
  record,
  reheader,
  readSolidCatalog,
  readReleasePatches,
  rebase,
  main,
} from "./solid-kernel-vendor.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const PKG = join(REPO, "packages/solid-kernel");

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
};

const eq = (actual, expected, what) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
};

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const TMPS = [];
const tmpDir = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  TMPS.push(d);
  return d;
};

const COMMIT = "15975306e524f197e2231ba6bd2c259c0dc39362";
const CATALOG = readSolidCatalog(REPO);
const VERSION = CATALOG["solid-js"];
const catalogYaml = (catalog) =>
  `catalogs:\n  solid:\n${Object.entries(catalog)
    .map(([k, v]) => `    '${k}': ${v}\n`)
    .join("")}`;
const BODY = "export const n = 1;\n";

function writeTree(root, files) {
  for (const [rel, contents] of Object.entries(files)) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contents);
  }
}

function gitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

function initializeRepo(root) {
  mkdirSync(join(root, "tools/solid-ecosystem-diff"), { recursive: true });
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(
    join(root, "tools/solid-ecosystem-diff/pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\n",
  );
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    `packages:\n  - packages/*\n${catalogYaml(CATALOG)}`,
  );
  const git = (...args) => {
    const res = spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv() });
    if (res.status !== 0) {
      throw new Error(
        `copyPackageRepo git ${args.join(" ")}: ${(res.stderr || res.stdout || res.status).trim()}`,
      );
    }
    return res;
  };
  git("init", "--quiet");
  git("config", "user.email", "selftest@example.invalid");
  git("config", "user.name", "selftest");
  return root;
}

/** Two-file package for one-guard mutations; the final composition test uses the real package. */
function copyPackageRepo() {
  const root = tmpDir("solid-kernel-selftest-");
  const files = {
    "signals/src/index.ts": "packages/solid-signals/src/index.ts",
    "signals/src/core/core.ts": "packages/solid-signals/src/core/core.ts",
  };
  const manifestFiles = {};
  const bodyHash = createHash("sha256").update(BODY).digest("hex");
  for (const [vendored, upstream] of Object.entries(files)) {
    manifestFiles[vendored] = { upstream, sha256: bodyHash };
    writeTree(root, {
      [`packages/solid-kernel/${vendored}`]:
        renderHeader({ commit: COMMIT, version: VERSION, upstreamPath: upstream }) + BODY,
    });
  }
  writeTree(root, {
    "packages/solid-kernel/package.json": `${JSON.stringify({ name: "@karst/solid-kernel", version: VERSION }, null, 2)}\n`,
    "packages/solid-kernel/upstream/UPSTREAM.json": `${JSON.stringify(
      {
        solid: { commit: COMMIT, version: VERSION },
        files: manifestFiles,
        headerExtras: {},
        karstAuthored: [],
      },
      null,
      2,
    )}\n`,
    "packages/solid-kernel/upstream/change-set.patch": "",
  });
  return initializeRepo(root);
}

/** Real-package throwaway plus node_modules so check 7 can spawn tsrs. */
function copyPackageRepoWithTsrs() {
  const root = tmpDir("solid-kernel-selftest-tsrs-");
  const dest = join(root, "packages/solid-kernel");
  mkdirSync(join(root, "packages"), { recursive: true });
  cpSync(PKG, dest, {
    recursive: true,
    filter: (src) => !src.includes("node_modules") && !src.endsWith(".tsbuildinfo"),
  });
  initializeRepo(root);
  const nm = join(REPO, "node_modules");
  if (!existsSync(join(nm, ".bin/tsrs"))) {
    throw new Error("copyPackageRepoWithTsrs: real repo has no node_modules/.bin/tsrs");
  }
  symlinkSync(nm, join(root, "node_modules"));
  // tsconfig.types.json extends ./tsconfig.json → ../../tsconfig.base.json
  writeFileSync(join(root, "tsconfig.base.json"), readFileSync(join(REPO, "tsconfig.base.json")));
  writeFileSync(join(root, ".gitignore"), "node_modules\n*.tsbuildinfo\n");
  return root;
}

function readManifest(repo) {
  return JSON.parse(
    readFileSync(join(repo, "packages/solid-kernel/upstream/UPSTREAM.json"), "utf8"),
  );
}

function writeManifest(repo, manifest) {
  writeFileSync(
    join(repo, "packages/solid-kernel/upstream/UPSTREAM.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

function errorsMatching(result, re) {
  return result.errors.filter((e) => re.test(e));
}

console.log("solid-kernel-vendor.test");

check("renderHeader/stripHeader round-trip with and without extras", () => {
  const bare = renderHeader({
    commit: COMMIT,
    version: VERSION,
    upstreamPath: "packages/solid-signals/src/core/core.ts",
  });
  const parsedBare = stripHeader(bare + BODY);
  eq(parsedBare.commit, COMMIT, "bare commit");
  eq(parsedBare.upstreamPath, "packages/solid-signals/src/core/core.ts", "bare path");
  eq(parsedBare.extra, [], "bare extra");
  eq(parsedBare.body, BODY, "bare body");

  const extras = ["// @new-seam: packages/solid-kernel/README.md", "// @vitest-environment jsdom"];
  const withEx = renderHeader({
    commit: COMMIT,
    version: VERSION,
    upstreamPath: "packages/solid/src/index.ts",
    extra: extras,
  });
  const parsedEx = stripHeader(withEx + BODY);
  eq(parsedEx.extra, extras, "extras");
  eq(parsedEx.body, BODY, "extras body");
  assert(withEx.endsWith("\n\n") || withEx.endsWith("\n"), "header ends ready for body");
  assert(EXTRA_ALLOWLIST.length === 2, "allowlist size");
});

check("stripHeader throws without the mark and on // @ts-nocheck", () => {
  let missing = false;
  try {
    stripHeader("export const n = 1;\n");
  } catch (err) {
    missing = /HEADER_MARK/.test(err.message);
  }
  assert(missing, "expected throw on missing mark");

  const header = renderHeader({
    commit: COMMIT,
    version: VERSION,
    upstreamPath: "packages/solid-signals/src/index.ts",
  });
  const poisoned = header.replace("\n\n", "\n// @ts-nocheck\n\n");
  let nocheck = false;
  try {
    stripHeader(poisoned + BODY);
  } catch (err) {
    nocheck = /not allowlisted|@ts-nocheck/.test(err.message);
  }
  assert(nocheck, "expected throw on // @ts-nocheck in extras position");
});

check("layoutMap applies OMITTED and RENAME", () => {
  const up = tmpDir("solid-kernel-layout-");
  writeTree(up, {
    "packages/signals/src/keep.ts": "a\n",
    "packages/signals/tests/core/reactivity.bench.ts": "bench\n",
    "packages/signals/tests/foo.spec.ts": "spec\n",
    "packages/solid/src/index.ts": "s\n",
    "packages/solid/test/no-dom/core-types.ts": "nodom\n",
    "packages/solid/test/bar.spec.ts": "spec2\n",
  });
  const rows = layoutMap(up);
  const vendored = rows.map((r) => r.vendored).sort();
  eq(
    vendored,
    [
      "signals/src/keep.ts",
      "signals/tests/foo.test.ts",
      "solid/src/index.ts",
      "solid/test/bar.test.ts",
    ],
    "layoutMap output",
  );
  assert(
    !rows.some((r) => r.upstream.includes(".bench.ts") || r.upstream.includes("no-dom")),
    "omitted dropped",
  );
  assert(OMITTED.length === 4, "OMITTED rows");
  assert(RENAME.length === 1, "RENAME rows");
  assert(LAYOUT.length === 4, "LAYOUT rows");
});

check("check reports check 4 when a vendored body byte is flipped", () => {
  const repo = copyPackageRepo();
  const target = join(repo, "packages/solid-kernel/signals/src/index.ts");
  const text = readFileSync(target, "utf8");
  const parsed = stripHeader(text);
  assert(parsed.body.length > 0, "body present");
  const flipped = parsed.body[0] === "X" ? "Y" : "X";
  writeFileSync(
    target,
    text.slice(0, text.length - parsed.body.length) + flipped + parsed.body.slice(1),
  );
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 4/).length > 0,
    `expected check 4, got ${JSON.stringify(result.errors)}`,
  );
});

check("check reports check 2 when the header SHA is edited", () => {
  const repo = copyPackageRepo();
  const target = join(repo, "packages/solid-kernel/signals/src/index.ts");
  const text = readFileSync(target, "utf8");
  const edited = text.replace(/[0-9a-f]{40}/, "0".repeat(40));
  writeFileSync(target, edited);
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 2/).length > 0,
    `expected check 2, got ${JSON.stringify(result.errors)}`,
  );
});

check("check reports check 5 on a fake solid-js@ lockfile line", () => {
  const repo = copyPackageRepo();
  const lock = join(repo, "pnpm-lock.yaml");
  writeFileSync(lock, `${readFileSync(lock, "utf8")}solid-js@2.0.0-rc.0:\n`);
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 5/).length > 0,
    `expected check 5, got ${JSON.stringify(result.errors)}`,
  );
});

check("check reports check 6 when peerDependencies is added", () => {
  const repo = copyPackageRepo();
  const pjPath = join(repo, "packages/solid-kernel/package.json");
  const pj = JSON.parse(readFileSync(pjPath, "utf8"));
  pj.peerDependencies = { "solid-js": "*" };
  writeFileSync(pjPath, `${JSON.stringify(pj, null, 2)}\n`);
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) => /peerDependencies/.test(e)),
    `expected check 6 peerDependencies, got ${JSON.stringify(result.errors)}`,
  );
});

check("check reports check 6 when another package names @karst/solid-kernel", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/foo"), { recursive: true });
  writeFileSync(
    join(repo, "packages/foo/package.json"),
    JSON.stringify(
      { name: "foo", dependencies: { "@karst/solid-kernel": "workspace:*" } },
      null,
      2,
    ) + "\n",
  );
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) => /packages\/foo/.test(e)),
    `expected check 6 foo, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 6 admits the catalog workspace alias and refuses a wrong solid-js spec", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/catalog"), { recursive: true });
  writeFileSync(
    join(repo, "packages/catalog/package.json"),
    JSON.stringify(
      {
        name: "@karst/catalog",
        dependencies: {
          "solid-js": "workspace:@karst/solid-kernel@*",
        },
      },
      null,
      2,
    ) + "\n",
  );
  const admitted = checkTree(repo);
  eq(errorsMatching(admitted, /check 6/), [], "catalog alias is admitted");

  const pj = JSON.parse(readFileSync(join(repo, "packages/catalog/package.json"), "utf8"));
  pj.dependencies["solid-js"] = "2.0.0-rc.0";
  writeFileSync(join(repo, "packages/catalog/package.json"), `${JSON.stringify(pj, null, 2)}\n`);
  const refused = checkTree(repo);
  assert(
    errorsMatching(refused, /check 6/).some((e) => /declares solid-js as 2\.0\.0-rc\.0/.test(e)),
    `expected wrong-spec refuse, got ${JSON.stringify(refused.errors)}`,
  );
});

check("reconstruct on an empty patch is a no-op (F19)", () => {
  const repo = copyPackageRepo();
  const patchPath = join(repo, "packages/solid-kernel/upstream/change-set.patch");
  writeFileSync(patchPath, "");
  const out = tmpDir("solid-kernel-recon-");
  const { hashes } = reconstruct(repo, out);
  const manifest = readManifest(repo);
  assert(
    Object.keys(hashes).length === Object.keys(manifest.files).length,
    "reconstructed every files row",
  );
  const sample = "signals/src/index.ts";
  const expected = stripHeader(
    readFileSync(join(repo, "packages/solid-kernel", sample), "utf8"),
  ).body;
  const got = readFileSync(join(out, sample), "utf8");
  eq(got, expected, "reconstructed body equals stripped body");
  assert(existsSync(out), "outDir exists");
});

check("record without --repin refuses a tree whose hashes differ", () => {
  const repo = copyPackageRepo();
  const up = tmpDir("solid-kernel-record-up-");
  writeTree(up, { "packages/solid-signals/src/keep.ts": "not-the-pin\n" });
  let refused = false;
  try {
    record(repo, up);
  } catch (err) {
    refused = /do not match MANIFEST\.files|pass --repin/.test(err.message);
    if (!refused) throw err;
  }
  assert(refused, "expected record to refuse a mismatched upstream");
});

check("reheader updates extras and leaves a modified body unchanged", () => {
  const repo = copyPackageRepo();
  const rel = "signals/src/index.ts";
  const target = join(repo, "packages/solid-kernel", rel);
  const parsed = stripHeader(readFileSync(target, "utf8"));
  const modifiedBody = `/* body-edit */\n${parsed.body}`;
  writeFileSync(
    target,
    renderHeader({
      commit: parsed.commit,
      version: VERSION,
      upstreamPath: parsed.upstreamPath,
      extra: parsed.extra,
    }) + modifiedBody,
  );
  const manifest = readManifest(repo);
  manifest.headerExtras[rel] = ["// @vitest-environment jsdom"];
  writeManifest(repo, manifest);
  reheader(repo);
  const after = stripHeader(readFileSync(target, "utf8"));
  eq(after.body, modifiedBody, "body preserved");
  eq(after.extra, ["// @vitest-environment jsdom"], "extras updated");
});

// The census is git, so a stray next to package.json is the same class of error as a stray
// under signals/. Gitignored residue is not a staging hazard.
check("check reports a stray at the package root, and only a real one", () => {
  const repo = copyPackageRepo();
  writeFileSync(join(repo, ".gitignore"), "node_modules\n*.tsbuildinfo\n");
  eq(errorsMatching(checkTree(repo), /unlisted file/), [], "clean root reports nothing");

  writeFileSync(join(repo, "packages/solid-kernel/tmp-probe.mjs"), "// stray\n");
  const withStray = errorsMatching(checkTree(repo), /unlisted file/);
  assert(
    withStray.length === 1 && withStray[0].includes("tmp-probe.mjs"),
    `expected one root stray, got ${JSON.stringify(withStray)}`,
  );

  rmSync(join(repo, "packages/solid-kernel/tmp-probe.mjs"));
  writeFileSync(join(repo, "packages/solid-kernel/tsconfig.tsbuildinfo"), "{}\n");
  eq(errorsMatching(checkTree(repo), /unlisted file/), [], "gitignored residue is ignored");
});

check("check reports a tracked hidden file under signals/src", () => {
  const repo = copyPackageRepo();
  const hidden = join(repo, "packages/solid-kernel/signals/src/.hidden-probe.ts");
  writeFileSync(hidden, "// hidden\n");
  const dirty = checkTree(repo);
  assert(
    dirty.errors.some((e) => /signals\/src\/\.hidden-probe\.ts/.test(e)),
    `expected hidden file named, got ${JSON.stringify(dirty.errors)}`,
  );
  rmSync(hidden);
  eq(errorsMatching(checkTree(repo), /\.hidden-probe/), [], "removed hidden file is clean");
});

check("check refuses a symlink under signals/src", () => {
  const repo = copyPackageRepo();
  const link = join(repo, "packages/solid-kernel/signals/src/passwd-link.ts");
  symlinkSync("/etc/passwd", link);
  const dirty = checkTree(repo);
  assert(
    dirty.errors.some((e) => /symlink/i.test(e) && /passwd-link\.ts/.test(e)),
    `expected symlink error naming the path, got ${JSON.stringify(dirty.errors)}`,
  );
  rmSync(link);
  eq(errorsMatching(checkTree(repo), /passwd-link|symlink/i), [], "removed symlink is clean");
});

check("check reports a git census failure on a non-repo instead of an empty pass", () => {
  const root = tmpDir("solid-kernel-nongit-");
  const dest = join(root, "packages/solid-kernel");
  mkdirSync(join(root, "packages"), { recursive: true });
  cpSync(PKG, dest, {
    recursive: true,
    filter: (src) => !src.includes("node_modules") && !src.endsWith(".tsbuildinfo"),
  });
  mkdirSync(join(root, "tools/solid-ecosystem-diff"), { recursive: true });
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(
    join(root, "tools/solid-ecosystem-diff/pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\n",
  );
  writeFileSync(join(root, "packages/solid-kernel/tmp-probe.mjs"), "// stray\n");
  const result = checkTree(root);
  assert(
    result.errors.some((e) => /could not census/i.test(e)),
    `expected census error, got ${JSON.stringify(result.errors)}`,
  );
});

check("check still reports a stray when GIT_DIR points at a non-repo", () => {
  const repo = copyPackageRepo();
  writeFileSync(join(repo, "packages/solid-kernel/tmp-probe.mjs"), "// stray\n");
  const prev = process.env.GIT_DIR;
  process.env.GIT_DIR = join(repo, "not-a-repo");
  try {
    const result = checkTree(repo);
    assert(
      result.errors.some((e) => /tmp-probe\.mjs/.test(e)),
      `expected stray under poisoned GIT_DIR, got ${JSON.stringify(result.errors)}`,
    );
    assert(
      !result.errors.some((e) => /could not census/i.test(e)),
      `census must use the work tree, not GIT_DIR, got ${JSON.stringify(result.errors)}`,
    );
  } finally {
    if (prev === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prev;
  }
  rmSync(join(repo, "packages/solid-kernel/tmp-probe.mjs"));
  eq(errorsMatching(checkTree(repo), /tmp-probe/), [], "removed stray is clean");
});

check("check reports check 2 when a fixed header line is edited", () => {
  const repo = copyPackageRepo();
  const target = join(repo, "packages/solid-kernel/signals/src/index.ts");
  const text = readFileSync(target, "utf8");
  const edited = text.replace(VERSION, "9.9.9-smuggle");
  assert(edited !== text, "version string present to replace");
  writeFileSync(target, edited);
  const dirty = checkTree(repo);
  assert(
    errorsMatching(dirty, /check 2/).length > 0,
    `expected check 2, got ${JSON.stringify(dirty.errors)}`,
  );
  writeFileSync(target, text);
  eq(errorsMatching(checkTree(repo), /check 2/), [], "restored header is clean");
});

check("record --repin without a SHA is a usage error", () => {
  const repo = copyPackageRepo();
  const code = main(
    ["node", "scripts/solid-kernel-vendor.mjs", "record", "--upstream", repo, "--repin"],
    repo,
  );
  assert(code !== 0, `expected non-zero exit, got ${code}`);
  let threw = false;
  try {
    record(repo, repo, { repin: true });
  } catch (err) {
    threw = /--repin requires a 40-hex SHA/.test(err.message);
    if (!threw) throw err;
  }
  assert(threw, "expected record({repin: true}) to throw");
});

check("record --repin <sha> writes the new commit", () => {
  const repo = copyPackageRepo();
  const up = tmpDir("solid-kernel-repin-sha-");
  writeTree(up, { "packages/solid-signals/src/keep.ts": "dirty\n" });
  const next = "a".repeat(40);
  const warns = [];
  const orig = console.warn;
  console.warn = (msg) => {
    warns.push(String(msg));
  };
  try {
    record(repo, up, { repin: next });
  } finally {
    console.warn = orig;
  }
  eq(readManifest(repo).solid.commit, next, "commit updated");
  assert(
    warns.some((w) => /not a git checkout/.test(w)),
    `expected snapshot warning, got ${JSON.stringify(warns)}`,
  );
});

check("check reports a missing karstAuthored row", () => {
  const repo = copyPackageRepo();
  const manifest = readManifest(repo);
  const bogus = "test/totally-bogus-never-exists.ts";
  manifest.karstAuthored = [...(manifest.karstAuthored ?? []), bogus];
  writeManifest(repo, manifest);
  const dirty = checkTree(repo);
  assert(
    dirty.errors.some((e) => /karstAuthored/.test(e) && e.includes(bogus)),
    `expected missing karstAuthored, got ${JSON.stringify(dirty.errors)}`,
  );
});

function gitInitCommit(dir) {
  const git = (...args) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitEnv() });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")}: ${(res.stderr || res.stdout || "").trim()}`);
    }
    return res;
  };
  git("init", "--quiet");
  git("config", "user.email", "selftest@example.invalid");
  git("config", "user.name", "selftest");
  git("add", ".");
  git("commit", "-m", "up", "--quiet");
  return git("rev-parse", "HEAD").stdout.trim();
}

check("record refuses a git checkout whose HEAD != the commit being recorded", () => {
  const repo = copyPackageRepo();
  const up = tmpDir("solid-kernel-head-mismatch-");
  writeTree(up, { "packages/solid-signals/src/keep.ts": "x\n" });
  gitInitCommit(up);
  const other = "0".repeat(40);
  let refused = false;
  try {
    record(repo, up, { repin: other });
  } catch (err) {
    refused = err.message.includes(other) && /HEAD/.test(err.message);
    if (!refused) throw err;
  }
  assert(refused, "expected HEAD mismatch refuse");
});

check("record accepts a git checkout whose HEAD equals the commit being recorded", () => {
  const repo = copyPackageRepo();
  const up = tmpDir("solid-kernel-head-match-");
  writeTree(up, { "packages/solid-signals/src/keep.ts": "x\n" });
  const head = gitInitCommit(up);
  record(repo, up, { repin: head });
  eq(readManifest(repo).solid.commit, head, "commit updated to HEAD");
});

check("check 6 admits the solid-js alias and catalog pin on any workspace consumer", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/foo"), { recursive: true });
  writeFileSync(
    join(repo, "packages/foo/package.json"),
    JSON.stringify(
      {
        name: "foo",
        dependencies: {
          "solid-js": "workspace:@karst/solid-kernel@*",
          "@solidjs/router": "catalog:solid",
        },
      },
      null,
      2,
    ) + "\n",
  );
  eq(errorsMatching(checkTree(repo), /check 6/), [], "alias and catalog pin admit the consumer");
});

check("check 6 admits assistant's runtime Web and development compiler pins", () => {
  const repo = copyPackageRepo();
  writeTree(repo, {
    "packages/helm/package.json":
      JSON.stringify(
        {
          name: "@karst/helm",
          dependencies: {
            "@solidjs/web": "catalog:solid",
            "solid-js": "workspace:@karst/solid-kernel@*",
          },
          devDependencies: { "@solidjs/babel-plugin": "catalog:solid" },
        },
        null,
        2,
      ) + "\n",
  });
  eq(errorsMatching(checkTree(repo), /check 6/), [], "helm shares the fork runtime");
});

check("check 6 requires a catalog entry for a new Solid ecosystem package", () => {
  const repo = copyPackageRepo();
  writeTree(repo, {
    "packages/foo/package.json":
      JSON.stringify(
        {
          name: "foo",
          dependencies: {
            "solid-js": "workspace:@karst/solid-kernel@*",
            "@solidjs/new-package": "catalog:solid",
          },
        },
        null,
        2,
      ) + "\n",
  });
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) =>
      /declares @solidjs\/new-package; add its pin to catalogs\.solid/.test(e),
    ),
    `expected catalog-entry refusal, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 6 requires a runtime alias for runtime Solid ecosystem dependencies", () => {
  const repo = copyPackageRepo();
  writeTree(repo, {
    "packages/foo/package.json":
      JSON.stringify(
        {
          name: "foo",
          dependencies: { "@solidjs/web": "catalog:solid" },
          devDependencies: { "solid-js": "workspace:@karst/solid-kernel@*" },
        },
        null,
        2,
      ) + "\n",
  });
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) =>
      /declares @solidjs\/web in dependencies without the solid-js workspace alias/.test(e),
    ),
    `expected runtime-alias refusal, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 6 refuses @solidjs/signals on catalog", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/catalog"), { recursive: true });
  writeFileSync(
    join(repo, "packages/catalog/package.json"),
    JSON.stringify(
      {
        name: "@karst/catalog",
        dependencies: {
          "solid-js": "workspace:@karst/solid-kernel@*",
          "@solidjs/signals": "2.0.0-rc.0",
        },
      },
      null,
      2,
    ) + "\n",
  );
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) =>
      /packages\/catalog\/package\.json declares @solidjs\/signals/.test(e),
    ),
    `expected signals refuse on catalog, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 6 refuses a Solid ecosystem dependency without the workspace alias", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/foo"), { recursive: true });
  writeFileSync(
    join(repo, "packages/foo/package.json"),
    JSON.stringify({ name: "foo", dependencies: { "@kobalte/core": "catalog:solid" } }, null, 2) +
      "\n",
  );
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) =>
      /packages\/foo\/package\.json declares @kobalte\/core in dependencies without the solid-js workspace alias/.test(
        e,
      ),
    ),
    `expected missing-alias refusal, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 6 refuses solid-js on the root manifest", () => {
  const repo = copyPackageRepo();
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ name: "karst", dependencies: { "solid-js": "2.0.0-rc.0" } }, null, 2) + "\n",
  );
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) =>
      /package\.json declares solid-js; declare Solid ecosystem packages in a workspace consumer with the solid-js workspace alias/.test(
        e,
      ),
    ),
    `expected root solid-js refuse, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 6 admits catalog-pinned Router on catalog", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/catalog"), { recursive: true });
  writeFileSync(
    join(repo, "packages/catalog/package.json"),
    JSON.stringify(
      {
        name: "@karst/catalog",
        dependencies: {
          "solid-js": "workspace:@karst/solid-kernel@*",
          "@solidjs/router": "catalog:solid",
        },
      },
      null,
      2,
    ) + "\n",
  );
  eq(errorsMatching(checkTree(repo), /check 6/), [], "catalog Router pin is admitted");
});

check("check 6 admits @solidjs/router on client-compiler", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/client-compiler"), { recursive: true });
  writeFileSync(
    join(repo, "packages/client-compiler/package.json"),
    JSON.stringify(
      {
        name: "@karst/client-compiler",
        dependencies: {
          "solid-js": "workspace:@karst/solid-kernel@*",
          "@solidjs/router": "catalog:solid",
        },
      },
      null,
      2,
    ) + "\n",
  );
  const result = checkTree(repo);
  eq(errorsMatching(result, /check 6/), [], "client-compiler Router pin is admitted");
});

check("check 6 admits @solidjs/router on app-host", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/app-host"), { recursive: true });
  writeFileSync(
    join(repo, "packages/app-host/package.json"),
    JSON.stringify(
      {
        name: "@karst/app-host",
        dependencies: {
          "solid-js": "workspace:@karst/solid-kernel@*",
          "@solidjs/router": "catalog:solid",
        },
      },
      null,
      2,
    ) + "\n",
  );
  const result = checkTree(repo);
  eq(errorsMatching(result, /check 6/), [], "app-host Router pin is admitted");
});

check("check 5/6 admit stock Solid only as a release-builder development input", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/karst"), { recursive: true });
  const karstPj = join(repo, "packages/karst/package.json");
  writeFileSync(
    karstPj,
    JSON.stringify(
      {
        name: "karst",
        devDependencies: {
          "@solidjs/babel-plugin": "catalog:solid",
          "@solidjs/router": "catalog:solid",
          "solid-js": "catalog:solid",
        },
      },
      null,
      2,
    ) + "\n",
  );
  writeFileSync(
    join(repo, "pnpm-lock.yaml"),
    `lockfileVersion: '9.0'\npackages:\n  '@solidjs/signals@${VERSION}':\n  solid-js@${VERSION}:\nsnapshots:\n  '@solidjs/signals@${VERSION}': {}\n  solid-js@${VERSION}:\n`,
  );
  const admitted = checkTree(repo);
  eq(
    errorsMatching(admitted, /check [56]/),
    [],
    "release-builder stock Solid and Router pins are admitted",
  );

  const hash = "a".repeat(64);
  writeFileSync(
    join(repo, "pnpm-lock.yaml"),
    `lockfileVersion: '9.0'\npatchedDependencies:\n  solid-js@${VERSION}: ${hash}\npackages:\n  solid-js@${VERSION}:\n` +
      `snapshots:\n  solid-js@${VERSION}(patch_hash=${hash}):\n`,
  );
  eq(
    errorsMatching(checkTree(repo), /check 5/),
    [],
    "the recorded declaration patch of stock solid-js is admitted",
  );
  writeFileSync(
    join(repo, "pnpm-lock.yaml"),
    `lockfileVersion: '9.0'\npatchedDependencies:\n  solid-js@${VERSION}: ${hash}\npackages:\n  solid-js@${VERSION}:\n` +
      `snapshots:\n  solid-js@${VERSION}(patch_hash=${"b".repeat(64)}):\n`,
  );
  assert(
    errorsMatching(checkTree(repo), /check 5/).length > 0,
    "a snapshot under another patch hash is refused",
  );
  writeFileSync(
    join(repo, "pnpm-lock.yaml"),
    `lockfileVersion: '9.0'\npackages:\n  '@solidjs/signals@${VERSION}':\n  solid-js@${VERSION}:\nsnapshots:\n  '@solidjs/signals@${VERSION}': {}\n  solid-js@${VERSION}:\n`,
  );

  const pj = JSON.parse(readFileSync(karstPj, "utf8"));
  pj.devDependencies["@solidjs/web"] = "catalog:solid";
  writeFileSync(karstPj, `${JSON.stringify(pj, null, 2)}\n`);
  eq(
    errorsMatching(checkTree(repo), /check 6/),
    [],
    "builder development catalog Web pin is admitted",
  );
});

check(
  "readReleasePatches returns catalog-member and Pi patches and refuses a catalog patch left on an old version",
  () => {
    const repo = copyPackageRepo();
    const workspacePath = join(repo, "pnpm-workspace.yaml");
    const workspace = readFileSync(workspacePath, "utf8").replace(
      /\npatchedDependencies:[\s\S]*?(?=\n\S|$)/u,
      "",
    );
    const current = readSolidCatalog(repo)["solid-js"];
    writeFileSync(
      workspacePath,
      `${workspace.trimEnd()}\npatchedDependencies:\n  "@earendil-works/pi-agent-core@1.7.0": patches/pi.patch\n  solid-js@${current}: patches/solid-js.patch\n  left-pad@1.0.0: patches/left-pad.patch\n`,
    );
    eq(
      readReleasePatches(repo),
      [
        { name: "@earendil-works/pi-agent-core", version: "1.7.0", path: "patches/pi.patch" },
        { name: "solid-js", version: current, path: "patches/solid-js.patch" },
      ],
      "catalog members and Pi's agent loop, not other packages",
    );
    writeFileSync(
      workspacePath,
      `${workspace.trimEnd()}\npatchedDependencies:\n  solid-js@0.0.1: patches/solid-js.patch\n`,
    );
    let message = "";
    try {
      readReleasePatches(repo);
    } catch (error) {
      message = String(error);
    }
    assert(
      /solid-js@0\.0\.1 does not match catalog solid-js@/.test(message),
      `expected stale-patch refusal, got ${message}`,
    );
  },
);

check("check 6 scans a member matched only via a workspace glob", () => {
  const repo = copyPackageRepo();
  writeFileSync(join(repo, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n  - tools/*\n");
  mkdirSync(join(repo, "tools/browser-probes"), { recursive: true });
  writeFileSync(
    join(repo, "tools/browser-probes/package.json"),
    JSON.stringify(
      { name: "browser-probes", dependencies: { "solid-js": "2.0.0-rc.0" } },
      null,
      2,
    ) + "\n",
  );
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) =>
      /tools\/browser-probes\/package\.json declares solid-js as 2\.0\.0-rc\.0; use workspace:@karst\/solid-kernel@\*/.test(
        e,
      ),
    ),
    `expected glob-matched member to be scanned, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 6 does not trip on @karst/solid-kernel in a description field", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/foo"), { recursive: true });
  writeFileSync(
    join(repo, "packages/foo/package.json"),
    JSON.stringify({ name: "foo", description: "wraps @karst/solid-kernel" }, null, 2) + "\n",
  );
  const result = checkTree(repo);
  eq(errorsMatching(result, /check 6/), [], "description mention is not a dep");
});

check("check 6 refuses a fork specifier path on a non-test tsconfig", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/foo"), { recursive: true });
  writeFileSync(
    join(repo, "packages/foo/package.json"),
    JSON.stringify({ name: "foo" }, null, 2) + "\n",
  );
  writeFileSync(
    join(repo, "packages/foo/tsconfig.json"),
    JSON.stringify(
      { compilerOptions: { paths: { "@karst/solid-kernel/signals": ["./x.d.ts"] } } },
      null,
      2,
    ) + "\n",
  );
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) =>
      /packages\/foo\/tsconfig\.json maps @karst\/solid-kernel\/signals/.test(e),
    ),
    `expected src tsconfig path refuse, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 6 admits a fork specifier path on tsconfig.test.json", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/foo"), { recursive: true });
  writeFileSync(
    join(repo, "packages/foo/package.json"),
    JSON.stringify({ name: "foo" }, null, 2) + "\n",
  );
  writeFileSync(
    join(repo, "packages/foo/tsconfig.test.json"),
    JSON.stringify(
      { compilerOptions: { paths: { "@karst/solid-kernel/signals": ["./x.d.ts"] } } },
      null,
      2,
    ) + "\n",
  );
  const result = checkTree(repo);
  eq(errorsMatching(result, /check 6/), [], "test tsconfig path is admitted");
});

function fooRepoWithTsconfig(rel, body) {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/foo"), { recursive: true });
  writeFileSync(
    join(repo, "packages/foo/package.json"),
    JSON.stringify({ name: "foo" }, null, 2) + "\n",
  );
  const abs = join(repo, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, typeof body === "string" ? body : `${JSON.stringify(body, null, 2)}\n`);
  return repo;
}

function assertMapsKey(result, rel, key, what) {
  const re = new RegExp(
    `${rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} maps ${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
  );
  assert(
    errorsMatching(result, /check 6/).some((e) => re.test(e)),
    `${what}: expected ${rel} maps ${key}, got ${JSON.stringify(result.errors)}`,
  );
}

check("check 6 refuses a catch-all * path that resolves the fork", () => {
  const repo = fooRepoWithTsconfig("packages/foo/tsconfig.json", {
    compilerOptions: { paths: { "*": ["./x.d.ts"] } },
  });
  assertMapsKey(checkTree(repo), "packages/foo/tsconfig.json", "*", "catchall");
});

check("check 6 refuses an @karst/* path that resolves the fork", () => {
  const repo = fooRepoWithTsconfig("packages/foo/tsconfig.json", {
    compilerOptions: { paths: { "@karst/*": ["./x.d.ts"] } },
  });
  assertMapsKey(checkTree(repo), "packages/foo/tsconfig.json", "@karst/*", "karst wildcard");
});

check("check 6 refuses a fork path with an inline comment before the colon", () => {
  const repo = fooRepoWithTsconfig(
    "packages/foo/tsconfig.json",
    `{
  "compilerOptions": {
    "paths": {
      "@karst/solid-kernel/signals" /* walk-around */ : ["./x.d.ts"]
    }
  }
}
`,
  );
  assertMapsKey(
    checkTree(repo),
    "packages/foo/tsconfig.json",
    "@karst/solid-kernel/signals",
    "comment before colon",
  );
});

check("check 6 refuses a fork path on a nested src tsconfig", () => {
  const repo = fooRepoWithTsconfig("packages/foo/src/tsconfig.json", {
    compilerOptions: { paths: { "@karst/solid-kernel/signals": ["./x.d.ts"] } },
  });
  assertMapsKey(
    checkTree(repo),
    "packages/foo/src/tsconfig.json",
    "@karst/solid-kernel/signals",
    "nested src",
  );
});

check("check 6 refuses a fork path on TSConfig.json (case-insensitive glob)", () => {
  const repo = fooRepoWithTsconfig("packages/foo/TSConfig.json", {
    compilerOptions: { paths: { "@karst/solid-kernel/signals": ["./x.d.ts"] } },
  });
  assertMapsKey(
    checkTree(repo),
    "packages/foo/TSConfig.json",
    "@karst/solid-kernel/signals",
    "case variance",
  );
});

check("check 6 does not trip on an @karst/catalog/* path", () => {
  const repo = fooRepoWithTsconfig("packages/foo/tsconfig.json", {
    compilerOptions: { paths: { "@karst/catalog/*": ["./x.d.ts"] } },
  });
  eq(errorsMatching(checkTree(repo), /check 6/), [], "unrelated karst wildcard");
});

check("check 6 refuses a fork-resolving path inherited through extends", () => {
  const repo = fooRepoWithTsconfig("packages/foo/base.json", {
    compilerOptions: { paths: { "*": ["./x.d.ts"] } },
  });
  writeFileSync(
    join(repo, "packages/foo/tsconfig.json"),
    JSON.stringify({ extends: "./base.json" }, null, 2) + "\n",
  );
  assertMapsKey(checkTree(repo), "packages/foo/tsconfig.json", "*", "inherited catchall");
});

function writeForkProbe(kind) {
  const root = tmpDir(`fork-probe-${kind}-`);
  writeFileSync(join(root, "tsconfig.base.json"), readFileSync(join(REPO, "tsconfig.base.json")));
  const fromRepo = `packages/${kind}`;
  const pkgDir = join(root, fromRepo);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "tsconfig.json"), readFileSync(join(REPO, fromRepo, "tsconfig.json")));
  const testConfig = join(REPO, fromRepo, "tsconfig.test.json");
  if (existsSync(testConfig)) {
    writeFileSync(join(pkgDir, "tsconfig.test.json"), readFileSync(testConfig));
  }
  const dts = join(root, "packages/solid-kernel/types/signals/src/index.d.ts");
  mkdirSync(dirname(dts), { recursive: true });
  writeFileSync(dts, "export function flush(): void;\n");
  const probe = 'import { flush } from "@karst/solid-kernel/signals";\nexport const f = flush;\n';
  mkdirSync(join(pkgDir, "src"), { recursive: true });
  writeFileSync(join(pkgDir, "src/probe-fork.ts"), probe);
  mkdirSync(join(pkgDir, "test"), { recursive: true });
  writeFileSync(join(pkgDir, "test/probe-fork.ts"), probe);
  const nm = join(REPO, "node_modules");
  if (!existsSync(join(nm, ".bin/tsrs"))) {
    throw new Error("writeForkProbe: real repo has no node_modules/.bin/tsrs");
  }
  symlinkSync(nm, join(root, "node_modules"));
  return pkgDir;
}

function runTsrs(cwd, config) {
  return spawnSync(join(REPO, "node_modules/.bin/tsrs"), ["-p", config, "--pretty", "false"], {
    cwd,
    encoding: "utf8",
  });
}

check("client-runtime src tsconfig refuses a fork import", () => {
  const cwd = writeForkProbe("client-runtime");
  const res = runTsrs(cwd, "tsconfig.json");
  assert(res.status !== 0, `expected tsrs fail, got ${res.status}\n${res.stdout}\n${res.stderr}`);
  assert(
    /TS2307/.test(`${res.stdout}\n${res.stderr}`),
    `expected TS2307, got:\n${res.stdout}\n${res.stderr}`,
  );
});

check("catalog test tsconfig resolves a fork import", () => {
  const cwd = writeForkProbe("catalog");
  const res = runTsrs(cwd, "tsconfig.test.json");
  assert(res.status === 0, `expected tsrs 0, got ${res.status}\n${res.stdout}\n${res.stderr}`);
});

// `git apply` resolves patch paths from the enclosing repository root, so reconstructing INTO a
// git work tree makes every hunk address a nonexistent path: git prints "Skipped patch" and exits
// 0, the reverse patch no-ops, and the "pristine" arm is silently a copy of the fork. Refusing is
// the difference between a named cause and an unexplained hash mismatch three steps later.
check("reconstruct refuses an outDir inside a git work tree", () => {
  const repo = copyPackageRepo();
  const rel = "signals/src/index.ts";
  const target = join(repo, "packages/solid-kernel", rel);
  const parsed = stripHeader(readFileSync(target, "utf8"));
  writeFileSync(
    target,
    renderHeader({ commit: parsed.commit, version: VERSION, upstreamPath: parsed.upstreamPath }) +
      "export const n = 2;\n",
  );
  writeFileSync(
    join(repo, "packages/solid-kernel/upstream/change-set.patch"),
    "diff --git a/signals/src/index.ts b/signals/src/index.ts\n" +
      "--- a/signals/src/index.ts\n" +
      "+++ b/signals/src/index.ts\n" +
      "@@ -1 +1 @@\n" +
      "-export const n = 1;\n" +
      "+export const n = 2;\n",
  );
  let threw = "";
  try {
    reconstruct(repo, join(repo, "packages/solid-kernel/dist-pristine"));
  } catch (err) {
    threw = err.message;
  }
  assert(/inside the git work tree/.test(threw), `expected refusal, got ${JSON.stringify(threw)}`);

  // The control: the same call outside any repository succeeds and yields the pin's bodies.
  const outside = tmpDir("solid-kernel-reconstruct-");
  const { hashes } = reconstruct(repo, outside);
  const manifest = readManifest(repo);
  eq(hashes[rel], manifest.files[rel].sha256, "reconstructed index.ts matches the pin hash");
});

check("check 7 reports a byte-mutated types/ file as stale", () => {
  const repo = copyPackageRepoWithTsrs();
  const target = join(repo, "packages/solid-kernel/types/signals/src/index.d.ts");
  writeFileSync(target, `${readFileSync(target, "utf8")}// stale-probe\n`);
  const result = checkTree(repo);
  const stale = result.errors.filter((e) =>
    e.startsWith("check 7: types stale: signals/src/index.d.ts"),
  );
  assert(
    stale.length === 1,
    `expected exactly one check 7 stale for signals/src/index.d.ts, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 1 and check 7 both fire on a hidden types/ extra", () => {
  const repo = copyPackageRepoWithTsrs();
  writeFileSync(join(repo, "packages/solid-kernel/types/.hidden.d.ts"), "export {}\n");
  const result = checkTree(repo);
  assert(
    result.errors.some((e) => e === "check 1: hidden path under types/: types/.hidden.d.ts"),
    `expected check 1 hidden-path, got ${JSON.stringify(result.errors)}`,
  );
  assert(
    result.errors.some((e) => e.startsWith("check 7: types stale: .hidden.d.ts")),
    `expected check 7 stale for .hidden.d.ts, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 7 is clean when tsrs is reachable and types/ match the emit", () => {
  const repo = copyPackageRepoWithTsrs();
  const result = checkTree(repo);
  eq(
    errorsMatching(result, /^check 7:/),
    [],
    `expected no check 7 errors, got ${JSON.stringify(result.errors)}`,
  );
});

check("renderWebHeader/stripWebHeader round-trip", () => {
  const header = renderWebHeader({ version: CATALOG["@solidjs/web"], commit: COMMIT });
  const parsed = stripWebHeader(header + BODY);
  eq(parsed.extra, [], "web extra");
  eq(parsed.body, BODY, "web body");
  assert(
    header.split("\n")[0].includes(`@solidjs/web@${CATALOG["@solidjs/web"]}`),
    "web pin in header",
  );
  assert(header.includes("web-change-set.patch"), "web patch named in header");
});

check("reconstructWebArtifact on the copied package equals solidWeb.sha256", () => {
  const repo = copyPackageRepoWithTsrs();
  const outside = tmpDir("solid-kernel-web-reconstruct-");
  const { hash, spec } = reconstructWebArtifact(repo, outside);
  eq(hash, spec.sha256, "reconstructed web.js matches the npm pin hash");
  const reconstructed = readFileSync(join(outside, spec.vendored), "utf8");
  assert(
    reconstructed.includes("const handler = e => eventHandler(e, container, state);"),
    "stock listener restored",
  );
  assert(!reconstructed.includes("wrapDelegatedListener"), "wrap import not in stock bytes");
  assert(!reconstructed.includes("beginDelegatedEvent"), "hook import not in stock bytes");
});

check("reconstructWebArtifact for the server renderer equals solidWebServer.sha256", () => {
  const repo = copyPackageRepoWithTsrs();
  const outside = tmpDir("solid-kernel-web-server-reconstruct-");
  const { hash, spec } = reconstructWebArtifact(repo, outside, "solidWebServer");
  eq(hash, spec.sha256, "reconstructed server.js matches the npm pin hash");
  assert(
    !readFileSync(join(outside, spec.vendored), "utf8").includes("Karst fork"),
    "stock bytes carry no fork edit",
  );
});

check("check 8 reports a mutated server.js body", () => {
  const repo = copyPackageRepoWithTsrs();
  const target = join(repo, "packages/solid-kernel/web/server.js");
  writeFileSync(target, `${readFileSync(target, "utf8")}\n// mutated\n`);
  const result = checkTree(repo);
  assert(
    result.errors.some((e) => e === "check 8: reconstructed hash mismatch: web/server.js"),
    `expected check 8 server.js mismatch, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 8 reports a mutated web.js body", () => {
  const repo = copyPackageRepoWithTsrs();
  const target = join(repo, "packages/solid-kernel/web/web.js");
  writeFileSync(target, `${readFileSync(target, "utf8")}\n// mutated\n`);
  const result = checkTree(repo);
  assert(
    result.errors.some((e) => e.startsWith("check 8:")),
    `expected check 8 error, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 8 reports a web.js file without solidWeb", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/solid-kernel/web"), { recursive: true });
  writeFileSync(
    join(repo, "packages/solid-kernel/web/web.js"),
    renderWebHeader({ version: CATALOG["@solidjs/web"], commit: COMMIT }) + BODY,
  );
  const result = checkTree(repo);
  assert(
    result.errors.some((e) =>
      /check 8: web artifact exists but UPSTREAM.json has no solidWeb/.test(e),
    ),
    `expected missing solidWeb, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 1 allows the listed web artifact on the real package copy", () => {
  const repo = copyPackageRepoWithTsrs();
  eq(errorsMatching(checkTree(repo), /unlisted file/), [], "web artifact is listed");
});

check("copied web.js keeps attachDelegatedEvent stock and hooks eventHandler", () => {
  const src = readFileSync(join(PKG, "web/web.js"), "utf8");
  const { body } = stripWebHeader(src);
  const attachStart = body.indexOf("function attachDelegatedEvent");
  const handlerStart = body.indexOf("function eventHandler");
  assert(attachStart >= 0, "attachDelegatedEvent present");
  assert(handlerStart >= 0, "eventHandler present");
  const attach = body.slice(attachStart, body.indexOf("\nfunction", attachStart + 1));
  const handler = body.slice(handlerStart, body.indexOf("\nfunction", handlerStart + 1));
  assert(
    attach.includes("const handler = e => eventHandler(e, container, state);"),
    "stock listener",
  );
  assert(!attach.includes("wrapDelegatedListener"), "attachDelegatedEvent has no wrap");
  assert(!attach.includes("beginDelegatedEvent"), "attachDelegatedEvent has no hook");
  assert(handler.includes("beginDelegatedEvent"), "eventHandler opens the hook");
});

check("check 6 refuses a literal version on a catalog member", () => {
  const repo = copyPackageRepo();
  mkdirSync(join(repo, "packages/client-compiler"), { recursive: true });
  writeFileSync(
    join(repo, "packages/client-compiler/package.json"),
    JSON.stringify(
      {
        name: "@karst/client-compiler",
        dependencies: {
          "solid-js": "workspace:@karst/solid-kernel@*",
          "@solidjs/router": CATALOG["@solidjs/router"],
        },
      },
      null,
      2,
    ) + "\n",
  );
  const result = checkTree(repo);
  assert(
    errorsMatching(result, /check 6/).some((e) =>
      /declares @solidjs\/router as .*; catalog members must use catalog:solid/.test(e),
    ),
    `expected catalog-spec refuse, got ${JSON.stringify(result.errors)}`,
  );
});

check("check 9 refuses a catalog bump without a rebase", () => {
  const repo = copyPackageRepo();
  eq(errorsMatching(checkTree(repo), /check 9/), [], "pins equal the catalog");
  writeFileSync(
    join(repo, "pnpm-workspace.yaml"),
    `packages:\n  - packages/*\n${catalogYaml({ ...CATALOG, "solid-js": "9.9.9" })}`,
  );
  const result = checkTree(repo);
  eq(
    errorsMatching(result, /check 9/).length,
    2,
    `expected manifest and package version mismatches, got ${JSON.stringify(result.errors)}`,
  );
});

check("readSolidCatalog refuses a workspace without the solid catalog", () => {
  const root = tmpDir("solid-kernel-no-catalog-");
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
  let refused = false;
  try {
    readSolidCatalog(root);
  } catch (err) {
    refused = /catalogs\.solid is missing or empty/.test(err.message);
  }
  assert(refused, "expected a missing-catalog error");
});

/** A git checkout of a two-file upstream at one commit; returns { dir, commit }. */
function upstreamCheckout(files) {
  const dir = tmpDir("solid-kernel-upstream-");
  writeTree(dir, files);
  const git = (...args) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitEnv() });
    if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
    return res.stdout.trim();
  };
  git("init", "--quiet");
  git("config", "user.email", "selftest@example.invalid");
  git("config", "user.name", "selftest");
  git("add", "--all");
  git("commit", "--quiet", "-m", "pin");
  return { dir, commit: git("rev-parse", "HEAD") };
}

/** Vendor `old` as the pin, apply `fork` edits and record them; returns the repo. */
function forkedRepo(old, fork) {
  const repo = initializeRepo(tmpDir("solid-kernel-rebase-"));
  writeTree(repo, {
    "packages/solid-kernel/package.json": `${JSON.stringify({ name: "@karst/solid-kernel", version: "1.0.0" }, null, 2)}\n`,
    "packages/solid-kernel/upstream/UPSTREAM.json": `${JSON.stringify({ solid: {}, files: {}, headerExtras: {}, karstAuthored: [] })}\n`,
    "packages/solid-kernel/upstream/change-set.patch": "",
  });
  const first = upstreamCheckout(old);
  const initial = rebase(repo, first.dir, { repin: first.commit, version: "1.0.0" });
  eq(initial.conflicts, [], "first copy has no conflicts");
  for (const [vendored, body] of Object.entries(fork)) {
    const target = join(repo, "packages/solid-kernel", vendored);
    const parsed = stripHeader(readFileSync(target, "utf8"));
    writeFileSync(
      target,
      renderHeader({ commit: first.commit, version: "1.0.0", upstreamPath: parsed.upstreamPath }) +
        body,
    );
  }
  record(repo, first.dir);
  return repo;
}

check("rebase merges the change set onto a new pin and deletes removed files", () => {
  const repo = forkedRepo(
    {
      "packages/signals/src/a.ts": "one\ntwo\nthree\nfour\nfive\n",
      "packages/signals/src/gone.ts": "gone\n",
    },
    { "signals/src/a.ts": "one\ntwo\nthree\nfour\nfive-fork\n" },
  );
  const next = upstreamCheckout({
    "packages/signals/src/a.ts": "one-new\ntwo\nthree\nfour\nfive\n",
    "packages/signals/src/added.ts": "added\n",
  });
  const result = rebase(repo, next.dir, { repin: next.commit, version: "2.0.0" });
  eq(result.conflicts, [], "clean merge");
  const merged = stripHeader(
    readFileSync(join(repo, "packages/solid-kernel/signals/src/a.ts"), "utf8"),
  );
  eq(merged.body, "one-new\ntwo\nthree\nfour\nfive-fork\n", "both sides kept");
  eq(merged.commit, next.commit, "header names the new pin");
  assert(
    !existsSync(join(repo, "packages/solid-kernel/signals/src/gone.ts")),
    "removed upstream file deleted",
  );
  assert(
    existsSync(join(repo, "packages/solid-kernel/signals/src/added.ts")),
    "new upstream file vendored",
  );
  eq(readManifest(repo).solid.version, "2.0.0", "manifest version");
  eq(
    readManifest(repo).solid.verified,
    false,
    "an unverified rebase does not inherit the old pin's verification",
  );
  eq(
    JSON.parse(readFileSync(join(repo, "packages/solid-kernel/package.json"), "utf8")).version,
    "2.0.0",
    "package version",
  );
  assert(
    /five-fork/.test(
      readFileSync(join(repo, "packages/solid-kernel/upstream/change-set.patch"), "utf8"),
    ),
    "change set recorded",
  );
});

check("rebase leaves conflict markers and record refuses them", () => {
  const repo = forkedRepo(
    { "packages/signals/src/a.ts": "one\ntwo\n" },
    { "signals/src/a.ts": "one\ntwo-fork\n" },
  );
  const next = upstreamCheckout({ "packages/signals/src/a.ts": "one\ntwo-upstream\n" });
  const result = rebase(repo, next.dir, { repin: next.commit, version: "2.0.0" });
  eq(result.conflicts, ["signals/src/a.ts"], "conflicted file reported");
  const body = stripHeader(
    readFileSync(join(repo, "packages/solid-kernel/signals/src/a.ts"), "utf8"),
  ).body;
  assert(body.includes("<<<<<<< karst") && body.includes(">>>>>>> new-pin"), "markers written");
  let refused = false;
  try {
    record(repo, next.dir);
  } catch (err) {
    refused = /conflict markers/.test(err.message);
  }
  assert(refused, "record refuses unresolved markers");
});

for (const d of TMPS) rmSync(d, { recursive: true, force: true });

if (failures) {
  console.error(`solid-kernel-vendor.test: ${failures} failure(s)`);
  process.exit(1);
}
console.log("solid-kernel-vendor.test: 67 cases passed");
