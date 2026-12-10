#!/usr/bin/env node
// scripts/solid-kernel-vendor.mjs — @karst/solid-kernel is a COPIED TREE at a recorded pin.
//   check                             tree ≡ pin + recorded change set; pins ≡ pnpm catalog `solid`; header extras allowlisted; no registry solid-js/@solidjs/signals; no fork deps/peers; Solid ecosystem consumers use the solid-js workspace alias and catalog pins; fork specifier paths only on tsconfig.test.json; types/ fresh; pinned @solidjs/web dist/web.js and dist/server.js artifacts ≡ npm pin + their change sets
//   rebase [--upstream <dir>]         move the fork to the catalog's solid-js/@solidjs/web versions (commits from npm gitHead): three-way merge of both change sets, then record. Conflicts keep markers; resolve, then `record`
//   record [--upstream <dir>] [--repin <40-hex-sha>] rewrite upstream/UPSTREAM.json hashes + both change-set patches (refuses a tree that is not the pin, or conflict markers)
//   sync [--check]                    rewrite the catalog-derived copies (solid-ecosystem.gen.ts incl. the release patches, runtime-dependencies.gen.ts, release census exact rows, solid-ecosystem-diff pins, browser image pins of catalog members); --check and check 10 refuse stale ones
//   reconstruct <outDir>              write the pristine tree (vendored layout) from the tree + reverse patch — the solid-ecosystem-diff stock arm
//   reheader                          rewrite only the three-line header (+ allowlisted extras) of every vendored file; body is byte-for-byte
//   Without --upstream, rebase/record use a cached exact-SHA fetch under node_modules/.cache/solid-kernel-upstream.
//   types                             emit packages/solid-kernel/types from tsconfig.types.json (declaration-only; check 7 re-emits and byte-compares)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  readdirSync,
  lstatSync,
  renameSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "@typescript/typescript6";
import { parse as parseYaml } from "yaml";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PKG = "packages/solid-kernel";
const MANIFEST = `${PKG}/upstream/UPSTREAM.json`;
const PATCH = `${PKG}/upstream/change-set.patch`;
const TYPES_TSCONFIG = "packages/solid-kernel/tsconfig.types.json";
const TYPES_DIR = "packages/solid-kernel/types";
const SOLID_ECOSYSTEM_DIFF_MANIFEST = "tools/solid-ecosystem-diff/package.json";
/**
 * The halves import each other by upstream package names. The emitted declarations name the
 * sibling file instead, so a consumer resolves the whole tree from its `solid-js` entry and a new
 * upstream subpath needs no consumer `paths` entry.
 */
const TYPES_PACKAGE_TARGETS = {
  "@solidjs/signals": "signals/src/index.js",
  "@solidjs/signals/attribution": "signals/src/attribution.js",
  "solid-js": "solid/src/index.js",
};
const TYPES_PACKAGE_IMPORT = /(from "|import\(")(@solidjs\/signals(?:\/attribution)?|solid-js)(")/g;

const PIN_BRANCH = "main";
/** Solid-family versions have one authority: this named pnpm catalog in pnpm-workspace.yaml. */
export const SOLID_CATALOG = "solid";
const SOLID_CATALOG_SPEC = `catalog:${SOLID_CATALOG}`;

/** upstream prefix -> vendored prefix. Only `src/` and `test(s)/` subtrees of the two upstream packages are taken. */
export const LAYOUT = [
  ["packages/signals/src/", "signals/src/"],
  ["packages/signals/tests/", "signals/tests/"],
  ["packages/solid/src/", "solid/src/"],
  ["packages/solid/test/", "solid/test/"],
];
/** Files under a LAYOUT prefix that are deliberately not vendored. Reason strings surface in README. */
export const OMITTED = [
  [/\.bench\.ts$/, "CodSpeed benchmark, not a test"],
  [/^packages\/solid\/test\/no-dom\//, "needs a no-DOM tsconfig; the package config includes DOM"],
  [
    /^packages\/(signals\/tests\/(diagnostics|dist-artifacts|effect-cleanup-prod-5208|optimistic-guess-over-staged-error-4751|rules-index|switch-under-guess-holds)|solid\/test\/(cross-package-fields|diagnostics-catalog|dist-client-artifact|internal-surface|published-declarations|server\/dist-server-artifact|server\/server-diagnostics))\.(spec|test)\.ts$/,
    "reads upstream's rollup dist/, emitted types, repo scripts or skills/*.md, which the source vendor does not carry",
  ],
  [
    /^packages\/signals\/tests\/ispending-memo-unstamped-hold-3457\.test\.ts$/,
    "timing-flaky on stock 2.0.0-rc.9 (real 5 ms timer race)",
  ],
];
/** `.spec.ts` -> `.test.ts` so lint-test-gates' bidirectional census sees them (F13). Path-level. */
export const RENAME = [[/\.spec\.ts$/, ".test.ts"]];
/** The ONLY header extras allowed (F14: a header line can change what vitest/tsc do). Anything else fails check 2. */
export const EXTRA_ALLOWLIST = [
  /^\/\/ @new-seam: packages\/solid-kernel\/README\.md$/,
  /^\/\/ @vitest-environment jsdom$/,
];

const HEADER_MARK = "// VENDORED (@karst/solid-kernel) — solidjs/solid@";
const LINE3 =
  "// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check";
const WEB_HEADER_MARK = "// VENDORED (@karst/solid-kernel) — @solidjs/web@";
/** UPSTREAM.json keys of the copied `@solidjs/web` dist artifacts: the browser client and the server renderer. */
export const WEB_ARTIFACT_KEYS = ["solidWeb", "solidWebServer"];
const DEFAULT_WEB_ARTIFACT = "dist/web.js";
const DEFAULT_WEB_CHANGE_SET = "upstream/web-change-set.patch";
const webLine3 = (changeSet = DEFAULT_WEB_CHANGE_SET) =>
  `// edits in place are the fork; the recorded change set is packages/solid-kernel/${changeSet} — check: node scripts/solid-kernel-vendor.mjs check`;
const webPatchOf = (spec) => `${PKG}/${spec?.changeSet ?? DEFAULT_WEB_CHANGE_SET}`;

// solid-js / @solidjs/signals stay refused; @solidjs/web is the DOM runtime, not a second reactive core.
const ROOT_LOCK_RE = /^\s*'?(solid-js|@solidjs\/signals)@/;
const ECO_LOCK_RE = /^\s*'?(solid-js|@solidjs\/signals)@/;
/** Root lock lines admitted for the release builder's stock `solid-js` input at the catalog version. */
function nativeLockLines(version, patchHash) {
  const lines = new Set([
    `'@solidjs/signals@${version}':`,
    `'@solidjs/signals@${version}': {}`,
    `solid-js@${version}:`,
  ]);
  if (patchHash !== undefined) {
    lines.add(`solid-js@${version}: ${patchHash}`);
    lines.add(`solid-js@${version}(patch_hash=${patchHash}):`);
  }
  return lines;
}

/**
 * Packages outside the catalog that a created project installs through `karst` and whose workspace
 * patch it carries: Pi's agent loop, whose patch makes a thrown `toolResult` the call's result
 * (docs/ENVIRONMENT.md D48). Every other non-catalog patch (`buffer`) stays in the workspace.
 */
const RELEASE_INSTALLED_PATCHED = new Set(["@earendil-works/pi-agent-core"]);

/**
 * The workspace's pnpm patches that created projects carry, as `{ name, version, path }`: those of
 * catalog members and of `RELEASE_INSTALLED_PATCHED`. A catalog member's patch keyed to a version
 * the catalog no longer pins is an error: the upgrade must regenerate or drop it
 * (docs/guides/solid-upgrade.md), never carry it silently.
 */
export function readReleasePatches(repo) {
  const workspace = parseYaml(readFileSync(join(repo, "pnpm-workspace.yaml"), "utf8"));
  const catalog = workspace?.catalogs?.[SOLID_CATALOG] ?? {};
  const patches = [];
  for (const [key, path] of Object.entries(workspace?.patchedDependencies ?? {})) {
    const at = key.lastIndexOf("@");
    const name = at > 0 ? key.slice(0, at) : key;
    const version = at > 0 ? key.slice(at + 1) : "";
    if (RELEASE_INSTALLED_PATCHED.has(name)) {
      patches.push({ name, version, path });
      continue;
    }
    if (!Object.hasOwn(catalog, name)) continue;
    if (version !== catalog[name]) {
      throw new Error(
        `pnpm-workspace.yaml: patchedDependencies ${key} does not match catalog ${name}@${catalog[name]}; ` +
          "regenerate or drop the patch (docs/guides/solid-upgrade.md)",
      );
    }
    patches.push({ name, version, path });
  }
  return patches;
}

/** `catalogs.solid` from pnpm-workspace.yaml as `{ name: version }`; missing or empty is an error. */
export function readSolidCatalog(repo) {
  const path = join(repo, "pnpm-workspace.yaml");
  if (!existsSync(path)) throw new Error("pnpm-workspace.yaml is missing");
  const catalog = parseYaml(readFileSync(path, "utf8"))?.catalogs?.[SOLID_CATALOG];
  if (!catalog || typeof catalog !== "object" || Object.keys(catalog).length === 0) {
    throw new Error(`pnpm-workspace.yaml: catalogs.${SOLID_CATALOG} is missing or empty`);
  }
  return catalog;
}
const DEP_KEYS = ["dependencies", "optionalDependencies", "peerDependencies"];
const SKIP_DIR = new Set(["node_modules", "dist"]);

const SOLID_JS_ALIAS = "workspace:@karst/solid-kernel@*";
/** Known Solid-family names whose manifest pins share the selected catalog. */
function isSolidEcosystemPackage(name) {
  return (
    name === "solid-js" ||
    name.startsWith("@solidjs/") ||
    name.startsWith("@kobalte/") ||
    name.startsWith("@solid-primitives/")
  );
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** Copy of process.env with the git-dir overrides that can redirect a spawn at another tree. */
function gitEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

function walkFiles(absDir) {
  if (!existsSync(absDir)) return [];
  const out = [];
  const stack = [["", absDir]];
  while (stack.length) {
    const [rel, abs] = stack.pop();
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      if (ent.name.startsWith(".") || SKIP_DIR.has(ent.name)) continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childAbs = join(abs, ent.name);
      if (ent.isDirectory()) stack.push([childRel, childAbs]);
      else if (ent.isFile()) out.push(childRel);
    }
  }
  return out.sort();
}

function extraAllowed(line) {
  return EXTRA_ALLOWLIST.some((rx) => rx.test(line));
}

export function renderHeader({ commit, version, upstreamPath, extra = [] }) {
  for (const line of extra) {
    if (!extraAllowed(line)) {
      throw new Error(`renderHeader: extra not allowlisted: ${line}`);
    }
  }
  const lines = [
    `${HEADER_MARK}${commit} · ${version} · branch ${PIN_BRANCH}`,
    `// upstream path: ${upstreamPath} · MIT, see packages/solid-kernel/LICENSE`,
    LINE3,
    ...extra,
    "",
  ];
  return lines.join("\n") + "\n";
}

export function renderWebHeader({
  version,
  commit,
  extra = [],
  artifact = DEFAULT_WEB_ARTIFACT,
  changeSet = DEFAULT_WEB_CHANGE_SET,
}) {
  for (const line of extra) {
    if (!extraAllowed(line)) {
      throw new Error(`renderWebHeader: extra not allowlisted: ${line}`);
    }
  }
  const lines = [
    `${WEB_HEADER_MARK}${version} · solidjs/solid@${commit} · ${artifact}`,
    `// upstream path: npm:@solidjs/web@${version}/${artifact} · MIT, see packages/solid-kernel/LICENSE`,
    webLine3(changeSet),
    ...extra,
    "",
  ];
  return lines.join("\n") + "\n";
}

export function stripWebHeader(text, changeSet = DEFAULT_WEB_CHANGE_SET) {
  const lines = text.split("\n");
  if (!lines[0] || !lines[0].startsWith(WEB_HEADER_MARK)) {
    throw new Error("stripWebHeader: line 1 lacks WEB_HEADER_MARK");
  }
  if (!(lines[1] ?? "").startsWith("// upstream path: npm:@solidjs/web@")) {
    throw new Error("stripWebHeader: line 2 is not the fixed npm artifact path");
  }
  if (lines[2] !== webLine3(changeSet))
    throw new Error("stripWebHeader: line 3 is not the web change-set line");
  const extra = [];
  let i = 3;
  while (i < lines.length && lines[i] !== "") {
    const line = lines[i];
    if (line.startsWith("// @")) {
      if (!extraAllowed(line)) {
        throw new Error(`stripWebHeader: extra not allowlisted: ${line}`);
      }
      extra.push(line);
    } else if (line.startsWith("//")) {
      throw new Error(`stripWebHeader: non-@ comment follows the three fixed lines: ${line}`);
    } else {
      throw new Error(
        `stripWebHeader: expected blank line after header, got: ${JSON.stringify(line)}`,
      );
    }
    i += 1;
  }
  if (i >= lines.length || lines[i] !== "") {
    throw new Error("stripWebHeader: missing blank line after header");
  }
  i += 1;
  const body = lines.slice(i).join("\n");
  return { extra, body };
}

export function stripHeader(text) {
  const lines = text.split("\n");
  if (!lines[0] || !lines[0].startsWith(HEADER_MARK)) {
    throw new Error("stripHeader: line 1 lacks HEADER_MARK");
  }
  const afterMark = lines[0].slice(HEADER_MARK.length);
  const sha = afterMark.match(/^([0-9a-f]{40})\b/);
  if (!sha) throw new Error("stripHeader: line 1 has no 40-hex commit");
  const commit = sha[1];

  const m2 = (lines[1] ?? "").match(
    /^\/\/ upstream path: (.+) · MIT, see packages\/solid-kernel\/LICENSE$/,
  );
  if (!m2) throw new Error("stripHeader: line 2 is not the fixed upstream-path line");
  const upstreamPath = m2[1];

  if (lines[2] !== LINE3) throw new Error("stripHeader: line 3 is not the fixed change-set line");

  const extra = [];
  let i = 3;
  while (i < lines.length && lines[i] !== "") {
    const line = lines[i];
    if (line.startsWith("// @")) {
      if (!extraAllowed(line)) {
        throw new Error(`stripHeader: extra not allowlisted: ${line}`);
      }
      extra.push(line);
    } else if (line.startsWith("//")) {
      throw new Error(`stripHeader: non-@ comment follows the three fixed lines: ${line}`);
    } else {
      throw new Error(
        `stripHeader: expected blank line after header, got: ${JSON.stringify(line)}`,
      );
    }
    i += 1;
  }
  if (i >= lines.length || lines[i] !== "") {
    throw new Error("stripHeader: missing blank line after header");
  }
  i += 1;
  const body = lines.slice(i).join("\n");
  return { commit, upstreamPath, extra, body };
}

export function layoutMap(upstreamDir) {
  const rows = [];
  for (const [upPrefix, vendPrefix] of LAYOUT) {
    const abs = join(upstreamDir, upPrefix);
    for (const rel of walkFiles(abs)) {
      const upstream = upPrefix + rel;
      if (OMITTED.some(([rx]) => rx.test(upstream))) continue;
      let vendored = vendPrefix + rel;
      for (const [rx, repl] of RENAME) vendored = vendored.replace(rx, repl);
      rows.push({ upstream, vendored });
    }
  }
  return rows;
}

export function omittedList(upstreamDir) {
  const out = [];
  for (const [upPrefix] of LAYOUT) {
    for (const rel of walkFiles(join(upstreamDir, upPrefix))) {
      const upstream = upPrefix + rel;
      const hit = OMITTED.find(([rx]) => rx.test(upstream));
      if (hit) out.push({ upstream, reason: hit[1] });
    }
  }
  return out;
}

function loadManifest(repo) {
  const path = join(repo, MANIFEST);
  if (!existsSync(path)) throw new Error(`missing ${MANIFEST}`);
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeManifest(repo, manifest) {
  if (manifest.files && typeof manifest.files === "object") {
    const sorted = {};
    for (const key of Object.keys(manifest.files).sort()) sorted[key] = manifest.files[key];
    manifest.files = sorted;
  }
  writeFileSync(join(repo, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
}

function pkgAbs(repo, vendored) {
  return join(repo, PKG, vendored);
}

function hashUpstream(upstreamDir) {
  const files = {};
  for (const { upstream, vendored } of layoutMap(upstreamDir)) {
    files[vendored] = {
      upstream,
      sha256: sha256(readFileSync(join(upstreamDir, upstream))),
    };
  }
  return files;
}

/**
 * Bind `solid.commit` to the upstream directory when that directory is a git
 * checkout. A checkout whose HEAD is some other commit is the M1 lie (hashes
 * rewritten, pin left untouched / pointed at the wrong SHA). A directory with
 * no `.git` (the local snapshot at ~/.opensrc/.../solid/next) is legitimate —
 * warn, never silently skip, never fail.
 */
function bindUpstreamCommit(upstreamDir, commit) {
  const abs = resolve(upstreamDir);
  if (!existsSync(join(abs, ".git"))) {
    console.warn(
      `record: ${abs} is not a git checkout; cannot verify HEAD == ${commit}. ` +
        `Snapshot inputs are allowed; a git checkout whose HEAD differs is refused.`,
    );
    return "unverified-snapshot";
  }
  const res = spawnSync("git", ["-C", abs, "rev-parse", "HEAD"], {
    encoding: "utf8",
    env: gitEnv(),
  });
  if (res.error || res.status !== 0) {
    const why = `${res.error?.message ?? ""}${res.stderr ?? ""}`.trim();
    throw new Error(`record: ${abs} has .git but rev-parse HEAD failed: ${why || "git failed"}`);
  }
  const head = (res.stdout ?? "").trim();
  if (!/^[0-9a-f]{40}$/.test(head)) {
    throw new Error(`record: ${abs} HEAD is not a 40-hex SHA: ${JSON.stringify(head)}`);
  }
  if (head !== commit) {
    throw new Error(`record: upstream HEAD ${head} != commit being recorded ${commit}`);
  }
  return "git-head";
}

function filesEqual(a, b) {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    if (ak[i] !== bk[i]) return false;
    if (a[ak[i]].sha256 !== b[bk[i]].sha256) return false;
    if (a[ak[i]].upstream !== b[bk[i]].upstream) return false;
  }
  return true;
}

function writeTree(root, entries) {
  mkdirSync(root, { recursive: true });
  for (const [rel, contents] of Object.entries(entries)) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contents);
  }
}

function hasHunks(patch) {
  return typeof patch === "string" && /^@@/m.test(patch);
}

function patchFiles(patch) {
  const files = [];
  const seen = new Set();
  for (const line of (patch ?? "").split("\n")) {
    const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (!m) continue;
    const path = m[1];
    if (seen.has(path)) continue;
    seen.add(path);
    files.push(path);
  }
  return files;
}

function rewriteNoIndexPatch(text) {
  return text
    .replaceAll("a/pristine/", "a/")
    .replaceAll("b/current/", "b/")
    .replaceAll("a/pristine", "a")
    .replaceAll("b/current", "b");
}

function diffTrees(pristineDir, currentDir, parentDir) {
  const result = spawnSync(
    "git",
    [
      "-c",
      "core.pager=cat",
      "-c",
      "core.quotepath=false",
      "diff",
      "--no-index",
      "--no-ext-diff",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--",
      "pristine",
      "current",
    ],
    {
      cwd: parentDir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: gitEnv({ GIT_PAGER: "cat", PAGER: "cat" }),
    },
  );
  // git diff --no-index exits 1 when the trees differ; that is the successful path (F19).
  if (result.status !== 0 && result.status !== 1) {
    const err = (result.stderr || result.stdout || "").trim() || `exit ${result.status}`;
    throw new Error(`git diff --no-index failed: ${err}`);
  }
  return rewriteNoIndexPatch(result.stdout ?? "");
}

function hunkCount(patch) {
  const m = patch.match(/^@@/gm);
  return m ? m.length : 0;
}

/**
 * Paths the package may hold that are not a `files[]` row or a `karstAuthored` row.
 * Gitignored residue (`*.tsbuildinfo`, `node_modules`) is not a staging hazard and is not listed.
 */
export const ROOT_ALLOWLIST = new Set([
  "package.json",
  "tsconfig.json",
  "tsconfig.types.json",
  "vitest.config.ts",
  "README.md",
  "LICENSE",
  "upstream/UPSTREAM.json",
  "upstream/change-set.patch",
  "upstream/web-change-set.patch",
]);

/**
 * Every path git would stage under the package, relative to the package. One census for the
 * whole tree — including dotfiles and symlinks — so a tracked file cannot hide behind a
 * subtree filter or `isFile()`. Any git failure is a check error; an empty list on failure
 * is a silent pass.
 */
function listPackageCensus(repo) {
  const res = spawnSync(
    "git",
    [
      "-c",
      "core.quotepath=false",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      PKG,
    ],
    {
      cwd: repo,
      encoding: "utf8",
      env: gitEnv(),
    },
  );
  if (res.error || res.status !== 0) {
    const why = `${res.error?.message ?? ""}${res.stderr ?? ""}`.trim();
    return { rows: [], error: `check 1: could not census the package: ${why || "git failed"}` };
  }
  // A tracked path already deleted on disk is a pending deletion (a rebase removed it), not a
  // file the package holds; a clean checkout still census-checks whatever was committed.
  const rows = res.stdout
    .split("\n")
    .filter(Boolean)
    .map((p) => p.slice(`${PKG}/`.length))
    .filter((rel) => {
      try {
        lstatSync(pkgAbs(repo, rel));
        return true;
      } catch {
        return false;
      }
    })
    .sort();
  return { rows, error: null };
}

/** True when any path segment is dot-leading (`.hidden.d.ts`, `.d/x.d.ts`). */
function hasDotLeadingSegment(rel) {
  return rel.split("/").some((seg) => seg.startsWith("."));
}

function checkLockfile(abs, rx, label, errors, allowedLines = new Set()) {
  if (!existsSync(abs)) {
    errors.push(`check 5: missing ${label}`);
    return;
  }
  const text = readFileSync(abs, "utf8");
  const hits = [];
  for (const line of text.split("\n")) {
    if (rx.test(line) && !allowedLines.has(line.trim())) hits.push(line.trim());
  }
  if (hits.length) {
    errors.push(`check 5: registry solid-js/@solidjs line in ${label}: ${hits[0]}`);
  }
}

const ECOSYSTEM_MODULE = "packages/catalog/src/solid-ecosystem.gen.ts";
const CATALOG_MANIFEST = "packages/catalog/package.json";
const RUNTIME_DEPENDENCIES_MODULE = "packages/catalog/src/runtime-dependencies.gen.ts";
const RELEASE_CENSUS = "packages/karst/release-input-census.json";
const BROWSER_IMAGE_PINS = "packages/browser-runtime/image-pins.json";

/** Exact external runtime pins, excluding workspace packages and the fork's Solid alias. */
export function readExactRuntimeDependencies(repo, manifestPath) {
  const manifest = JSON.parse(readFileSync(join(repo, manifestPath), "utf8"));
  const catalog = readSolidCatalog(repo);
  const rows = {};
  for (const name of Object.keys(manifest.dependencies ?? {}).sort()) {
    const spec = manifest.dependencies[name];
    if (typeof spec === "string" && spec.startsWith("workspace:")) continue;
    const version = spec === SOLID_CATALOG_SPEC ? catalog[name] : spec;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$/.test(version)) {
      throw new Error(`${manifestPath}: ${name}@${spec} must resolve to an exact runtime version`);
    }
    rows[name] = version;
  }
  return rows;
}

/**
 * Files derived from the catalog, as `{ path: expected text }`: the TypeScript module product code
 * imports versions from, and the release census's exact installed rows for catalog members.
 */
function derivedFiles(repo) {
  const catalog = readSolidCatalog(repo);
  const out = {};
  const rows = Object.keys(catalog)
    .sort()
    .map((name) => `  ${JSON.stringify(name)}: ${JSON.stringify(catalog[name])},`);
  const patches = readReleasePatches(repo).map(
    ({ name, version, path }) =>
      `  { name: ${JSON.stringify(name)}, version: ${JSON.stringify(version)}, path: ${JSON.stringify(path)}, ` +
      `content: ${JSON.stringify(readFileSync(join(repo, path), "utf8"))} },`,
  );
  out[ECOSYSTEM_MODULE] =
    "// GENERATED from pnpm-workspace.yaml `catalogs.solid` and `patchedDependencies` by\n" +
    "// `node scripts/solid-kernel-vendor.mjs sync`. Do not edit; change the workspace and re-run sync.\n" +
    "// `check` (check 10) refuses a stale copy.\n" +
    `export const SOLID_ECOSYSTEM = {\n${rows.join("\n")}\n} as const;\n\n` +
    "/** pnpm patches that created projects carry (`patches/` + `patchedDependencies`): catalog members' and Pi's agent loop's. */\n" +
    `export const RELEASE_PATCHES: readonly { readonly name: string; readonly version: string; readonly path: string; readonly content: string }[] = [\n${patches.join("\n")}${patches.length ? "\n" : ""}];\n`;
  if (existsSync(join(repo, CATALOG_MANIFEST))) {
    const dependencies = Object.entries(readExactRuntimeDependencies(repo, CATALOG_MANIFEST)).map(
      ([name, version]) => `  ${JSON.stringify(`${name}@${version}`)},`,
    );
    out[RUNTIME_DEPENDENCIES_MODULE] =
      "// GENERATED from packages/catalog/package.json `dependencies` and pnpm-workspace.yaml `catalogs.solid` by\n" +
      "// `node scripts/solid-kernel-vendor.mjs sync`. Do not edit; change the source manifests and re-run sync.\n" +
      "// `sync --check` and `check` (check 10) refuse a stale copy.\n" +
      `export const CATALOG_RUNTIME_DEPENDENCIES = [\n${dependencies.join("\n")}\n] as const;\n`;
  }
  const censusPath = join(repo, RELEASE_CENSUS);
  if (existsSync(censusPath)) {
    const census = JSON.parse(readFileSync(censusPath, "utf8"));
    for (const row of census.exactInstalledDependencies ?? []) {
      if (Object.hasOwn(catalog, row.name)) row.version = catalog[row.name];
    }
    out[RELEASE_CENSUS] = `${JSON.stringify(census, null, 2)}\n`;
  }
  // The out-of-workspace probe cannot use `catalog:`; its exact pins are copies. Links stay links.
  const ecoPath = join(repo, SOLID_ECOSYSTEM_DIFF_MANIFEST);
  if (existsSync(ecoPath)) {
    const eco = JSON.parse(readFileSync(ecoPath, "utf8"));
    for (const key of ["dependencies", "devDependencies"]) {
      for (const [name, spec] of Object.entries(eco[key] ?? {})) {
        if (Object.hasOwn(catalog, name) && /^\d/.test(spec)) eco[key][name] = catalog[name];
      }
    }
    out[SOLID_ECOSYSTEM_DIFF_MANIFEST] = `${JSON.stringify(eco, null, 2)}\n`;
  }
  // The browser image downloads its pinned packages by URL and integrity; a catalog member's pin
  // takes the catalog version and the integrity the workspace lockfile records for it.
  const imagePinsPath = join(repo, BROWSER_IMAGE_PINS);
  if (existsSync(imagePinsPath)) {
    const pins = JSON.parse(readFileSync(imagePinsPath, "utf8"));
    const lock = readFileSync(join(repo, "pnpm-lock.yaml"), "utf8");
    for (const group of ["npm", "export"]) {
      for (const [name, pin] of Object.entries(pins[group] ?? {})) {
        if (!Object.hasOwn(catalog, name)) continue;
        const version = catalog[name];
        const integrity = new RegExp(
          `^  '?${RegExp.escape(`${name}@${version}`)}'?:\\n    resolution: \\{integrity: (sha512-[^}]+)\\}`,
          "mu",
        ).exec(lock)?.[1];
        if (integrity === undefined)
          throw new Error(`${BROWSER_IMAGE_PINS}: pnpm-lock.yaml records no ${name}@${version}`);
        const file = `${name.slice(name.indexOf("/") + 1)}-${version}.tgz`;
        Object.assign(pin, {
          version,
          url: `https://registry.npmjs.org/${name}/-/${file}`,
          integrity,
        });
      }
    }
    out[BROWSER_IMAGE_PINS] = `${JSON.stringify(pins, null, 2)}\n`;
  }
  return out;
}

/** Rewrite every derived copy from the catalog; returns the paths that changed. */
export function sync(repo = REPO) {
  const changed = [];
  for (const [rel, text] of Object.entries(derivedFiles(repo))) {
    const abs = join(repo, rel);
    if (existsSync(abs) && readFileSync(abs, "utf8") === text) continue;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
    changed.push(rel);
  }
  return changed;
}

/** Check only derived copies, without the fork reconstruction and declaration qualification. */
export function checkDerivedFiles(repo = REPO) {
  const errors = [];
  for (const [rel, text] of Object.entries(derivedFiles(repo))) {
    const abs = join(repo, rel);
    if (!existsSync(abs) || readFileSync(abs, "utf8") !== text) {
      errors.push(`check 10: ${rel} is stale (run: node scripts/solid-kernel-vendor.mjs sync)`);
    }
  }
  return { errors };
}

/** Lock lines the release builder's stock `solid-js` input admits; none unless it is declared. */
function releaseCompilerLockLines(repo) {
  const path = join(repo, "packages/karst/package.json");
  if (!existsSync(path)) return new Set();
  try {
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    if (manifest.devDependencies?.["solid-js"] !== SOLID_CATALOG_SPEC) return new Set();
    const version = readSolidCatalog(repo)["solid-js"];
    const lock = parseYaml(readFileSync(join(repo, "pnpm-lock.yaml"), "utf8"));
    const patchHash = lock?.patchedDependencies?.[`solid-js@${version}`];
    return nativeLockLines(version, typeof patchHash === "string" ? patchHash : undefined);
  } catch {
    return new Set();
  }
}

export function reconstruct(repo, outDir) {
  const manifest = loadManifest(repo);
  const files = manifest.files ?? {};
  mkdirSync(outDir, { recursive: true });
  for (const vendored of Object.keys(files).sort()) {
    const src = pkgAbs(repo, vendored);
    if (!existsSync(src)) throw new Error(`reconstruct: missing vendored file ${vendored}`);
    const { body } = stripHeader(readFileSync(src, "utf8"));
    const dest = join(outDir, vendored);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, body);
  }
  const patchPath = join(repo, PATCH);
  const patch = existsSync(patchPath) ? readFileSync(patchPath, "utf8") : "";
  if (hasHunks(patch)) {
    // `git apply` resolves a patch's paths from the enclosing repository ROOT, not from cwd. So if
    // outDir sits inside a git work tree, every hunk addresses a path that does not exist there and
    // git DISCARDS it — printing "Skipped patch ..." and exiting 0. The reverse patch would no-op
    // and the "pristine" arm would silently be a copy of the fork. Downstream hash comparison does
    // catch it, but as an unexplained mismatch; refusing here names the actual cause. Every real
    // caller already passes a temp dir (`check` uses mkdtemp under os.tmpdir(); the solid-ecosystem-diff
    // reconstructs under $TMPDIR).
    const top = spawnSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: outDir,
      encoding: "utf8",
      env: gitEnv(),
    });
    if (top.status === 0) {
      throw new Error(
        `reconstruct: outDir ${outDir} is inside the git work tree ${top.stdout.trim()}; ` +
          "git apply -R would resolve the patch from that root and silently skip every hunk. " +
          "Reconstruct into a directory outside any repository (os.tmpdir()).",
      );
    }
    const applied = spawnSync("git", ["apply", "-R", "--whitespace=nowarn", patchPath], {
      cwd: outDir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: gitEnv(),
    });
    if (applied.status !== 0) {
      const err = (applied.stderr || applied.stdout || "").trim() || `exit ${applied.status}`;
      throw new Error(`reconstruct: git apply -R failed: ${err}`);
    }
  }
  const hashes = {};
  for (const vendored of Object.keys(files).sort()) {
    const dest = join(outDir, vendored);
    if (!existsSync(dest)) throw new Error(`reconstruct: ${vendored} missing after apply`);
    hashes[vendored] = sha256(readFileSync(dest));
  }
  return { hashes };
}

export function record(repo, upstreamDir, { repin } = {}) {
  if (repin !== undefined && (typeof repin !== "string" || !/^[0-9a-f]{40}$/.test(repin))) {
    throw new Error("record: --repin requires a 40-hex SHA");
  }
  const manifest = loadManifest(repo);
  const incoming = hashUpstream(upstreamDir);
  if (repin) manifest.solid.commit = repin;
  const pinSource = bindUpstreamCommit(upstreamDir, manifest.solid.commit);
  // A checkout whose HEAD is the pin is the pin, even when OMITTED/LAYOUT changed the file set.
  // A snapshot cannot prove that, so its hashes must match the recorded ones.
  if (!repin && pinSource !== "git-head" && !filesEqual(incoming, manifest.files ?? {})) {
    throw new Error(
      "record: upstream tree hashes do not match MANIFEST.files (pass --repin <sha> to re-pin)",
    );
  }

  const tmp = mkdtempSync(join(tmpdir(), "solid-kernel-record-"));
  const pristineDir = join(tmp, "pristine");
  const currentDir = join(tmp, "current");
  try {
    const pristine = {};
    for (const { upstream, vendored } of layoutMap(upstreamDir)) {
      pristine[vendored] = readFileSync(join(upstreamDir, upstream));
    }
    writeTree(pristineDir, pristine);

    const current = {};
    for (const vendored of Object.keys(incoming)) {
      const dest = pkgAbs(repo, vendored);
      if (!existsSync(dest)) continue;
      current[vendored] = stripHeader(readFileSync(dest, "utf8")).body;
      if (CONFLICT_MARKER.test(current[vendored])) {
        throw new Error(`record: ${vendored} still has conflict markers`);
      }
    }
    writeTree(currentDir, current);

    const patch = diffTrees(pristineDir, currentDir, tmp);
    mkdirSync(join(repo, PKG, "upstream"), { recursive: true });
    writeFileSync(join(repo, PATCH), patch);

    manifest.files = incoming;
    // headerExtras and karstAuthored are hand-editable; record preserves them.
    // Merge extras found on disk so a later reheader is not the only writer, but
    // never delete a key someone put in the JSON.
    if (!manifest.headerExtras || typeof manifest.headerExtras !== "object") {
      manifest.headerExtras = {};
    }
    for (const vendored of Object.keys(incoming)) {
      const dest = pkgAbs(repo, vendored);
      if (!existsSync(dest)) continue;
      const { extra } = stripHeader(readFileSync(dest, "utf8"));
      if (extra.length > 0) manifest.headerExtras[vendored] = extra;
    }
    writeManifest(repo, manifest);
    return { files: incoming, hunks: hunkCount(patch), patch, pinSource };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const CONFLICT_LABELS = ["karst", "old-pin", "new-pin"];
const CONFLICT_MARKER = /^(<{7} karst|>{7} new-pin)$/m;

/**
 * Three-way merge of one file: `ours` (fork body) against `theirs` (new upstream) over `base`
 * (old upstream). Returns the merged text and whether conflict markers remain.
 */
function mergeThreeWay(tmp, ours, base, theirs) {
  if (ours === base) return { text: theirs, conflicted: false };
  if (theirs === base || theirs === ours) return { text: ours, conflicted: false };
  const [o, b, t] = ["ours", "base", "theirs"].map((name) => join(tmp, `merge-${name}`));
  writeFileSync(o, ours);
  writeFileSync(b, base);
  writeFileSync(t, theirs);
  const labels = CONFLICT_LABELS.flatMap((label) => ["-L", label]);
  const res = spawnSync("git", ["merge-file", ...labels, o, b, t], {
    encoding: "utf8",
    env: gitEnv(),
  });
  if (res.error || res.status < 0 || res.status > 127) {
    throw new Error(`git merge-file failed: ${res.error?.message ?? res.stderr}`);
  }
  return { text: readFileSync(o, "utf8"), conflicted: res.status > 0 };
}

/**
 * Move the fork to a new upstream pin: every vendored body becomes the new upstream body with the
 * recorded change set merged in three-way (old pin as base). Unforked files are replaced, removed
 * upstream files are deleted, and a clean result is recorded. Conflicted files keep standard
 * markers; resolve them, then run `record --upstream <dir>`. On an empty package this is the
 * first copy.
 */
export function rebase(repo, upstreamDir, { repin, version, verifiedBy }) {
  if (typeof repin !== "string" || !/^[0-9a-f]{40}$/.test(repin)) {
    throw new Error("rebase: requires a 40-hex upstream commit");
  }
  if (typeof version !== "string" || version === "") throw new Error("rebase: requires a version");
  bindUpstreamCommit(upstreamDir, repin);
  const manifest = loadManifest(repo);
  const oldFiles = manifest.files ?? {};
  const extras = manifest.headerExtras ?? {};
  const authored = new Set(manifest.karstAuthored ?? []);
  const tmp = mkdtempSync(join(tmpdir(), "solid-kernel-rebase-"));
  const conflicts = [];
  try {
    const baseDir = join(tmp, "base");
    reconstruct(repo, baseDir);
    const rows = layoutMap(upstreamDir);
    const incoming = new Set(rows.map((row) => row.vendored));
    for (const { upstream, vendored } of rows) {
      if (authored.has(vendored)) {
        throw new Error(`rebase: upstream now ships karstAuthored path ${vendored}`);
      }
      const theirs = readFileSync(join(upstreamDir, upstream), "utf8");
      const dest = pkgAbs(repo, vendored);
      let text = theirs;
      if (oldFiles[vendored] && existsSync(dest)) {
        const ours = stripHeader(readFileSync(dest, "utf8")).body;
        const merged = mergeThreeWay(
          tmp,
          ours,
          readFileSync(join(baseDir, vendored), "utf8"),
          theirs,
        );
        text = merged.text;
        if (merged.conflicted) conflicts.push(vendored);
      }
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(
        dest,
        renderHeader({
          commit: repin,
          version,
          upstreamPath: upstream,
          extra: extras[vendored] ?? [],
        }) + text,
      );
    }
    // Every file under a vendored prefix that the new pin does not ship: removed upstream, newly
    // OMITTED, or stale. Only a forked one needs a decision.
    const stale = new Set(Object.keys(oldFiles));
    for (const [, vendPrefix] of LAYOUT) {
      for (const rel of walkFiles(pkgAbs(repo, vendPrefix))) stale.add(vendPrefix + rel);
    }
    for (const vendored of stale) {
      if (incoming.has(vendored) || authored.has(vendored)) continue;
      const dest = pkgAbs(repo, vendored);
      const forked =
        oldFiles[vendored] !== undefined &&
        existsSync(dest) &&
        stripHeader(readFileSync(dest, "utf8")).body !==
          readFileSync(join(baseDir, vendored), "utf8");
      if (forked) {
        conflicts.push(`${vendored} (removed upstream; fork edits must move or be dropped)`);
        continue;
      }
      rmSync(dest, { force: true });
      delete extras[vendored];
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  // Verification belongs to the pin: a caller that did not establish it for `repin` records none.
  const { verified: _v, verifiedOn: _on, verifiedBy: _by, ...pin } = manifest.solid;
  manifest.solid = {
    ...pin,
    commit: repin,
    version,
    pinnedOn: today(),
    ...(verifiedBy === undefined
      ? { verified: false }
      : { verified: true, verifiedOn: today(), verifiedBy }),
  };
  manifest.files = hashUpstream(upstreamDir);
  manifest.headerExtras = extras;
  manifest.omitted = omittedList(upstreamDir).map((row) => row.upstream);
  writeManifest(repo, manifest);
  const selfPath = join(repo, PKG, "package.json");
  const self = JSON.parse(readFileSync(selfPath, "utf8"));
  writeFileSync(selfPath, `${JSON.stringify({ ...self, version }, null, 2)}\n`);
  if (conflicts.length > 0) return { conflicts, recorded: null };
  return { conflicts, recorded: record(repo, upstreamDir) };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Move a copied `@solidjs/web` artifact (`key`: one of {@link WEB_ARTIFACT_KEYS}) to the installed
 * artifact at its `npmPath`, merging its change set three-way. Returns `null` when the installed
 * artifact is already the pin.
 */
export function rebaseWeb(repo, { commit }, key = "solidWeb") {
  const manifest = loadManifest(repo);
  const spec = manifest[key];
  const npm = installedWebArtifact(repo, spec, key);
  if (npm.version === spec.version && npm.sha256 === spec.sha256) return null;
  const tmp = mkdtempSync(join(tmpdir(), "solid-kernel-rebase-web-"));
  let conflicted;
  try {
    const { spec: oldSpec } = reconstructWebArtifact(repo, tmp, key);
    const base = readFileSync(join(tmp, oldSpec.vendored), "utf8");
    const dest = pkgAbs(repo, spec.vendored);
    const current = stripWebHeader(readFileSync(dest, "utf8"), spec.changeSet);
    const merged = mergeThreeWay(tmp, current.body, base, npm.text);
    conflicted = merged.conflicted;
    writeFileSync(
      dest,
      renderWebHeader({
        version: npm.version,
        commit,
        extra: current.extra,
        artifact: spec.artifact,
        changeSet: spec.changeSet,
      }) + merged.text,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  manifest[key] = { ...spec, version: npm.version, sha256: npm.sha256 };
  manifest.solidWebSource = { ...manifest.solidWebSource, commit };
  writeManifest(repo, manifest);
  if (conflicted) return { conflicted, hunks: null };
  return { conflicted, hunks: recordWeb(repo, key).hunks };
}

function installedWebArtifact(repo, spec, key = "solidWeb") {
  if (typeof spec?.npmPath !== "string") throw new Error(`${key}.npmPath is required`);
  const abs = join(repo, spec.npmPath);
  if (!existsSync(abs))
    throw new Error(`installed @solidjs/web artifact is missing: ${spec.npmPath}`);
  const pj = JSON.parse(readFileSync(join(dirname(abs), "..", "package.json"), "utf8"));
  const text = readFileSync(abs, "utf8");
  return { version: pj.version, text, sha256: sha256(text) };
}

/** Rewrite an artifact's change set as the diff from the installed pinned artifact to its copy. */
export function recordWeb(repo, key = "solidWeb") {
  const manifest = loadManifest(repo);
  const spec = manifest[key];
  const npm = installedWebArtifact(repo, spec, key);
  if (npm.version !== spec.version || npm.sha256 !== spec.sha256) {
    throw new Error(
      `record: installed @solidjs/web ${npm.version} is not the pinned ${spec.version} artifact`,
    );
  }
  const body = stripWebHeader(
    readFileSync(pkgAbs(repo, spec.vendored), "utf8"),
    spec.changeSet,
  ).body;
  if (CONFLICT_MARKER.test(body))
    throw new Error(`record: ${spec.vendored} still has conflict markers`);
  const tmp = mkdtempSync(join(tmpdir(), "solid-kernel-record-web-"));
  try {
    writeTree(join(tmp, "pristine"), { [spec.vendored]: npm.text });
    writeTree(join(tmp, "current"), { [spec.vendored]: body });
    const patch = diffTrees(join(tmp, "pristine"), join(tmp, "current"), tmp);
    writeFileSync(join(repo, webPatchOf(spec)), patch);
    return { hunks: hunkCount(patch) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function reheader(repo = REPO) {
  const manifest = loadManifest(repo);
  const extras = manifest.headerExtras ?? {};
  const { commit, version } = manifest.solid;
  let count = 0;
  for (const vendored of Object.keys(manifest.files ?? {}).sort()) {
    const dest = pkgAbs(repo, vendored);
    if (!existsSync(dest)) throw new Error(`reheader: missing ${vendored}`);
    const { body, upstreamPath } = stripHeader(readFileSync(dest, "utf8"));
    writeFileSync(
      dest,
      renderHeader({
        commit,
        version,
        upstreamPath,
        extra: extras[vendored] ?? [],
      }) + body,
    );
    count += 1;
  }
  return { files: count };
}

export function emitTypes(repo, outDir) {
  const tsrs = join(repo, "node_modules/.bin/tsrs");
  const result = spawnSync(tsrs, ["-p", join(repo, TYPES_TSCONFIG), "--outDir", outDir], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const out = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    const why = result.error ? `${result.error.message}${out ? `\n${out}` : ""}` : out;
    throw new Error(why || `tsrs exited ${result.status}`);
  }
  const files = walkFiles(outDir);
  for (const file of files) {
    const abs = join(outDir, file);
    const text = readFileSync(abs, "utf8");
    const rewritten = text.replace(TYPES_PACKAGE_IMPORT, (whole, open, specifier, close) => {
      let target = relative(dirname(file), TYPES_PACKAGE_TARGETS[specifier]);
      if (!target.startsWith(".")) target = `./${target}`;
      return `${open}${target}${close}`;
    });
    if (rewritten !== text) writeFileSync(abs, rewritten);
  }
  return files;
}

/** `packages:` globs from `pnpm-workspace.yaml`. Missing yaml falls back to `packages/*`. */
function workspacePackageGlobs(repo) {
  const yamlPath = join(repo, "pnpm-workspace.yaml");
  const globs = [];
  if (existsSync(yamlPath)) {
    let inPackages = false;
    for (const raw of readFileSync(yamlPath, "utf8").split("\n")) {
      const line = raw.replace(/\s+#.*$/, "");
      if (/^packages:\s*$/.test(line)) {
        inPackages = true;
        continue;
      }
      if (!inPackages) continue;
      const item = /^\s+-\s+(.+?)\s*$/.exec(line);
      if (item) {
        globs.push(item[1].replace(/^['"]|['"]$/g, ""));
        continue;
      }
      if (/^\S/.test(line) && line.trim() !== "") inPackages = false;
    }
  }
  if (globs.length === 0) globs.push("packages/*");
  return globs;
}

function listWorkspaceManifests(repo) {
  const out = [];
  const seen = new Set();
  for (const glob of workspacePackageGlobs(repo)) {
    // one-segment `dir/*` only — workspace members are a single directory deep
    if (glob.endsWith("/*") && !glob.slice(0, -2).includes("*")) {
      const parent = glob.slice(0, -2);
      const parentAbs = join(repo, parent);
      if (!existsSync(parentAbs)) continue;
      for (const name of readdirSync(parentAbs)) {
        const pj = join(parentAbs, name, "package.json");
        const label = `${parent}/${name}/package.json`;
        if (!existsSync(pj) || seen.has(label)) continue;
        seen.add(label);
        out.push({ label, path: pj, name });
      }
      continue;
    }
    if (glob.includes("*")) continue;
    const pj = join(repo, glob, "package.json");
    const label = `${glob}/package.json`;
    if (!existsSync(pj) || seen.has(label)) continue;
    seen.add(label);
    out.push({ label, path: pj, name: glob.split("/").pop() });
  }
  return out;
}

const FORK_SPECIFIER = "@karst/solid-kernel";
/** Discovery only. Admission as the test program stays the exact basename `tsconfig.test.json`. */
const TSCONFIG_NAME = /^tsconfig.*\.json$/i;

/**
 * True if a `compilerOptions.paths` key can resolve `@karst/solid-kernel` or a
 * subpath of it. Exact keys, `"*"`, `"@karst/*"`, and any later spelling that
 * expands onto the fork all fail the same way.
 */
function pathKeyCanResolveFork(key) {
  if (typeof key !== "string") return false;
  if (pathPatternMatches(key, FORK_SPECIFIER)) return true;
  if (!key.includes("*")) return key.startsWith(`${FORK_SPECIFIER}/`);
  const prefix = key.slice(0, key.indexOf("*"));
  const family = `${FORK_SPECIFIER}/`;
  if (
    !(prefix.startsWith(family) || family.startsWith(prefix) || FORK_SPECIFIER.startsWith(prefix))
  ) {
    return false;
  }
  const suffix = key.slice(key.lastIndexOf("*") + 1);
  const head = prefix.length >= family.length ? prefix : family;
  const witness = `${head}x${suffix}`;
  return (
    (witness === FORK_SPECIFIER || witness.startsWith(family)) && pathPatternMatches(key, witness)
  );
}

/** TypeScript `paths` matching: each `*` is one greedy segment, including slashes. */
function pathPatternMatches(pattern, specifier) {
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === specifier;
  let pos = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i === 0) {
      if (!specifier.startsWith(part)) return false;
      pos = part.length;
      continue;
    }
    if (i === parts.length - 1) {
      return specifier.endsWith(part) && specifier.length - part.length >= pos;
    }
    const found = specifier.indexOf(part, pos);
    if (found === -1) return false;
    pos = found + part.length;
  }
  return true;
}

function readJsonConfig(absPath) {
  const { config, error } = ts.readConfigFile(absPath, (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return undefined;
    }
  });
  if (!config) {
    const msg = error ? ts.flattenDiagnosticMessageText(error.messageText, "\n") : "unreadable";
    throw new Error(msg);
  }
  return config;
}

function resolveExtendsSpec(fromDir, spec) {
  if (typeof spec !== "string") return undefined;
  const candidates = spec.endsWith(".json")
    ? [resolve(fromDir, spec)]
    : [resolve(fromDir, spec), resolve(fromDir, `${spec}.json`)];
  return candidates.find((c) => existsSync(c));
}

/**
 * `compilerOptions.paths` after `extends`, without enumerating `include`.
 * A derived `paths` replaces the parent map; if the derived file omits `paths`,
 * the parent map is inherited. Unresolvable `extends` yields whatever this
 * file itself declared (tsc cannot see the missing parent either).
 */
function resolvedCompilerOptionPaths(absPath, seen = new Set()) {
  if (seen.has(absPath)) return {};
  seen.add(absPath);
  const config = readJsonConfig(absPath);
  const own = config.compilerOptions?.paths;
  if (own && typeof own === "object") return own;
  const ext = config.extends;
  if (typeof ext === "string") {
    const next = resolveExtendsSpec(dirname(absPath), ext);
    return next === undefined ? {} : resolvedCompilerOptionPaths(next, seen);
  }
  if (Array.isArray(ext)) {
    for (let i = ext.length - 1; i >= 0; i--) {
      const next = resolveExtendsSpec(dirname(absPath), ext[i]);
      if (next === undefined) continue;
      const inherited = resolvedCompilerOptionPaths(next, seen);
      if (Object.keys(inherited).length > 0) return inherited;
    }
  }
  return {};
}

function collectTsconfigRelPaths(absDir, repo, out) {
  const stack = [absDir];
  while (stack.length) {
    const dir = stack.pop();
    let ents;
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of ents) {
      if (ent.name.startsWith(".") || SKIP_DIR.has(ent.name)) continue;
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) {
        stack.push(abs);
      } else if (ent.isFile() && TSCONFIG_NAME.test(ent.name)) {
        out.push(relative(repo, abs).replaceAll("\\", "/"));
      }
    }
  }
}

/**
 * Root-level `tsconfig*.json` (any case) plus every such file under a workspace
 * member, including nested directories. Case-insensitive on purpose: `tsc -p`
 * will load `TSConfig.json`, and a lowercase-only glob leaves that file
 * unscanned. Admission as the test program is still the exact basename
 * `tsconfig.test.json`.
 */
function listWorkspaceTsconfigs(repo) {
  const out = [];
  const seen = new Set();
  const add = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    out.push(rel);
  };
  if (existsSync(repo)) {
    for (const ent of readdirSync(repo, { withFileTypes: true })) {
      if (ent.isFile() && TSCONFIG_NAME.test(ent.name)) add(ent.name);
    }
  }
  for (const { path: pj } of listWorkspaceManifests(repo)) {
    const found = [];
    collectTsconfigRelPaths(dirname(pj), repo, found);
    for (const rel of found) add(rel);
  }
  return out;
}

export function check(repo = REPO) {
  const errors = [];
  let manifest;
  try {
    manifest = loadManifest(repo);
  } catch (err) {
    return { errors: [`check 1: ${err.message}`] };
  }
  const files = manifest.files ?? {};
  const authored = new Set(manifest.karstAuthored ?? []);
  const webArts = WEB_ARTIFACT_KEYS.map((key) => manifest[key]).filter(
    (spec) => spec && typeof spec === "object",
  );

  // 1. every git-visible path under the package is ROOT_ALLOWLIST, a files row, or
  //    karstAuthored; every files row exists; a symlink is never legal.
  const allowed = new Set([...Object.keys(files), ...authored, ...ROOT_ALLOWLIST]);
  for (const spec of webArts) {
    if (typeof spec.vendored === "string") allowed.add(spec.vendored);
    if (typeof spec.changeSet === "string") allowed.add(spec.changeSet);
  }
  const census = listPackageCensus(repo);
  if (census.error) errors.push(census.error);
  for (const rel of census.rows) {
    const abs = pkgAbs(repo, rel);
    let symlink = false;
    try {
      symlink = lstatSync(abs).isSymbolicLink();
    } catch {
      // git listed it; classify even if the inode is gone
    }
    if (symlink) {
      errors.push(`check 1: symlink not allowed: ${rel}`);
      continue;
    }
    if (rel.startsWith("types/") && hasDotLeadingSegment(rel)) {
      errors.push(`check 1: hidden path under types/: ${rel}`);
      continue;
    }
    const typesDts = rel.startsWith("types/") && rel.endsWith(".d.ts");
    if (!allowed.has(rel) && !typesDts) errors.push(`check 1: unlisted file ${rel}`);
  }
  for (const rel of Object.keys(files)) {
    if (!existsSync(pkgAbs(repo, rel))) errors.push(`check 1: missing files row ${rel}`);
  }
  for (const rel of authored) {
    if (!existsSync(pkgAbs(repo, rel))) errors.push(`check 1: missing karstAuthored row ${rel}`);
  }

  // 2. first three header lines equal renderHeader({commit: pin, upstreamPath, extra: []});
  //    extras allowlist + equals headerExtras[file]
  const headerExtras = manifest.headerExtras ?? {};
  const pin = manifest.solid?.commit;
  for (const vendored of Object.keys(files)) {
    const dest = pkgAbs(repo, vendored);
    if (!existsSync(dest)) continue;
    try {
      const text = readFileSync(dest, "utf8");
      const parsed = stripHeader(text);
      const expectedFirst3 = renderHeader({
        commit: pin,
        version: manifest.solid?.version,
        upstreamPath: files[vendored].upstream,
        extra: [],
      })
        .split("\n")
        .slice(0, 3)
        .join("\n");
      const actualFirst3 = text.split("\n").slice(0, 3).join("\n");
      if (actualFirst3 !== expectedFirst3) {
        errors.push(`check 2: header first three lines mismatch in ${vendored}`);
      }
      const expected = headerExtras[vendored] ?? [];
      if (JSON.stringify(parsed.extra) !== JSON.stringify(expected)) {
        errors.push(`check 2: extras mismatch in ${vendored}`);
      }
    } catch (err) {
      errors.push(`check 2: ${vendored}: ${err.message}`);
    }
  }

  // 3 + 4. reconstruct and compare hashes
  const tmp = mkdtempSync(join(tmpdir(), "solid-kernel-check-"));
  try {
    let hashes;
    try {
      ({ hashes } = reconstruct(repo, tmp));
    } catch (err) {
      errors.push(`check 3: reconstruct failed: ${err.message}`);
    }
    if (hashes) {
      for (const [rel, meta] of Object.entries(files)) {
        if (hashes[rel] !== meta.sha256) {
          errors.push(`check 4: reconstructed hash mismatch: ${rel}`);
        }
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 5. lockfiles — line-anchored, never a substring grep
  checkLockfile(
    join(repo, "pnpm-lock.yaml"),
    ROOT_LOCK_RE,
    "pnpm-lock.yaml",
    errors,
    releaseCompilerLockLines(repo),
  );
  checkLockfile(
    join(repo, "tools/solid-ecosystem-diff/pnpm-lock.yaml"),
    ECO_LOCK_RE,
    "tools/solid-ecosystem-diff/pnpm-lock.yaml",
    errors,
  );

  // 6. The fork has no dependencies or peers. Every Solid ecosystem consumer
  // resolves solid-js through the fork alias and uses the selected catalog pins.
  const selfPj = join(repo, PKG, "package.json");
  if (!existsSync(selfPj)) {
    errors.push("check 6: missing packages/solid-kernel/package.json");
  } else {
    const pj = JSON.parse(readFileSync(selfPj, "utf8"));
    for (const key of DEP_KEYS) {
      if (Object.hasOwn(pj, key)) {
        errors.push(`check 6: packages/solid-kernel/package.json declares ${key}`);
      }
    }
  }
  const invisibleDepKeys = [...DEP_KEYS, "devDependencies"];
  let solidCatalog = null;
  try {
    solidCatalog = readSolidCatalog(repo);
  } catch (err) {
    errors.push(`check 6: ${err.message}`);
  }
  for (const { label, path, name } of listWorkspaceManifests(repo)) {
    if (name === "solid-kernel") continue;
    let other;
    try {
      other = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      errors.push(`check 6: ${label} is not JSON: ${err.message}`);
      continue;
    }
    const runtimeAlias =
      other.dependencies?.["solid-js"] === SOLID_JS_ALIAS ||
      other.optionalDependencies?.["solid-js"] === SOLID_JS_ALIAS;
    const developmentAlias = runtimeAlias || other.devDependencies?.["solid-js"] === SOLID_JS_ALIAS;
    for (const key of invisibleDepKeys) {
      const block = other[key];
      if (!block || typeof block !== "object") continue;
      if (Object.hasOwn(block, "@karst/solid-kernel")) {
        errors.push(
          `check 6: ${label} declares @karst/solid-kernel in ${key}; use the solid-js workspace alias`,
        );
      }
      for (const depName of Object.keys(block)) {
        if (!isSolidEcosystemPackage(depName)) continue;
        const builderDevelopmentInput = name === "karst" && key === "devDependencies";
        if (depName === "solid-js") {
          const spec = block["solid-js"];
          const admittedSpec = builderDevelopmentInput ? SOLID_CATALOG_SPEC : SOLID_JS_ALIAS;
          if (spec !== admittedSpec) {
            errors.push(`check 6: ${label} declares solid-js as ${spec}; use ${admittedSpec}`);
          }
          continue;
        }
        if (depName === "@solidjs/signals") {
          errors.push(
            `check 6: ${label} declares @solidjs/signals; the fork supplies the reactive core`,
          );
        } else if (
          !builderDevelopmentInput &&
          !(key === "devDependencies" ? developmentAlias : runtimeAlias)
        ) {
          errors.push(
            `check 6: ${label} declares ${depName} in ${key} without the solid-js workspace alias`,
          );
        }
        if (solidCatalog && !Object.hasOwn(solidCatalog, depName)) {
          errors.push(`check 6: ${label} declares ${depName}; add its pin to catalogs.solid`);
        } else if (solidCatalog && block[depName] !== SOLID_CATALOG_SPEC) {
          errors.push(
            `check 6: ${label} declares ${depName} as ${block[depName]}; catalog members must use ${SOLID_CATALOG_SPEC}`,
          );
        }
      }
    }
  }

  const rootPj = join(repo, "package.json");
  if (existsSync(rootPj)) {
    let root;
    try {
      root = JSON.parse(readFileSync(rootPj, "utf8"));
    } catch (err) {
      errors.push(`check 6: package.json is not JSON: ${err.message}`);
      root = undefined;
    }
    if (root !== undefined) {
      for (const key of invisibleDepKeys) {
        const block = root[key];
        if (!block || typeof block !== "object") continue;
        for (const depName of Object.keys(block)) {
          if (isSolidEcosystemPackage(depName) || depName === "@karst/solid-kernel") {
            errors.push(
              `check 6: package.json declares ${depName}; declare Solid ecosystem packages in a workspace consumer with the solid-js workspace alias`,
            );
          }
        }
      }
    }
  }

  // Manifests cannot see a tsconfig `paths` alias. A src program that maps the
  // fork specifier typechecks an undeclared import; import-closure never walks
  // every tree and check 6 would stay green. The alias is admitted only on
  // `tsconfig.test.json`. Keys are the resolved `compilerOptions.paths` map
  // (extends + JSONC), not a regex over source text: `"*"`, `"@karst/*"`,
  // and the exact specifier are the same property.
  for (const rel of listWorkspaceTsconfigs(repo)) {
    if (basename(rel) === "tsconfig.test.json") continue;
    let paths;
    try {
      paths = resolvedCompilerOptionPaths(join(repo, rel));
    } catch (err) {
      errors.push(`check 6: ${rel} is unreadable: ${err.message}`);
      continue;
    }
    for (const key of Object.keys(paths)) {
      if (!pathKeyCanResolveFork(key)) continue;
      errors.push(
        `check 6: ${rel} maps ${key}; the fork specifier is admitted only on tsconfig.test.json`,
      );
    }
  }

  // 7. git-visible types/ (the census check 1 already built) match a fresh emit
  const typesTmp = mkdtempSync(join(tmpdir(), "solid-kernel-types-"));
  try {
    const emitted = emitTypes(repo, typesTmp);
    const typesAbs = join(repo, TYPES_DIR);
    if (!existsSync(typesAbs)) {
      errors.push("check 7: types stale: types/ (run: node scripts/solid-kernel-vendor.mjs types)");
    } else {
      const committed = census.rows
        .filter((rel) => rel.startsWith("types/"))
        .map((rel) => rel.slice("types/".length));
      const committedSet = new Set(committed);
      const emittedSet = new Set(emitted);
      const stale = (rel) =>
        `check 7: types stale: ${rel} (run: node scripts/solid-kernel-vendor.mjs types)`;
      for (const rel of emitted) {
        if (!committedSet.has(rel)) {
          errors.push(stale(rel));
          continue;
        }
        const committedAbs = join(typesAbs, rel);
        if (!existsSync(committedAbs)) {
          errors.push(stale(rel));
          continue;
        }
        const a = { sha256: sha256(readFileSync(join(typesTmp, rel))), upstream: rel };
        const b = { sha256: sha256(readFileSync(committedAbs)), upstream: rel };
        if (!filesEqual({ [rel]: a }, { [rel]: b })) errors.push(stale(rel));
      }
      for (const rel of committed) {
        if (!emittedSet.has(rel)) errors.push(stale(rel));
      }
    }
  } catch (err) {
    errors.push(`check 7: ${err.message}`);
  } finally {
    rmSync(typesTmp, { recursive: true, force: true });
  }

  // 8. each pinned @solidjs/web dist artifact ≡ stored sha256 + its reverse change set.
  //    When the npm copy is present it must match the stored pin; absence is not an error
  //    (throwaway self-test trees do not install the registry package).
  for (const key of WEB_ARTIFACT_KEYS) checkWebArtifact(repo, manifest, errors, key);

  // 9. the pins are the catalog's versions; a catalog bump without `rebase` is refused here.
  if (solidCatalog) {
    let selfVersion;
    try {
      selfVersion = JSON.parse(readFileSync(join(repo, PKG, "package.json"), "utf8")).version;
    } catch {
      selfVersion = undefined;
    }
    const pins = [
      ["solid-js", manifest.solid?.version],
      ["solid-js", selfVersion],
      ...webArts.map((spec) => ["@solidjs/web", spec.version]),
    ];
    for (const [name, pinned] of pins) {
      if (solidCatalog[name] !== pinned) {
        errors.push(
          `check 9: catalog ${name}@${solidCatalog[name]} != pinned ${pinned} (run: node scripts/solid-kernel-vendor.mjs rebase)`,
        );
      }
    }
    // 10. every derived copy of the catalog is current.
    errors.push(...checkDerivedFiles(repo).errors);
  }

  return { errors };
}

export function reconstructWebArtifact(repo, outDir, key = "solidWeb") {
  const manifest = loadManifest(repo);
  const spec = manifest[key];
  if (!spec || typeof spec !== "object") {
    throw new Error(`reconstructWebArtifact: missing ${key}`);
  }
  if (typeof spec.vendored !== "string" || typeof spec.sha256 !== "string") {
    throw new Error(`reconstructWebArtifact: ${key}.vendored and ${key}.sha256 are required`);
  }
  const src = pkgAbs(repo, spec.vendored);
  if (!existsSync(src)) throw new Error(`reconstructWebArtifact: missing ${spec.vendored}`);
  const { body } = stripWebHeader(readFileSync(src, "utf8"), spec.changeSet);
  mkdirSync(join(outDir, "web"), { recursive: true });
  const dest = join(outDir, spec.vendored);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, body);
  const patchPath = join(repo, webPatchOf(spec));
  if (!existsSync(patchPath))
    throw new Error(`reconstructWebArtifact: missing ${webPatchOf(spec)}`);
  const patch = readFileSync(patchPath, "utf8");
  if (hasHunks(patch)) {
    const top = spawnSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: outDir,
      encoding: "utf8",
      env: gitEnv(),
    });
    if (top.status === 0) {
      throw new Error(
        `reconstructWebArtifact: outDir ${outDir} is inside the git work tree ${top.stdout.trim()}; ` +
          "git apply -R would resolve the patch from that root and silently skip every hunk.",
      );
    }
    const applied = spawnSync("git", ["apply", "-R", "--whitespace=nowarn", patchPath], {
      cwd: outDir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: gitEnv(),
    });
    if (applied.status !== 0) {
      const err = (applied.stderr || applied.stdout || "").trim() || `exit ${applied.status}`;
      throw new Error(`reconstructWebArtifact: git apply -R failed: ${err}`);
    }
  }
  if (!existsSync(dest))
    throw new Error(`reconstructWebArtifact: ${spec.vendored} missing after apply`);
  return { hash: sha256(readFileSync(dest)), spec };
}

const WEB_DEFAULT_PATHS = { solidWeb: "web/web.js", solidWebServer: "web/server.js" };

function checkWebArtifact(repo, manifest, errors, key = "solidWeb") {
  const spec = manifest[key];
  const vendoredRel = typeof spec?.vendored === "string" ? spec.vendored : WEB_DEFAULT_PATHS[key];
  const abs = pkgAbs(repo, vendoredRel);
  if (!spec) {
    if (existsSync(abs)) {
      errors.push(`check 8: web artifact exists but UPSTREAM.json has no ${key}`);
    }
    return;
  }
  if (typeof spec.vendored !== "string" || typeof spec.sha256 !== "string") {
    errors.push(`check 8: ${key}.vendored and ${key}.sha256 are required`);
    return;
  }
  if (!existsSync(abs)) {
    errors.push(`check 8: missing ${spec.vendored}`);
    return;
  }
  try {
    const parsed = stripWebHeader(readFileSync(abs, "utf8"), spec.changeSet);
    const expectedFirst3 = renderWebHeader({
      version: spec.version,
      commit: manifest.solidWebSource?.commit,
      extra: [],
      artifact: spec.artifact,
      changeSet: spec.changeSet,
    })
      .split("\n")
      .slice(0, 3)
      .join("\n");
    const actualFirst3 = readFileSync(abs, "utf8").split("\n").slice(0, 3).join("\n");
    if (actualFirst3 !== expectedFirst3) {
      errors.push(`check 8: header first three lines mismatch in ${spec.vendored}`);
    }
    if (key === "solidWeb") checkClientWebBody(parsed.body, spec, errors);
  } catch (err) {
    errors.push(`check 8: ${spec.vendored}: ${err.message}`);
    return;
  }
  const tmp = mkdtempSync(join(tmpdir(), "solid-kernel-web-check-"));
  try {
    const { hash } = reconstructWebArtifact(repo, tmp, key);
    if (hash !== spec.sha256) {
      errors.push(`check 8: reconstructed hash mismatch: ${spec.vendored}`);
    }
  } catch (err) {
    errors.push(`check 8: reconstruct failed: ${err.message}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (typeof spec.npmPath === "string") {
    const npmAbs = join(repo, spec.npmPath);
    if (existsSync(npmAbs)) {
      const npmHash = sha256(readFileSync(npmAbs));
      if (npmHash !== spec.sha256) {
        errors.push(`check 8: ${spec.npmPath} sha256 ${npmHash} != ${key}.sha256 (npm pin drift)`);
      }
    }
  }
}

/** The client artifact's delegated-event extension: the stock listener, hooked in `eventHandler`. */
function checkClientWebBody(body, spec, errors) {
  if (body.includes("function eventHandler") === false) {
    errors.push(`check 8: ${spec.vendored} lost eventHandler`);
  }
  const attach = body.match(/function attachDelegatedEvent\([\s\S]*?\n\}/);
  if (!attach) {
    errors.push(`check 8: ${spec.vendored} lost attachDelegatedEvent`);
  } else if (!attach[0].includes("const handler = e => eventHandler(e, container, state)")) {
    errors.push(`check 8: attachDelegatedEvent is not the stock listener`);
  } else if (
    attach[0].includes("wrapDelegatedListener") ||
    attach[0].includes("beginDelegatedEvent")
  ) {
    errors.push(`check 8: attachDelegatedEvent must not wrap the listener`);
  }
  const handlerStart = body.indexOf("function eventHandler");
  if (handlerStart >= 0) {
    const handler = body.slice(handlerStart, body.indexOf("\nfunction", handlerStart + 1));
    if (!handler.includes("beginDelegatedEvent")) {
      errors.push(`check 8: eventHandler does not open the delegated-event hook`);
    }
  }
}

function checkSummary(repo) {
  const manifest = loadManifest(repo);
  const files = manifest.files ?? {};
  const authored = manifest.karstAuthored ?? [];
  const patch = existsSync(join(repo, PATCH)) ? readFileSync(join(repo, PATCH), "utf8") : "";
  const changed = patchFiles(patch);
  const short = (manifest.solid?.commit ?? "").slice(0, 8);
  const fileList = changed.length ? changed.join(", ") : "none";
  const vendoredWeb = WEB_ARTIFACT_KEYS.map((key) => manifest[key]?.vendored).filter(
    (rel) => typeof rel === "string",
  );
  const web = vendoredWeb.length ? ` · web artifacts ${vendoredWeb.join(", ")}` : "";
  return (
    `solid-kernel-vendor: ${Object.keys(files).length} vendored files ≡ solidjs/solid@${short}` +
    ` + change set (files: ${fileList}) · ${authored.length} karst-authored` +
    ` · extras allowlisted · no registry copy · no deps · workspace-alias consumers · types fresh${web}`
  );
}

function parseArgs(argv) {
  const verb = argv[2];
  const out = { verb, upstream: null, outDir: null, repin: undefined, checkOnly: false };
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (verb === "sync" && a === "--check") {
      out.checkOnly = true;
    } else if (a === "--upstream") {
      out.upstream = argv[++i];
    } else if (a === "--repin") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-") || !/^[0-9a-f]{40}$/.test(next)) {
        throw new Error("usage: --repin requires a 40-hex SHA");
      }
      out.repin = next;
      i += 1;
    } else if (verb === "reconstruct" && !out.outDir) {
      out.outDir = a;
    } else {
      throw new Error(`unexpected argument: ${a}`);
    }
  }
  return out;
}

/** `gitHead` of a published package version: the upstream commit the release was built from. */
function npmGitHead(name, version) {
  const res = spawnSync("npm", ["view", `${name}@${version}`, "gitHead"], { encoding: "utf8" });
  const head = (res.stdout ?? "").trim();
  if (res.status !== 0 || !/^[0-9a-f]{40}$/.test(head)) {
    throw new Error(
      `npm view ${name}@${version} gitHead failed: ${(res.stderr ?? "").trim() || head}`,
    );
  }
  return head;
}

/** A cached upstream checkout at `commit` (fetched once, by exact SHA). */
function upstreamCheckout(repo, commit) {
  const dir = join(repo, "node_modules/.cache/solid-kernel-upstream", commit);
  if (existsSync(join(dir, ".git"))) return dir;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const git = (...args) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitEnv() });
    if (res.status !== 0)
      throw new Error(`git ${args.join(" ")}: ${(res.stderr || res.stdout).trim()}`);
  };
  git("init", "--quiet");
  git("fetch", "--quiet", "--depth", "1", "https://github.com/solidjs/solid.git", commit);
  git("checkout", "--quiet", "FETCH_HEAD");
  return dir;
}

/** Replace packages/solid-kernel/types with a fresh declaration emit. */
function writeTypes(repo) {
  const dest = join(repo, TYPES_DIR);
  const tmp = mkdtempSync(join(tmpdir(), "solid-kernel-types-emit-"));
  let placed = false;
  try {
    const emitted = emitTypes(repo, tmp);
    rmSync(dest, { recursive: true, force: true });
    try {
      renameSync(tmp, dest);
      placed = true;
    } catch {
      cpSync(tmp, dest, { recursive: true });
    }
    return emitted.length;
  } finally {
    if (!placed) rmSync(tmp, { recursive: true, force: true });
  }
}

export function main(argv = process.argv, repo = REPO) {
  try {
    const { verb, upstream, outDir, repin, checkOnly } = parseArgs(argv);
    if (!verb) {
      console.error(
        "usage: solid-kernel-vendor.mjs check | rebase | record | sync | reconstruct | reheader | types",
      );
      return 1;
    }
    if (verb === "rebase") {
      const catalog = readSolidCatalog(repo);
      const version = catalog["solid-js"];
      const commit = npmGitHead("solid-js", version);
      const dir = upstream ? resolve(upstream) : upstreamCheckout(repo, commit);
      const verifiedBy = upstream
        ? undefined
        : `npm registry gitHead of solid-js@${version}, then git fetch of that exact 40-hex commit`;
      const kernel = rebase(repo, dir, { repin: commit, version, verifiedBy });
      const webCommit = npmGitHead("@solidjs/web", catalog["@solidjs/web"]);
      const webKeys = WEB_ARTIFACT_KEYS.filter((key) => loadManifest(repo)[key]);
      const webResults = webKeys.map((key) => [key, rebaseWeb(repo, { commit: webCommit }, key)]);
      const conflicts = [
        ...kernel.conflicts,
        ...webResults
          .filter(([, result]) => result?.conflicted)
          .map(([key]) => loadManifest(repo)[key].vendored),
      ];
      const rebasedWeb = webResults.filter(([, result]) => result);
      const web = rebasedWeb.length
        ? { hunks: rebasedWeb.map(([, result]) => result.hunks).join("+") }
        : null;
      if (conflicts.length > 0) {
        console.error(`rebased to solid-js@${version} (${commit}) with conflicts:`);
        for (const path of conflicts) console.error(`  ${path}`);
        console.error("resolve the markers, then run: node scripts/solid-kernel-vendor.mjs record");
        return 1;
      }
      const types = writeTypes(repo);
      const synced = sync(repo);
      console.log(
        `rebased to solid-js@${version} (${commit}) · ${kernel.recorded.hunks} hunks` +
          (web ? ` · web ${web.hunks} hunks` : " · web unchanged") +
          ` · ${types} declaration files · synced ${synced.length ? synced.join(", ") : "nothing"}`,
      );
      return 0;
    }
    if (verb === "check") {
      const { errors } = check(repo);
      if (errors.length) {
        for (const e of errors) console.error(e);
        console.error(`solid-kernel-vendor: ${errors.length} error(s)`);
        return 1;
      }
      console.log(checkSummary(repo));
      return 0;
    }
    if (verb === "record") {
      const commit = repin ?? loadManifest(repo).solid.commit;
      const dir = upstream ? resolve(upstream) : upstreamCheckout(repo, commit);
      const recorded = record(repo, dir, { repin });
      const bound =
        recorded.pinSource === "git-head" ? " · pin bound to HEAD" : " · pin unbound (snapshot)";
      const webKeys = WEB_ARTIFACT_KEYS.filter((key) => loadManifest(repo)[key]);
      const web = webKeys.length
        ? ` · web ${webKeys.map((key) => recordWeb(repo, key).hunks).join("+")} hunks`
        : "";
      const types = writeTypes(repo);
      console.log(
        `recorded ${Object.keys(recorded.files).length} files · ${recorded.hunks} hunks${bound}${web}` +
          ` · ${types} declaration files`,
      );
      return 0;
    }
    if (verb === "sync") {
      if (checkOnly) {
        const { errors } = checkDerivedFiles(repo);
        if (errors.length) {
          for (const error of errors) console.error(error);
          return 1;
        }
        console.log("solid-kernel-vendor: derived copies are current");
        return 0;
      }
      const synced = sync(repo);
      console.log(`synced ${synced.length ? synced.join(", ") : "nothing (already current)"}`);
      return 0;
    }
    if (verb === "reconstruct") {
      if (!outDir) throw new Error("reconstruct requires <outDir>");
      const { hashes } = reconstruct(repo, resolve(outDir));
      console.log(`reconstructed ${Object.keys(hashes).length} files`);
      return 0;
    }
    if (verb === "reheader") {
      const { files } = reheader(repo);
      console.log(`reheadered ${files} files`);
      return 0;
    }
    if (verb === "types") {
      console.log(`emitted ${writeTypes(repo)} declaration files into packages/solid-kernel/types`);
      return 0;
    }
    throw new Error(`unknown verb: ${verb}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    return 1;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
