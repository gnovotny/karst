#!/usr/bin/env node
/**
 * scripts/lint-typecheck-coverage.mjs — every visible TypeScript file is a declared root of some
 * tsconfig the typecheck gate actually runs.
 *
 * WHY THIS EXISTS. Twice now the same silence has been found by reading rather than by a gate:
 *
 *   1 · The 2026-08-12 purge deleted `harness/src/v0.1-agent/{measured-run,measured-harness,
 *       interactive-agent-shell}.ts` while `scripts/v01-agent-loop.mts` and
 *       `scripts/v01-agent-shell.mts` still imported them. `pnpm -r typecheck` was green through
 *       it: `-r` visits workspace projects, and NOTHING included `scripts/`. Both entrypoints died
 *       at `ERR_MODULE_NOT_FOUND`.
 *   2 · The root `tsconfig.json` added to close (1) enrolled `scripts/` and stopped there. It left
 *       `harness/scripts/`, `harness/cc-api/`, `harness/pi-api/`, `tools/`, every
 *       `vitest.config.ts`, `packages/daemon/scripts/` and `packages/style-engine/bench/` checked
 *       by nothing — 144 tracked files. `harness/scripts/generate-compiled-base-manual.mts` was
 *       already dead exactly the way (1) was dead, and `packages/daemon/scripts/loop-feel.ts` was
 *       missing a `styleHead` that `OpenSessionOptions` had made required.
 *
 * Both fixes were rosters, and a roster only ever pays off its own instance: the directory added
 * tomorrow is invisible again by default. This is the gate that makes the property hold instead of
 * the roster — a new directory, a new package-root file, a new `.mts` beside an existing one all
 * fail here until some tsconfig claims them.
 *
 * WHAT IT GATES. Four things:
 *
 *   1 · The gate's own SHAPE. The root `typecheck` script must still be `tsrs -p <config> &&
 *       pnpm -r typecheck`. Either half alone reopens the hole — `pnpm -r` never visits the
 *       workspace root, and `tsrs -p tsconfig.json` never visits the members — so the composition
 *       is the invariant, not either part. tsrs is the repository's one TypeScript 7.
 *   2 · Every workspace member DECLARES a `typecheck` script. `pnpm -r run <script>` skips a
 *       member that lacks it *in silence*, which is a whole package going unchecked with a green
 *       tick over it.
 *   3 · Every tracked `.ts` / `.mts` / `.cts` / `.tsx` is a declared root of one of those configs.
 *   4 · Every exemption below still matches something. A stale exemption is an unguarded hole
 *       wearing a comment.
 *
 * ROOTS, NOT REACHABILITY. Coverage is measured with TypeScript's config parser, whose `fileNames`
 * are the roots `include`/`exclude` select — deliberately NOT a program's reachable files, which
 * also list whatever imports happen to pull in. A file that is only checked because something else
 * imports it loses its coverage the moment that importer is deleted, silently, which is the
 * failure mode this whole gate exists for. Three files were in exactly that state when this landed
 * (`packages/{browser-shell,app-host}/build.d.mts`) and
 * are now explicit roots. The configs are parsed in this process with the TypeScript 6 config
 * parser, whose include/exclude selection is the compiler's; tsrs has no `--showConfig`, and a
 * parse here costs no pnpm and compiler process per config.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "@typescript/typescript6";

import { isPublic, isPublicMirror } from "./public-mirror.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Tracked TypeScript that no tsconfig claims ON PURPOSE. Every entry is a corpus the compiler must
 * not judge — authored input, a golden snapshot, or staged output — and every one is outside
 * the owning tsconfig's roots, either excluded or outside its include paths. This list exists so
 * the gate can tell "deliberately excluded" from "never noticed", and check 4 above keeps it from
 * outliving its subject.
 *
 * A `prefix` matches by path prefix; a `suffix` narrows it to one file shape. The public mirror
 * (`public-mirror.mjs`) drops the entries under private paths, whose subjects it does not ship.
 */
const ALL_EXEMPT = [
  {
    prefix: "docs/receipts/browser-thin-layer-phase-0-2026-10-03/pi-sdk/",
    why: "dated Pi SDK browser probe and receipt, retained as historical measurement evidence. Its worker/page TypeScript reproduces that experiment rather than serving as current-tree source. Preserve its bytes and paths; `tsconfig.json` excludes this exact corpus.",
  },
  {
    prefix: "docs/receipts/preparation-performance/cold-scale-2026-09-23/cold-scale.test.ts",
    why: "measurement harness run by its own `vitest.config.ts`; it imports daemon and client-compiler source, which pulls the Solid kernel source into the root program, where `@solidjs/signals` does not resolve. The owning packages' typechecks cover that source. `tsconfig.json` excludes this exact file.",
  },
  {
    prefix: "packages/browser-runtime/harness/test/fixtures/cloudflare-t7-app/",
    why: "an exported app's tree (T7), input data the Cloudflare tab build tests bundle for the browser and the Worker; it imports `karst/*` and project packages only an exported project installs. `packages/browser-runtime/tsconfig.json` excludes it.",
  },
  {
    prefix: "packages/browser-runtime/harness/scripts/",
    why: "browser harness commands run directly by tsx; they import package source by `.ts` path and read untyped browser values. The package typecheck intentionally excludes standalone harness scripts.",
  },
  {
    prefix: "packages/catalog/test/fixtures/starters/",
    why: "starter projects used as test data: authored project source that Karst's own gate compiles and judges, not package code. `packages/catalog/tsconfig.test.json` excludes this corpus.",
  },
  {
    prefix: "packages/catalog/starters/melty-karts/",
    why: "starter project source importing the packages its own `starter.json` declares (three, howler, solid-three, ...), which the catalog does not install; the gate type-checks it in a created project against those packages. `packages/catalog/tsconfig.starters.json` excludes it.",
  },
  {
    prefix: "packages/catalog/src/vendor/tweakcn/",
    why: "tweakcn's theme presets, vendored verbatim; `scripts/gen-catalog-themes.mts` reads them as data. The file imports tweakcn's own `../types/theme`, which is not vendored, so it cannot type-check alone. `packages/catalog/tsconfig.json` does not include `src/vendor`.",
  },
  {
    prefix: "packages/client-compiler/test/differential/fixture/",
    why: "raw stock/client differential source inputs read by the differential harness and compiled as test data, not standalone package code. `packages/client-compiler/tsconfig.json` excludes this corpus.",
  },
  {
    prefix: "packages/nf-transform/test/fixtures/",
    why: "authored TSX corpus; whole directories exist to be REFUSED (component-invalid/, refs/invalid/, rung15/invalid/, style-source-upgrade/refuse-*), so a clean typecheck would falsify the fixture. `packages/nf-transform/tsconfig.json` excludes it.",
  },
  {
    prefix: "packages/solid-kernel/signals/tests/",
    why: "copied Solid upstream runtime tests run under Vitest but are excluded from the fork's typecheck; some are not type-clean under the selected compiler. The package tsconfig and README document this boundary.",
  },
  {
    prefix: "packages/solid-kernel/solid/test/",
    why: "copied Solid upstream runtime tests run under Vitest but are excluded from the fork's typecheck; some are not type-clean under the selected compiler. The package tsconfig and README document this boundary.",
  },
];

export const EXEMPT = isPublicMirror(REPO)
  ? ALL_EXEMPT.filter((entry) => isPublic(entry.prefix))
  : ALL_EXEMPT;

const TS_FILE = /\.(?:ts|mts|cts|tsx)$/;

/**
 * TypeScript visible to the working-tree census, repo-relative, sorted. This includes tracked
 * files and non-ignored untracked files, but excludes paths deleted from the working tree.
 */
export function trackedTypeScript(repo = REPO) {
  const listed = [
    ...execFileSync("git", ["ls-files", "-z", "--cached"], { cwd: repo, encoding: "utf8" }).split(
      "\0",
    ),
    ...execFileSync("git", ["ls-files", "-z", "--others", "--exclude-standard"], {
      cwd: repo,
      encoding: "utf8",
    }).split("\0"),
  ];
  return [...new Set(listed)]
    .filter((p) => p !== "" && TS_FILE.test(p))
    .filter((p) => existsSync(join(repo, p)))
    .sort();
}

/**
 * The tsconfigs the gate runs, derived from the gate rather than restated beside it: the root
 * config named by the root `typecheck` script, plus each workspace member's. Throws on any shape
 * this checker cannot read, because an unreadable gate is an unproven one.
 */
export function gateConfigs(repo = REPO) {
  const rootManifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  const script = rootManifest.scripts?.typecheck ?? "";
  const composed = /^tsrs -p (\S+) && pnpm -r typecheck$/.exec(script);
  if (!composed) {
    throw new Error(
      `root "typecheck" script must be \`tsrs -p <config> && pnpm -r typecheck\`; found \`${script}\`. ` +
        "Both halves are load-bearing: `pnpm -r` never visits the workspace root, and `tsrs -p` " +
        "never visits the members.",
    );
  }

  // The THIRD authority. `scripts/` is owned by its own `scripts/tsconfig.json` and
  // deliberately not by the root config: two configs claiming one directory typecheck it twice
  // under different options, which is two authorities for one question. That means this checker
  // cannot derive the whole gate from the root `typecheck` script alone — `typecheck:scripts` is a
  // separate CI step, and a file it covers is covered. Read rather than assumed, for the same
  // reason the root script is: a checker that hard-codes the gate stops tracking it.
  const scriptsScript = rootManifest.scripts?.["typecheck:scripts"];
  const scriptsConfig =
    scriptsScript === undefined ? undefined : /^tsrs -p (\S+)$/.exec(scriptsScript)?.[1];
  if (scriptsScript !== undefined && scriptsConfig === undefined) {
    throw new Error(
      `root "typecheck:scripts" script must be \`tsrs -p <config>\`; found \`${scriptsScript}\`. ` +
        "This checker reads it to learn which config owns `scripts/`; a shape it cannot parse " +
        "would silently drop that directory from the covered set and report its files as holes.",
    );
  }

  const workspace = readFileSync(join(repo, "pnpm-workspace.yaml"), "utf8");
  const globs = workspace
    .split("\n")
    .map((line) => /^\s+-\s+(\S+)\s*$/.exec(line)?.[1])
    .filter((g) => g !== undefined && !g.includes(":"));
  const members = [];
  for (const glob of globs) {
    if (glob.endsWith("/*")) {
      const parent = glob.slice(0, -2);
      const entries = [
        ...new Set([
          ...execFileSync("git", ["ls-files", "-z", "--cached", `${parent}/*/package.json`], {
            cwd: repo,
            encoding: "utf8",
          }).split("\0"),
          ...execFileSync(
            "git",
            ["ls-files", "-z", "--others", "--exclude-standard", `${parent}/*/package.json`],
            { cwd: repo, encoding: "utf8" },
          ).split("\0"),
        ]),
      ]
        .filter((p) => p !== "" && p.split("/").length === 3)
        .filter((p) => existsSync(join(repo, p)));
      members.push(...entries.map((p) => dirname(p)));
    } else if (existsSync(join(repo, glob, "package.json"))) {
      members.push(glob);
    }
  }

  const configs = [{ dir: ".", config: composed[1] }];
  if (scriptsConfig !== undefined) {
    // `dir` is the config's OWN directory, as for a member: the entry names the directory the
    // script would run its compiler in and the config relative to it.
    const at = scriptsConfig.lastIndexOf("/");
    configs.push(
      at === -1
        ? { dir: ".", config: scriptsConfig }
        : { dir: scriptsConfig.slice(0, at), config: scriptsConfig.slice(at + 1) },
    );
  }
  for (const member of members.sort()) {
    const manifest = JSON.parse(readFileSync(join(repo, member, "package.json"), "utf8"));
    const own = manifest.scripts?.typecheck;
    if (own === undefined) {
      throw new Error(
        `workspace member ${member} declares no \`typecheck\` script — \`pnpm -r run typecheck\` ` +
          "SKIPS it in silence, so the whole package would go unchecked under a green tick.",
      );
    }
    for (const config of parseMemberTypecheck(own, member, repo)) {
      configs.push({ dir: member, config });
    }
  }
  return configs;
}

/**
 * A member `typecheck` runs `tsrs -p <config>`, the repository's TypeScript 7, with multiple
 * programs joined by `&&`. Two programs are legal only when their declared roots are disjoint (src vs
 * test). `tsconfig.test.json` is never a sole program: it is the fork-admitting
 * half of that split, and collapsing to it lets that half typecheck src.
 */
export function parseMemberTypecheck(script, member, repo = REPO) {
  const parts = script.split(/\s+&&\s+/);
  const configs = [];
  for (const part of parts) {
    const named = /^tsrs -p (\S+)$/.exec(part);
    if (!named) {
      throw new Error(
        `${member} "typecheck" must be \`tsrs -p <config>\`, optionally joined by &&; found \`${script}\`.`,
      );
    }
    configs.push(named[1]);
  }
  if (configs.length === 1 && basename(configs[0]) === "tsconfig.test.json") {
    throw new Error(
      `${member} "typecheck" names tsconfig.test.json as its only program; two programs must own different roots (src vs test).`,
    );
  }
  if (configs.length >= 2) {
    const owned = configs.map((config) => ({
      config,
      roots: new Set(memberConfigRoots(member, config, repo)),
    }));
    for (let i = 0; i < owned.length; i++) {
      for (let j = i + 1; j < owned.length; j++) {
        const overlap = [...owned[i].roots].filter((f) => owned[j].roots.has(f)).sort();
        if (overlap.length === 0) continue;
        const shown = overlap.slice(0, 3).join(", ");
        const extra = overlap.length > 3 ? ` (+${overlap.length - 3} more)` : "";
        throw new Error(
          `${member} "typecheck" programs ${owned[i].config} and ${owned[j].config} both own ${shown}${extra} — two programs are legal only when they own different roots.`,
        );
      }
    }
  }
  return configs;
}

/** Declared roots of a member config, via the compiler's include/exclude selection. */
function memberConfigRoots(member, config, repo) {
  const abs = join(repo, member, config);
  if (!existsSync(abs)) {
    throw new Error(`${member} "typecheck" names ${config}, which does not exist.`);
  }
  try {
    return configFileRoots(abs, repo);
  } catch (error) {
    throw new Error(`${member} "typecheck" cannot read ${config}: ${error.message}`);
  }
}

/** Root files selected by one config, relative to the repo. */
function configFileRoots(abs, repo) {
  const { config: json, error } = ts.readConfigFile(abs, ts.sys.readFile);
  if (json === undefined) {
    throw new Error(
      error ? ts.flattenDiagnosticMessageText(error.messageText, "\n") : "unreadable",
    );
  }
  const parsed = ts.parseJsonConfigFileContent(json, ts.sys, dirname(abs), undefined, abs);
  if (parsed.errors.length > 0) {
    throw new Error(
      parsed.errors
        .map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n"))
        .join("\n"),
    );
  }
  return (parsed.fileNames ?? []).map((f) => relative(repo, f).replaceAll("\\", "/"));
}

/** The repo-relative root files a tsconfig declares. */
export function declaredRoots({ dir, config }, repo = REPO) {
  const abs = join(repo, dir, config);
  if (!existsSync(abs)) {
    throw new Error(`typecheck config ${relative(repo, abs)} does not exist.`);
  }
  try {
    return configFileRoots(abs, repo);
  } catch (error) {
    throw new Error(`typecheck config ${relative(repo, abs)} cannot be read: ${error.message}`);
  }
}

const matches = (entry, path) =>
  path.startsWith(entry.prefix) && (entry.suffix === undefined || path.endsWith(entry.suffix));

export function isExempt(path, exempt = EXEMPT) {
  return exempt.some((entry) => matches(entry, path));
}

/** The pure verdict: what is unclaimed, and which exemptions no longer describe anything. */
export function evaluate(tracked, covered, exempt = EXEMPT) {
  const claimed = covered instanceof Set ? covered : new Set(covered);
  return {
    uncovered: tracked.filter((p) => !claimed.has(p) && !isExempt(p, exempt)),
    stale: exempt.filter((entry) => !tracked.some((p) => matches(entry, p))),
  };
}

export function main() {
  const tracked = trackedTypeScript();
  if (tracked.length === 0) {
    console.error(
      "lint-typecheck-coverage: no tracked TypeScript found; refusing to report green.",
    );
    return 1;
  }

  let configs;
  try {
    configs = gateConfigs();
  } catch (error) {
    console.error(`lint-typecheck-coverage: ${error.message}`);
    return 1;
  }

  const covered = new Set();
  for (const entry of configs) {
    for (const file of declaredRoots(entry)) covered.add(file);
  }

  const { uncovered, stale } = evaluate(tracked, covered);

  for (const entry of stale) {
    console.error(
      `lint-typecheck-coverage: exemption \`${entry.prefix}${entry.suffix ?? ""}\` matches no ` +
        "tracked file. Delete it — a stale exemption is an unguarded hole wearing a comment.",
    );
  }
  if (uncovered.length > 0) {
    console.error(
      `lint-typecheck-coverage: ${uncovered.length} tracked TypeScript file(s) are the root of NO ` +
        "tsconfig the typecheck gate runs, so `pnpm typecheck` cannot see a defect in them:",
    );
    for (const file of uncovered) console.error(`  ${file}`);
    console.error(
      "Fix by adding the file or its directory to the owning tsconfig's `include` — or, if it is " +
        "input data the compiler must not judge, exclude it there AND record it in EXEMPT with a " +
        "reason.",
    );
  }
  if (uncovered.length > 0 || stale.length > 0) return 1;

  console.log(
    `lint-typecheck-coverage: ${tracked.length} tracked TypeScript file(s), ` +
      `${configs.length} tsconfig(s), ${EXEMPT.length} recorded exemption(s) — all covered.`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
