import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Features, transform } from "lightningcss";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { Scanner } from "@tailwindcss/oxide";
import { normalizeSource, printModule } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import {
  LIGHTNINGCSS_PACKAGE,
  NATIVE_SELECTION_POLICY_VERSION,
  OXIDE_PACKAGE,
  TAILWIND_V432_OPTIMIZER_PRESET,
  assertOptionalRosterMatchesPublishedWrappers,
  completeOptionalNativeRoster,
  exactNativeBindingName,
  resolvedPackageManifestPath,
  selectedNativeBinding,
  styleCompileNativeAuthority,
} from "./native-fixture";
import {
  TAILWIND_VITE_ORACLE_ROOT,
  classifyOracleDifference,
  expectedRefusalRoster,
  normalizeSemanticCss,
  semanticCssDeltaSelectors,
  semanticRuleSelectors,
} from "../src/oracle";
import {
  CSS_ENTRY_ACCEPTANCE_MANIFEST,
  acceptanceManifestCoverageFailures,
} from "./support/acceptance-manifest";
import { CSS_ENTRY_RESERVED_DIAGNOSTICS } from "./support/diagnostics";
import { DIAGNOSTICS } from "../../authoring-surface/src/registry/diagnostics";
import {
  discoverProjectCandidates,
  OxideScannerError,
  type FrozenDocument,
  type SourceSetInput,
} from "../src/oxide-scanner";
import { expandSourceSet, SourceSetError } from "../src/source-set";
import {
  projectCandidateSetIdOf,
  styleArtifactIdOf,
  styleCompileInputIdOf,
  StyleCompileIdentityError,
  STYLE_GRAPH_LIMITS,
} from "../src/identity";
import { OPTIMIZER_PRESET_ID, optimizeCss, lightningTransformOptions } from "../src/optimizer";
import { styleDependencyGraphIdOf } from "@karst/nf-transform";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(PACKAGE_ROOT, "..", "..");

function packageIntegrity(lock: string, packageKey: string): string | undefined {
  const escapedKey = packageKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const row = lock.match(
    new RegExp(`^  (?:${escapedKey}|'${escapedKey}'|"${escapedKey}"):\\n((?:    .*\\n)*)`, "m"),
  );
  return row?.[1]?.match(/^    resolution: \{integrity: ([^}]+)\}$/m)?.[1];
}

// Only this reviewed adapter may load Oxide. All other source modules remain
// subject to the direct-import and filesystem-scan assertions below.
const NATIVE_ADAPTER_SOURCE_FILES = new Set([path.join(PACKAGE_ROOT, "src/oxide-scanner.ts")]);

function productionEngineSourceFiles(): string[] {
  return walkFiles(path.join(PACKAGE_ROOT, "src"), ".ts").filter(
    (file) => !NATIVE_ADAPTER_SOURCE_FILES.has(file) && !file.endsWith(".d.ts"),
  );
}

function productionEngineSources(): string {
  return productionEngineSourceFiles()
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}

function walkFiles(root: string, suffix: string): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) visit(full);
      else if (full.endsWith(suffix)) out.push(full);
    }
  };
  visit(root);
  return out.sort();
}

describe("style CSS-entry pins and native identity", () => {
  test("declares exact direct production pins for Oxide 4.3.2 and Lightning CSS 1.32.0", () => {
    const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
    expect(manifest.dependencies["@tailwindcss/oxide"]).toBe("4.3.2");
    expect(manifest.dependencies.lightningcss).toBe("1.32.0");
    expect(OXIDE_PACKAGE).toEqual({ name: "@tailwindcss/oxide", version: "4.3.2" });
    expect(LIGHTNINGCSS_PACKAGE).toEqual({ name: "lightningcss", version: "1.32.0" });

    const oxideManifest = JSON.parse(
      readFileSync(resolvedPackageManifestPath("@tailwindcss/oxide"), "utf8"),
    );
    const lightningManifest = JSON.parse(
      readFileSync(resolvedPackageManifestPath("lightningcss"), "utf8"),
    );
    expect(oxideManifest.version).toBe("4.3.2");
    expect(lightningManifest.version).toBe("1.32.0");
  });

  test("lock-integrity-gates each package's complete optional native platform roster", () => {
    const lock = readFileSync(path.join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    for (const { wrapper, roster } of completeOptionalNativeRoster()) {
      const wrapperKey = `${wrapper.name}@${wrapper.version}`;
      expect(packageIntegrity(lock, wrapperKey), wrapperKey).toMatch(/^sha512-/);
      expect(roster.length).toBeGreaterThan(8);
      for (const binding of roster) {
        const key = `${binding.name}@${binding.version}`;
        expect(packageIntegrity(lock, key), key).toBe(binding.integrity);
        expect(binding.integrity).toMatch(/^sha512-/);
      }
    }
  });

  test("records the selected native binding as compile-input authority, not artifact identity", () => {
    const oxide = selectedNativeBinding("oxide");
    const lightning = selectedNativeBinding("lightningcss");
    expect(oxide.role).toBe("oxide");
    const lock = readFileSync(path.join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    expect(oxide.wrapper.name).toBe(OXIDE_PACKAGE.name);
    expect(oxide.wrapper.version).toBe(OXIDE_PACKAGE.version);
    expect(oxide.wrapper.integrity).toBe(
      packageIntegrity(lock, `${OXIDE_PACKAGE.name}@${OXIDE_PACKAGE.version}`),
    );
    expect(oxide.binding.name).toMatch(/@tailwindcss\/oxide-/);
    expect(oxide.binding.integrity).toMatch(/^sha512-/);
    expect(lightning.role).toBe("lightningcss");
    expect(lightning.wrapper.name).toBe(LIGHTNINGCSS_PACKAGE.name);
    expect(lightning.wrapper.version).toBe(LIGHTNINGCSS_PACKAGE.version);
    expect(lightning.wrapper.integrity).toBe(
      packageIntegrity(lock, `${LIGHTNINGCSS_PACKAGE.name}@${LIGHTNINGCSS_PACKAGE.version}`),
    );
    expect(lightning.binding.name).toMatch(/^lightningcss-/);
    expect(NATIVE_SELECTION_POLICY_VERSION).toBe("style-native-selection-v2");

    const compile = styleCompileNativeAuthority();
    expect(compile.oxide.binding.integrity).toBe(oxide.binding.integrity);
    expect(compile.lightningcss.binding.integrity).toBe(lightning.binding.integrity);
    expect(compile.policyVersion).toBe(NATIVE_SELECTION_POLICY_VERSION);
    expect(JSON.stringify(compile)).not.toContain("StyleArtifactId");
    expect(() => assertOptionalRosterMatchesPublishedWrappers()).not.toThrow();
    expect(compile.oxide.binding.name).toBe("@tailwindcss/oxide-linux-x64-gnu");
    expect(compile.lightningcss.binding.name).toBe("lightningcss-linux-x64-gnu");
    expect(compile.oxide.binding.name).not.toContain("wasm32-wasi");
  });

  test("exact native v2 selects one linux/arch/libc binding with no ABI fallback", () => {
    expect(exactNativeBindingName("oxide", { platform: "linux", arch: "x64", libc: "gnu" })).toBe(
      "@tailwindcss/oxide-linux-x64-gnu",
    );
    expect(
      exactNativeBindingName("lightningcss", { platform: "linux", arch: "x64", libc: "gnu" }),
    ).toBe("lightningcss-linux-x64-gnu");
    expect(exactNativeBindingName("oxide", { platform: "linux", arch: "x64", libc: "musl" })).toBe(
      "@tailwindcss/oxide-linux-x64-musl",
    );
    expect(
      exactNativeBindingName("lightningcss", { platform: "linux", arch: "x64", libc: "musl" }),
    ).toBe("lightningcss-linux-x64-musl");
    expect(exactNativeBindingName("oxide", { platform: "linux", arch: "arm64", libc: "gnu" })).toBe(
      "@tailwindcss/oxide-linux-arm64-gnu",
    );
    expect(exactNativeBindingName("oxide", { platform: "linux", arch: "arm", libc: "gnu" })).toBe(
      "@tailwindcss/oxide-linux-arm-gnueabihf",
    );
    expect(exactNativeBindingName("oxide", { platform: "linux", arch: "arm", libc: "musl" })).toBe(
      "@tailwindcss/oxide-linux-arm-musleabihf",
    );
    expect(
      exactNativeBindingName("lightningcss", { platform: "linux", arch: "arm", libc: "gnu" }),
    ).toBe("lightningcss-linux-arm-gnueabihf");
    expect(exactNativeBindingName("oxide", { platform: "win32", arch: "x64", libc: null })).toBe(
      "@tailwindcss/oxide-win32-x64-msvc",
    );
    expect(
      exactNativeBindingName("lightningcss", { platform: "win32", arch: "arm64", libc: null }),
    ).toBe("lightningcss-win32-arm64-msvc");
    expect(exactNativeBindingName("oxide", { platform: "darwin", arch: "arm64", libc: null })).toBe(
      "@tailwindcss/oxide-darwin-arm64",
    );

    const unsupported = [
      { platform: "linux", arch: "ppc64", libc: "gnu" as const },
      { platform: "aix", arch: "ppc64", libc: null },
      { platform: "linux", arch: "x64", libc: null },
      { platform: "wasi", arch: "wasm32", libc: null },
    ];
    for (const host of unsupported) {
      expect(() => exactNativeBindingName("oxide", host)).toThrow(
        expect.objectContaining({ code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" }),
      );
      expect(() => exactNativeBindingName("lightningcss", host)).toThrow(
        expect.objectContaining({ code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" }),
      );
    }
    expect(
      exactNativeBindingName("oxide", { platform: "linux", arch: "x64", libc: "gnu" }),
    ).not.toContain("wasm32-wasi");
  });

  test("oracle-only packages stay outside the production import closure", () => {
    const allSrc = walkFiles(path.join(PACKAGE_ROOT, "src"), ".ts")
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    expect(allSrc).not.toContain("@tailwindcss/node");
    expect(allSrc).not.toContain("@tailwindcss/vite");
    expect(allSrc).not.toContain('from "vite"');
    expect(allSrc).not.toContain("from 'vite'");

    const nonAdapters = productionEngineSources();
    expect(nonAdapters).not.toContain("@tailwindcss/vite");
    expect(nonAdapters).not.toContain('from "vite"');
    expect(nonAdapters).not.toContain("from 'vite'");

    const oracleManifest = JSON.parse(
      readFileSync(path.join(REPO_ROOT, TAILWIND_VITE_ORACLE_ROOT, "package.json"), "utf8"),
    );
    expect(oracleManifest.dependencies["@tailwindcss/vite"]).toBe("4.3.2");
    expect(oracleManifest.dependencies.tailwindcss).toBe("4.3.2");
    expect(oracleManifest.dependencies.vite).toBeDefined();
  });
});

describe("style semantic oracle and expected refusals", () => {
  test("normalized CSS comparison ignores formatting, comments, and source maps", () => {
    const pretty = `/* banner */\n.flex {\n  display: flex;\n}\n`;
    const compact = `.flex{display:flex}`;
    expect(normalizeSemanticCss(pretty)).toBe(normalizeSemanticCss(compact));
    expect(normalizeSemanticCss(pretty)).not.toContain("banner");
  });

  test("semantic selectors distinguish fixture utilities from preflight substrings", () => {
    const preflight = `[hidden] { display: none }`;
    expect(preflight.includes("hidden")).toBe(true);
    expect(semanticRuleSelectors(preflight)).toEqual(["[hidden]"]);
    expect(semanticRuleSelectors(preflight)).not.toContain(".hidden");
    const utility = `@layer utilities { .hidden { display: none } }`;
    expect(semanticCssDeltaSelectors(preflight, `${preflight}\n${utility}`)).toContain(".hidden");
  });

  test("an unclassified oracle difference fails closed", () => {
    const admitted = classifyOracleDifference({
      fixtureId: "ordinary-css.card-grid",
      kind: "css",
      karst: ".card{display:grid}",
      vite: ".card{display:grid}",
    });
    expect(admitted.ok).toBe(true);

    const classified = classifyOracleDifference({
      fixtureId: "policy.config-directive",
      kind: "refusal",
      karst: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
      vite: "emitted",
    });
    expect(classified.ok).toBe(true);
    expect(classified.rosterEntry?.reason).toMatch(/@config/);
    expect(classified.rosterEntry?.diagnostic).toBe("KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED");
    expect(classified.rosterEntry?.repair).toBe("replace-config-with-native-css");

    const ratified = classifyOracleDifference({
      fixtureId: "policy.nf-print-vs-raw-comments",
      kind: "policy",
      karst: "none",
      vite: "emitted",
    });
    expect(ratified.ok).toBe(true);
    expect(ratified.rosterEntry?.disposition).toBe("ratified-policy");
    expect(ratified.rosterEntry?.diagnostic).toBe("none");
    expect(ratified.rosterEntry?.repair).toBe("none");

    expect(() =>
      classifyOracleDifference({
        fixtureId: "unclassified.surprise",
        kind: "css",
        karst: ".a{color:red}",
        vite: ".a{color:blue}",
      }),
    ).toThrow(/unclassified oracle difference/i);
  });

  test("classifyOracleDifference does not accept a CSS mismatch because the fixture id is rostered", () => {
    expect(() =>
      classifyOracleDifference({
        fixtureId: "policy.config-directive",
        kind: "css",
        karst: ".a{color:red}",
        vite: ".a{color:blue}",
      }),
    ).toThrow(/unclassified oracle difference/i);
  });

  test("classifyOracleDifference rejects a refusal with the wrong Karst diagnostic", () => {
    expect(() =>
      classifyOracleDifference({
        fixtureId: "policy.config-directive",
        kind: "refusal",
        karst: "KST_STYLE_FILESYSTEM_SCAN_REACHED",
        vite: "emitted",
      }),
    ).toThrow(/missing Karst disposition|unclassified oracle difference|wrong diagnostic/i);
  });

  test("the expected-refusal roster names @config, @plugin, external/root/data URLs, and local(...)", () => {
    const ids = expectedRefusalRoster().map((row) => row.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "policy.config-directive",
        "policy.plugin-directive",
        "policy.external-url",
        "policy.root-absolute-url",
        "policy.data-url",
        "policy.local-font",
        "policy.envelope-glob-vs-vite-fs",
        "policy.nf-print-vs-raw-comments",
        "policy.shadowroot-document-selectors",
        "policy.no-public-root",
      ]),
    );
    const comments = expectedRefusalRoster().find(
      (row) => row.id === "policy.nf-print-vs-raw-comments",
    );
    expect(comments?.disposition).toBe("ratified-policy");
    expect(comments?.diagnostic).toBe("none");
    expect(comments?.repair).toBe("none");
    expect(
      CSS_ENTRY_RESERVED_DIAGNOSTICS.find(
        (row) => row.refusalRosterId === "policy.nf-print-vs-raw-comments",
      ),
    ).toBeUndefined();
    expect(
      CSS_ENTRY_RESERVED_DIAGNOSTICS.find((row) => row.code === "KST_STYLE_FILESYSTEM_SCAN_REACHED")
        ?.refusalRosterId,
    ).toBeUndefined();

    const shadow = expectedRefusalRoster().find(
      (row) => row.id === "policy.shadowroot-document-selectors",
    );
    expect(shadow?.disposition).toBe("ratified-host-policy");
    expect(shadow?.diagnostic).toBe("none");
    expect(shadow?.repair).toBe("none");
    expect(shadow?.owningTask).toBe("task-7");
    expect(
      CSS_ENTRY_RESERVED_DIAGNOSTICS.find(
        (row) => row.refusalRosterId === "policy.shadowroot-document-selectors",
      ),
    ).toBeUndefined();

    for (const row of expectedRefusalRoster()) {
      expect(row.owningTask).toMatch(/^task-[1-7]$/);
      expect(row.disposition).toMatch(/^(refusal|ratified-policy|ratified-host-policy)$/);
      if (row.disposition === "refusal") {
        const reserved = CSS_ENTRY_RESERVED_DIAGNOSTICS.find(
          (entry) => entry.refusalRosterId === row.id,
        );
        expect(reserved?.code, row.id).toBe(row.diagnostic);
        expect(reserved?.repair?.id, row.id).toBe(row.repair);
        expect(reserved?.owningTask, row.id).toBe(row.owningTask);
      } else {
        expect(row.diagnostic, row.id).toBe("none");
        expect(row.repair, row.id).toBe("none");
      }
    }
  });
});

describe("style diagnostic reservation", () => {
  test("every reserved code has an emitter disposition, task owner, and typed repair", () => {
    expect(CSS_ENTRY_RESERVED_DIAGNOSTICS.length).toBeGreaterThanOrEqual(20);
    const codes = new Set<string>();
    for (const row of CSS_ENTRY_RESERVED_DIAGNOSTICS) {
      expect(row.code).toMatch(/^KST_[A-Z0-9_]+$/);
      expect(row.owningTask).toMatch(/^task-[1-7]$/);
      expect(row.emitter.includes("@karst/")).toBe(true);
      const registered = (DIAGNOSTICS as Readonly<Record<string, { repairId?: string | null }>>)[
        row.code
      ];
      expect(registered, row.code).toBeDefined();
      expect(row.repair?.id, row.code).toBe(registered?.repairId);
      expect(codes.has(row.code)).toBe(false);
      codes.add(row.code);
    }
  });

  test("acceptance-matrix families each name expected CSS/closure/identity/diagnostic obligations", () => {
    const failures = acceptanceManifestCoverageFailures(CSS_ENTRY_ACCEPTANCE_MANIFEST);
    expect(failures).toEqual([]);
    expect(CSS_ENTRY_ACCEPTANCE_MANIFEST.families.length).toBe(20);
    const resolution = CSS_ENTRY_ACCEPTANCE_MANIFEST.cases.find(
      (row) => row.id === "res.relative-package-cycle",
    );
    expect(resolution?.classification).toBe("task-2-executable");
    expect(resolution?.diagnostic).toBe("KST_STYLE_DEPENDENCY_MISSING");
    expect(resolution?.repair).toBe("create-style-dependency");
    expect(resolution?.owningTask).toBe("task-2");
    const sourceSet = CSS_ENTRY_ACCEPTANCE_MANIFEST.cases.find(
      (row) => row.id === "src.include-exclude-safelist",
    );
    expect(sourceSet?.classification).toBe("task-3-executable");
    expect(sourceSet?.diagnostic).toBe("KST_STYLE_SOURCE_OUTSIDE_GRAPH");
    expect(sourceSet?.repair).toBe("author-style-dependency");
    expect(sourceSet?.fixture).not.toMatch(/NF @source|task-2c/i);
    expect(sourceSet?.owningTask).toBe("task-3");
    const modeIsolation = CSS_ENTRY_ACCEPTANCE_MANIFEST.cases.find(
      (row) => row.id === "disc.mode-isolation",
    );
    expect(modeIsolation?.classification).toBe("task-3-executable");
    expect(modeIsolation?.diagnostic).toBe("KST_STYLE_SCANNER_FAILED");
    expect(modeIsolation?.repair).toBe("report-system-fault");
    expect(modeIsolation?.owningTask).toBe("task-3");
    const nfSource = CSS_ENTRY_ACCEPTANCE_MANIFEST.cases.find(
      (row) => row.id === "tw.theme-source-utility-variant",
    );
    expect(nfSource?.classification).toBe("task-3-executable");
    expect(nfSource?.diagnostic).toBe("KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED");
    const optimizer = CSS_ENTRY_ACCEPTANCE_MANIFEST.cases.find(
      (row) => row.id === "opt.two-pass-preset",
    );
    expect(optimizer?.classification).toBe("task-4-executable");
    expect(optimizer?.diagnostic).toBe("KST_CSS_OPTIMIZER_WARNING");
    expect(optimizer?.repair).toBe("review-optimizer-warning");
    const cfg = CSS_ENTRY_ACCEPTANCE_MANIFEST.cases.find(
      (row) => row.id === "cfg.root-and-imported",
    );
    expect(cfg?.classification).toBe("task-5-executable");
    expect(cfg?.owningTask).toBe("task-5");
    expect(cfg?.diagnostic).toBe("KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED");
    expect(cfg?.repair).toBe("replace-config-with-native-css");
    const catalog = CSS_ENTRY_ACCEPTANCE_MANIFEST.cases.find(
      (row) => row.id === "cat.manifest-both-modes",
    );
    expect(catalog?.classification).toBe("task-6-executable");
    expect(catalog?.owningTask).toBe("task-6");
    expect(catalog?.diagnostic).toBe("none");
    expect(catalog?.repair).toBe("none");
  });
});

async function printedProjectModule(logicalPath: string, source: string): Promise<FrozenDocument> {
  const content = printModule(
    await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
    {
      specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
    },
  );
  return {
    logicalPath,
    kind: "project-module",
    extension: "tsx",
    content,
  };
}

function scannerDocument(logicalPath: string, content: string): FrozenDocument {
  return {
    logicalPath,
    kind: "scanner-document",
    extension: path.extname(logicalPath).replace(/^\./, ""),
    content,
  };
}

function frozenSourceSet(
  documents: readonly FrozenDocument[],
  overrides: Partial<SourceSetInput> = {},
): SourceSetInput {
  return {
    documents,
    sourceNone: false,
    includeGlobs: [],
    excludeGlobs: [],
    inlineSafelist: [],
    ...overrides,
  };
}

function moduleDoc(logicalPath: string, token = "flex"): FrozenDocument {
  return {
    logicalPath,
    kind: "project-module",
    extension: "tsx",
    content: `const root = <section class="${token}">Ok</section>;\n`,
  };
}

function expectExpandRefusal(input: unknown, logicalPath?: string): void {
  const expanded = expandSourceSet(input as SourceSetInput);
  expect(expanded.ok).toBe(false);
  if (expanded.ok) throw new Error("expected KST_STYLE_SOURCE_OUTSIDE_GRAPH");
  expect(expanded.diagnostic).toMatchObject({
    code: "KST_STYLE_SOURCE_OUTSIDE_GRAPH",
    fault: "user",
    repair: {
      id: "author-style-dependency",
      params: { logicalPath: logicalPath ?? expect.any(String) },
    },
  });
  expect(JSON.stringify(expanded.diagnostic)).not.toContain("KST_STYLE_FILESYSTEM_SCAN_REACHED");
}

function expectDiscoverCode(
  run: () => unknown,
  code:
    | "KST_STYLE_SOURCE_OUTSIDE_GRAPH"
    | "KST_STYLE_SCANNER_FAILED"
    | "KST_STYLE_FILESYSTEM_SCAN_REACHED",
): unknown {
  try {
    run();
    throw new Error(`expected ${code}`);
  } catch (error) {
    expect(error).not.toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(StyleCompileIdentityError);
    if (code === "KST_STYLE_SOURCE_OUTSIDE_GRAPH") {
      expect(error).toBeInstanceOf(SourceSetError);
      expect(error).toMatchObject({
        code: "KST_STYLE_SOURCE_OUTSIDE_GRAPH",
        fault: "user",
        repair: { id: "author-style-dependency" },
      });
    } else if (code === "KST_STYLE_SCANNER_FAILED") {
      expect(error).toBeInstanceOf(OxideScannerError);
      expect(error).toMatchObject({
        code: "KST_STYLE_SCANNER_FAILED",
        fault: "system",
        repair: { id: "report-system-fault", params: { component: "oxide-scanner" } },
      });
    } else {
      expect(error).toBeInstanceOf(OxideScannerError);
      expect(error).toMatchObject({
        code: "KST_STYLE_FILESYSTEM_SCAN_REACHED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "oxide-scanner" },
        },
      });
    }
    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain("KST_STYLE_TRANSFER_INVARIANT_BROKEN");
    if (code !== "KST_STYLE_FILESYSTEM_SCAN_REACHED")
      expect(serialized).not.toContain("KST_STYLE_FILESYSTEM_SCAN_REACHED");
    return error;
  }
}

function oxideSeam(
  rows: unknown,
  tokens: unknown = ["flex"],
): {
  readonly scanFiles: (changed: {
    readonly content: string;
    readonly extension: string;
  }) => unknown;
  readonly getCandidatesWithPositions: (changed: {
    readonly content: string;
    readonly extension: string;
  }) => unknown;
} {
  return {
    scanFiles: () => tokens,
    getCandidatesWithPositions: () => rows,
  };
}

function withScannerCollection(key: "files" | "globs", value: unknown, run: () => void): void {
  const descriptor = Object.getOwnPropertyDescriptor(Scanner.prototype, key);
  if (descriptor === undefined) throw new Error(`missing Scanner.prototype.${key}`);
  Object.defineProperty(Scanner.prototype, key, {
    configurable: true,
    enumerable: descriptor.enumerable,
    get: () => value,
  });
  try {
    run();
  } finally {
    Object.defineProperty(Scanner.prototype, key, descriptor);
  }
}

const CSS_VITE_ORACLE = process.env.CSS_VITE_ORACLE === "1";
describe.skipIf(!CSS_VITE_ORACLE)("style Vite oracle gate", () => {
  test("Oxide and the Vite oracle agree over identical NF-printed scanner fixtures", () => {
    const report = JSON.parse(
      execFileSync(process.execPath, ["tools/tailwind-vite-oracle/gate.mjs", "--json"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 16 << 20,
      }),
    ) as {
      unclassified: unknown[];
      scannerAgreement: { fixtureId: string; ok: boolean; semanticSelectors?: string[] }[];
      policyOutcomes?: { fixtureId: string; ok: boolean }[];
    };
    expect(report.unclassified).toEqual([]);
    expect(report.scannerAgreement.length).toBeGreaterThan(0);
    expect(report.scannerAgreement.every((row) => row.ok)).toBe(true);
    expect(report.policyOutcomes?.length).toBe(expectedRefusalRoster().length);
    expect(report.policyOutcomes?.every((row) => row.ok)).toBe(true);
    expect(
      report.scannerAgreement.every(
        (row) => Array.isArray(row.semanticSelectors) && row.semanticSelectors.length > 0,
      ),
    ).toBe(true);
  });
});

describe("style Oxide virtual production adapter", () => {
  test("comment-only raw TSX with identical NF print does not move ProjectCandidateSetId", async () => {
    const compact = `const root = <section class="flex p-4">Ok</section>;\n`;
    const commented = `// decoy bg-orange-500\nconst root = <section class="flex p-4">Ok</section>;\n`;
    const a = printModule(
      await normalizeSource(compact, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
      {
        specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
      },
    );
    const b = printModule(
      await normalizeSource(commented, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
      {
        specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
      },
    );
    expect(a).toBe(b);
    expect(a).not.toContain("bg-orange-500");
    const first = discoverProjectCandidates({
      sourceSet: frozenSourceSet([await printedProjectModule("app/card.tsx", compact)]),
    });
    const second = discoverProjectCandidates({
      sourceSet: frozenSourceSet([await printedProjectModule("app/card.tsx", commented)]),
    });
    expect(first.candidateSetId).toBe(second.candidateSetId);
    expect(first.tokens).toEqual(second.tokens);
    expect(first.tokens).toEqual(expect.arrayContaining(["flex", "p-4"]));
    expect(first.tokens).not.toContain("bg-orange-500");
    expect(first.candidateSetId).toBe(projectCandidateSetIdOf(first.tokens));
  });

  test("exact scanner-document UTF-8 bytes move ProjectCandidateSetId when module NF is unchanged", async () => {
    const module = await printedProjectModule(
      "app/card.tsx",
      `const root = <section class="flex">Ok</section>;\n`,
    );
    const beforeBytes = new TextEncoder().encode(`<div class="mt-2"></div>`);
    const afterBytes = new TextEncoder().encode(`<div class="mt-8"></div>`);
    const before = discoverProjectCandidates({
      sourceSet: frozenSourceSet([
        module,
        scannerDocument("vendor/snippet.html", new TextDecoder().decode(beforeBytes)),
      ]),
    });
    const after = discoverProjectCandidates({
      sourceSet: frozenSourceSet([
        module,
        scannerDocument("vendor/snippet.html", new TextDecoder().decode(afterBytes)),
      ]),
    });
    expect(before.tokens).toContain("flex");
    expect(before.tokens).toContain("mt-2");
    expect(after.tokens).toContain("mt-8");
    expect(after.tokens).not.toContain("mt-2");
    expect(after.candidateSetId).not.toBe(before.candidateSetId);
  });

  test("extension is the frozen logical extension without a dot and ChangedContent has no file key", async () => {
    const html = scannerDocument("pages/hero.html", `<section class="underline">x</section>`);
    const js = scannerDocument("lib/tones.js", `export const tone = "bg-sky-500";\n`);
    const tsx = await printedProjectModule(
      "app/card.tsx",
      `const root = <section class="block">Ok</section>;\n`,
    );
    expect(html.extension).toBe("html");
    expect(js.extension).toBe("js");
    expect(tsx.extension).toBe("tsx");
    const discovered = discoverProjectCandidates({
      sourceSet: frozenSourceSet([html, js, tsx]),
    });
    expect(discovered.tokens).toEqual(expect.arrayContaining(["underline", "bg-sky-500", "block"]));
    const adapter = readFileSync(path.join(PACKAGE_ROOT, "src/oxide-scanner.ts"), "utf8");
    expect(adapter).toContain("scanFiles");
    expect(adapter).toContain("getCandidatesWithPositions");
    expect(adapter).not.toMatch(/\.scan\s*\(/);
    expect(adapter).not.toMatch(/\bfile\s*:/);
    expect(adapter).not.toContain("{ base, pattern");
    expect(adapter).not.toContain("catalogSolidSourceFiles");
    expect(adapter).not.toMatch(/\b(readdirSync|readFileSync|writeFileSync)\b/);
  });

  test("include glob app/**/*.tsx matches only frozen logical paths", async () => {
    const app = await printedProjectModule(
      "app/card.tsx",
      `const root = <section class="flex">Ok</section>;\n`,
    );
    const other = await printedProjectModule(
      "lib/widget.tsx",
      `const root = <section class="hidden">Ok</section>;\n`,
    );
    const hostDecoy = path.join(PACKAGE_ROOT, "app", "not-admitted.tsx");
    const expanded = expandSourceSet(
      frozenSourceSet([app, other], { sourceNone: true, includeGlobs: ["app/**/*.tsx"] }),
    );
    expect(expanded.ok).toBe(true);
    if (!expanded.ok) throw new Error("expected include glob to match frozen app tsx");
    expect(expanded.sourceMatchSet).toEqual(["app/card.tsx"]);
    expect(expanded.matched.map((row) => row.logicalPath)).toEqual(["app/card.tsx"]);
    const discovered = discoverProjectCandidates({
      sourceSet: frozenSourceSet([app, other], {
        sourceNone: true,
        includeGlobs: ["app/**/*.tsx"],
      }),
    });
    expect(discovered.tokens).toContain("flex");
    expect(discovered.tokens).not.toContain("hidden");
    expect(discovered.sourceMatchSet).toEqual(["app/card.tsx"]);
    expect(hostDecoy.endsWith("not-admitted.tsx")).toBe(true);
    expect(discovered.tokens).not.toContain("bg-red-500");
  });

  test("poisoned cwd and decoy tree cannot contribute Oxide candidates", async () => {
    const decoy = path.join(process.cwd(), "oxide-poisoned-decoy.tsx");
    writeFileSync(decoy, `export const poisoned = "bg-red-500 from-poisoned";\n`);
    try {
      const module = await printedProjectModule(
        "app/card.tsx",
        `const root = <section class="flex">Ok</section>;\n`,
      );
      const discovered = discoverProjectCandidates({
        sourceSet: frozenSourceSet([module]),
      });
      expect(discovered.tokens).toContain("flex");
      expect(discovered.tokens).not.toContain("bg-red-500");
      expect(discovered.tokens).not.toContain("from-poisoned");
      expect(discovered.oxideSites.every((site) => site.logicalPath === "app/card.tsx")).toBe(true);
    } finally {
      unlinkSync(decoy);
    }
  });

  test("selected production reaches virtual Oxide discovery without filesystem scan", async () => {
    const production = productionEngineSources();
    expect(production).not.toMatch(
      /(?:from\s+|(?:import|require)\s*\()\s*["']@tailwindcss\/oxide["']/u,
    );
    expect(production).not.toMatch(/\bscan\s*\(/);
    const adapter = readFileSync(path.join(PACKAGE_ROOT, "src/oxide-scanner.ts"), "utf8");
    const sourceSet = readFileSync(path.join(PACKAGE_ROOT, "src/source-set.ts"), "utf8");
    expect(adapter).toContain("@tailwindcss/oxide");
    expect(sourceSet).not.toContain("@tailwindcss/oxide");
    expect(adapter).not.toMatch(/\.scan\s*\(/);
    expect(adapter).not.toMatch(/\bfile\s*:/);
    expect(adapter).not.toContain("{ base, pattern");
    const barrel = readFileSync(path.join(PACKAGE_ROOT, "src/index.ts"), "utf8");
    expect(barrel).not.toContain("oxide-scanner");
    expect(barrel).not.toContain("source-set");
    expect(barrel).toContain("project-candidates");
    expect(barrel).not.toContain("nf-project-candidates");
    const module = await printedProjectModule(
      "app/card.tsx",
      `const root = <section class="flex">Ok</section>;\n`,
    );
    expect(() =>
      discoverProjectCandidates({
        sourceSet: frozenSourceSet([
          { ...module, file: decoyPath() } as FrozenDocument & { file: string },
        ]),
      }),
    ).toThrow(OxideScannerError);
    try {
      discoverProjectCandidates({
        sourceSet: frozenSourceSet([
          { ...module, file: decoyPath() } as FrozenDocument & { file: string },
        ]),
      });
      throw new Error("expected KST_STYLE_FILESYSTEM_SCAN_REACHED");
    } catch (error) {
      expect(error).toBeInstanceOf(OxideScannerError);
      expect(error).toMatchObject({
        code: "KST_STYLE_FILESYSTEM_SCAN_REACHED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "oxide-scanner" },
        },
      });
    }
  });

  test("catalog candidates and toolchain pins stay outside ProjectCandidateSetId", async () => {
    const module = await printedProjectModule(
      "app/card.tsx",
      `const root = <section class="flex">Ok</section>;\n`,
    );
    const withoutCatalog = discoverProjectCandidates({
      sourceSet: frozenSourceSet([module]),
    });
    const withCatalog = discoverProjectCandidates({
      sourceSet: frozenSourceSet([module]),
      catalogCandidates: ["bg-red-500", "prose"],
    });
    expect(withCatalog.candidateSetId).toBe(withoutCatalog.candidateSetId);
    expect(withCatalog.tokens).toEqual(withoutCatalog.tokens);
    expect(withCatalog.tokens).not.toContain("bg-red-500");
    expect(withCatalog.tokens).not.toContain("prose");
    const graphId = await styleDependencyGraphIdOf([]);
    const native = styleCompileNativeAuthority();
    const compileBase = {
      logicalRoot: "style.css",
      graphId,
      candidateDiscovery: "nf" as const,
      sourceMatchSet: withoutCatalog.sourceMatchSet,
      candidateSetId: withoutCatalog.candidateSetId,
      assets: [] as const,
      catalogAuthorityId: "catalog-authority-v1",
      toolchain: {
        tailwindVersion: "4.3.2",
        tailwindIntegrity: "sha512-tailwind",
        oxideVersion: "4.3.2",
        lightningcssVersion: "1.32.0",
      },
      safetyPolicyId: "safety-v1",
      resolverPolicyId: "resolver-v1",
      optimizerPreset: "lightning-two-pass-v1",
      selectedNative: native,
    };
    const catalogMoved = styleCompileInputIdOf({
      ...compileBase,
      catalogAuthorityId: "catalog-authority-v2",
    });
    const matchMoved = styleCompileInputIdOf({
      ...compileBase,
      sourceMatchSet: ["app/card.tsx", "vendor/snippet.html"],
    });
    expect(catalogMoved).not.toBe(styleCompileInputIdOf(compileBase));
    expect(matchMoved).not.toBe(styleCompileInputIdOf(compileBase));
    expect(
      styleCompileInputIdOf({
        ...compileBase,
        candidateSetId: withoutCatalog.candidateSetId,
      }),
    ).toBe(styleCompileInputIdOf(compileBase));
  });

  test("style envelope caps emit KST_STYLE_GRAPH_TOO_LARGE", async () => {
    const overCount = Array.from(
      { length: STYLE_GRAPH_LIMITS.candidateCount + 1 },
      (_, i) => `tok${i}`,
    );
    expect(() =>
      discoverProjectCandidates({
        sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: overCount }),
      }),
    ).toThrow(/KST_STYLE_GRAPH_TOO_LARGE/);
    try {
      discoverProjectCandidates({
        sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: overCount }),
      });
      throw new Error("expected candidateCount envelope");
    } catch (error) {
      expect(error).toMatchObject({
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        fault: "user",
        repair: {
          id: "reduce-style-graph",
          params: {
            axis: "candidateCount",
            limit: STYLE_GRAPH_LIMITS.candidateCount,
            actual: overCount.length,
          },
        },
      });
    }
    const long = "a".repeat(STYLE_GRAPH_LIMITS.candidateBytes + 1);
    try {
      discoverProjectCandidates({
        sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: [long] }),
      });
      throw new Error("expected candidateBytes envelope");
    } catch (error) {
      expect(error).toMatchObject({
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        repair: {
          params: {
            axis: "candidateBytes",
            limit: STYLE_GRAPH_LIMITS.candidateBytes,
            actual: new TextEncoder().encode(long).length,
          },
        },
      });
    }
    const tooMany = Array.from({ length: STYLE_GRAPH_LIMITS.globMatches + 1 }, (_, i) => ({
      logicalPath: `app/f${i}.tsx`,
      kind: "project-module" as const,
      extension: "tsx",
      content: "",
    }));
    try {
      discoverProjectCandidates({ sourceSet: frozenSourceSet(tooMany) });
      throw new Error("expected globMatches envelope");
    } catch (error) {
      expect(error).toMatchObject({
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        repair: { params: { axis: "globMatches" } },
      });
    }
  });

  test("scans cn calls, cva-shaped tables, lookups, non-attr strings, and exact classList bytes", async () => {
    const module = await printedProjectModule(
      "app/card.tsx",
      [
        `function cn(...parts: string[]) { return parts.join(" "); }`,
        `const tones = { danger: "bg-red-500", ok: "bg-green-500" };`,
        `const button = { base: "inline-flex", md: "px-4 py-2" };`,
        `const example = "non-attr tracking-wide";`,
        `const root = <section class={cn("flex", "items-center")} data-class={cn("gap-2")}>Ok</section>;`,
      ].join("\n"),
    );
    const classListBytes = new TextDecoder().decode(
      new TextEncoder().encode(
        `el.classList.toggle("grid"); const classList = { hidden: true };\n`,
      ),
    );
    const discovered = discoverProjectCandidates({
      sourceSet: frozenSourceSet([module, scannerDocument("vendor/widget.js", classListBytes)]),
    });
    expect(discovered.tokens).toEqual(
      expect.arrayContaining([
        "bg-red-500",
        "bg-green-500",
        "inline-flex",
        "px-4",
        "py-2",
        "tracking-wide",
        "flex",
        "items-center",
        "gap-2",
        "grid",
        "hidden",
      ]),
    );
    expect(module.content).toMatch(/\bcn\s*\(/);
    expect(classListBytes).toContain("classList");
    expect(module.content).not.toContain("classList={{");
  });

  test("inline safelist unions, source(none) empty set succeeds, and sites keep Oxide UTF-16 offsets", async () => {
    const emptyNone = discoverProjectCandidates({
      sourceSet: frozenSourceSet([], { sourceNone: true }),
    });
    expect(emptyNone.tokens).toEqual([]);
    expect(emptyNone.sourceMatchSet).toEqual([]);
    expect(emptyNone.oxideSites).toEqual([]);
    expect(emptyNone.candidateSetId).toBe(projectCandidateSetIdOf([]));
    const module = await printedProjectModule(
      "app/card.tsx",
      `const root = <section class="flex flex">Ok</section>;\n`,
    );
    const withSafelist = discoverProjectCandidates({
      sourceSet: frozenSourceSet([module], { inlineSafelist: ["sr-only", "flex"] }),
    });
    expect(withSafelist.tokens).toEqual(expect.arrayContaining(["flex", "sr-only"]));
    expect(withSafelist.tokens.filter((token) => token === "flex")).toHaveLength(1);
    expect(withSafelist.candidateSetId).toBe(projectCandidateSetIdOf(withSafelist.tokens));
    const flexSites = withSafelist.oxideSites.filter((site) => site.candidate === "flex");
    expect(flexSites.length).toBeGreaterThanOrEqual(2);
    expect(flexSites.every((site) => site.logicalPath === "app/card.tsx")).toBe(true);
    expect(flexSites.every((site) => Number.isSafeInteger(site.utf16Offset))).toBe(true);
    expect(new Set(flexSites.map((site) => site.utf16Offset)).size).toBe(flexSites.length);
    const slice = module.content.slice(flexSites[0]!.utf16Offset, flexSites[0]!.utf16Offset + 4);
    expect(slice).toBe("flex");
  });

  test("retains large Oxide position output in order without variadic append overflow", () => {
    const positions = Array.from({ length: 150_000 }, (_, position) => ({
      candidate: "flex",
      position,
    }));
    const discovered = discoverProjectCandidates(
      { sourceSet: frozenSourceSet([moduleDoc("app/card.tsx")]) },
      oxideSeam(positions),
    );

    expect(discovered.oxideSites).toHaveLength(positions.length);
    expect(discovered.oxideSites[0]).toEqual({
      candidate: "flex",
      utf16Offset: 0,
      logicalPath: "app/card.tsx",
    });
    expect(discovered.oxideSites.at(-1)).toEqual({
      candidate: "flex",
      utf16Offset: positions.length - 1,
      logicalPath: "app/card.tsx",
    });
  });

  test("hostile and unmatched globs are KST_STYLE_SOURCE_OUTSIDE_GRAPH, not KST_STYLE_FILESYSTEM_SCAN_REACHED", () => {
    const docs = [scannerDocument("styles/card.css", ".card{}")];
    for (const glob of ["../etc/passwd", "/abs/style.css", "styles\\card.css", "assets/*.png"]) {
      const expanded = expandSourceSet(frozenSourceSet(docs, { includeGlobs: [glob] }));
      expect(expanded.ok, glob).toBe(false);
      if (expanded.ok) throw new Error(`expected glob refusal: ${glob}`);
      expect(expanded.diagnostic).toMatchObject({
        code: "KST_STYLE_SOURCE_OUTSIDE_GRAPH",
        fault: "user",
        repair: {
          id: "author-style-dependency",
          params: {
            logicalPath:
              glob === "styles\\card.css" || glob === "../etc/passwd" || glob === "/abs/style.css"
                ? expect.any(String)
                : glob,
          },
        },
      });
      expect(JSON.stringify(expanded.diagnostic)).not.toContain(
        "KST_STYLE_FILESYSTEM_SCAN_REACHED",
      );
    }
    expect(() =>
      discoverProjectCandidates({
        sourceSet: frozenSourceSet(docs, { includeGlobs: ["missing/*.tsx"] }),
      }),
    ).toThrow(SourceSetError);
  });

  test("Oxide/native faults are system-fault KST_STYLE_SCANNER_FAILED with no uncoded throw", () => {
    try {
      discoverProjectCandidates({
        sourceSet: frozenSourceSet([
          {
            logicalPath: "app/card.tsx",
            kind: "project-module",
            extension: ".tsx",
            content: `const root = <section class="flex">Ok</section>;\n`,
          },
        ]),
      });
      throw new Error("expected dotted extension refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(OxideScannerError);
      expect(error).toMatchObject({
        code: "KST_STYLE_SCANNER_FAILED",
        fault: "system",
        repair: { id: "report-system-fault", params: { component: "oxide-scanner" } },
      });
    }
  });

  test("exclude applies after include and add/delete glob match moves sourceMatchSet only", async () => {
    const app = await printedProjectModule(
      "app/card.tsx",
      `const root = <section class="flex">Ok</section>;\n`,
    );
    const extra = await printedProjectModule(
      "app/extra.tsx",
      `const root = <section class="flex">Ok</section>;\n`,
    );
    const included = expandSourceSet(
      frozenSourceSet([app, extra], { includeGlobs: ["app/**/*.tsx"] }),
    );
    const excluded = expandSourceSet(
      frozenSourceSet([app, extra], {
        includeGlobs: ["app/**/*.tsx"],
        excludeGlobs: ["app/extra.tsx"],
      }),
    );
    expect(included.ok && excluded.ok).toBe(true);
    if (!included.ok || !excluded.ok) throw new Error("expected include/exclude success");
    expect(included.sourceMatchSet).toEqual(["app/card.tsx", "app/extra.tsx"]);
    expect(excluded.sourceMatchSet).toEqual(["app/card.tsx"]);
    const withExtra = discoverProjectCandidates({
      sourceSet: frozenSourceSet([app, extra], { includeGlobs: ["app/**/*.tsx"] }),
    });
    const withoutExtra = discoverProjectCandidates({
      sourceSet: frozenSourceSet([app, extra], {
        includeGlobs: ["app/**/*.tsx"],
        excludeGlobs: ["app/extra.tsx"],
      }),
    });
    expect(withExtra.sourceMatchSet).not.toEqual(withoutExtra.sourceMatchSet);
    expect(withExtra.candidateSetId).toBe(withoutExtra.candidateSetId);
  });

  test("globstar app/**/*.tsx matches zero, one, and many complete directory segments", () => {
    const zero = moduleDoc("app/card.tsx", "flex");
    const one = moduleDoc("app/a/card.tsx", "grid");
    const many = moduleDoc("app/a/b/c.tsx", "hidden");
    const other = moduleDoc("lib/widget.tsx", "block");
    const expanded = expandSourceSet(
      frozenSourceSet([zero, one, many, other], {
        sourceNone: true,
        includeGlobs: ["app/**/*.tsx"],
      }),
    );
    expect(expanded.ok).toBe(true);
    if (!expanded.ok) throw new Error("expected globstar include");
    expect(expanded.sourceMatchSet).toEqual(["app/a/b/c.tsx", "app/a/card.tsx", "app/card.tsx"]);
    const star = expandSourceSet(
      frozenSourceSet([zero, one, many], { sourceNone: true, includeGlobs: ["app/*.tsx"] }),
    );
    expect(star.ok).toBe(true);
    if (!star.ok) throw new Error("expected ordinary star");
    expect(star.sourceMatchSet).toEqual(["app/card.tsx"]);
    const exact = expandSourceSet(
      frozenSourceSet([zero, one], { sourceNone: true, includeGlobs: ["app/a/card.tsx"] }),
    );
    expect(exact.ok).toBe(true);
    if (!exact.ok) throw new Error("expected exact path");
    expect(exact.sourceMatchSet).toEqual(["app/a/card.tsx"]);
    const nested = expandSourceSet(
      frozenSourceSet([zero, one, many, moduleDoc("app/x/y/nested/deep.tsx", "underline")], {
        sourceNone: true,
        includeGlobs: ["app/**/nested/**/*.tsx"],
      }),
    );
    expect(nested.ok).toBe(true);
    if (!nested.ok) throw new Error("expected nested globstar");
    expect(nested.sourceMatchSet).toEqual(["app/x/y/nested/deep.tsx"]);
    const all = expandSourceSet(
      frozenSourceSet([zero, other], { sourceNone: true, includeGlobs: ["**"] }),
    );
    expect(all.ok).toBe(true);
    if (!all.ok) throw new Error("expected **");
    expect(all.sourceMatchSet).toEqual(["app/card.tsx", "lib/widget.tsx"]);
  });

  test("glob metacharacters stay literal and globstar covers portable control characters", () => {
    expectExpandRefusal(
      frozenSourceSet([moduleDoc("app/car.tsx"), moduleDoc("app/card.tsx")], {
        sourceNone: true,
        includeGlobs: ["app/card?.tsx"],
      }),
      "app/card?.tsx",
    );
    expectExpandRefusal(
      frozenSourceSet([moduleDoc("app/a/b/c.tsx")], {
        sourceNone: true,
        includeGlobs: ["app/\u0001/*.tsx"],
      }),
      "app/\u0001/*.tsx",
    );
    const controls = expandSourceSet(
      frozenSourceSet([moduleDoc("app/a\n/b.tsx"), moduleDoc("app/a\r/b.tsx")], {
        sourceNone: true,
        includeGlobs: ["app/**/*.tsx"],
      }),
    );
    expect(controls.ok).toBe(true);
    if (!controls.ok) throw new Error("expected portable control-character paths");
    expect(controls.sourceMatchSet).toEqual(["app/a\n/b.tsx", "app/a\r/b.tsx"]);
  });

  test("disjoint include globs union matches from the admitted snapshot", () => {
    const app = moduleDoc("app/card.tsx", "flex");
    const lib = moduleDoc("lib/widget.tsx", "hidden");
    const expanded = expandSourceSet(
      frozenSourceSet([app, lib], {
        sourceNone: true,
        includeGlobs: ["app/**/*.tsx", "lib/**/*.tsx"],
      }),
    );
    expect(expanded.ok).toBe(true);
    if (!expanded.ok) throw new Error("expected disjoint include union");
    expect(expanded.sourceMatchSet).toEqual(["app/card.tsx", "lib/widget.tsx"]);
  });

  test("overlapping include globs union without false KST_STYLE_SOURCE_OUTSIDE_GRAPH", () => {
    const app = moduleDoc("app/card.tsx", "flex");
    const lib = moduleDoc("lib/widget.tsx", "hidden");
    const expanded = expandSourceSet(
      frozenSourceSet([app, lib], {
        sourceNone: true,
        includeGlobs: ["**/*.tsx", "app/**/*.tsx"],
      }),
    );
    expect(expanded.ok).toBe(true);
    if (!expanded.ok) throw new Error("expected overlapping include union");
    expect(expanded.sourceMatchSet).toEqual(["app/card.tsx", "lib/widget.tsx"]);
  });

  test("overlapping excludes subtract their union without false KST_STYLE_SOURCE_OUTSIDE_GRAPH", () => {
    const app = moduleDoc("app/card.tsx", "flex");
    const extra = moduleDoc("app/extra.tsx", "grid");
    const lib = moduleDoc("lib/widget.tsx", "hidden");
    const expanded = expandSourceSet(
      frozenSourceSet([app, extra, lib], {
        excludeGlobs: ["**/*.tsx", "app/**/*.tsx"],
      }),
    );
    expect(expanded.ok).toBe(true);
    if (!expanded.ok) throw new Error("expected overlapping exclude union");
    expect(expanded.sourceMatchSet).toEqual([]);
    const unmatched = expandSourceSet(frozenSourceSet([app], { excludeGlobs: ["lib/**/*.tsx"] }));
    expect(unmatched.ok).toBe(false);
    if (unmatched.ok) throw new Error("expected unmatched exclude KST_STYLE_SOURCE_OUTSIDE_GRAPH");
    expect(unmatched.diagnostic.repair.params.logicalPath).toBe("lib/**/*.tsx");
  });

  test("default corpus unions include matches rather than replacing project modules", () => {
    const app = moduleDoc("app/card.tsx", "flex");
    const lib = moduleDoc("lib/widget.tsx", "hidden");
    const vendor = scannerDocument("vendor/snippet.html", `<div class="mt-2"></div>`);
    const expanded = expandSourceSet(
      frozenSourceSet([app, lib, vendor], { includeGlobs: ["vendor/**/*.html"] }),
    );
    expect(expanded.ok).toBe(true);
    if (!expanded.ok) throw new Error("expected default corpus plus include");
    expect(expanded.sourceMatchSet).toEqual([
      "app/card.tsx",
      "lib/widget.tsx",
      "vendor/snippet.html",
    ]);
    const discovered = discoverProjectCandidates({
      sourceSet: frozenSourceSet([app, lib, vendor], { includeGlobs: ["vendor/**/*.html"] }),
    });
    expect(discovered.sourceMatchSet).toEqual([
      "app/card.tsx",
      "lib/widget.tsx",
      "vendor/snippet.html",
    ]);
    expect(discovered.tokens).toEqual(expect.arrayContaining(["flex", "hidden", "mt-2"]));
  });

  test("source(none) keeps scanner documents and unions include matches", () => {
    const app = moduleDoc("app/card.tsx", "flex");
    const vendor = scannerDocument("vendor/snippet.html", `<div class="underline"></div>`);
    const none = expandSourceSet(frozenSourceSet([app, vendor], { sourceNone: true }));
    expect(none.ok).toBe(true);
    if (!none.ok) throw new Error("expected source(none) scanner document");
    expect(none.sourceMatchSet).toEqual(["vendor/snippet.html"]);
    const withInclude = expandSourceSet(
      frozenSourceSet([app, vendor], { sourceNone: true, includeGlobs: ["app/**/*.tsx"] }),
    );
    expect(withInclude.ok).toBe(true);
    if (!withInclude.ok) throw new Error("expected source(none) plus include");
    expect(withInclude.sourceMatchSet).toEqual(["app/card.tsx", "vendor/snippet.html"]);
    const discovered = discoverProjectCandidates({
      sourceSet: frozenSourceSet([app, vendor], {
        sourceNone: true,
        includeGlobs: ["app/**/*.tsx"],
      }),
    });
    expect(discovered.tokens).toEqual(expect.arrayContaining(["flex", "underline"]));
    expect(discovered.sourceMatchSet).toEqual(["app/card.tsx", "vendor/snippet.html"]);
  });

  test("malformed source-set wrappers refuse KST_STYLE_SOURCE_OUTSIDE_GRAPH without TypeError or KST_STYLE_TRANSFER_INVARIANT_BROKEN", () => {
    expectExpandRefusal(null);
    expectExpandRefusal(undefined);
    expectExpandRefusal({});
    expectExpandRefusal({
      documents: null,
      sourceNone: false,
      includeGlobs: [],
      excludeGlobs: [],
      inlineSafelist: [],
    });
    expectExpandRefusal({
      documents: "nope",
      sourceNone: false,
      includeGlobs: [],
      excludeGlobs: [],
      inlineSafelist: [],
    });
    expectExpandRefusal({
      documents: [],
      sourceNone: false,
      includeGlobs: null,
      excludeGlobs: [],
      inlineSafelist: [],
    });
    const getterDocuments = Object.defineProperty(
      {
        sourceNone: true,
        includeGlobs: [],
        excludeGlobs: [],
        inlineSafelist: [],
      },
      "documents",
      {
        get() {
          throw new Error("documents getter");
        },
      },
    );
    expectExpandRefusal(getterDocuments);
    const inherited = Object.create({
      documents: [moduleDoc("app/card.tsx")],
      sourceNone: false,
      includeGlobs: [],
      excludeGlobs: [],
      inlineSafelist: [],
    });
    expectExpandRefusal(inherited);
    const withSymbol = Object.assign(frozenSourceSet([], { sourceNone: true }), {
      [Symbol("x")]: 1,
    });
    expectExpandRefusal(withSymbol);
    const unknownKind = frozenSourceSet([
      { ...moduleDoc("app/card.tsx"), kind: "css" as FrozenDocument["kind"] },
    ]);
    expectExpandRefusal(unknownKind, "app/card.tsx");
    const revoked = Proxy.revocable(frozenSourceSet([], { sourceNone: true }), {});
    revoked.revoke();
    expectExpandRefusal(revoked.proxy);
  });

  test("malformed discover wrappers and safelist refuse coded KST_STYLE_SCANNER_FAILED/KST_STYLE_SOURCE_OUTSIDE_GRAPH, never TypeError or KST_STYLE_TRANSFER_INVARIANT_BROKEN", () => {
    expectDiscoverCode(() => discoverProjectCandidates(null as never), "KST_STYLE_SCANNER_FAILED");
    expectDiscoverCode(
      () => discoverProjectCandidates(undefined as never),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(() => discoverProjectCandidates({} as never), "KST_STYLE_SCANNER_FAILED");
    expectDiscoverCode(
      () => discoverProjectCandidates({ sourceSet: null as never }),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates({
          sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: [1 as never] }),
        }),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates({
          sourceSet: frozenSourceSet([], {
            sourceNone: true,
            inlineSafelist: [{ length: 2 } as never],
          }),
        }),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates({
          sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: [null as never] }),
        }),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates({
          sourceSet: frozenSourceSet([], {
            sourceNone: true,
            inlineSafelist: ["flex", Symbol("x") as never],
          }),
        }),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates({
          sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: ["", "flex"] }),
        }),
      "KST_STYLE_SCANNER_FAILED",
    );
    const getterCatalog = {
      sourceSet: frozenSourceSet([], { sourceNone: true }),
    };
    Object.defineProperty(getterCatalog, "catalogCandidates", {
      enumerable: true,
      get() {
        throw new Error("catalog getter");
      },
    });
    expectDiscoverCode(
      () => discoverProjectCandidates(getterCatalog as never),
      "KST_STYLE_SCANNER_FAILED",
    );
    const inheritedFile = Object.create(
      { file: decoyPath() },
      {
        logicalPath: { value: "app/card.tsx", enumerable: true },
        kind: { value: "project-module", enumerable: true },
        extension: { value: "tsx", enumerable: true },
        content: { value: `const root = <section class="flex">Ok</section>;\n`, enumerable: true },
      },
    );
    expectDiscoverCode(
      () => discoverProjectCandidates({ sourceSet: frozenSourceSet([inheritedFile]) }),
      "KST_STYLE_FILESYSTEM_SCAN_REACHED",
    );
    const accessorFile = Object.defineProperty(moduleDoc("app/card.tsx"), "file", {
      enumerable: true,
      get() {
        throw new Error("file getter");
      },
    });
    expectDiscoverCode(
      () => discoverProjectCandidates({ sourceSet: frozenSourceSet([accessorFile as never]) }),
      "KST_STYLE_FILESYSTEM_SCAN_REACHED",
    );
  });

  test("invalid Oxide candidate or position is KST_STYLE_SCANNER_FAILED through the injectable scan seam", () => {
    const document = moduleDoc("app/card.tsx");
    const sourceSet = frozenSourceSet([document]);
    expectDiscoverCode(
      () => discoverProjectCandidates({ sourceSet }, oxideSeam([{ candidate: 1, position: 0 }])),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates({ sourceSet }, oxideSeam([{ candidate: "flex", position: -1 }])),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates({ sourceSet }, oxideSeam([{ candidate: "flex", position: 1.5 }])),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates(
          { sourceSet },
          oxideSeam([{ candidate: "flex", position: Number.MAX_SAFE_INTEGER + 1 }]),
        ),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () => discoverProjectCandidates({ sourceSet }, oxideSeam([{ candidate: "", position: 0 }])),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () => discoverProjectCandidates({ sourceSet }, oxideSeam([{ candidate: "flex" }])),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () => discoverProjectCandidates({ sourceSet }, oxideSeam("nope")),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates(
          { sourceSet },
          oxideSeam([{ candidate: "flex", position: 0 }], [1]),
        ),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates(
          { sourceSet },
          oxideSeam([{ candidate: "flex", position: 0 }], ["flex", ""]),
        ),
      "KST_STYLE_SCANNER_FAILED",
    );
    expectDiscoverCode(
      () =>
        discoverProjectCandidates(
          { sourceSet },
          oxideSeam([Object.create({ candidate: "flex", position: 0 })]),
        ),
      "KST_STYLE_SCANNER_FAILED",
    );
  });

  test("malformed native scanner collections refuse KST_STYLE_SCANNER_FAILED without a raw TypeError", () => {
    const sourceSet = frozenSourceSet([], { sourceNone: true });
    for (const key of ["files", "globs"] as const) {
      withScannerCollection(key, null, () => {
        expectDiscoverCode(
          () => discoverProjectCandidates({ sourceSet }),
          "KST_STYLE_SCANNER_FAILED",
        );
      });
    }
  });
});

function decoyPath(): string {
  return path.join(process.cwd(), "node_modules", "decoy.tsx");
}

const OPTIMIZER_FIXTURE_SOURCE =
  ".card { & .title { color: red } @media not (min-width: 400px) { padding: 1rem } } @custom-media --n (width >= 40rem); @media (--n) { .x { color: blue } }";
const OPTIMIZER_FIXTURE_CSS =
  ".card .title{color:red}@media not all and (min-width:400px){.card{padding:1rem}}@media (min-width:40rem){.x{color:#00f}}";

function optimizerCompile(overrides: Record<string, unknown> = {}) {
  const native = styleCompileNativeAuthority();
  return {
    toolchain: { lightningcssVersion: LIGHTNINGCSS_PACKAGE.version },
    optimizerPreset: OPTIMIZER_PRESET_ID,
    selectedNative: {
      lightningcss: native.lightningcss,
      policyVersion: native.policyVersion,
    },
    ...overrides,
  };
}

function optimizeForTest(input: Omit<Parameters<typeof optimizeCss>[0], "expectedNative">) {
  return optimizeCss({ ...input, expectedNative: styleCompileNativeAuthority() });
}

function resolveOfficialOptimizerEntry(): string | undefined {
  const oracleRoot = path.join(REPO_ROOT, TAILWIND_VITE_ORACLE_ROOT);
  const viteManifest = path.join(
    oracleRoot,
    "node_modules",
    "@tailwindcss",
    "vite",
    "package.json",
  );
  const requireFromVite = createRequire(viteManifest);
  try {
    return requireFromVite.resolve("@tailwindcss/node");
  } catch {
    const fallback = path.join(
      oracleRoot,
      "node_modules/.pnpm/@tailwindcss+node@4.3.2/node_modules/@tailwindcss/node/dist/index.mjs",
    );
    return existsSync(fallback) ? fallback : undefined;
  }
}

const OFFICIAL_OPTIMIZER_ENTRY = resolveOfficialOptimizerEntry();

async function officialOptimizeCss(css: string, entry: string): Promise<string> {
  const mod = (await import(pathToFileURL(entry).href)) as {
    optimize: (input: string, options: { minify: boolean; file: string }) => { code: string };
  };
  return mod.optimize(css, { minify: true, file: "generated.css" }).code;
}

describe("style two-pass Lightning optimizer", () => {
  test("preset equals upstream Lightning option object with two passes", () => {
    expect(TAILWIND_V432_OPTIMIZER_PRESET.passes).toBe(2);
    expect(TAILWIND_V432_OPTIMIZER_PRESET.minify).toBe(true);
    expect(TAILWIND_V432_OPTIMIZER_PRESET.errorRecovery).toBe(true);
    expect(TAILWIND_V432_OPTIMIZER_PRESET.drafts).toEqual({ customMedia: true });
    expect(TAILWIND_V432_OPTIMIZER_PRESET.nonStandard).toEqual({ deepSelectorCombinator: true });
    expect(TAILWIND_V432_OPTIMIZER_PRESET.include).toEqual(["Nesting", "MediaQueries"]);
    expect(TAILWIND_V432_OPTIMIZER_PRESET.exclude).toEqual([
      "LogicalProperties",
      "DirSelector",
      "LightDark",
    ]);
    expect(TAILWIND_V432_OPTIMIZER_PRESET.targets).toEqual({
      chrome: 111 << 16,
      firefox: 128 << 16,
      safari: (16 << 16) | (4 << 8),
      ios_saf: (16 << 16) | (4 << 8),
    });
    expect(TAILWIND_V432_OPTIMIZER_PRESET.mediaQueryNotRewrite).toBe("@media not all and (");
    const options = lightningTransformOptions();
    expect(options.drafts).toEqual({ customMedia: true });
    expect(options.nonStandard).toEqual({ deepSelectorCombinator: true });
    expect(options.include).toBe(Features.Nesting | Features.MediaQueries);
    expect(options.exclude).toBe(
      Features.LogicalProperties | Features.DirSelector | Features.LightDark,
    );
    expect(options.targets).toEqual(TAILWIND_V432_OPTIMIZER_PRESET.targets);
    expect(options.errorRecovery).toBe(true);
    expect(options.minify).toBe(true);
  });

  test("the cold runtime optimizes while the native import stays isolated", () => {
    const files = productionEngineSourceFiles();
    expect(files.length).toBeGreaterThan(4);
    expect(files).not.toContain(path.join(PACKAGE_ROOT, "src/oxide-scanner.ts"));
    const source = (file: string) => readFileSync(path.join(PACKAGE_ROOT, file), "utf8");
    const optimizer = source("src/optimizer.ts");
    expect(optimizer).toMatch(/from ["']lightningcss["']/);
    expect(optimizer).not.toContain("@tailwindcss/node");
    expect(optimizer).not.toContain("@tailwindcss/vite");
    const barrel = source("src/index.ts");
    const runtime = source("src/cold-style-runtime-internal.ts");
    expect(barrel).toContain("optimizer");
    expect(runtime).toContain("optimizeCss");
    for (const file of [
      "src/cold-style-runtime-internal.ts",
      "src/frozen-style-compiler.ts",
      "src/program-style-compiler.ts",
    ]) {
      expect(source(file)).not.toMatch(/from ["']lightningcss["']/);
    }
  });

  test("native Lightning binding is compile-input authority, not an artifact digest", async () => {
    const compile = optimizerCompile();
    expect(JSON.stringify(compile)).not.toContain("StyleArtifactId");
    const native = styleCompileNativeAuthority();
    expect(compile.selectedNative.lightningcss.binding.integrity).toBe(
      native.lightningcss.binding.integrity,
    );
    const result = optimizeForTest({ css: OPTIMIZER_FIXTURE_SOURCE, compile });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected optimizer success");
    expect(JSON.stringify(result)).not.toContain("StyleArtifactId");
    const artifact = styleArtifactIdOf({
      css: result.css,
      assets: [],
      urlRewritePolicy: { version: "style-url-rewrite-v1" },
    });
    expect(artifact).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(result.css).not.toContain(artifact);
    expect(result.css).not.toContain(artifact.slice(3));
    const graphId = await styleDependencyGraphIdOf([]);
    const compileBase = {
      logicalRoot: "style.css",
      graphId,
      candidateDiscovery: "nf" as const,
      sourceMatchSet: ["app/card.tsx"],
      candidateSetId: projectCandidateSetIdOf([]),
      assets: [] as const,
      catalogAuthorityId: "catalog-authority-v1",
      toolchain: {
        tailwindVersion: "4.3.2",
        tailwindIntegrity: "sha512-tailwind",
        oxideVersion: "4.3.2",
        lightningcssVersion: LIGHTNINGCSS_PACKAGE.version,
      },
      safetyPolicyId: "safety-v1",
      resolverPolicyId: "resolver-v1",
      optimizerPreset: OPTIMIZER_PRESET_ID,
      selectedNative: native,
    };
    expect(
      styleCompileInputIdOf({
        ...compileBase,
        optimizerPreset: "lightning-two-pass-v2",
      }),
    ).not.toBe(styleCompileInputIdOf(compileBase));
  });

  test("optimizer CSS semantically equals the checked-in two-pass fixture", () => {
    const result = optimizeForTest({
      css: OPTIMIZER_FIXTURE_SOURCE,
      compile: optimizerCompile(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected optimizer success");
    expect(normalizeSemanticCss(result.css)).toBe(normalizeSemanticCss(OPTIMIZER_FIXTURE_CSS));
    expect(normalizeSemanticCss(`${result.css}\n/*# sourceMappingURL=generated.css.map */`)).toBe(
      normalizeSemanticCss(OPTIMIZER_FIXTURE_CSS),
    );
  });

  test.skipIf(OFFICIAL_OPTIMIZER_ENTRY === undefined)(
    "optimizer CSS semantically equals pinned optimize() when the oracle is installed",
    async () => {
      if (OFFICIAL_OPTIMIZER_ENTRY === undefined) {
        throw new Error("oracle optimizer entry unavailable");
      }
      const result = optimizeForTest({
        css: OPTIMIZER_FIXTURE_SOURCE,
        compile: optimizerCompile(),
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("expected optimizer success");
      const official = await officialOptimizeCss(
        OPTIMIZER_FIXTURE_SOURCE,
        OFFICIAL_OPTIMIZER_ENTRY,
      );
      expect(normalizeSemanticCss(result.css)).toBe(normalizeSemanticCss(official));
      expect(
        classifyOracleDifference({
          fixtureId: "opt.two-pass-preset",
          kind: "css",
          karst: result.css,
          vite: official,
        }).ok,
      ).toBe(true);
    },
  );

  test("dropped :deep/:slotted/:global and @position-try warnings stay silent; kept warnings are KST_CSS_OPTIMIZER_WARNING", () => {
    const dropped = optimizeForTest({
      css: [
        ".a:deep(.b) { color: red }",
        ":slotted(.x) { color: blue }",
        ":global(.y) { color: green }",
        "@position-try --p { top: 0 }",
      ].join("\n"),
      compile: optimizerCompile(),
    });
    expect(dropped.ok).toBe(true);
    if (!dropped.ok) throw new Error("expected dropped-warning success");
    expect(dropped.warnings).toEqual([]);
    expect(JSON.stringify(dropped)).not.toContain("KST_CSS_OPTIMIZER_WARNING");

    const kept = optimizeForTest({
      css: "@foo { color: red } .a { color: blue }",
      compile: optimizerCompile(),
    });
    expect(kept.ok).toBe(true);
    if (!kept.ok) throw new Error("expected kept-warning success");
    expect(kept.warnings.length).toBeGreaterThan(0);
    expect(kept.warnings.every((warning) => warning.code === "KST_CSS_OPTIMIZER_WARNING")).toBe(
      true,
    );
    expect(kept.warnings[0]).toMatchObject({
      code: "KST_CSS_OPTIMIZER_WARNING",
      fault: "user",
      repair: {
        id: "review-optimizer-warning",
        params: {
          message: expect.stringMatching(/Unknown at rule: @foo/),
          span: expect.objectContaining({
            start: expect.any(Number),
            end: expect.any(Number),
          }),
        },
      },
    });
    expect(JSON.stringify(kept)).not.toContain("KST_CSS_OPTIMIZER_PIN_MISMATCH");

    const recovered = optimizeForTest({
      css: "{{{{",
      compile: optimizerCompile(),
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) throw new Error("expected recovered invalid CSS warning");
    expect(recovered.warnings.some((warning) => warning.code === "KST_CSS_OPTIMIZER_WARNING")).toBe(
      true,
    );
  });

  test("rewrites @media not ( to @media not all and ( after pass 2", () => {
    const result = optimizeForTest({
      css: "@media not (min-width: 400px) { .a { color: red } }",
      compile: optimizerCompile(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected media rewrite success");
    expect(result.css).toContain("@media not all and (");
    expect(result.css).not.toContain("@media not (");
  });

  test("wrong Lightning version, preset, or selected native is KST_CSS_OPTIMIZER_PIN_MISMATCH", () => {
    const wrongVersion = optimizeForTest({
      css: ".a { color: red }",
      compile: optimizerCompile({
        toolchain: { lightningcssVersion: "1.31.0" },
      }),
    });
    expect(wrongVersion.ok).toBe(false);
    if (wrongVersion.ok)
      throw new Error("expected KST_CSS_OPTIMIZER_PIN_MISMATCH version mismatch");
    expect(wrongVersion.diagnostics[0]).toMatchObject({
      code: "KST_CSS_OPTIMIZER_PIN_MISMATCH",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { component: "optimizer" },
      },
    });

    const wrongPreset = optimizeForTest({
      css: ".a { color: red }",
      compile: optimizerCompile({ optimizerPreset: "lightning-two-pass-v2" }),
    });
    expect(wrongPreset.ok).toBe(false);
    if (wrongPreset.ok) throw new Error("expected KST_CSS_OPTIMIZER_PIN_MISMATCH preset mismatch");
    expect(wrongPreset.diagnostics[0]).toMatchObject({
      code: "KST_CSS_OPTIMIZER_PIN_MISMATCH",
      repair: { id: "report-system-fault", params: { component: "optimizer" } },
    });

    const native = styleCompileNativeAuthority();
    const wrongNative = optimizeForTest({
      css: ".a { color: red }",
      compile: optimizerCompile({
        selectedNative: {
          lightningcss: {
            ...native.lightningcss,
            binding: { ...native.lightningcss.binding, version: "1.31.0" },
          },
          policyVersion: native.policyVersion,
        },
      }),
    });
    expect(wrongNative.ok).toBe(false);
    if (wrongNative.ok) throw new Error("expected KST_CSS_OPTIMIZER_PIN_MISMATCH native mismatch");
    expect(wrongNative.diagnostics[0]).toMatchObject({
      code: "KST_CSS_OPTIMIZER_PIN_MISMATCH",
      fault: "system",
      repair: { params: { component: "optimizer" } },
    });
  });

  test("first-pass map is input to the second pass rather than two independent transforms", () => {
    const source =
      ".card { & .title { color: red } @media not (min-width: 400px) { padding: 1rem } }";
    const result = optimizeForTest({ css: source, compile: optimizerCompile() });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected chained optimizer success");
    expect(result.map.length).toBeGreaterThan(0);
    const chained = JSON.parse(result.map) as { sourcesContent?: string[]; mappings?: string };
    expect(chained.sourcesContent).toEqual([source]);

    const options = lightningTransformOptions();
    const pass1 = transform({
      ...options,
      filename: "generated.css",
      code: Buffer.from(source),
      sourceMap: true,
    });
    const independent = transform({
      ...options,
      filename: "generated.css",
      code: pass1.code,
      sourceMap: true,
    });
    const independentMap = JSON.parse(Buffer.from(independent.map ?? []).toString("utf8")) as {
      sourcesContent?: string[];
      mappings?: string;
    };
    expect(independentMap.sourcesContent).not.toEqual([source]);
    expect(chained.mappings).not.toBe(independentMap.mappings);
  });
});
