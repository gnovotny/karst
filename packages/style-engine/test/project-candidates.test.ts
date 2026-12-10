import { readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

import {
  canonicalBytewiseCompare,
  harvestClassCandidates,
  normalizeProjectModules,
  printModule,
  styleDependencyGraphIdOf,
  type CandidateProvenance,
  type NormFile,
} from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import {
  discoverProjectCandidates,
  OxideScannerError,
  type FrozenDocument,
  type SourceSetInput,
} from "../src/oxide-scanner";
import {
  projectCandidateSetIdOf,
  styleCompileInputIdOf,
  StyleCompileIdentityError,
  STYLE_GRAPH_LIMITS,
  type StyleCompileIdentityInput,
} from "../src/identity";
import { styleCompileNativeAuthority } from "./native-fixture";
import { discoverNfProjectCandidates } from "../src/nf-project-candidates";
import {
  discoverProjectSourceCandidates,
  type OxideAdapterLoader,
} from "../src/project-candidates";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROVENANCE: CandidateProvenance = Object.freeze({
  origin: "session",
  generationTier: "workspace-author",
});
const CLASS_SOURCE = `const root = <section class="flex gap-2">Ok</section>;\n`;
const LOOKUP_SOURCE = [
  `const tones = { danger: "bg-red-500", ok: "bg-green-500" };`,
  `const button = { base: "inline-flex", md: "px-4 py-2" };`,
  `const example = "non-attr tracking-wide";`,
  CLASS_SOURCE.trim(),
].join("\n");
const SCANNER_ONLY_BYTES = [
  `const tones = { danger: "bg-red-500", ok: "bg-green-500" };`,
  `const button = { base: "inline-flex", md: "px-4 py-2" };`,
  `const example = "non-attr tracking-wide";`,
  `el.classList.toggle("grid"); const classList = { hidden: true };`,
].join("\n");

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

function productionEngineSources(): string {
  return walkFiles(path.join(PACKAGE_ROOT, "src"), ".ts")
    .filter((file) => file !== path.join(PACKAGE_ROOT, "src/oxide-scanner.ts"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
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

async function admittedModules(
  source: string,
  logicalPath = "app/card.tsx",
): Promise<readonly NormFile[]> {
  const project = await normalizeProjectModules([{ path: logicalPath, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  return project.files;
}

function harvestTokens(modules: readonly NormFile[]): readonly string[] {
  return [
    ...new Set(
      harvestClassCandidates(modules, PROVENANCE)
        .sites.map((site) => site.candidate)
        .filter((token) => token.length > 0),
    ),
  ].sort(canonicalBytewiseCompare);
}

function compileOf(
  graphId: StyleCompileIdentityInput["graphId"],
  input: {
    readonly candidateDiscovery: "nf" | "tailwind-scanner";
    readonly sourceMatchSet: readonly string[];
    readonly candidateSetId: ReturnType<typeof projectCandidateSetIdOf>;
    readonly catalogAuthorityId?: string;
    readonly oxideIntegrity?: string;
  },
) {
  const native = styleCompileNativeAuthority();
  return styleCompileInputIdOf({
    logicalRoot: "style.css",
    graphId,
    candidateDiscovery: input.candidateDiscovery,
    sourceMatchSet: input.sourceMatchSet,
    candidateSetId: input.candidateSetId,
    assets: [],
    catalogAuthorityId: input.catalogAuthorityId ?? "catalog-authority-v1",
    toolchain: {
      tailwindVersion: "4.3.2",
      tailwindIntegrity: "sha512-tailwind",
      oxideVersion: "4.3.2",
      lightningcssVersion: "1.32.0",
    },
    safetyPolicyId: "safety-v1",
    resolverPolicyId: "resolver-v1",
    optimizerPreset: "lightning-two-pass-v1",
    selectedNative:
      input.oxideIntegrity === undefined
        ? native
        : {
            ...native,
            oxide: {
              ...native.oxide,
              binding: { ...native.oxide.binding, integrity: input.oxideIntegrity },
            },
          },
  });
}

function expectFail(
  result: Awaited<ReturnType<typeof discoverProjectSourceCandidates>>,
  code:
    | "KST_STYLE_SOURCE_OUTSIDE_GRAPH"
    | "KST_STYLE_SCANNER_FAILED"
    | "KST_CANDIDATE_DISCOVERY_MODE_INVALID"
    | "KST_STYLE_FILESYSTEM_SCAN_REACHED"
    | "KST_STYLE_GRAPH_TOO_LARGE",
): void {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error(`expected ${code}`);
  expect(result.diagnostic.code).toBe(code);
}

function scannerSourceInput(modules: readonly NormFile[]) {
  return {
    candidateDiscovery: "tailwind-scanner" as const,
    modules,
    sourceSet: frozenSourceSet([], { sourceNone: true }),
    provenance: PROVENANCE,
  };
}

function hostileOxideAdapter(discovery: {
  readonly tokens: unknown;
  readonly candidateSetId?: unknown;
}): OxideAdapterLoader {
  return async () => ({
    discoverProjectCandidates: () =>
      ({
        candidateSetId: discovery.candidateSetId ?? "not-a-content-id",
        tokens: discovery.tokens,
        sourceMatchSet: Object.freeze([]),
        oxideSites: Object.freeze([]),
        moduleTokens: Object.freeze([]),
        fixedTokens: Object.freeze([]),
      }) as never,
  });
}

describe("style exactly-one project source candidate generator", () => {
  test("NF tokens equal harvest and omit Oxide lookup/example/classList extras", async () => {
    const modules = await admittedModules(LOOKUP_SOURCE);
    const classList = scannerDocument(
      "vendor/widget.js",
      `el.classList.toggle("grid"); const classList = { hidden: true };\n`,
    );
    const nf = await discoverProjectSourceCandidates({
      candidateDiscovery: "nf",
      modules,
      sourceSet: frozenSourceSet([classList], { inlineSafelist: ["sr-only"] }),
      catalogCandidates: ["prose"],
      provenance: PROVENANCE,
    });
    expect(nf.ok).toBe(true);
    if (!nf.ok) throw new Error("expected NF success");
    expect(nf.candidateDiscovery).toBe("nf");
    expect(nf.tokens).toEqual(harvestTokens(modules));
    expect(nf.tokens).toEqual(expect.arrayContaining(["flex", "gap-2"]));
    expect(nf.tokens).not.toContain("bg-red-500");
    expect(nf.tokens).not.toContain("tracking-wide");
    expect(nf.tokens).not.toContain("grid");
    expect(nf.tokens).not.toContain("hidden");
    expect(nf.tokens).not.toContain("sr-only");
    expect(nf.tokens).not.toContain("prose");
    expect(nf.sourceMatchSet).toEqual([]);
    expect(nf.oxideSites).toEqual([]);
    expect(nf.candidateSetId).toBe(projectCandidateSetIdOf(nf.tokens));
    const direct = discoverNfProjectCandidates({
      modules,
      provenance: PROVENANCE,
    });
    expect(direct.ok).toBe(true);
    if (!direct.ok) throw new Error("expected NF arm success");
    expect(direct.tokens).toEqual(nf.tokens);
    expect(direct.oxideSites).toEqual([]);
  });

  test("scanner tokens equal Oxide+safelist and never harvest-union", async () => {
    const modules = await admittedModules(CLASS_SOURCE);
    const scannerOnly = scannerDocument("vendor/widget.js", SCANNER_ONLY_BYTES);
    const sourceSet = frozenSourceSet([scannerOnly], {
      sourceNone: true,
      inlineSafelist: ["sr-only"],
    });
    const oxide = discoverProjectCandidates({
      sourceSet,
      catalogCandidates: ["prose"],
    });
    const scanned = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet,
      catalogCandidates: ["prose"],
      provenance: PROVENANCE,
    });
    expect(scanned.ok).toBe(true);
    if (!scanned.ok) throw new Error("expected scanner success");
    expect(scanned.candidateDiscovery).toBe("tailwind-scanner");
    expect(scanned.tokens).toEqual(oxide.tokens);
    expect(scanned.candidateSetId).toBe(oxide.candidateSetId);
    expect(scanned.tokens).toEqual(
      expect.arrayContaining([
        "bg-red-500",
        "inline-flex",
        "tracking-wide",
        "grid",
        "hidden",
        "sr-only",
      ]),
    );
    expect(scanned.tokens).not.toContain("flex");
    expect(scanned.tokens).not.toContain("gap-2");
    expect(scanned.tokens).not.toContain("prose");
    expect(harvestTokens(modules)).toEqual(expect.arrayContaining(["flex", "gap-2"]));
    expect(scanned.nfSites.map((site) => site.candidate)).toEqual(
      expect.arrayContaining(["flex", "gap-2"]),
    );
    expect(scanned.nfSites.some((site) => site.candidate === "bg-red-500")).toBe(false);
    expect(scanned.nfSites.some((site) => site.candidate === "grid")).toBe(false);
    expect(
      scanned.nfSites.every((site) => site.attribute === "class" || site.attribute === "className"),
    ).toBe(true);
  });

  test("scanner KST_STYLE_SCANNER_FAILED/KST_STYLE_FILESYSTEM_SCAN_REACHED/KST_STYLE_SOURCE_OUTSIDE_GRAPH/KST_STYLE_GRAPH_TOO_LARGE propagate with no harvest fallback or mode flip", async () => {
    const modules = await admittedModules(`const root = <section class="flex">Ok</section>;\n`);
    const fileShaped = {
      logicalPath: "vendor/snippet.html",
      kind: "scanner-document" as const,
      extension: "html",
      content: `<div class="mt-2"></div>`,
      file: path.join(process.cwd(), "poisoned.tsx"),
    };
    const filesystem = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([fileShaped]),
      provenance: PROVENANCE,
    });
    expectFail(filesystem, "KST_STYLE_FILESYSTEM_SCAN_REACHED");
    expect(JSON.stringify(filesystem)).not.toContain("flex");

    const malformed = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: [""] }),
      provenance: PROVENANCE,
    });
    expectFail(malformed, "KST_STYLE_SCANNER_FAILED");
    if (!malformed.ok) {
      expect(malformed.diagnostic).toMatchObject({
        fault: "system",
        repair: { id: "report-system-fault", params: { component: "oxide-scanner" } },
      });
    }

    const unmatched = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([], { includeGlobs: ["missing/*.tsx"] }),
      provenance: PROVENANCE,
    });
    expectFail(unmatched, "KST_STYLE_SOURCE_OUTSIDE_GRAPH");

    const overCount = Array.from(
      { length: STYLE_GRAPH_LIMITS.candidateCount + 1 },
      (_, index) => `tok${index}`,
    );
    const envelope = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: overCount }),
      provenance: PROVENANCE,
    });
    expectFail(envelope, "KST_STYLE_GRAPH_TOO_LARGE");

    let loaded = false;
    const forced = await discoverProjectSourceCandidates(
      {
        candidateDiscovery: "tailwind-scanner",
        modules,
        sourceSet: frozenSourceSet([], { sourceNone: true }),
        provenance: PROVENANCE,
      },
      async () => {
        loaded = true;
        throw new OxideScannerError("KST_STYLE_SCANNER_FAILED", "native-binding");
      },
    );
    expect(loaded).toBe(true);
    expectFail(forced, "KST_STYLE_SCANNER_FAILED");
    if (!forced.ok) {
      expect(forced.diagnostic).toMatchObject({
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "oxide-scanner", reason: "native-binding" },
        },
      });
    }

    let nfLoaded = false;
    const nf = await discoverProjectSourceCandidates(
      {
        candidateDiscovery: "nf",
        modules,
        sourceSet: frozenSourceSet([], { sourceNone: true }),
        provenance: PROVENANCE,
      },
      async () => {
        nfLoaded = true;
        throw new OxideScannerError("KST_STYLE_SCANNER_FAILED", "oxide-throw");
      },
    );
    expect(nfLoaded).toBe(false);
    expect(nf.ok).toBe(true);
    if (!nf.ok) throw new Error("expected NF success without oxide load");
    expect(nf.tokens).toEqual(["flex"]);
    expect(nf.candidateDiscovery).toBe("nf");
  });

  test("legitimate empty source(none) succeeds and is not KST_STYLE_SCANNER_FAILED", async () => {
    const modules = await admittedModules(`const root = <section class="flex">Ok</section>;\n`);
    const empty = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([], { sourceNone: true }),
      provenance: PROVENANCE,
    });
    expect(empty.ok).toBe(true);
    if (!empty.ok) throw new Error("expected empty source(none) success");
    expect(empty.tokens).toEqual([]);
    expect(empty.sourceMatchSet).toEqual([]);
    expect(empty.oxideSites).toEqual([]);
    expect(empty.candidateSetId).toBe(projectCandidateSetIdOf([]));
    expect(empty.nfSites.map((site) => site.candidate)).toEqual(["flex"]);

    const illegitimate = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([], { sourceNone: true, inlineSafelist: [""] }),
      provenance: PROVENANCE,
    });
    expectFail(illegitimate, "KST_STYLE_SCANNER_FAILED");
  });

  test("same token list shares candidate-set id across modes while compile ids move", async () => {
    const modules = await admittedModules(`const root = <section class="flex">Ok</section>;\n`);
    const sourceSet = frozenSourceSet([], { sourceNone: true, inlineSafelist: ["flex"] });
    const nf = await discoverProjectSourceCandidates({
      candidateDiscovery: "nf",
      modules,
      sourceSet,
      provenance: PROVENANCE,
    });
    const scanned = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet,
      provenance: PROVENANCE,
    });
    expect(nf.ok && scanned.ok).toBe(true);
    if (!nf.ok || !scanned.ok) throw new Error("expected both modes");
    expect(nf.tokens).toEqual(["flex"]);
    expect(scanned.tokens).toEqual(["flex"]);
    expect(nf.candidateSetId).toBe(scanned.candidateSetId);
    expect(nf.candidateSetId).toBe(projectCandidateSetIdOf(["flex"]));
    const graphId = await styleDependencyGraphIdOf([]);
    expect(
      compileOf(graphId, {
        candidateDiscovery: "nf",
        sourceMatchSet: nf.sourceMatchSet,
        candidateSetId: nf.candidateSetId,
      }),
    ).not.toBe(
      compileOf(graphId, {
        candidateDiscovery: "tailwind-scanner",
        sourceMatchSet: scanned.sourceMatchSet,
        candidateSetId: scanned.candidateSetId,
      }),
    );
  });

  test("catalog tokens, toolchain pins, and sourceMatchSet stay outside ProjectCandidateSetId", async () => {
    const modules = await admittedModules(`const root = <section class="flex">Ok</section>;\n`);
    const vendor = scannerDocument("vendor/snippet.html", `<div class="mt-2"></div>`);
    const without = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([vendor]),
      provenance: PROVENANCE,
    });
    const withCatalog = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([vendor]),
      catalogCandidates: ["prose", "bg-red-500"],
      provenance: PROVENANCE,
    });
    expect(without.ok && withCatalog.ok).toBe(true);
    if (!without.ok || !withCatalog.ok) throw new Error("expected scanner success");
    expect(withCatalog.candidateSetId).toBe(without.candidateSetId);
    expect(withCatalog.tokens).toEqual(without.tokens);
    expect(withCatalog.tokens).not.toContain("prose");
    const graphId = await styleDependencyGraphIdOf([]);
    const base = {
      candidateDiscovery: "tailwind-scanner" as const,
      sourceMatchSet: without.sourceMatchSet,
      candidateSetId: without.candidateSetId,
    };
    expect(
      compileOf(graphId, {
        ...base,
        catalogAuthorityId: "catalog-authority-v2",
      }),
    ).not.toBe(compileOf(graphId, base));
    expect(
      compileOf(graphId, {
        ...base,
        sourceMatchSet: [],
      }),
    ).not.toBe(compileOf(graphId, base));
    expect(
      compileOf(graphId, {
        ...base,
        oxideIntegrity: "sha512-other-oxide-binding",
      }),
    ).not.toBe(compileOf(graphId, base));
    expect(
      compileOf(graphId, {
        ...base,
        candidateDiscovery: "nf",
      }),
    ).not.toBe(compileOf(graphId, base));
  });

  test("scanner oxideSites label canonical-print vs frozen-document and do not invent lookup sites", async () => {
    const authored = `// decoy bg-orange-500\nconst root = <section class="flex">Ok</section>;\n`;
    const modules = await admittedModules(authored);
    const printed = printModule(modules[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).not.toContain("bg-orange-500");
    const vendor = scannerDocument("vendor/snippet.html", `<div class="mt-2"></div>`);
    const scanned = await discoverProjectSourceCandidates({
      candidateDiscovery: "tailwind-scanner",
      modules,
      sourceSet: frozenSourceSet([vendor]),
      provenance: PROVENANCE,
    });
    expect(scanned.ok).toBe(true);
    if (!scanned.ok) throw new Error("expected scanner success");
    const flexSites = scanned.oxideSites.filter((site) => site.candidate === "flex");
    expect(flexSites.length).toBeGreaterThan(0);
    expect(flexSites.every((site) => site.corpus === "canonical-print")).toBe(true);
    expect(flexSites.every((site) => site.logicalPath === "app/card.tsx")).toBe(true);
    for (const site of flexSites) {
      expect(printed.slice(site.utf16Offset, site.utf16Offset + site.candidate.length)).toBe(
        "flex",
      );
      expect(site.exactOnScannedCorpus).toBe(true);
      expect(authored.slice(site.utf16Offset, site.utf16Offset + site.candidate.length)).not.toBe(
        "flex",
      );
    }
    const frozenSites = scanned.oxideSites.filter((site) => site.candidate === "mt-2");
    expect(frozenSites.length).toBeGreaterThan(0);
    expect(frozenSites.every((site) => site.corpus === "frozen-document")).toBe(true);
    expect(frozenSites.every((site) => site.logicalPath === "vendor/snippet.html")).toBe(true);
    for (const site of frozenSites) {
      expect(vendor.content.slice(site.utf16Offset, site.utf16Offset + "mt-2".length)).toBe("mt-2");
      expect(site.exactOnScannedCorpus).toBe(true);
    }
    expect(scanned.nfSites.some((site) => site.candidate === "flex")).toBe(true);
    expect(scanned.nfSites.some((site) => site.candidate === "mt-2")).toBe(false);
    expect(scanned.oxideSites.every((site) => !("sourceSpan" in site))).toBe(true);
  });

  test("NF harvest envelope uses KST_STYLE_GRAPH_TOO_LARGE and never loads Oxide", async () => {
    const long = "a".repeat(STYLE_GRAPH_LIMITS.candidateBytes + 1);
    const longModules = await admittedModules(
      `const root = <section class="${long}">Ok</section>;\n`,
    );
    let loaded = false;
    const bytes = await discoverProjectSourceCandidates(
      {
        candidateDiscovery: "nf",
        modules: longModules,
        sourceSet: frozenSourceSet([], { sourceNone: true }),
        provenance: PROVENANCE,
      },
      async () => {
        loaded = true;
        throw new OxideScannerError("KST_STYLE_SCANNER_FAILED", "oxide-throw");
      },
    );
    expect(loaded).toBe(false);
    expectFail(bytes, "KST_STYLE_GRAPH_TOO_LARGE");
    if (!bytes.ok) {
      expect(bytes.diagnostic).toMatchObject({
        repair: {
          id: "reduce-style-graph",
          params: { axis: "candidateBytes" },
        },
      });
    }

    const count = STYLE_GRAPH_LIMITS.candidateCount + 1;
    // Harvest effective Element attributes, not orphan Attr nodes in a Module.
    const classes = Array.from({ length: count }, (_, index) => `t${index}`).join(" ");
    const countModules = await admittedModules(
      `const root = <section class="${classes}">Ok</section>;\n`,
    );
    const overCount = await discoverProjectSourceCandidates({
      candidateDiscovery: "nf",
      modules: countModules,
      sourceSet: frozenSourceSet([], { sourceNone: true }),
      provenance: PROVENANCE,
    });
    expectFail(overCount, "KST_STYLE_GRAPH_TOO_LARGE");
    if (!overCount.ok) {
      expect(overCount.diagnostic).toMatchObject({
        repair: {
          id: "reduce-style-graph",
          params: { axis: "candidateCount", actual: count },
        },
      });
    }
  });

  test("invalid mode is KST_CANDIDATE_DISCOVERY_MODE_INVALID, hostile records are coded, and accessors are never invoked", async () => {
    const modules = await admittedModules(`const root = <section class="flex">Ok</section>;\n`);
    const invalid = await discoverProjectSourceCandidates({
      candidateDiscovery: "union",
      modules,
      sourceSet: frozenSourceSet([], { sourceNone: true }),
      provenance: PROVENANCE,
    });
    expectFail(invalid, "KST_CANDIDATE_DISCOVERY_MODE_INVALID");
    if (!invalid.ok) {
      expect(invalid.diagnostic).toMatchObject({
        fault: "system",
        repair: {
          id: "refresh-candidate-discovery",
          params: { tool: "candidateDiscovery", snapshot: "union" },
        },
      });
    }
    expect(JSON.stringify(invalid)).not.toContain('"tokens"');

    const missing = await discoverProjectSourceCandidates(null);
    expectFail(missing, "KST_STYLE_SCANNER_FAILED");
    const undef = await discoverProjectSourceCandidates(undefined);
    expectFail(undef, "KST_STYLE_SCANNER_FAILED");

    const getterCatalog = {
      candidateDiscovery: "nf",
      modules,
      sourceSet: frozenSourceSet([], { sourceNone: true }),
      provenance: PROVENANCE,
    };
    Object.defineProperty(getterCatalog, "catalogCandidates", {
      enumerable: true,
      get() {
        throw new Error("catalog getter");
      },
    });
    const catalog = await discoverProjectSourceCandidates(getterCatalog);
    expectFail(catalog, "KST_STYLE_SCANNER_FAILED");
    expect(catalog).not.toBeInstanceOf(TypeError);

    const getterModules = {
      candidateDiscovery: "nf",
      sourceSet: frozenSourceSet([], { sourceNone: true }),
      provenance: PROVENANCE,
    };
    Object.defineProperty(getterModules, "modules", {
      enumerable: true,
      get() {
        throw new Error("modules getter");
      },
    });
    const accessed = await discoverProjectSourceCandidates(getterModules);
    expectFail(accessed, "KST_STYLE_SCANNER_FAILED");

    const revoked = Proxy.revocable(
      {
        candidateDiscovery: "nf",
        modules,
        sourceSet: frozenSourceSet([], { sourceNone: true }),
        provenance: PROVENANCE,
      },
      {},
    );
    revoked.revoke();
    const proxy = await discoverProjectSourceCandidates(revoked.proxy);
    expectFail(proxy, "KST_STYLE_SCANNER_FAILED");
    expect(proxy).not.toBeInstanceOf(TypeError);
    expect(proxy).not.toBeInstanceOf(StyleCompileIdentityError);
  });

  test("scanner adapter tokens are own dense nonempty strings and candidateSetId is rederived", async () => {
    const modules = await admittedModules(`const root = <section class="flex">Ok</section>;\n`);
    const input = scannerSourceInput(modules);
    const honest = Object.freeze(["gap-2", "flex"]);
    const canonical = Object.freeze(["flex", "gap-2"]);
    const honestId = projectCandidateSetIdOf(canonical);
    const lyingId = `b3:${"e8".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}`;
    expect(lyingId).not.toBe(honestId);

    const fromMalformedId = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: honest, candidateSetId: "not-a-content-id" }),
    );
    expect(fromMalformedId.ok).toBe(true);
    if (!fromMalformedId.ok) throw new Error("expected rederived id");
    expect(fromMalformedId.tokens).toEqual(canonical);
    expect(fromMalformedId.candidateSetId).toBe(honestId);
    expect(fromMalformedId.candidateSetId).not.toBe("not-a-content-id");

    const fromLyingId = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: ["flex", "flex", "gap-2"], candidateSetId: lyingId }),
    );
    expect(fromLyingId.ok).toBe(true);
    if (!fromLyingId.ok) throw new Error("expected canonical rederived id");
    expect(fromLyingId.tokens).toEqual(canonical);
    expect(fromLyingId.candidateSetId).toBe(honestId);
    expect(fromLyingId.candidateSetId).not.toBe(lyingId);

    const stringTokens = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: "flex" }),
    );
    expectFail(stringTokens, "KST_STYLE_SCANNER_FAILED");
    expect(JSON.stringify(stringTokens)).not.toContain('"tokens"');

    const sparse = ["flex"] as unknown[];
    sparse.length = 3;
    sparse[2] = "gap-2";
    const sparseTokens = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: sparse }),
    );
    expectFail(sparseTokens, "KST_STYLE_SCANNER_FAILED");

    const accessed: unknown[] = [];
    accessed.length = 1;
    Object.defineProperty(accessed, "0", {
      enumerable: true,
      configurable: true,
      get() {
        return "flex";
      },
    });
    const accessorTokens = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: accessed }),
    );
    expectFail(accessorTokens, "KST_STYLE_SCANNER_FAILED");

    const inherited: unknown[] = [];
    inherited.length = 1;
    Object.setPrototypeOf(inherited, ["flex"]);
    const inheritedTokens = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: inherited }),
    );
    expectFail(inheritedTokens, "KST_STYLE_SCANNER_FAILED");

    const revoked = Proxy.revocable(["flex"], {});
    revoked.revoke();
    const proxyTokens = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: revoked.proxy }),
    );
    expectFail(proxyTokens, "KST_STYLE_SCANNER_FAILED");
    expect(proxyTokens).not.toBeInstanceOf(TypeError);

    const nonString = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: ["flex", 1] }),
    );
    expectFail(nonString, "KST_STYLE_SCANNER_FAILED");

    const emptyToken = await discoverProjectSourceCandidates(
      input,
      hostileOxideAdapter({ tokens: ["flex", ""] }),
    );
    expectFail(emptyToken, "KST_STYLE_SCANNER_FAILED");
  });

  test.skip("nested NF children accessor must refuse rather than mint candidates", async () => {
    const nf = {
      kind: "Module" as const,
      atoms: [] as const,
      id: `b3:${"ab".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}`,
    };
    Object.defineProperty(nf, "children", {
      enumerable: true,
      configurable: true,
      get() {
        return [
          {
            kind: "Attr" as const,
            atoms: ["class"],
            children: [
              {
                kind: "StrLit" as const,
                atoms: ["from-accessor"],
                children: [],
                id: `b3:${"cd".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}`,
              },
            ],
            id: `b3:${"ef".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}`,
          },
        ];
      },
    });
    const result = await discoverProjectSourceCandidates({
      candidateDiscovery: "nf",
      modules: [{ path: "app/card.tsx", nf: nf as unknown as NormFile["nf"], imports: [] }],
      sourceSet: frozenSourceSet([], { sourceNone: true }),
      provenance: PROVENANCE,
    });
    expectFail(result, "KST_STYLE_SCANNER_FAILED");
    expect(JSON.stringify(result)).not.toContain("from-accessor");
  });

  test("poisoned cwd class tokens cannot enter NF generation", async () => {
    const decoy = path.join(process.cwd(), "nf-poisoned-decoy.tsx");
    writeFileSync(decoy, `export const poisoned = "bg-red-500 from-poisoned";\n`);
    try {
      const modules = await admittedModules(`const root = <section class="flex">Ok</section>;\n`);
      const nf = await discoverProjectSourceCandidates({
        candidateDiscovery: "nf",
        modules,
        sourceSet: frozenSourceSet([], { sourceNone: true }),
        provenance: PROVENANCE,
      });
      expect(nf.ok).toBe(true);
      if (!nf.ok) throw new Error("expected NF success");
      expect(nf.tokens).toEqual(["flex"]);
      expect(nf.tokens).not.toContain("bg-red-500");
      expect(nf.tokens).not.toContain("from-poisoned");
    } finally {
      unlinkSync(decoy);
    }
  });

  test("NF arm and dispatcher stay statically Oxide-free; barrel does not export them", () => {
    const nfArm = readFileSync(path.join(PACKAGE_ROOT, "src/nf-project-candidates.ts"), "utf8");
    expect(nfArm).not.toContain("@tailwindcss/oxide");
    expect(nfArm).not.toContain("oxide-scanner");
    expect(nfArm).not.toMatch(/\.scan\s*\(/);
    expect(nfArm).not.toContain("ChangedContent.file");
    expect(nfArm).toContain("harvestClassCandidates");

    const dispatcher = readFileSync(path.join(PACKAGE_ROOT, "src/project-candidates.ts"), "utf8");
    expect(dispatcher).not.toContain("@tailwindcss/oxide");
    expect(dispatcher).not.toMatch(/^import .*oxide-scanner/m);
    expect(dispatcher).not.toMatch(/from ["']\.\/oxide-scanner/);
    expect(dispatcher).toContain('import("./oxide-scanner.js")');
    expect(dispatcher).toContain("discoverNfProjectCandidates");

    const production = productionEngineSources();
    expect(production).not.toMatch(
      /(?:from\s+|(?:import|require)\s*\()\s*["']@tailwindcss\/oxide["']/u,
    );
    expect(production).not.toMatch(/\bscan\s*\(/);

    const barrel = readFileSync(path.join(PACKAGE_ROOT, "src/index.ts"), "utf8");
    expect(barrel).toContain("project-candidates");
    expect(barrel).not.toContain("nf-project-candidates");
    expect(barrel).toContain("discoverProjectSourceCandidates");
  });
});
