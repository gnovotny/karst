import { describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";

import {
  COLD_STYLE_LIMITS_ID,
  createColdStyleProvider,
  RETAINED_ACCEPTED_EVIDENCE,
  isAuthenticColdStyleProviderV1,
  isAuthenticColdStyleStagedRecoveryAttemptV1,
  isAuthenticColdStyleStagedRecoveryV1,
  type AcceptedColdStyleMaterialV1,
  type ColdStyleCompileRequest,
  type ColdStyleCorpusV1,
  type ColdStyleDiscovery,
  type ColdStyleProviderOptions,
  type IncrementalStyleProviderOptions,
} from "../src/cold-style-provider";
import {
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  finalStyleEvidenceV2,
  finalStyleSafetyCertificateV1,
} from "../src/final-style-codecs";
import { STYLE_GRAPH_LIMITS } from "../src/identity";
import {
  buildColdStyleCorpus,
  createPinnedColdStyleRuntime,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "../src/cold-style-runtime";
import {
  evidenceIndexRootsV1,
  mintPinnedColdStyleAdmittedManifest,
  reusesAcceptedStyleOutputV1,
} from "../src/cold-style-runtime-internal";
import { styleCompileNativeAuthority } from "./native-fixture";
import { finalProjectAssetContentIdV1 } from "../src/assets";
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value";
import { EDITED_CATALOG_CONTRACT } from "./edited-catalog-contract";
import { CATALOG_THEME_ADMITTED_MANIFEST, STARTER_APP_CSS } from "./catalog-theme-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const E = new TextEncoder();
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const OTHER_PNG = Uint8Array.from(PNG, (byte, index) =>
  index === PNG.length - 1 ? byte ^ 1 : byte,
);

function id(
  prefix: "b3:" | "npr2_b3:" | "prep3_b3:" | "apr2_b3:" | "aprr3_b3:" | "pa1_b3:",
  value: string,
) {
  return hashCanonicalId(prefix, E.encode(value)) as never;
}

function exactAdmitted(input: {
  readonly stylesheets: readonly ({
    readonly logicalPath: string;
    readonly bytes: Uint8Array;
  } & Readonly<Record<string, unknown>>)[];
  readonly scannerDocuments: readonly ({
    readonly logicalPath: string;
    readonly bytes: Uint8Array;
  } & Readonly<Record<string, unknown>>)[];
  readonly assets: readonly ({
    readonly logicalPath: string;
    readonly bytes: Uint8Array;
  } & Readonly<Record<string, unknown>>)[];
  readonly edges: readonly unknown[];
}) {
  const styleRows = input.stylesheets.map((row) => ({
    logicalPath: row.logicalPath,
    bytes: row.bytes,
    contentId: hashCanonicalId("b3:", row.bytes),
    byteLength: row.bytes.byteLength,
    resolutionKind: "package" as const,
    trustClass: "pinned-package" as const,
  }));
  const scannerRows = input.scannerDocuments.map((row) => ({
    logicalPath: row.logicalPath,
    bytes: row.bytes,
    extension: row.logicalPath.slice(row.logicalPath.lastIndexOf(".") + 1),
    contentId: hashCanonicalId("b3:", row.bytes),
    byteLength: row.bytes.byteLength,
    resolutionKind: "package" as const,
    trustClass: "pinned-package" as const,
  }));
  const result = mintPinnedColdStyleAdmittedManifest({
    stylesheets: styleRows,
    scannerDocuments: scannerRows,
    assets: [],
    edges: [],
  });
  if (result.kind !== "admitted") throw new Error(JSON.stringify(result));
  return result.manifest;
}

function evidence(label: string) {
  return finalStyleEvidenceV2({
    revision: 2,
    occurrenceRoot: id("b3:", `${label}:occurrences`),
    importChainRoot: id("b3:", `${label}:imports`),
    catalogEvidenceRoot: id("b3:", `${label}:catalog`),
    preservedMappingRoot: id("b3:", `${label}:maps`),
  });
}

function corpus(overrides: Partial<ColdStyleCorpusV1> = {}): ColdStyleCorpusV1 {
  return Object.freeze({
    selectedCssGraphId: id("b3:", "css-graph"),
    projectAssetGraphId: id("b3:", "asset-graph"),
    candidateDiscovery: "tailwind-scanner" as const,
    catalogActive: false,
    selectedAssets: Object.freeze([]),
    authority: Object.freeze({
      sourceSelectionId: id("b3:", "source-selection"),
      catalogAuthorityId: id("b3:", "catalog"),
      scannerAuthorityId: id("b3:", "scanner"),
      harvesterAuthorityId: id("b3:", "harvester"),
      canonicalPrinterId: id("b3:", "printer"),
      tailwindAuthorityId: id("b3:", "tailwind"),
      lightningAuthorityId: id("b3:", "lightning"),
      toolchainAuthorityId: id("b3:", "toolchain"),
      nativeBindingAuthorityId: id("b3:", "native"),
      resolverPolicyId: id("b3:", "resolver"),
      optimizerPolicyId: id("b3:", "optimizer"),
      safetyPolicyId: id("b3:", "safety"),
      limitsId: COLD_STYLE_LIMITS_ID,
      urlRewritePolicyId: id("b3:", "url-rewrite"),
    }),
    providerInput: Object.freeze({
      admittedAuthorityId: id("b3:", "admitted"),
      sources: Object.freeze([]),
      selectedStyleSources: Object.freeze([]),
      bytes: Object.freeze({}),
      edges: Object.freeze([]),
      modules: Object.freeze([]),
      provenance: Object.freeze({
        origin: "session" as const,
        generationTier: "workspace-author" as const,
      }),
      sourceSet: Object.freeze({
        documents: Object.freeze([]),
        sourceNone: false,
        includeGlobs: Object.freeze([]),
        excludeGlobs: Object.freeze([]),
        inlineSafelist: Object.freeze([]),
      }),
      scannerDocumentFacts: Object.freeze([]),
      catalogCandidates: Object.freeze([]),
      frozenAssets: Object.freeze([]),
    }),
    ...overrides,
  });
}

function compileMaterial(request: ColdStyleCompileRequest, suffix = "") {
  const all = [...request.projectCandidates, ...request.catalogCandidates].sort();
  const selectedAssets = request.corpus.selectedAssets
    .map((asset) => `${asset.path}:${asset.contentId}`)
    .join(",");
  const css = finalStyleCssV1({
    revision: 1,
    bytes: E.encode(
      `${all.map((candidate) => `.${candidate}{}`).join("")}${selectedAssets}${suffix}`,
    ),
  });
  const emittedAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets: [] });
  const artifact = finalStyleArtifactV1({
    revision: 1,
    cssContentId: css.cssContentId,
    emittedAssetManifestId: emittedAssets.manifestId,
    urlRewritePolicyId: request.corpus.authority.urlRewritePolicyId,
    css,
    emittedAssets,
  });
  return {
    artifact,
    safetyCertificate: finalStyleSafetyCertificateV1({
      revision: 1,
      compileInputId: request.compileInput.compileInputId,
      artifactId: artifact.artifactId,
      safetyPolicyId: request.compileInput.safetyPolicyId,
      inputTrustClasses: ["open-workspace"],
    }),
  };
}

function harness(
  input: {
    readonly candidates?: readonly string[];
    readonly catalog?: readonly string[];
    readonly evidenceLabel?: string;
    readonly units?: number;
    readonly compileSuffix?: (call: number) => string;
    readonly incremental?: boolean;
    readonly discardFrontier?: (frontier: object) => Promise<void> | void;
  } = {},
) {
  let current: ColdStyleDiscovery = Object.freeze({
    projectCandidates: Object.freeze([...(input.candidates ?? ["p-4"])]),
    catalogCandidates: Object.freeze([...(input.catalog ?? [])]),
    evidence: evidence(input.evidenceLabel ?? "current"),
  });
  let compileCall = 0;
  let loadedAccepted: AcceptedColdStyleMaterialV1 | undefined;
  const discarded: object[] = [];
  const promoted: object[] = [];
  const compile = vi.fn<ColdStyleProviderOptions["compile"]>(async (request) => {
    const value = compileMaterial(request, input.compileSuffix?.(compileCall) ?? "");
    compileCall += 1;
    return {
      ok: true as const,
      ...value,
      frontier: Object.freeze({ kind: "cold-style-compiler-frontier" as const }),
      work: {
        tailwindBuilds: 1,
        tailwindCandidatesSubmitted: request.submittedCandidates.length,
        tailwindCompilerRebuilds:
          request.purpose === "accepted-rebuild" ||
          request.purpose === "authority-rebuild" ||
          request.purpose === "recovery"
            ? 1
            : 0,
        lightningPasses: 2,
        assetRewritePasses: 1,
        finalStyleInspections: 1,
      },
    };
  });
  const retainedEvidence = () =>
    Object.freeze({
      kind: "retained-style-evidence-v1" as const,
      evidenceStateId: id("b3:", `retained:${current.evidence.evidenceId}`),
      evidenceId: current.evidence.evidenceId,
      candidateDiscovery: "tailwind-scanner" as const,
    });
  const discover = vi.fn<ColdStyleProviderOptions["discover"]>(async () => ({
    ok: true as const,
    value: Object.freeze({
      ...current,
      ...(input.incremental === true ? { retainedEvidence: retainedEvidence() } : {}),
    }),
    work: {
      candidateSourceUnitsScanned: 1,
      styleEvidenceUnitsRecomputed: input.units ?? 1,
    },
  }));
  const loadAccepted = vi.fn<ColdStyleProviderOptions["loadAccepted"]>(async (occurrence) => {
    if (
      loadedAccepted !== undefined &&
      loadedAccepted.acceptedRevisionId === occurrence.acceptedRevisionId &&
      loadedAccepted.acceptedRecordId === occurrence.acceptedRecordId &&
      loadedAccepted.acceptedStyleState.acceptedStyleStateId === occurrence.acceptedStyleStateId
    )
      return { kind: "loaded", material: loadedAccepted };
    return {
      kind: "held",
      diagnostics: [
        {
          code: "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
          fault: "system",
          message: "accepted occurrence not authenticated",
          repair: { id: "report-system-fault", params: { component: "cold-style-test" } },
        },
      ],
    };
  });
  const discoverWarm = vi.fn<IncrementalStyleProviderOptions["discoverWarm"]>(async () => ({
    ok: true as const,
    value: Object.freeze({ ...current, retainedEvidence: retainedEvidence() }),
    work: {
      candidateSourceUnitsScanned: 1,
      styleEvidenceUnitsRecomputed: input.units ?? 1,
      retainedEvidenceUnitsReused: 1,
    },
  }));
  const compileWarm = vi.fn<IncrementalStyleProviderOptions["compileWarm"]>(
    async (request, signal) => ({
      ...(await compile(request, signal)),
      warmWork: { compilerMutationLocks: 1, acceptedFrontierReconstructions: 0 },
    }),
  );
  const provider = createColdStyleProvider({
    discover,
    compile,
    ...(input.incremental === true ? { discoverWarm, compileWarm } : {}),
    loadAccepted,
    discardFrontier(frontier) {
      discarded.push(frontier);
      return input.discardFrontier?.(frontier);
    },
    promoteFrontier(frontier) {
      promoted.push(frontier);
    },
    discardAcceptedFrontier() {},
    rekeyAcceptedFrontier() {},
  });
  return {
    provider,
    compile,
    discover,
    discoverWarm,
    loadAccepted,
    discarded,
    promoted,
    setAccepted(value: AcceptedColdStyleMaterialV1) {
      loadedAccepted = value;
    },
    setDiscovery(next: Partial<ColdStyleDiscovery>) {
      current = Object.freeze({ ...current, ...next });
    },
  };
}

async function opening(
  h: ReturnType<typeof harness>,
  selected = corpus(),
  normalized = id("npr2_b3:", "A"),
) {
  const result = await h.provider.prepare(
    {
      kind: "opening",
      normalizedProjectRevisionId: normalized,
      corpus: selected,
    },
    new AbortController().signal,
  );
  expect(result.kind).toBe("prepared");
  if (result.kind !== "prepared") throw new Error("opening did not prepare");
  return result;
}

function accepted(
  result: Awaited<ReturnType<typeof opening>>,
  revision = "accepted-A",
): AcceptedColdStyleMaterialV1 {
  return Object.freeze({
    acceptedRevisionId: id("apr2_b3:", revision),
    acceptedRecordId: id("aprr3_b3:", revision),
    ...result.value.material,
  });
}

/** Accepted material as a restart loads it from history, which stores no warnings. */
function fromHistory(
  result: Extract<
    Awaited<ReturnType<ReturnType<typeof createColdStyleProvider>["prepare"]>>,
    { readonly kind: "prepared" }
  >,
  revision: string,
): AcceptedColdStyleMaterialV1 {
  const { warnings: _dropped, ...stored } = result.value.material;
  return Object.freeze({
    acceptedRevisionId: id("apr2_b3:", revision),
    acceptedRecordId: id("aprr3_b3:", revision),
    ...stored,
  });
}

function occurrenceOf(material: AcceptedColdStyleMaterialV1) {
  return {
    acceptedRevisionId: material.acceptedRevisionId,
    acceptedRecordId: material.acceptedRecordId,
    acceptedStyleStateId: material.acceptedStyleState.acceptedStyleStateId,
  };
}

function exactBound(
  result: Awaited<ReturnType<ReturnType<typeof harness>["provider"]["bindSettlement"]>>,
) {
  expect(result.kind).toBe("bound");
  if (result.kind !== "bound") throw new Error("settlement did not bind");
  return result.value;
}

async function realHarness(input: {
  readonly moduleSource?: string;
  readonly stylesheets?: Readonly<Record<string, string>>;
  readonly selectedCssPaths?: readonly string[];
  readonly assets?: readonly {
    readonly path: string;
    readonly bytes: Uint8Array;
    readonly mimeType: string;
  }[];
  readonly mode?: "nf" | "tailwind-scanner";
  readonly catalog?: boolean;
  readonly admitted?: ReturnType<typeof exactAdmitted>;
  readonly loadClassScannerProvider?: Parameters<
    typeof createPinnedColdStyleRuntime
  >[0]["loadClassScannerProvider"];
  readonly loadCssTransformProvider?: Parameters<
    typeof createPinnedColdStyleRuntime
  >[0]["loadCssTransformProvider"];
}) {
  const moduleSource = input.moduleSource ?? `const App = <div class="p-4">x</div>;`;
  const normalizedModules = (
    await normalizeProjectModules([{ path: "src/app.tsx", source: moduleSource }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    })
  ).files;
  const modules =
    input.catalog === true
      ? normalizedModules.map((file) =>
          Object.freeze({
            ...file,
            imports: Object.freeze([
              ...file.imports,
              Object.freeze({ local: "Button", imported: "Button", specifier: "karst/catalog" }),
            ]),
          }),
        )
      : normalizedModules;
  const stylesheets = input.stylesheets ?? { "styles/app.css": '@import "tailwindcss";\n' };
  const built = await buildColdStyleCorpus({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    sourceFiles: [
      { path: "src/app.tsx", kind: "module", bytes: E.encode(moduleSource) },
      ...Object.entries(stylesheets).map(([path, css]) => ({
        path,
        kind: "stylesheet" as const,
        bytes: E.encode(css),
      })),
    ],
    selectedCssPaths: input.selectedCssPaths ?? ["styles/app.css"],
    modules,
    assets: (input.assets ?? []).map((asset) => ({
      ...asset,
      contentId: finalProjectAssetContentIdV1(asset.bytes),
    })),
    candidateDiscovery: input.mode ?? "nf",
    provenance: { origin: "session", generationTier: "workspace-author" },
    native: styleCompileNativeAuthority(),
    admitted: input.admitted ?? EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  });
  const runtime = createPinnedColdStyleRuntime({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    native: styleCompileNativeAuthority(),
    admitted: input.admitted ?? EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    loadClassScannerProvider: input.loadClassScannerProvider,
    loadCssTransformProvider: input.loadCssTransformProvider,
  });
  const compiledFrontiers: Parameters<typeof runtime.discardFrontier>[0][] = [];
  let loaded: AcceptedColdStyleMaterialV1 | undefined;
  const provider = createColdStyleProvider({
    ...runtime,
    async compile(request, signal) {
      const attempt = await runtime.compile(request, signal);
      if (attempt.ok) compiledFrontiers.push(attempt.frontier);
      return attempt;
    },
    async loadAccepted(occurrence) {
      if (
        loaded !== undefined &&
        loaded.acceptedRevisionId === occurrence.acceptedRevisionId &&
        loaded.acceptedRecordId === occurrence.acceptedRecordId &&
        loaded.acceptedStyleState.acceptedStyleStateId === occurrence.acceptedStyleStateId
      )
        return { kind: "loaded", material: loaded };
      return {
        kind: "held",
        diagnostics: [
          {
            code: "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
            fault: "system",
            message: "occurrence unavailable",
            repair: { id: "report-system-fault", params: { component: "cold-style-test" } },
          },
        ],
      };
    },
  });
  return {
    built,
    runtime,
    compiledFrontiers,
    provider,
    setAccepted(value: AcceptedColdStyleMaterialV1) {
      loaded = value;
    },
  };
}

async function realCorpusFor(input: {
  readonly source: string;
  readonly css?: string;
  readonly assets?: readonly {
    readonly path: string;
    readonly bytes: Uint8Array;
    readonly mimeType: "image/png";
  }[];
  readonly mode?: "nf" | "tailwind-scanner";
}) {
  const modules = (
    await normalizeProjectModules(
      [
        {
          path: "src/app.tsx",
          source: input.source,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    )
  ).files;
  return buildColdStyleCorpus({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    sourceFiles: [
      { path: "src/app.tsx", kind: "module", bytes: E.encode(input.source) },
      {
        path: "styles/app.css",
        kind: "stylesheet",
        bytes: E.encode(input.css ?? '@import "tailwindcss";\n'),
      },
    ],
    selectedCssPaths: ["styles/app.css"],
    modules,
    assets: (input.assets ?? []).map((asset) => ({
      ...asset,
      contentId: finalProjectAssetContentIdV1(asset.bytes),
    })),
    candidateDiscovery: input.mode ?? "nf",
    provenance: { origin: "session", generationTier: "workspace-author" },
    native: styleCompileNativeAuthority(),
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  });
}

/** A catalog-importing project corpus in the default prebuilt mode. */
async function catalogCorpusFor(
  source: string,
  css: string | null = '@import "tailwindcss";\n',
  options: {
    readonly catalog?: boolean;
    readonly catalogCss?: "prebuilt" | "compiled";
    readonly admitted?: typeof EMPTY_COLD_STYLE_ADMITTED_MANIFEST;
  } = {},
) {
  const modules = (
    await normalizeProjectModules([{ path: "src/app.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    })
  ).files.map((file) =>
    Object.freeze({
      ...file,
      imports: Object.freeze([
        ...file.imports,
        ...(options.catalog === false
          ? []
          : [
              Object.freeze({
                local: "Button",
                imported: "Button",
                specifier: "karst/catalog",
              }),
            ]),
      ]),
    }),
  );
  return buildColdStyleCorpus({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    sourceFiles: [
      { path: "src/app.tsx", kind: "module", bytes: E.encode(source) },
      ...(css === null
        ? []
        : [{ path: "styles/app.css", kind: "stylesheet" as const, bytes: E.encode(css) }]),
    ],
    selectedCssPaths: css === null ? [] : ["styles/app.css"],
    modules,
    assets: [],
    candidateDiscovery: "nf",
    ...(options.catalogCss === undefined ? {} : { catalogCss: options.catalogCss }),
    provenance: { origin: "session", generationTier: "workspace-author" },
    native: styleCompileNativeAuthority(),
    admitted: options.admitted ?? EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  });
}

/** Same native selection with a drifted Oxide wrapper version than the catalog contract pins. */
function driftedNativeAuthority() {
  const native = styleCompileNativeAuthority();
  return {
    ...native,
    oxide: { ...native.oxide, wrapper: { ...native.oxide.wrapper, version: "0.0.0-drift" } },
  };
}

async function realCorpusForModules(
  sources: readonly Readonly<{ path: string; source: string }>[],
) {
  const modules = (
    await normalizeProjectModules(sources, { catalogRecords: NO_CATALOG_RECORDS_V1 })
  ).files;
  return buildColdStyleCorpus({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    sourceFiles: [
      ...sources.map((file) => ({
        path: file.path,
        kind: "module" as const,
        bytes: E.encode(file.source),
      })),
      {
        path: "styles/app.css",
        kind: "stylesheet" as const,
        bytes: E.encode('@import "tailwindcss";\n'),
      },
    ],
    selectedCssPaths: ["styles/app.css"],
    modules,
    assets: [],
    candidateDiscovery: "nf",
    provenance: { origin: "session", generationTier: "workspace-author" },
    native: styleCompileNativeAuthority(),
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  });
}

async function commitPrepared(
  provider: ReturnType<typeof createColdStyleProvider>,
  prepared: Extract<Awaited<ReturnType<typeof provider.prepare>>, { readonly kind: "prepared" }>,
  label: string,
) {
  const preparedRevisionId = id("prep3_b3:", `prepared:${label}`);
  const acceptedRevisionId = id("apr2_b3:", label);
  const acceptedRecordId = id("aprr3_b3:", label);
  const bound = await provider.bindSettlement(prepared.value.settlement, preparedRevisionId);
  if (bound.kind !== "bound") throw new Error(JSON.stringify(bound));
  const settled = await provider.settle(bound.value, {
    kind: "committed",
    preparedRevisionId,
    acceptedRevisionId,
  });
  if (settled.kind !== "settled") throw new Error(JSON.stringify(settled));
  return Object.freeze({
    acceptedRevisionId,
    acceptedRecordId,
    ...prepared.value.material,
  });
}

describe("cold style provider exports", () => {
  test("production package exports expose no raw manifest mint", () => {
    const packageJson = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as {
      readonly exports: Readonly<Record<string, string>>;
    };
    expect(packageJson.exports["./cold-style-runtime"]).toBe("./src/cold-style-runtime.ts");
    expect(packageJson.exports["./internal/cold-style-runtime"]).toBeUndefined();
    const facade = readFileSync(new URL("../src/cold-style-runtime.ts", import.meta.url), "utf8");
    expect(facade).not.toContain("mintPinnedColdStyleAdmittedManifest");
  });

  test("installed package CSS resolves through its exact public export and physical relative graph", async () => {
    const entry = E.encode('@import "./nested.css";\n.exported { color: red; }\n');
    const nested = E.encode(".nested { color: blue; }\n");
    const stylesheet = (logicalPath: string, bytes: Uint8Array) => ({
      logicalPath,
      bytes,
      contentId: hashCanonicalId("b3:", bytes) as `b3:${string}`,
      byteLength: bytes.byteLength,
      resolutionKind: "package" as const,
      trustClass: "pinned-package" as const,
    });
    const minted = mintPinnedColdStyleAdmittedManifest({
      stylesheets: [
        stylesheet("theme-package/dist/index.css", entry),
        stylesheet("theme-package/dist/nested.css", nested),
      ],
      edges: [],
      assets: [],
      scannerDocuments: [],
      packageCssExports: [
        { specifier: "theme-package", logicalPath: "theme-package/dist/index.css" },
      ],
    });
    if (minted.kind !== "admitted") throw new Error(JSON.stringify(minted));
    const h = await realHarness({
      stylesheets: {
        "styles/app.css": '@import "tailwindcss";\n@import "theme-package";\n',
      },
      admitted: minted.manifest,
    });
    if (h.built.kind !== "selected") throw new Error(JSON.stringify(h.built));
    expect(h.built.kind).toBe("selected");
    expect(h.built.corpus.providerInput.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ logicalPath: "theme-package/dist/index.css" }),
        expect.objectContaining({ logicalPath: "theme-package/dist/nested.css" }),
      ]),
    );
    expect(h.built.corpus.providerInput.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          importer: "styles/app.css",
          logicalPath: "theme-package/dist/index.css",
          resolutionKind: "package",
        }),
        expect.objectContaining({
          importer: "theme-package/dist/index.css",
          logicalPath: "theme-package/dist/nested.css",
          resolutionKind: "package",
        }),
      ]),
    );
    const prepared = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "installed-css-export"),
        corpus: h.built.corpus,
      },
      new AbortController().signal,
    );
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    expect(prepared.kind).toBe("prepared");
    const css = new TextDecoder().decode(prepared.value.material.artifact.css.bytes);
    expect(css).toContain(".exported");
    expect(css).toContain(".nested");
  });

  test("concrete cold opening discovers NF candidates and runs pinned Tailwind plus two Lightning passes", async () => {
    const h = await realHarness({});
    expect(h.built.kind).toBe("selected");
    if (h.built.kind !== "selected") throw new Error("real corpus was not selected");
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "real-opening"),
        corpus: h.built.corpus,
      },
      new AbortController().signal,
    );
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    expect(new TextDecoder().decode(result.value.material.artifact.css.bytes)).toContain(".p-4");
    expect(result.value.material.accumulator.candidates).toContain("p-4");
    expect(result.work).toMatchObject({
      candidateSourceUnitsScanned: 1,
      tailwindBuilds: 1,
      lightningPasses: 2,
    });
    expect(h.runtime.prospectiveFrontierCount()).toBe(1);
  });

  test("concrete corpus resolution refuses a missing nested CSS import", async () => {
    const h = await realHarness({
      stylesheets: {
        "styles/app.css": '@import "./missing.css";\n@import "tailwindcss";\n',
      },
    });
    expect(h.built.kind).toBe("refused");
    if (h.built.kind !== "refused") throw new Error("missing CSS import was admitted");
    expect(h.built.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_DEPENDENCY_MISSING",
      fault: "user",
    });
  });

  test("concrete corpus resolution refuses an actual CSS import cycle", async () => {
    const h = await realHarness({
      stylesheets: {
        "styles/app.css": '@import "./other.css";\n',
        "styles/other.css": '@import "./app.css";\n',
      },
    });
    expect(h.built.kind).toBe("refused");
    if (h.built.kind !== "refused") throw new Error("CSS cycle was admitted");
    expect(h.built.diagnostics[0]).toMatchObject({ code: "KST_STYLE_IMPORT_CYCLE", fault: "user" });
  });

  test("selected package CSS uses only its exact admitted source and edge", async () => {
    const source = `const App = <div class="p-4">x</div>;`;
    const modules = (
      await normalizeProjectModules([{ path: "src/app.tsx", source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      })
    ).files;
    const packageManifest = exactAdmitted({
      stylesheets: [
        {
          logicalPath: "pkg/theme.css",
          contentId: hashCanonicalId(
            "b3:",
            E.encode(".from-package { color: red }\n"),
          ) as `b3:${string}`,
          byteLength: E.encode(".from-package { color: red }\n").byteLength,
          bytes: E.encode(".from-package { color: red }\n"),
          resolutionKind: "package",
          trustClass: "pinned-package",
        },
      ],
      edges: [
        { importer: "styles/app.css", logicalPath: "pkg/theme.css", resolutionKind: "package" },
      ],
      assets: [],
      scannerDocuments: [],
    });
    const built = await buildColdStyleCorpus({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      sourceFiles: [
        { path: "src/app.tsx", kind: "module", bytes: E.encode(source) },
        {
          path: "styles/app.css",
          kind: "stylesheet",
          bytes: E.encode('@import "pkg/theme.css";\n@import "tailwindcss";\n'),
        },
      ],
      selectedCssPaths: ["styles/app.css"],
      modules,
      assets: [],
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: styleCompileNativeAuthority(),
      admitted: packageManifest,
    });
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    expect(built.corpus.providerInput.sources).toContainEqual(
      expect.objectContaining({
        logicalPath: "pkg/theme.css",
        trustClass: "pinned-package",
        resolutionKind: "package",
      }),
    );
    // Package CSS is never a scanner document; discovery prints the project modules itself.
    expect(built.corpus.providerInput.sourceSet.documents).toEqual([]);
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: packageManifest,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
              fault: "system",
              message: "no accepted occurrence",
              repair: { id: "report-system-fault", params: { component: "cold-style-test" } },
            },
          ],
        };
      },
    });
    const result = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "package-css"),
        corpus: built.corpus,
      },
      new AbortController().signal,
    );
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    expect(new TextDecoder().decode(result.value.material.artifact.css.bytes)).toContain(
      ".from-package",
    );
  });

  test("a caller cannot fabricate pinned-package authority or trust labels", async () => {
    const source = `const App = <div class="p-4" />;`;
    const modules = (
      await normalizeProjectModules([{ path: "src/app.tsx", source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      })
    ).files;
    const madeUp = Object.freeze({
      kind: "cold-style-admitted-manifest-v1" as const,
      authorityId: id("b3:", "made-up-theme"),
      stylesheets: [
        {
          logicalPath: "made-up/theme.css",
          bytes: E.encode(".owned {}"),
          resolutionKind: "package",
          trustClass: "pinned-package",
        },
      ],
    });
    const built = await buildColdStyleCorpus({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      sourceFiles: [
        { path: "src/app.tsx", kind: "module", bytes: E.encode(source) },
        { path: "styles/app.css", kind: "stylesheet", bytes: E.encode('@import "tailwindcss";') },
      ],
      selectedCssPaths: ["styles/app.css"],
      modules,
      assets: [],
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: styleCompileNativeAuthority(),
      admitted: madeUp,
    });
    expect(built.kind).toBe("held");
  });

  test("an unselected malformed stylesheet is outside the canonical selected closure", async () => {
    const h = await realHarness({
      stylesheets: {
        "styles/app.css": '@import "tailwindcss";\n',
        "styles/broken.css": "a {",
      },
      selectedCssPaths: ["styles/app.css"],
    });
    expect(h.built.kind).toBe("selected");
    if (h.built.kind !== "selected") throw new Error(JSON.stringify(h.built));
    expect(h.built.corpus.providerInput.sources.map((source) => source.logicalPath)).not.toContain(
      "styles/broken.css",
    );
  });

  test("unreferenced duplicate-content assets are outside validation and projection", async () => {
    const h = await realHarness({
      assets: [
        { path: "assets/unused-a.png", bytes: PNG, mimeType: "image/png" },
        { path: "assets/unused-b.png", bytes: PNG, mimeType: "image/png" },
      ],
    });
    expect(h.built.kind).toBe("selected");
    if (h.built.kind !== "selected") throw new Error(JSON.stringify(h.built));
    expect(h.built.corpus.selectedAssets).toEqual([]);
    expect(h.built.corpus.providerInput.frozenAssets).toEqual([]);
  });

  test("a CSS url() to a public audio file refuses KST_STYLE_ASSET_LIMIT_EXCEEDED: the style roster is narrower", async () => {
    const ogg = Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]);
    const h = await realHarness({
      stylesheets: {
        "styles/app.css":
          '@import "tailwindcss";\n.engine { background: url("../public/engine.ogg") }\n',
      },
      assets: [{ path: "public/engine.ogg", bytes: ogg, mimeType: "audio/ogg" }],
    });
    expect(h.built).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
          fault: "user",
          repair: {
            id: "reduce-style-input",
            params: { resource: "asset-mime", actual: "audio/ogg" },
          },
        },
      ],
    });
  });

  test("concrete asset selection emits reachable bytes and excludes unreferenced assets", async () => {
    const h = await realHarness({
      stylesheets: {
        "styles/app.css":
          '@import "tailwindcss";\n.logo { background: url("../assets/logo.png") }\n',
      },
      assets: [
        { path: "assets/logo.png", bytes: PNG, mimeType: "image/png" },
        { path: "assets/unused.png", bytes: OTHER_PNG, mimeType: "image/png" },
      ],
    });
    if (h.built.kind !== "selected") throw new Error(JSON.stringify(h.built));
    expect(h.built.corpus.selectedAssets.map((asset) => asset.path)).toEqual(["assets/logo.png"]);
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "real-assets"),
        corpus: h.built.corpus,
      },
      new AbortController().signal,
    );
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    expect(result.value.material.artifact.emittedAssets.assets.map((asset) => asset.path)).toEqual([
      "assets/logo.png",
    ]);
    expect(h.built.corpus.selectedAssets[0]!.contentId).toBe(
      "pa1_b3:445d666c2b9d955e16cef7cd4de0a70e",
    );
    expect(new TextDecoder().decode(result.value.material.artifact.css.bytes)).toContain(
      `/__karst/style/${result.value.material.compileInput.compileInputId}/445d666c2b9d955e16cef7cd4de0a70e`,
    );
  });

  test("a url() to an asset with an upper-case suffix is selected and emitted", async () => {
    // Capture selects `Logo.PNG` (suffixes match in any case), so the style lane must too.
    const h = await realHarness({
      stylesheets: {
        "styles/app.css":
          '@import "tailwindcss";\n.logo { background: url("../assets/Logo.PNG") }\n',
      },
      assets: [{ path: "assets/Logo.PNG", bytes: PNG, mimeType: "image/png" }],
    });
    if (h.built.kind !== "selected") throw new Error(JSON.stringify(h.built));
    expect(h.built.corpus.selectedAssets.map((asset) => asset.path)).toEqual(["assets/Logo.PNG"]);
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "upper-case-suffix"),
        corpus: h.built.corpus,
      },
      new AbortController().signal,
    );
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    expect(result.value.material.artifact.emittedAssets.assets.map((asset) => asset.path)).toEqual([
      "assets/Logo.PNG",
    ]);
  });

  test("concrete scanner and NF lanes discover different current facts without catalog union", async () => {
    const source = `const raw = "grid"; const App = <div class="p-4">x</div>;`;
    const [nf, scanner] = await Promise.all([
      realHarness({ moduleSource: source, mode: "nf" }),
      realHarness({ moduleSource: source, mode: "tailwind-scanner" }),
    ]);
    expect(nf.built.kind).toBe("selected");
    expect(scanner.built.kind).toBe("selected");
    if (nf.built.kind !== "selected" || scanner.built.kind !== "selected") {
      throw new Error("candidate corpus was not selected");
    }
    const nfResult = await nf.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "real-nf"),
        corpus: nf.built.corpus,
      },
      new AbortController().signal,
    );
    const scannerResult = await scanner.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "real-scanner"),
        corpus: scanner.built.corpus,
      },
      new AbortController().signal,
    );
    expect(nfResult.kind).toBe("prepared");
    expect(scannerResult.kind).toBe("prepared");
    if (nfResult.kind !== "prepared" || scannerResult.kind !== "prepared")
      throw new Error("discovery failed");
    expect(nfResult.value.material.accumulator.candidates).not.toContain("grid");
    expect(scannerResult.value.material.accumulator.candidates).toContain("grid");
  });

  test("catalog activation composes the pregenerated full stylesheet without authored CSS", async () => {
    const h = await realHarness({ catalog: true, stylesheets: {}, selectedCssPaths: [] });
    if (h.built.kind !== "selected") throw new Error("catalog corpus was not selected");
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "real-catalog"),
        corpus: h.built.corpus,
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("prepared");
    if (result.kind !== "prepared") throw new Error("catalog opening did not prepare");
    expect(result.value.material.accumulator.candidates).toEqual(["p-4"]);
    expect(result.work.tailwindCandidatesSubmitted).toBe(0);
    const css = new TextDecoder().decode(result.value.material.artifact.css.bytes);
    expect(css).toContain(".bg-primary");
    expect(css).toContain("var(--primary)");
    expect(css).toContain("@keyframes kb-collapsible-down");
    expect(result.value.material.safetyCertificate.inputTrustClasses).toContain("catalog-owned");
  });

  test("authored theme variables follow the catalog defaults in the composed stylesheet", async () => {
    const custom = "oklch(0.61 0.2 250)";
    const h = await realHarness({
      catalog: true,
      stylesheets: {
        "styles/app.css": `@import "tailwindcss";\n:root { --primary: ${custom}; }
@theme {
  --color-accent: rgb(1 2 3);
  --animate-kb-collapsible-down: 9s linear;
}\n`,
      },
    });
    if (h.built.kind !== "selected") throw new Error("catalog corpus was not selected");
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-theme-override"),
        corpus: h.built.corpus,
      },
      new AbortController().signal,
    );
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    const css = new TextDecoder().decode(result.value.material.artifact.css.bytes);
    const optimizedCustom = "--primary:oklch(61% .2 250)";
    expect(css).toContain(optimizedCustom);
    expect(css.lastIndexOf(optimizedCustom)).toBeGreaterThan(css.indexOf("--primary:"));
    expect(css).toContain("--color-accent:#010203");
    expect(css).toContain("--animate-kb-collapsible-down:9s linear");
    expect(css).toContain("var(--color-accent)");
    expect(css).toContain("var(--animate-kb-collapsible-down)");
    expect(css).toContain("var(--primary)");
    expect(css).not.toContain("--color-red-50:");
  });

  test("prepared material reports source customizations and inverted catalog order", async () => {
    const h = await realHarness({
      catalog: true,
      stylesheets: {
        "styles/app.css": '@import "tailwindcss"; @theme { --breakpoint-md: 70rem; }',
      },
    });
    if (h.built.kind !== "selected") throw new Error(JSON.stringify(h.built));
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-order-warning"),
        corpus: h.built.corpus,
      },
      new AbortController().signal,
    );
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    expect(result.value.material.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "KST_PREBUILT_CATALOG_CSS_STALE",
          repair: expect.objectContaining({ params: { reasons: ["range-theme"] } }),
        }),
        expect.objectContaining({
          code: "KST_PREBUILT_CATALOG_CSS_STALE",
          repair: expect.objectContaining({ params: { reasons: ["catalog-rule-order"] } }),
        }),
      ]),
    );
  });

  async function preparedFor(
    corpus: ColdStyleCorpusV1,
    admitted: typeof EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    label: string,
  ) {
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const result = await provider.prepare(
      { kind: "opening", normalizedProjectRevisionId: id("npr2_b3:", label), corpus },
      new AbortController().signal,
    );
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    return {
      warnings: result.value.material.warnings ?? [],
      css: new TextDecoder().decode(result.value.material.artifact.css.bytes),
    };
  }

  test("the release starter App.css imports the catalog theme and produces no catalog warning", async () => {
    for (const catalogCss of ["prebuilt", "compiled"] as const) {
      const built = await catalogCorpusFor(
        'const App = <div class="p-4 dark:p-6 border">x</div>;',
        STARTER_APP_CSS,
        { catalogCss, admitted: CATALOG_THEME_ADMITTED_MANIFEST },
      );
      if (built.kind !== "selected") throw new Error(JSON.stringify(built));
      // The theme's own `@custom-variant dark` is the catalog's generation input: no KST_PREBUILT_CATALOG_CSS_STALE.
      expect(built.corpus.warnings).toEqual([]);
      const prepared = await preparedFor(
        built.corpus,
        CATALOG_THEME_ADMITTED_MANIFEST,
        `starter-${catalogCss}`,
      );
      expect(prepared.warnings).toEqual([]);
      // One preflight and one palette: the project part does not repeat the catalog's.
      const count = (css: string, text: string) => css.split(text).length - 1;
      const catalog = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css;
      for (const marker of [
        "box-sizing:border-box",
        "--sidebar-ring:oklch(52% .012 264)",
        "@keyframes accordion-down",
        "@property --tw-shadow{",
      ]) {
        expect(count(catalog, marker), marker).toBeGreaterThan(0);
        expect(count(prepared.css, marker), `${catalogCss} ${marker}`).toBe(count(catalog, marker));
      }
    }
  });

  test("KST_CATALOG_THEME_MISSING reports a catalog project whose CSS lacks the catalog theme, with a typed repair", async () => {
    const built = await catalogCorpusFor('const App = <div class="p-4 bg-primary">x</div>;');
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const prebuilt = await preparedFor(
      built.corpus,
      EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      "no-theme-prebuilt",
    );
    const warning = prebuilt.warnings.find((row) => row.code === "KST_CATALOG_THEME_MISSING");
    expect(warning).toMatchObject({
      fault: "user",
      repair: {
        id: "import-catalog-theme",
        params: {
          stylesheet: "styles/app.css",
          create: false,
          after: '@import "tailwindcss";',
          insert: '@import "karst/catalog/theme.css";',
        },
      },
    });
    // Bounded for the public repair surface: a sorted prefix plus the exact count.
    const missing = warning!.repair.params.missing as string[];
    expect(missing.length).toBeGreaterThan(0);
    expect(missing).toEqual(
      [...CATALOG_CANDIDATE_STYLE_CONTRACT.requiredSemanticVariables]
        .sort()
        .slice(0, missing.length),
    );
    expect(warning!.repair.params.missingCount).toBe(
      CATALOG_CANDIDATE_STYLE_CONTRACT.requiredSemanticVariables.length,
    );
    expect(JSON.stringify(warning!.repair.params.missing).length).toBeLessThanOrEqual(512);
    // Prebuilt keeps catalog rules (their values come from the catalog stylesheet) but is not silent.
    expect(prebuilt.css).toContain(".bg-primary");
    // Compiled builds the catalog like a stock project would: no theme, no semantic rule.
    const compiledCorpus = await catalogCorpusFor(
      'const App = <div class="p-4 bg-primary">x</div>;',
      '@import "tailwindcss";\n',
      { catalogCss: "compiled" },
    );
    if (compiledCorpus.kind !== "selected") throw new Error(JSON.stringify(compiledCorpus));
    const compiled = await preparedFor(
      compiledCorpus.corpus,
      EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      "no-theme-compiled",
    );
    expect(compiled.warnings.map((row) => row.code)).toContain("KST_CATALOG_THEME_MISSING");
    expect(compiled.css).not.toContain(".bg-primary");
    // Without any CSS the repair creates the stylesheet.
    const noCss = await catalogCorpusFor('const App = <div class="p-4">x</div>;', null);
    if (noCss.kind !== "selected") throw new Error(JSON.stringify(noCss));
    const created = await preparedFor(noCss.corpus, EMPTY_COLD_STYLE_ADMITTED_MANIFEST, "no-css");
    expect(
      created.warnings.find((row) => row.code === "KST_CATALOG_THEME_MISSING")?.repair.params,
    ).toMatchObject({
      stylesheet: "src/app.css",
      create: true,
    });
    expect(created.css).toContain(".bg-primary");
  });

  test("KST_CATALOG_THEME_MISSING reports catalog classes a project without the catalog import cannot style", async () => {
    const built = await catalogCorpusFor(
      'const App = <div class="p-4 bg-primary text-muted-foreground">x</div>;',
      '@import "tailwindcss";\n',
      { catalog: false },
    );
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const prepared = await preparedFor(
      built.corpus,
      EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      "classes-no-theme",
    );
    expect(
      prepared.warnings.find((row) => row.code === "KST_CATALOG_THEME_MISSING")?.repair.params,
    ).toMatchObject({
      stylesheet: "styles/app.css",
      create: false,
      classes: ["bg-primary", "text-muted-foreground"],
      classCount: 2,
    });
    // Ordinary Tailwind classes need no theme; no warning without catalog classes.
    const plain = await catalogCorpusFor(
      'const App = <div class="p-4 rotate-12">x</div>;',
      '@import "tailwindcss";\n',
      { catalog: false },
    );
    if (plain.kind !== "selected") throw new Error(JSON.stringify(plain));
    expect(
      (await preparedFor(plain.corpus, EMPTY_COLD_STYLE_ADMITTED_MANIFEST, "plain")).warnings,
    ).toEqual([]);
    // Without Tailwind no class produces a generated rule: catalog class names are authored classes
    // the theme import cannot style, so they do not warn.
    const authored = await catalogCorpusFor(
      'const App = <div class="p-4 bg-primary">x</div>;',
      ".p-4 { padding: 1rem; }\n",
      { catalog: false },
    );
    if (authored.kind !== "selected") throw new Error(JSON.stringify(authored));
    expect(
      (await preparedFor(authored.corpus, EMPTY_COLD_STYLE_ADMITTED_MANIFEST, "authored")).warnings,
    ).toEqual([]);
  });

  test("KST_OFF_TOKEN_COLOR notes raw palette and arbitrary color classes per file when the theme has semantic color tokens", async () => {
    const raw = "bg-rose-600 hover:text-sky-800 from-amber-200 shadow-rose-200 bg-[#123456]";
    const source = (classes: string) =>
      `const App = <div class="p-4 bg-primary text-white bg-black/50 ${classes}">x</div>;`;
    const notes = <T extends { readonly code: string }>(warnings: readonly T[]) =>
      warnings.filter((row) => row.code === "KST_OFF_TOKEN_COLOR");
    const themed = await catalogCorpusFor(source(raw), STARTER_APP_CSS, {
      admitted: CATALOG_THEME_ADMITTED_MANIFEST,
    });
    if (themed.kind !== "selected") throw new Error(JSON.stringify(themed));
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: CATALOG_THEME_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "off-token-A"),
        corpus: themed.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const [note, ...rest] = notes(opened.value.material.warnings ?? []);
    expect(rest).toEqual([]);
    expect(note).toMatchObject({
      code: "KST_OFF_TOKEN_COLOR",
      fault: "user",
      repair: {
        id: "map-to-token",
        params: {
          path: "src/app.tsx",
          count: 5,
          classCount: 5,
          fileCount: 1,
          stylesheet: "styles/app.css",
          classes: [
            "bg-[#123456]",
            "bg-rose-600",
            "from-amber-200",
            "hover:text-sky-800",
            "shadow-rose-200",
          ],
        },
      },
    });
    const params = note!.repair.params as {
      readonly tokens: readonly string[];
      readonly variables: readonly string[];
    };
    // The catalog theme's page pair leads its tokens.
    expect(params.tokens.slice(0, 4)).toEqual([
      "background",
      "foreground",
      "card",
      "card-foreground",
    ]);
    expect(params.tokens).toEqual(expect.arrayContaining(["primary", "muted", "border"]));
    expect(params.variables.slice(0, 2)).toEqual(["--background", "--foreground"]);
    expect(params.variables).toEqual(expect.arrayContaining(["--primary", "--muted", "--border"]));

    // A warm edit that removes the raw classes adds no candidate and reuses the artifact, yet the
    // note follows the current source instead of the accepted material it was prepared from.
    const basis = await commitPrepared(provider, opened, "off-token-A");
    const cleaned = await catalogCorpusFor(source(""), STARTER_APP_CSS, {
      admitted: CATALOG_THEME_ADMITTED_MANIFEST,
    });
    if (cleaned.kind !== "selected") throw new Error(JSON.stringify(cleaned));
    const warm = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "off-token-B"),
        corpus: cleaned.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (warm.kind !== "prepared") throw new Error(JSON.stringify(warm));
    expect(warm.work).toMatchObject({ tailwindBuilds: 0 });
    expect(warm.value.binding.artifactId).toBe(basis.artifact.artifactId);
    expect(notes(warm.value.material.warnings ?? [])).toEqual([]);
    // Warm and cold preparations of the same sources agree on notes and on style state.
    const cold = await provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "off-token-B"),
        corpus: cleaned.corpus,
        accepted: basis,
      },
      new AbortController().signal,
    );
    if (cold.kind !== "prepared") throw new Error(JSON.stringify(cold));
    expect(notes(cold.value.material.warnings ?? [])).toEqual([]);
    expect(cold.value.binding.acceptedStyleStateId).toBe(warm.value.binding.acceptedStyleStateId);

    // A project theme color is a semantic token; a theme without one gets no note.
    const branded = await catalogCorpusFor(
      source("bg-rose-600"),
      '@import "tailwindcss";\n@theme { --color-brand: oklch(0.6 0.2 250); }\n',
      { catalog: false },
    );
    if (branded.kind !== "selected") throw new Error(JSON.stringify(branded));
    expect(
      notes(
        (await preparedFor(branded.corpus, EMPTY_COLD_STYLE_ADMITTED_MANIFEST, "off-token-brand"))
          .warnings,
      ),
    ).toMatchObject([
      {
        repair: {
          params: {
            path: "src/app.tsx",
            classes: ["bg-rose-600"],
            tokens: ["brand"],
            variables: ["--color-brand"],
          },
        },
      },
    ]);
    const plain = await catalogCorpusFor(source("bg-rose-600"), '@import "tailwindcss";\n', {
      catalog: false,
    });
    if (plain.kind !== "selected") throw new Error(JSON.stringify(plain));
    expect(
      notes(
        (await preparedFor(plain.corpus, EMPTY_COLD_STYLE_ADMITTED_MANIFEST, "off-token-plain"))
          .warnings,
      ),
    ).toEqual([]);
  });

  test("KST_OFF_TOKEN_COLOR on a scanner corpus counts each occurrence once and survives restart recovery on every path", async () => {
    const h = await realHarness({
      moduleSource:
        'const App = <div class="p-4 bg-primary bg-rose-600 hover:text-sky-800">x</div>;',
      stylesheets: { "styles/app.css": STARTER_APP_CSS },
      mode: "tailwind-scanner",
      catalog: true,
      admitted: CATALOG_THEME_ADMITTED_MANIFEST as ReturnType<typeof exactAdmitted>,
    });
    if (h.built.kind !== "selected") throw new Error(JSON.stringify(h.built));
    const notes = <T extends { readonly code: string }>(warnings: readonly T[] | undefined) =>
      (warnings ?? []).filter((row) => row.code === "KST_OFF_TOKEN_COLOR");
    const signal = new AbortController().signal;
    const opened = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "off-token-restart"),
        corpus: h.built.corpus,
      },
      signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const reported = notes(opened.value.material.warnings);
    expect(reported).toMatchObject([
      {
        repair: {
          params: { path: "src/app.tsx", count: 2, classes: ["bg-rose-600", "hover:text-sky-800"] },
        },
      },
    ]);
    await h.provider.discardSettlement(opened.value.settlement);

    // Accepted history stores no warnings: a restart loads material without them.
    const { warnings: _dropped, ...stored } = opened.value.material;
    const history: AcceptedColdStyleMaterialV1 = Object.freeze({
      acceptedRevisionId: id("apr2_b3:", "off-token-restart"),
      acceptedRecordId: id("aprr3_b3:", "off-token-restart"),
      ...stored,
    });
    h.setAccepted(history);
    const staged = await h.provider.stageRecovery(
      {
        occurrence: {
          acceptedRevisionId: history.acceptedRevisionId,
          acceptedRecordId: history.acceptedRecordId,
          acceptedStyleStateId: history.acceptedStyleState.acceptedStyleStateId,
        },
        corpus: h.built.corpus,
      },
      signal,
    );
    if (staged.kind !== "recovered") throw new Error(JSON.stringify(staged));
    expect(await h.provider.settleRecovery([staged.staged], "retain")).toEqual({ kind: "settled" });

    // The warm path with no changed source and the cold successor report the same notes.
    const fast = await h.provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "off-token-restart"),
        corpus: h.built.corpus,
        accepted: history,
        changedSourcePaths: [],
        changedAssetPaths: [],
      },
      signal,
    );
    if (fast.kind !== "prepared") throw new Error(JSON.stringify(fast));
    expect(notes(fast.value.material.warnings)).toEqual(reported);
    await h.provider.discardSettlement(fast.value.settlement);
    const cold = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "off-token-restart"),
        corpus: h.built.corpus,
        accepted: history,
      },
      signal,
    );
    if (cold.kind !== "prepared") throw new Error(JSON.stringify(cold));
    expect(cold.value.material.warnings).toEqual(fast.value.material.warnings);
  });

  test("A05 a warm edit adding only catalog classes runs no Tailwind build in prebuilt mode", async () => {
    const catalogOnly = ["bg-primary", "text-primary-foreground"];
    expect(CATALOG_CANDIDATE_STYLE_CONTRACT.candidates).toEqual(
      expect.arrayContaining(catalogOnly),
    );
    const first = await catalogCorpusFor('const App = <div class="p-4">x</div>;');
    const next = await catalogCorpusFor(
      `const App = <div class="p-4 ${catalogOnly.join(" ")}">x</div>;`,
    );
    if (first.kind !== "selected" || next.kind !== "selected") throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-only-A"),
        corpus: first.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const basis = await commitPrepared(provider, opened, "catalog-only-A");
    const warm = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-only-B"),
        corpus: next.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (warm.kind !== "prepared") throw new Error(JSON.stringify(warm));
    expect(warm.value.binding.candidateAdditions).toEqual(catalogOnly);
    expect(warm.work).toMatchObject({
      candidateAdditions: 2,
      tailwindBuilds: 0,
      tailwindCandidatesSubmitted: 0,
      acceptedFrontierReconstructions: 0,
    });
    expect(new TextDecoder().decode(warm.value.material.artifact.css.bytes)).toContain(
      ".bg-primary",
    );
    // Control: the project-only rotate-12 is submitted and built; the catalog's p-4 is not.
    expect(CATALOG_CANDIDATE_STYLE_CONTRACT.candidates).toContain("p-4");
    expect(CATALOG_CANDIDATE_STYLE_CONTRACT.candidates).not.toContain("rotate-12");
    const projectOnly = await catalogCorpusFor('const App = <div class="p-4 rotate-12">x</div>;');
    if (projectOnly.kind !== "selected") throw new Error("corpus refused");
    const coldOnly = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-only-C"),
        corpus: projectOnly.corpus,
      },
      new AbortController().signal,
    );
    if (coldOnly.kind !== "prepared") throw new Error(JSON.stringify(coldOnly));
    expect(coldOnly.work).toMatchObject({ tailwindBuilds: 1, tailwindCandidatesSubmitted: 1 });
  });

  test("a catalog contract pin mismatch refuses KST_STYLE_COMPILER_PIN_MISMATCH at cold discovery and compilation", async () => {
    const built = await catalogCorpusFor('const App = <div class="p-4">x</div>;');
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const pinned = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const requests: ColdStyleCompileRequest[] = [];
    const provider = createColdStyleProvider({
      ...pinned,
      async compile(request, signal) {
        requests.push(request);
        return pinned.compile(request, signal);
      },
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-pin"),
        corpus: built.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const drifted = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: driftedNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const signal = new AbortController().signal;
    const discovered = await drifted.discover(built.corpus, signal);
    expect(discovered).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" }],
    });
    const compiled = await drifted.compile(requests[0]!, signal);
    expect(compiled).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" }],
      work: { tailwindBuilds: 0 },
    });
  });

  test("a runtime refuses a corpus built under another catalog style contract", async () => {
    const built = await catalogCorpusFor('const App = <div class="p-4">x</div>;');
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const pinned = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const requests: ColdStyleCompileRequest[] = [];
    const provider = createColdStyleProvider({
      ...pinned,
      async compile(request, signal) {
        requests.push(request);
        return pinned.compile(request, signal);
      },
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-swap"),
        corpus: built.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const swapped = createPinnedColdStyleRuntime({
      catalogContract: EDITED_CATALOG_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const signal = new AbortController().signal;
    const refused = {
      ok: false,
      diagnostics: [
        {
          code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
          fault: "system",
          message: "cold style runtime authority does not match its pinned tools",
        },
      ],
    };
    expect(await swapped.discover(built.corpus, signal)).toMatchObject(refused);
    expect(await swapped.compile(requests[0]!, signal)).toMatchObject(refused);
  });

  test("first catalog activation starts a new epoch and compiles the activated contract", async () => {
    const [inactive, active] = await Promise.all([
      realHarness({ catalog: false }),
      realHarness({ catalog: true }),
    ]);
    if (inactive.built.kind !== "selected" || active.built.kind !== "selected") {
      throw new Error("catalog transition corpus was not selected");
    }
    const first = await inactive.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-off"),
        corpus: inactive.built.corpus,
      },
      new AbortController().signal,
    );
    if (first.kind !== "prepared") throw new Error("inactive catalog opening failed");
    const next = await inactive.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-on"),
        corpus: active.built.corpus,
        accepted: accepted(first, "catalog-off"),
      },
      new AbortController().signal,
    );
    if (next.kind !== "prepared") throw new Error(JSON.stringify(next));
    expect(active.built.corpus.catalogActive).toBe(true);
    expect(next.value.binding).toMatchObject({ accumulatorReset: "semantic-epoch" });
    expect(next.value.binding.epochId).not.toBe(first.value.binding.epochId);
    expect(next.value.binding.artifactId).not.toBe(first.value.binding.artifactId);
    expect(next.work).toMatchObject({ tailwindBuilds: 1, lightningPasses: 2 });
  });

  test("catalog removal starts a new epoch and cannot reuse the activated artifact", async () => {
    const [active, inactive] = await Promise.all([
      realHarness({ catalog: true }),
      realHarness({ catalog: false }),
    ]);
    if (active.built.kind !== "selected" || inactive.built.kind !== "selected") {
      throw new Error("catalog transition corpus was not selected");
    }
    const first = await active.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-on-first"),
        corpus: active.built.corpus,
      },
      new AbortController().signal,
    );
    if (first.kind !== "prepared") throw new Error("active catalog opening failed");
    const next = await active.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "catalog-off-next"),
        corpus: inactive.built.corpus,
        accepted: accepted(first, "catalog-on-first"),
      },
      new AbortController().signal,
    );
    if (next.kind !== "prepared") throw new Error(JSON.stringify(next));
    expect(next.value.binding.accumulatorReset).toBe("semantic-epoch");
    expect(next.value.binding.artifactId).not.toBe(first.value.binding.artifactId);
    expect(next.work.tailwindBuilds).toBe(1);
  });

  test("concrete private frontier discards or promotes exactly once without exposing a compiler", async () => {
    const discarded = await realHarness({});
    expect(discarded.built.kind).toBe("selected");
    if (discarded.built.kind !== "selected") throw new Error("discard corpus was not selected");
    const first = await discarded.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "discarded"),
        corpus: discarded.built.corpus,
      },
      new AbortController().signal,
    );
    expect(first.kind).toBe("prepared");
    if (first.kind !== "prepared") throw new Error("discard candidate did not prepare");
    expect(Object.keys(first.value.settlement)).not.toContain("compiler");
    const preparedId = hashCanonicalId("prep3_b3:", E.encode("discarded")) as `prep3_b3:${string}`;
    const bound = exactBound(
      await discarded.provider.bindSettlement(first.value.settlement, preparedId),
    );
    expect(
      await discarded.provider.settle(bound, {
        kind: "not-committed",
        preparedRevisionId: preparedId,
      }),
    ).toEqual({ kind: "settled" });
    expect(
      await discarded.provider.settle(bound, {
        kind: "not-committed",
        preparedRevisionId: preparedId,
      }),
    ).toEqual({ kind: "already-settled" });
    expect(discarded.runtime.prospectiveFrontierCount()).toBe(0);

    const promoted = await realHarness({});
    if (promoted.built.kind !== "selected") throw new Error("promote corpus was not selected");
    const second = await promoted.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "promoted"),
        corpus: promoted.built.corpus,
      },
      new AbortController().signal,
    );
    if (second.kind !== "prepared") throw new Error("promote candidate did not prepare");
    const promotedPrepared = hashCanonicalId(
      "prep3_b3:",
      E.encode("promoted"),
    ) as `prep3_b3:${string}`;
    const promotedBound = exactBound(
      await promoted.provider.bindSettlement(second.value.settlement, promotedPrepared),
    );
    expect(
      await promoted.provider.settle(promotedBound, {
        kind: "committed",
        preparedRevisionId: promotedPrepared,
        acceptedRevisionId: id("apr2_b3:", "promoted"),
      }),
    ).toEqual({ kind: "settled" });
    expect(promoted.runtime.acceptedFrontierCount()).toBe(1);
    expect(promoted.runtime.prospectiveFrontierCount()).toBe(0);
    expect(await promoted.provider.discardSettlement(second.value.settlement)).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH" }],
    });
    expect(promoted.runtime.acceptedFrontierCount()).toBe(1);
  });

  test("an unbound prospective settlement can be abandoned idempotently", async () => {
    const h = await realHarness({});
    if (h.built.kind !== "selected") throw new Error("abandonment corpus was not selected");
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "abandoned"),
        corpus: h.built.corpus,
      },
      new AbortController().signal,
    );
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    expect(h.runtime.prospectiveFrontierCount()).toBe(1);
    expect(await h.provider.discardSettlement(result.value.settlement)).toEqual({
      kind: "discarded",
    });
    expect(await h.provider.discardSettlement(result.value.settlement)).toEqual({
      kind: "already-discarded",
    });
    expect(h.runtime.prospectiveFrontierCount()).toBe(0);
    expect(
      (
        await h.provider.bindSettlement(
          result.value.settlement,
          hashCanonicalId("prep3_b3:", E.encode("late-bind")) as `prep3_b3:${string}`,
        )
      ).kind,
    ).toBe("held");
  });

  test("invalid Prepared Revision identity returns a typed binding hold", async () => {
    const h = harness();
    const result = await opening(h);
    const bound = await h.provider.bindSettlement(
      result.value.settlement,
      "prep3_b3:not-canonical" as `prep3_b3:${string}`,
    );
    expect(bound.kind).toBe("held");
    if (bound.kind !== "held") throw new Error("invalid binding was accepted");
    expect(bound.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      repair: { id: "report-system-fault" },
    });
    expect(h.discarded).toHaveLength(1);
    expect(await h.provider.discardSettlement(result.value.settlement)).toEqual({
      kind: "already-discarded",
    });
    expect(h.discarded).toHaveLength(1);
    expect(
      (
        await h.provider.bindSettlement(
          result.value.settlement,
          id("prep3_b3:", "corrected-after-rejection"),
        )
      ).kind,
    ).toBe("held");
    expect(h.promoted).toHaveLength(0);
  });

  test("a rejected disposal remains visible and succeeds on an awaited retry", async () => {
    let attempts = 0;
    const h = harness({
      async discardFrontier() {
        attempts += 1;
        if (attempts === 1) throw new Error("disposal unavailable");
      },
    });
    const result = await opening(h);
    const first = await h.provider.bindSettlement(
      result.value.settlement,
      "prep3_b3:not-canonical" as `prep3_b3:${string}`,
    );
    expect(first).toMatchObject({
      kind: "held",
      diagnostics: [{ message: "disposal unavailable" }],
    });
    expect(h.provider.lifecycleWork(result.value.settlement)).toMatchObject({
      rejectedDiscards: 0,
    });

    expect(await h.provider.discardSettlement(result.value.settlement)).toEqual({
      kind: "discarded",
    });
    expect(attempts).toBe(2);
    expect(h.provider.lifecycleWork(result.value.settlement)).toMatchObject({
      rejectedDiscards: 1,
    });
    expect(
      (
        await h.provider.bindSettlement(
          result.value.settlement,
          id("prep3_b3:", "cannot-correct-after-retry"),
        )
      ).kind,
    ).toBe("held");
  });

  test("a settlement result mismatch discards once and can never be corrected into promotion", async () => {
    const h = harness();
    const result = await opening(h);
    const preparedRevisionId = id("prep3_b3:", "settlement-terminal");
    const bound = await h.provider.bindSettlement(result.value.settlement, preparedRevisionId);
    if (bound.kind !== "bound") throw new Error("settlement did not bind");
    const rejected = await h.provider.settle(bound.value, {
      kind: "committed",
      preparedRevisionId: id("prep3_b3:", "wrong-settlement-terminal"),
      acceptedRevisionId: id("apr2_b3:", "wrong-settlement-terminal"),
    });
    expect(rejected.kind).toBe("held");
    expect(h.discarded).toHaveLength(1);
    expect(
      await h.provider.settle(bound.value, {
        kind: "committed",
        preparedRevisionId,
        acceptedRevisionId: id("apr2_b3:", "corrected-settlement-terminal"),
      }),
    ).toMatchObject({ kind: "held" });
    expect(h.discarded).toHaveLength(1);
    expect(h.promoted).toHaveLength(0);
    expect(h.provider.lifecycleWork(result.value.settlement)).toEqual({
      settlementAttempts: 1,
      committedPromotions: 0,
      notCommittedDiscards: 0,
      abandonmentDiscards: 0,
      rejectedDiscards: 1,
    });
  });

  test("opening discovers the complete current corpus and creates private settlement material", async () => {
    const h = harness({ candidates: ["p-4", "grid", "p-4"], units: 2 });
    const result = await opening(h);

    expect(result.value.binding).toMatchObject({
      acceptedAccumulatorId: null,
      candidateAdditions: ["grid", "p-4"],
      accumulatorReset: "opening",
    });
    expect(result.value.material.accumulator.candidates).toEqual(["grid", "p-4"]);
    expect(result.value.settlement).toEqual({
      settlementId: expect.stringMatching(/^b3:/),
      acceptedStyleStateId: result.value.binding.acceptedStyleStateId,
      accumulatorId: result.value.binding.prospectiveAccumulatorId,
      compileInputId: result.value.binding.compileInputId,
      artifactId: result.value.binding.artifactId,
    });
    expect(Object.keys(result.value.settlement)).not.toContain("compiler");
    const bound = exactBound(
      await h.provider.bindSettlement(
        result.value.settlement,
        hashCanonicalId("prep3_b3:", E.encode("prepared")) as `prep3_b3:${string}`,
      ),
    );
    expect(bound).toMatchObject({
      settlementId: result.value.settlement.settlementId,
      preparedRevisionId: expect.stringMatching(/^prep3_b3:/),
      settlementBindingId: expect.stringMatching(/^b3:/),
    });
    expect(bound.settlementBindingId).toBe(
      hashCanonicalId(
        "b3:",
        E.encode(
          `bound-cold-style-settlement-v2\0${bound.preparedRevisionId}\0${bound.settlementId}`,
        ),
      ),
    );
    expect(result.work).toMatchObject({
      candidateSourceUnitsScanned: 1,
      candidateAdditions: 2,
      styleAccumulatorReset: true,
      tailwindBuilds: 1,
      lightningPasses: 2,
      styleEvidenceUnitsRecomputed: 2,
    });
  });

  test("ordinary cold deletion applies A union C and changes only current evidence/state", async () => {
    const h = harness({ candidates: ["grid", "p-4"], evidenceLabel: "before" });
    const first = await opening(h);
    const basis = accepted(first);
    h.compile.mockClear();
    h.setDiscovery({
      projectCandidates: ["p-4"],
      evidence: evidence("after-delete"),
    });

    const result = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "after-delete"),
        corpus: corpus(),
        accepted: basis,
      },
      new AbortController().signal,
    );

    expect(result.kind).toBe("prepared");
    if (result.kind !== "prepared") throw new Error("successor did not prepare");
    expect(result.value.material.accumulator.candidates).toEqual(["grid", "p-4"]);
    expect(result.value.binding).toMatchObject({
      acceptedAccumulatorId: basis.accumulator.accumulatorId,
      candidateAdditions: [],
      accumulatorReset: "none",
      prospectiveAccumulatorId: basis.accumulator.accumulatorId,
      compileInputId: basis.compileInput.compileInputId,
      artifactId: basis.artifact.artifactId,
    });
    expect(result.value.binding.evidenceId).not.toBe(basis.evidence.evidenceId);
    expect(result.value.binding.acceptedStyleStateId).not.toBe(
      basis.acceptedStyleState.acceptedStyleStateId,
    );
    expect(h.compile).not.toHaveBeenCalled();
    expect(result.work).toMatchObject({
      candidateAdditions: 0,
      styleAccumulatorReset: false,
      tailwindBuilds: 0,
      lightningPasses: 0,
      styleEvidenceUnitsRecomputed: 1,
    });
  });

  test("ordinary cold addition verifies the accepted output before compiling the union", async () => {
    const h = harness({ candidates: ["p-4"] });
    const basis = accepted(await opening(h));
    h.compile.mockClear();
    h.setDiscovery({ projectCandidates: ["grid", "p-4"] });

    const result = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "B"),
        corpus: corpus(),
        accepted: basis,
      },
      new AbortController().signal,
    );

    expect(result.kind).toBe("prepared");
    if (result.kind !== "prepared") throw new Error("addition did not prepare");
    expect(h.compile).toHaveBeenCalledTimes(2);
    expect(h.compile.mock.calls[0]![0].projectCandidates).toEqual(["p-4"]);
    expect(h.compile.mock.calls[1]![0].projectCandidates).toEqual(["grid", "p-4"]);
    expect(h.compile.mock.calls[0]![0]).toMatchObject({
      purpose: "accepted-rebuild",
      submittedCandidates: ["p-4"],
    });
    expect(h.compile.mock.calls[1]![0]).toMatchObject({
      purpose: "prospective-extension",
      submittedCandidates: ["grid"],
    });
    expect(result.value.binding.candidateAdditions).toEqual(["grid"]);
    expect(result.work).toMatchObject({
      candidateAdditions: 1,
      tailwindBuilds: 2,
      tailwindCompilerRebuilds: 1,
      lightningPasses: 4,
    });
  });

  test("same authored content reached through different accepted histories keeps distinct style identity", async () => {
    const short = harness({ candidates: ["p-4"] });
    const long = harness({ candidates: ["grid", "p-4"] });
    const shortBasis = accepted(await opening(short), "short");
    const longBasis = accepted(await opening(long), "long");
    long.setDiscovery({ projectCandidates: ["p-4"], evidence: evidence("same-current") });
    short.setDiscovery({ projectCandidates: ["p-4"], evidence: evidence("same-current") });
    const normalized = id("npr2_b3:", "same-authored-content");

    const [a, b] = await Promise.all([
      short.provider.prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: normalized,
          corpus: corpus(),
          accepted: shortBasis,
        },
        new AbortController().signal,
      ),
      long.provider.prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: normalized,
          corpus: corpus(),
          accepted: longBasis,
        },
        new AbortController().signal,
      ),
    ]);
    expect(a.kind).toBe("prepared");
    expect(b.kind).toBe("prepared");
    if (a.kind !== "prepared" || b.kind !== "prepared")
      throw new Error("history comparison failed");
    expect(a.value.material.accumulator.accumulatorId).not.toBe(
      b.value.material.accumulator.accumulatorId,
    );
    expect(a.value.binding.styledProjectId).not.toBe(b.value.binding.styledProjectId);
    expect(a.value.binding.compileInputId).not.toBe(b.value.binding.compileInputId);
    expect(a.value.binding.artifactId).not.toBe(b.value.binding.artifactId);
  });

  test("envelope overflow deterministically compacts to the exact current corpus in the same epoch", async () => {
    const selected = corpus();
    const prior = Array.from(
      { length: STYLE_GRAPH_LIMITS.candidateCount },
      (_, index) => `old-${String(index).padStart(5, "0")}`,
    );
    const h = harness({ candidates: prior });
    const basis = accepted(await opening(h, selected));
    h.compile.mockClear();
    h.setDiscovery({ projectCandidates: ["new"] });

    const result = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "compacted"),
        corpus: selected,
        accepted: basis,
      },
      new AbortController().signal,
    );

    expect(result.kind).toBe("prepared");
    if (result.kind !== "prepared") throw new Error("compaction did not prepare");
    expect(result.value.binding.accumulatorReset).toBe("candidate-envelope-compaction");
    expect(result.value.binding.epochId).toBe(basis.epoch.epochId);
    expect(result.value.material.accumulator.candidates).toEqual(["new"]);
    expect(h.compile).toHaveBeenCalledTimes(1);
    expect(result.work.styleAccumulatorReset).toBe(true);
  }, 15_000);

  test("compaction refuses when the exact current corpus still exceeds the envelope", async () => {
    const selected = corpus();
    const h = harness({ candidates: ["old"] });
    const basis = accepted(await opening(h, selected));
    h.compile.mockClear();
    h.setDiscovery({
      projectCandidates: Array.from(
        { length: STYLE_GRAPH_LIMITS.candidateCount + 1 },
        (_, index) => `new-${String(index).padStart(5, "0")}`,
      ),
    });
    const result = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "too-large"),
        corpus: selected,
        accepted: basis,
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("refused");
    if (result.kind !== "refused") throw new Error("oversize corpus was not refused");
    expect(result.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_GRAPH_TOO_LARGE",
      fault: "user",
    });
    expect(h.compile).not.toHaveBeenCalled();
    expect(result.work.styleAccumulatorReset).toBe(true);
  });

  test("warm envelope overflow compacts through one exact cold reset and preserves its work", async () => {
    const prior = Array.from(
      { length: STYLE_GRAPH_LIMITS.candidateCount },
      (_, index) => `old-${String(index).padStart(5, "0")}`,
    );
    const h = harness({ candidates: prior, incremental: true });
    const opened = await opening(h);
    const basis = await commitPrepared(h.provider, opened, "warm-compaction-A");
    h.compile.mockClear();
    h.setDiscovery({ projectCandidates: ["new"], evidence: evidence("warm-compaction-B") });

    const result = await h.provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "warm-compaction-B"),
        corpus: corpus(),
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );

    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    expect(result.value.binding.accumulatorReset).toBe("candidate-envelope-compaction");
    expect(result.value.material.accumulator.candidates).toEqual(["new"]);
    expect(h.compile).toHaveBeenCalledTimes(1);
    expect(result.work).toMatchObject({
      candidateSourceUnitsScanned: 2,
      styleAccumulatorReset: true,
      tailwindBuilds: 1,
      lightningPasses: 2,
      assetRewritePasses: 1,
      finalStyleInspections: 1,
    });
  }, 15_000);

  test("warm compaction refuses before output when the exact current set remains over limit", async () => {
    const h = harness({ candidates: ["old"], incremental: true });
    const opened = await opening(h);
    const basis = await commitPrepared(h.provider, opened, "warm-compaction-refusal-A");
    h.compile.mockClear();
    h.setDiscovery({
      projectCandidates: Array.from(
        { length: STYLE_GRAPH_LIMITS.candidateCount + 1 },
        (_, index) => `new-${String(index).padStart(5, "0")}`,
      ),
      evidence: evidence("warm-compaction-refusal-B"),
    });

    const result = await h.provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "warm-compaction-refusal-B"),
        corpus: corpus(),
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );

    if (result.kind !== "refused") throw new Error(JSON.stringify(result));
    expect(result.diagnostics[0]).toMatchObject({ code: "KST_STYLE_GRAPH_TOO_LARGE" });
    expect(h.compile).not.toHaveBeenCalled();
    expect(result.work).toMatchObject({
      candidateSourceUnitsScanned: 2,
      styleAccumulatorReset: true,
      tailwindBuilds: 0,
      assetRewritePasses: 0,
      finalStyleInspections: 0,
    });
  });

  test("an epoch change rebuilds from exact current candidates without a caller reset hint", async () => {
    const h = harness({ candidates: ["stale", "p-4"] });
    const oldCorpus = corpus();
    const basis = accepted(await opening(h, oldCorpus));
    h.compile.mockClear();
    h.setDiscovery({ projectCandidates: ["p-4"] });
    const nextCorpus = corpus({ selectedCssGraphId: id("b3:", "changed-css-graph") });

    const changed = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "epoch-reset"),
        corpus: nextCorpus,
        accepted: basis,
      },
      new AbortController().signal,
    );
    expect(changed.kind).toBe("prepared");
    if (changed.kind !== "prepared") throw new Error("epoch reset failed");
    expect(changed.value.binding.accumulatorReset).toBe("semantic-epoch");
    expect(changed.value.material.accumulator.candidates).toEqual(["p-4"]);
    expect(changed.value.binding.epochId).not.toBe(basis.epoch.epochId);
  });

  test("a compiler or rewrite authority change resets before old candidates are reinterpreted", async () => {
    const h = harness({ candidates: ["grid", "p-4"] });
    const basis = accepted(await opening(h));
    h.compile.mockClear();
    const selected = corpus({
      authority: Object.freeze({
        ...corpus().authority,
        toolchainAuthorityId: id("b3:", "next-toolchain"),
        urlRewritePolicyId: id("b3:", "next-url-rewrite"),
      }),
    });

    const result = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "authority-change"),
        corpus: selected,
        accepted: basis,
      },
      new AbortController().signal,
    );

    expect(result.kind).toBe("prepared");
    if (result.kind !== "prepared") throw new Error("authority rebuild did not prepare");
    expect(result.value.binding).toMatchObject({
      epochId: basis.epoch.epochId,
      candidateAdditions: ["grid", "p-4"],
      accumulatorReset: "semantic-epoch",
    });
    expect(result.value.binding.compileInputId).not.toBe(basis.compileInput.compileInputId);
    expect(result.value.binding.artifactId).not.toBe(basis.artifact.artifactId);
    expect(h.compile).toHaveBeenCalledTimes(1);
    expect(h.compile.mock.calls[0]![0]).toMatchObject({
      purpose: "full-reset",
      submittedCandidates: ["grid", "p-4"],
    });
    expect(result.work).toMatchObject({
      candidateAdditions: 2,
      styleAccumulatorReset: true,
      tailwindCompilerRebuilds: 0,
      tailwindCandidatesSubmitted: 2,
    });
  });

  test("portable re-admission starts from authored current candidates and converges across histories", async () => {
    const first = harness({ candidates: ["p-4"] });
    const second = harness({ candidates: ["p-4"] });
    const normalized = id("npr2_b3:", "re-admitted");
    const [a, b] = await Promise.all([
      first.provider.prepare(
        {
          kind: "portable-re-admission",
          normalizedProjectRevisionId: normalized,
          corpus: corpus(),
        },
        new AbortController().signal,
      ),
      second.provider.prepare(
        {
          kind: "portable-re-admission",
          normalizedProjectRevisionId: normalized,
          corpus: corpus(),
        },
        new AbortController().signal,
      ),
    ]);
    expect(a.kind).toBe("prepared");
    expect(b.kind).toBe("prepared");
    if (a.kind !== "prepared" || b.kind !== "prepared") throw new Error("re-admission failed");
    expect(a.value.binding).toEqual(b.value.binding);
    expect(a.value.binding.acceptedAccumulatorId).toBeNull();
  });

  test("a project with no selected CSS performs no style work", async () => {
    const h = harness();
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "no-css"),
        corpus: null,
      },
      new AbortController().signal,
    );
    expect(result).toEqual({
      kind: "unselected",
      work: {
        candidateSourceUnitsScanned: 0,
        candidateAdditions: 0,
        styleAccumulatorReset: false,
        tailwindBuilds: 0,
        tailwindCandidatesSubmitted: 0,
        tailwindCompilerRebuilds: 0,
        lightningPasses: 0,
        assetRewritePasses: 0,
        finalStyleInspections: 0,
        styleEvidenceUnitsRecomputed: 0,
      },
    });
    expect(h.discover).not.toHaveBeenCalled();
    expect(h.compile).not.toHaveBeenCalled();
  });

  test("an unreferenced project asset change leaves the style projection and work unchanged", async () => {
    const h = harness({ candidates: ["p-4"], evidenceLabel: "same-style" });
    const basis = accepted(await opening(h));
    h.compile.mockClear();
    const result = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "unreferenced-asset-changed"),
        corpus: corpus(),
        accepted: basis,
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("prepared");
    if (result.kind !== "prepared") throw new Error("unreferenced asset successor failed");
    expect(result.value.binding).toMatchObject({
      styledProjectId: basis.projection.styledProjectId,
      compileInputId: basis.compileInput.compileInputId,
      artifactId: basis.artifact.artifactId,
    });
    expect(result.value.binding.acceptedStyleStateId).not.toBe(
      basis.acceptedStyleState.acceptedStyleStateId,
    );
    expect(h.compile).not.toHaveBeenCalled();
  });

  test("a reachable asset change resets the epoch and binds a new compile/artifact closure", async () => {
    const oldAsset = Object.freeze({
      path: "assets/logo.png",
      contentId: id("pa1_b3:", "old-logo"),
      byteLength: 8,
      mimeType: "image/png" as const,
    });
    const nextAsset = Object.freeze({
      ...oldAsset,
      contentId: id("pa1_b3:", "next-logo"),
    });
    const oldCorpus = corpus({
      projectAssetGraphId: id("b3:", "old-reachable-assets"),
      selectedAssets: [oldAsset],
    });
    const nextCorpus = corpus({
      projectAssetGraphId: id("b3:", "next-reachable-assets"),
      selectedAssets: [nextAsset],
    });
    const h = harness({ candidates: ["p-4"] });
    const basis = accepted(await opening(h, oldCorpus));
    h.compile.mockClear();
    const result = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "reachable-asset-changed"),
        corpus: nextCorpus,
        accepted: basis,
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("prepared");
    if (result.kind !== "prepared") throw new Error("reachable asset successor failed");
    expect(result.value.binding.accumulatorReset).toBe("semantic-epoch");
    expect(result.value.binding.epochId).not.toBe(basis.epoch.epochId);
    expect(result.value.binding.compileInputId).not.toBe(basis.compileInput.compileInputId);
    expect(result.value.binding.artifactId).not.toBe(basis.artifact.artifactId);
    expect(h.compile).toHaveBeenCalledTimes(1);
    expect(result.work).toMatchObject({ styleAccumulatorReset: true, lightningPasses: 2 });
  });

  test("exact accepted recovery compiles nothing; an unchanged successor reuses the stored CSS and the first style edit builds the compiler", async () => {
    const h = harness({ candidates: ["grid", "p-4"] });
    const basis = fromHistory(await opening(h), "history-occurrence");
    h.setAccepted(basis);
    h.compile.mockClear();
    h.discover.mockClear();
    const signal = new AbortController().signal;
    const result = await h.provider.recover(
      { occurrence: occurrenceOf(basis), corpus: corpus() },
      signal,
    );
    expect(result).toMatchObject({
      kind: "recovered",
      ...occurrenceOf(basis),
      work: { tailwindCompilerRebuilds: 0, tailwindBuilds: 0, lightningPasses: 0 },
    });
    expect(h.compile).not.toHaveBeenCalled();
    expect(h.discover).toHaveBeenCalledTimes(1);

    const successor = (label: string) =>
      h.provider.prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: id("npr2_b3:", label),
          corpus: corpus(),
          accepted: basis,
        },
        signal,
      );
    const unchanged = await successor("unchanged");
    if (unchanged.kind !== "prepared") throw new Error(JSON.stringify(unchanged));
    expect(unchanged.value.binding.artifactId).toBe(basis.artifact.artifactId);
    expect(unchanged.work).toMatchObject({
      tailwindBuilds: 0,
      tailwindCompilerRebuilds: 0,
      lightningPasses: 0,
    });
    expect(h.compile).not.toHaveBeenCalled();
    await h.provider.discardSettlement(unchanged.value.settlement);

    // The first edit that adds a candidate builds a compiler over the whole accumulator: no
    // replay of the stored accumulator and no comparison with the stored artifact.
    h.setDiscovery({ projectCandidates: Object.freeze(["flex", "grid", "p-4"]) });
    const styled = await successor("styled");
    if (styled.kind !== "prepared") throw new Error(JSON.stringify(styled));
    expect(h.compile).toHaveBeenCalledTimes(1);
    const [request] = h.compile.mock.calls[0]!;
    expect(request).toMatchObject({
      purpose: "recovery",
      submittedCandidates: ["flex", "grid", "p-4"],
    });
    expect(request.basisFrontier).toBeUndefined();
    expect(styled.value.binding).toMatchObject({
      candidateAdditions: ["flex"],
      accumulatorReset: "none",
    });
    expect(styled.work).toMatchObject({
      tailwindBuilds: 1,
      tailwindCompilerRebuilds: 1,
      lightningPasses: 2,
    });
    await commitPrepared(h.provider, styled, "styled");
    expect(h.promoted).toHaveLength(1);
  });

  test("a successor committed from a restored revision without compiling leaves its revision without a compiler", async () => {
    const h = harness({ candidates: ["p-4"] });
    const basis = fromHistory(await opening(h), "restored-A");
    h.setAccepted(basis);
    const signal = new AbortController().signal;
    expect(
      (await h.provider.recover({ occurrence: occurrenceOf(basis), corpus: corpus() }, signal))
        .kind,
    ).toBe("recovered");
    const prepare = (accepted: AcceptedColdStyleMaterialV1, label: string) =>
      h.provider.prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: id("npr2_b3:", label),
          corpus: corpus(),
          accepted,
        },
        signal,
      );
    h.compile.mockClear();
    // More non-style commits than the provider retains evidence for.
    let next = basis;
    for (let index = 0; index <= RETAINED_ACCEPTED_EVIDENCE; index += 1) {
      const unchanged = await prepare(next, `restored-${index}`);
      if (unchanged.kind !== "prepared") throw new Error(JSON.stringify(unchanged));
      next = await commitPrepared(h.provider, unchanged, `restored-${index}`);
    }
    expect(h.compile).not.toHaveBeenCalled();
    h.setDiscovery({ projectCandidates: Object.freeze(["flex", "p-4"]) });
    // The newest and the oldest restored basis both compile fresh, with no replay or comparison.
    for (const restored of [next, basis]) {
      h.compile.mockClear();
      const styled = await prepare(restored, "restored-styled");
      if (styled.kind !== "prepared") throw new Error(JSON.stringify(styled));
      expect(h.compile.mock.calls.map(([request]) => request.purpose)).toEqual(["recovery"]);
      await h.provider.discardSettlement(styled.value.settlement);
    }
  });

  test("staged recovery provenance rejects wrappers and cloned tokens", async () => {
    const h = harness({ candidates: ["grid", "p-4"] });
    const basis = accepted(await opening(h), "staged-provenance");
    h.setAccepted(basis);
    const request = {
      occurrence: {
        acceptedRevisionId: basis.acceptedRevisionId,
        acceptedRecordId: basis.acceptedRecordId,
        acceptedStyleStateId: basis.acceptedStyleState.acceptedStyleStateId,
      },
      corpus: corpus(),
    };
    const staged = await h.provider.stageRecovery(request, new AbortController().signal);
    expect(staged.kind).toBe("recovered");
    if (staged.kind !== "recovered") throw new Error(JSON.stringify(staged));
    expect(staged.staged.recoveryId).toBe(
      hashCanonicalId(
        "b3:",
        E.encode(
          `staged-cold-style-recovery-v2\0${basis.acceptedRevisionId}\0${basis.acceptedRecordId}\0${basis.acceptedStyleState.acceptedStyleStateId}`,
        ),
      ),
    );
    expect(isAuthenticColdStyleProviderV1(h.provider)).toBe(true);
    expect(isAuthenticColdStyleProviderV1(Object.freeze({ ...h.provider }))).toBe(false);
    expect(isAuthenticColdStyleStagedRecoveryAttemptV1(h.provider, staged)).toBe(true);
    expect(isAuthenticColdStyleStagedRecoveryV1(h.provider, staged.staged)).toBe(true);

    const cloned = Object.freeze({ ...staged.staged });
    expect(isAuthenticColdStyleStagedRecoveryV1(h.provider, cloned)).toBe(false);
    expect(await h.provider.settleRecovery([cloned], "discard")).toMatchObject({ kind: "held" });
    expect(await h.provider.settleRecovery([staged.staged], "discard")).toEqual({
      kind: "settled",
    });
    // A staged recovery holds no compiler frontier to release.
    expect(h.discarded).toHaveLength(0);
  });

  test("preparation reuses a staged discovery only for the staged corpus object", async () => {
    const h = harness({ candidates: ["grid", "p-4"] });
    const basis = accepted(await opening(h), "staged-discovery");
    h.setAccepted(basis);
    const selected = corpus();
    const signal = new AbortController().signal;
    const stage = await h.provider.stageRecovery(
      {
        occurrence: {
          acceptedRevisionId: basis.acceptedRevisionId,
          acceptedRecordId: basis.acceptedRecordId,
          acceptedStyleStateId: basis.acceptedStyleState.acceptedStyleStateId,
        },
        corpus: selected,
      },
      signal,
    );
    if (stage.kind !== "recovered") throw new Error(JSON.stringify(stage));
    h.discover.mockClear();
    const successor = (corpusValue: ColdStyleCorpusV1, stagedRecovery: typeof stage.staged) =>
      h.provider.prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: id("npr2_b3:", "staged-discovery"),
          corpus: corpusValue,
          accepted: basis,
          stagedRecovery,
        },
        signal,
      );

    const reused = await successor(selected, stage.staged);
    if (reused.kind !== "prepared") throw new Error(JSON.stringify(reused));
    expect(h.discover).not.toHaveBeenCalled();
    expect(reused.work).toMatchObject({
      candidateSourceUnitsScanned: 0,
      styleEvidenceUnitsRecomputed: 0,
    });
    expect(reused.value.binding).toMatchObject({
      candidateAdditions: [],
      artifactId: basis.artifact.artifactId,
    });

    // The current discovery differs, and any other corpus or token must see it.
    h.setDiscovery({ projectCandidates: Object.freeze(["flex", "grid", "p-4"]) });
    const otherCorpus = await successor(corpus(), stage.staged);
    if (otherCorpus.kind !== "prepared") throw new Error(JSON.stringify(otherCorpus));
    expect(h.discover).toHaveBeenCalledTimes(1);
    expect(otherCorpus.value.binding.candidateAdditions).toEqual(["flex"]);

    const clonedToken = await successor(selected, Object.freeze({ ...stage.staged }));
    if (clonedToken.kind !== "prepared") throw new Error(JSON.stringify(clonedToken));
    expect(h.discover).toHaveBeenCalledTimes(2);
    expect(clonedToken.value.binding.candidateAdditions).toEqual(["flex"]);
  });

  test("concrete recovery serves the durable artifact and its stored compiler warnings without compiling", async () => {
    const h = await realHarness({
      moduleSource: `const App = <div class="p-4">x</div>;`,
      catalog: true,
    });
    if (h.built.kind !== "selected") throw new Error("recovery corpus was not selected");
    const signal = new AbortController().signal;
    const first = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "recovery-real"),
        corpus: h.built.corpus,
      },
      signal,
    );
    if (first.kind !== "prepared") throw new Error(JSON.stringify(first));
    // The catalog theme is missing, which only the compiler reports; the certificate stores it.
    expect((first.value.material.warnings ?? []).map((row) => row.code)).toContain(
      "KST_CATALOG_THEME_MISSING",
    );
    expect(first.value.material.safetyCertificate.warnings?.map((row) => row.code)).toContain(
      "KST_CATALOG_THEME_MISSING",
    );
    await h.provider.discardSettlement(first.value.settlement);
    const basis = fromHistory(first, "recovery-real");
    h.setAccepted(basis);
    const compiled = h.compiledFrontiers.length;
    const recovered = await h.provider.recover(
      { occurrence: occurrenceOf(basis), corpus: h.built.corpus },
      signal,
    );
    expect(recovered).toMatchObject({
      kind: "recovered",
      work: {
        candidateSourceUnitsScanned: 1,
        tailwindBuilds: 0,
        tailwindCandidatesSubmitted: 0,
        tailwindCompilerRebuilds: 0,
        lightningPasses: 0,
        assetRewritePasses: 0,
        finalStyleInspections: 0,
      },
    });

    // Successors that change no styles report the live session's warnings and build nothing.
    const warm = await h.provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "recovery-real"),
        corpus: h.built.corpus,
        accepted: basis,
        changedSourcePaths: [],
        changedAssetPaths: [],
      },
      signal,
    );
    if (warm.kind !== "prepared") throw new Error(JSON.stringify(warm));
    const cold = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "recovery-real"),
        corpus: h.built.corpus,
        accepted: basis,
      },
      signal,
    );
    if (cold.kind !== "prepared") throw new Error(JSON.stringify(cold));
    for (const result of [warm, cold]) {
      expect(result.value.binding.artifactId).toBe(basis.artifact.artifactId);
      expect(result.value.material.warnings).toEqual(first.value.material.warnings);
      expect(result.work).toMatchObject({
        tailwindBuilds: 0,
        tailwindCompilerRebuilds: 0,
        lightningPasses: 0,
      });
    }
    expect(h.compiledFrontiers).toHaveLength(compiled);
    expect(h.runtime.acceptedFrontierCount()).toBe(0);
  });

  // `unthemed`: catalog classes without the catalog theme, which both compilers collect for
  // KST_CATALOG_THEME_MISSING over two builds (the accepted candidates, then the additions). `unthemed`, `no-rule`
  // and `catalog-only` (prebuilt catalog classes, never submitted to Tailwind) add no rule, so the
  // restarted compile reuses the stored artifact. `theme` also changes the stylesheet: another
  // epoch, so the edit resets and nothing is reused.
  const THEME_CSS = '@import "tailwindcss";\n@theme { --spacing: 0.3rem; }\n';
  const restartRows = [
    { variant: "plain", before: "p-4", after: "p-4 flex", builds: 2, reused: false },
    { variant: "no-rule", before: "p-4", after: "p-4 bravo", builds: 2, reused: true },
    {
      variant: "unthemed",
      before: "bg-primary",
      after: "bg-primary text-primary-foreground",
      builds: 2,
      reused: true,
    },
    {
      variant: "catalog-only",
      before: "p-4",
      after: "p-4 bg-primary text-primary-foreground",
      catalog: true,
      builds: 1,
      reused: true,
    },
    { variant: "theme", before: "p-4", after: "p-4 bravo", css: THEME_CSS, reused: false },
  ] as const;
  test.each(
    restartRows.flatMap((row) => [
      { ...row, kind: "warm" as const },
      { ...row, kind: "cold" as const },
    ]),
  )(
    "the first $kind style edit after recovery builds the compiler once and matches the live session ($variant)",
    async (row) => {
      const { variant, before, after, kind, reused } = row;
      const catalog = "catalog" in row;
      const source = `const App = <div class="${before}">x</div>;`;
      const [h, live] = await Promise.all([
        realHarness({ moduleSource: source, catalog }),
        realHarness({ moduleSource: source, catalog }),
      ]);
      const editedSource = `const App = <div class="${after}">x</div>;`;
      const edited = catalog
        ? await catalogCorpusFor(editedSource)
        : await realCorpusFor({
            source: editedSource,
            ...("css" in row ? { css: row.css } : {}),
          });
      if (h.built.kind !== "selected" || live.built.kind !== "selected") {
        throw new Error("recovery corpus was not selected");
      }
      if (edited.kind !== "selected") throw new Error("edited corpus was not selected");
      const signal = new AbortController().signal;
      const open = (target: typeof h) =>
        target.provider.prepare(
          {
            kind: "opening",
            normalizedProjectRevisionId: id("npr2_b3:", "recovery-edit-A"),
            corpus: target.built.kind === "selected" ? target.built.corpus : null,
          },
          signal,
        );
      const styleEdit = (target: typeof h, accepted: AcceptedColdStyleMaterialV1) =>
        kind === "warm"
          ? target.provider.prepareWarm(
              {
                normalizedProjectRevisionId: id("npr2_b3:", "recovery-edit-B"),
                corpus: edited.corpus,
                accepted,
                changedSourcePaths: ["src/app.tsx"],
                changedAssetPaths: [],
              },
              signal,
            )
          : target.provider.prepare(
              {
                kind: "ordinary-successor",
                normalizedProjectRevisionId: id("npr2_b3:", "recovery-edit-B"),
                corpus: edited.corpus,
                accepted,
              },
              signal,
            );

      // The live session accepted the opening and extends its compiler.
      const liveOpening = await open(live);
      if (liveOpening.kind !== "prepared") throw new Error(JSON.stringify(liveOpening));
      const liveEdit = await styleEdit(
        live,
        await commitPrepared(live.provider, liveOpening, "recovery-edit-A"),
      );
      if (liveEdit.kind !== "prepared") throw new Error(JSON.stringify(liveEdit));

      // The restarted session recovers the same history.
      const first = await open(h);
      if (first.kind !== "prepared") throw new Error(JSON.stringify(first));
      await h.provider.discardSettlement(first.value.settlement);
      const basis = fromHistory(first, "recovery-edit-A");
      h.setAccepted(basis);
      const recovered = await h.provider.recover(
        { occurrence: occurrenceOf(basis), corpus: h.built.corpus },
        signal,
      );
      expect(recovered).toMatchObject({
        kind: "recovered",
        work: { tailwindBuilds: 0, tailwindCompilerRebuilds: 0, lightningPasses: 0 },
      });
      const compiledBefore = h.compiledFrontiers.length;
      const restarted = await styleEdit(h, basis);
      if (restarted.kind !== "prepared") throw new Error(JSON.stringify(restarted));
      // The compiler build is reported by the edit that pays for it: the accepted candidates,
      // then the additions, and the output pipeline unless the additions changed no output.
      expect(restarted.work).toMatchObject({
        ...("builds" in row ? { tailwindBuilds: row.builds, tailwindCompilerRebuilds: 1 } : {}),
        lightningPasses: reused ? 0 : 2,
      });
      if (reused) expect(restarted.value.material.artifact).toEqual(basis.artifact);
      else expect(restarted.value.material.artifact.artifactId).not.toBe(basis.artifact.artifactId);
      expect(h.compiledFrontiers).toHaveLength(compiledBefore + 1);
      expect(restarted.value.material.compileInput.compileInputId).toBe(
        liveEdit.value.material.compileInput.compileInputId,
      );
      expect(restarted.value.material.artifact.artifactId).toBe(
        liveEdit.value.material.artifact.artifactId,
      );
      expect(restarted.value.material.safetyCertificate.certificateId).toBe(
        liveEdit.value.material.safetyCertificate.certificateId,
      );
      expect(restarted.value.material.warnings).toEqual(liveEdit.value.material.warnings);
      if (variant === "unthemed") {
        const theme = (restarted.value.material.warnings ?? []).find(
          (row) => row.code === "KST_CATALOG_THEME_MISSING",
        );
        expect(theme?.repair.params).toMatchObject({
          classes: ["bg-primary", "text-primary-foreground"],
          classCount: 2,
        });
      }
    },
  );

  test("recovering a revision this process committed releases its compiler", async () => {
    const h = await realHarness({ moduleSource: `const App = <div class="p-4">x</div>;` });
    const edited = await realCorpusFor({ source: `const App = <div class="p-4 flex">x</div>;` });
    if (h.built.kind !== "selected" || edited.kind !== "selected") {
      throw new Error("corpus was not selected");
    }
    const signal = new AbortController().signal;
    const opened = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "release-A"),
        corpus: h.built.corpus,
      },
      signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const committed = await commitPrepared(h.provider, opened, "release-A");
    expect(h.runtime.acceptedFrontierCount()).toBe(1);
    h.setAccepted(committed);
    const recovered = await h.provider.recover(
      { occurrence: occurrenceOf(committed), corpus: h.built.corpus },
      signal,
    );
    expect(recovered.kind).toBe("recovered");
    expect(h.runtime.acceptedFrontierCount()).toBe(0);

    const styled = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "release-B"),
        corpus: edited.corpus,
        accepted: committed,
      },
      signal,
    );
    if (styled.kind !== "prepared") throw new Error(JSON.stringify(styled));
    expect(styled.work).toMatchObject({ tailwindBuilds: 2, tailwindCompilerRebuilds: 1 });
    await commitPrepared(h.provider, styled, "release-B");
    expect(h.runtime.acceptedFrontierCount()).toBe(1);
    expect(h.runtime.prospectiveFrontierCount()).toBe(0);
  });

  test("recovery rejects a substituted current corpus before replaying its durable accumulator", async () => {
    const [acceptedHarness, substituted] = await Promise.all([
      realHarness({ moduleSource: `const App = <div class="p-4">x</div>;` }),
      realHarness({ moduleSource: `const App = <div class="grid">x</div>;` }),
    ]);
    if (acceptedHarness.built.kind !== "selected" || substituted.built.kind !== "selected") {
      throw new Error("recovery substitution corpus was not selected");
    }
    const first = await acceptedHarness.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "recovery-p4"),
        corpus: acceptedHarness.built.corpus,
      },
      new AbortController().signal,
    );
    if (first.kind !== "prepared") throw new Error(JSON.stringify(first));
    const basis = accepted(first, "recovery-p4");
    acceptedHarness.setAccepted(basis);
    const before = acceptedHarness.runtime.prospectiveFrontierCount();
    const result = await acceptedHarness.provider.recover(
      {
        occurrence: {
          acceptedRevisionId: basis.acceptedRevisionId,
          acceptedRecordId: basis.acceptedRecordId,
          acceptedStyleStateId: basis.acceptedStyleState.acceptedStyleStateId,
        },
        corpus: substituted.built.corpus,
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("held");
    expect(result.work).toMatchObject({
      candidateSourceUnitsScanned: 1,
      tailwindBuilds: 0,
      lightningPasses: 0,
    });
    expect(acceptedHarness.runtime.prospectiveFrontierCount()).toBe(before);
  });

  /** A recovered fake harness with a style change whose next compile waits for `release`. */
  async function gatedStyleEdit() {
    const h = harness({ candidates: ["p-4"] });
    const basis = fromHistory(await opening(h), "accepted-A");
    h.setAccepted(basis);
    const recovered = await h.provider.recover(
      { occurrence: occurrenceOf(basis), corpus: corpus() },
      new AbortController().signal,
    );
    if (recovered.kind !== "recovered") throw new Error(JSON.stringify(recovered));
    h.compile.mockClear();
    h.setDiscovery({ projectCandidates: Object.freeze(["flex", "p-4"]) });
    const original = h.compile.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const compiling = new Promise<void>((resolve) => {
      started = resolve;
    });
    let built: object | undefined;
    let compileSignal: AbortSignal | undefined;
    h.compile.mockImplementationOnce(async (request, signal) => {
      compileSignal = signal;
      started();
      await gate;
      const result = await original(request, signal);
      if (result.ok) built = result.frontier;
      return result;
    });
    const edit = (signal: AbortSignal, label: string) =>
      h.provider.prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: id("npr2_b3:", label),
          corpus: corpus(),
          accepted: basis,
        },
        signal,
      );
    return {
      h,
      release,
      compiling,
      built: () => built,
      compileSignal: () => compileSignal,
      edit,
    };
  }

  test("two racing style edits after recovery share one compiler build", async () => {
    const { h, release, compiling, built, edit } = await gatedStyleEdit();
    const signal = new AbortController().signal;
    const first = edit(signal, "first");
    const second = edit(signal, "second");
    await compiling;
    // Let the second edit reach the shared build.
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    const [a, b] = await Promise.all([first, second]);
    if (a.kind !== "prepared" || b.kind !== "prepared") throw new Error(JSON.stringify([a, b]));
    expect(h.compile).toHaveBeenCalledTimes(1);
    expect(a.value.binding.artifactId).toBe(b.value.binding.artifactId);
    // The first receiver holds the compiler and reports its work.
    expect(a.work).toMatchObject({ tailwindBuilds: 1, tailwindCompilerRebuilds: 1 });
    expect(b.work).toMatchObject({ tailwindBuilds: 0, tailwindCompilerRebuilds: 0 });
    await commitPrepared(h.provider, a, "accepted-B");
    expect(h.promoted).toEqual([built()]);
    await h.provider.discardSettlement(b.value.settlement);
    expect(h.discarded).toHaveLength(0);
  });

  test("a style edit cancelled during the shared build returns at once; the build serves the next edit", async () => {
    const { h, release, compiling, built, compileSignal, edit } = await gatedStyleEdit();
    const cancelled = new AbortController();
    const first = edit(cancelled.signal, "cancelled");
    await compiling;
    const next = edit(new AbortController().signal, "next");
    // Let the next edit reach the shared build.
    await new Promise((resolve) => setTimeout(resolve, 0));
    cancelled.abort();
    // The build is still gated, so this resolves only because the wait ends at once.
    expect(await first).toMatchObject({ kind: "cancelled" });
    expect(compileSignal()?.aborted).toBe(false);
    release();
    const result = await next;
    if (result.kind !== "prepared") throw new Error(JSON.stringify(result));
    expect(result.work).toMatchObject({ tailwindBuilds: 1, tailwindCompilerRebuilds: 1 });
    expect(h.compile).toHaveBeenCalledTimes(1);
    await commitPrepared(h.provider, result, "accepted-B");
    expect(h.promoted).toEqual([built()]);
    expect(h.discarded).toHaveLength(0);
  });

  test("a shared build no edit waits for is aborted and its compiler discarded", async () => {
    const { h, release, compiling, built, compileSignal, edit } = await gatedStyleEdit();
    const cancelled = new AbortController();
    const only = edit(cancelled.signal, "only");
    await compiling;
    cancelled.abort();
    expect(await only).toMatchObject({ kind: "cancelled" });
    expect(compileSignal()?.aborted).toBe(true);
    release();
    await vi.waitFor(() => expect(h.discarded).toEqual([built()]));
    expect(h.promoted).toHaveLength(0);
  });

  test("a runtime refusal of the first style edit's compile refuses that edit like any other", async () => {
    const { h, release, edit } = await gatedStyleEdit();
    release();
    const refusal = Object.freeze({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      fault: "system" as const,
      message: "cold style runtime authority does not match its pinned tools",
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({}) }),
    });
    h.compile.mockReset();
    h.compile.mockImplementationOnce(async () => ({
      ok: false as const,
      diagnostics: [refusal],
      work: {
        tailwindBuilds: 0,
        tailwindCandidatesSubmitted: 0,
        tailwindCompilerRebuilds: 1,
        lightningPasses: 0,
        assetRewritePasses: 0,
        finalStyleInspections: 0,
      },
    }));
    expect(await edit(new AbortController().signal, "refused")).toMatchObject({
      kind: "refused",
      diagnostics: [refusal],
    });
    expect(h.discarded).toHaveLength(0);
  });

  test("a recovered revision has no compiler even when this process committed it", async () => {
    const h = harness({ candidates: ["p-4"] });
    const committed = await commitPrepared(h.provider, await opening(h), "in-process-A");
    h.setAccepted(committed);
    const signal = new AbortController().signal;
    expect(
      (await h.provider.recover({ occurrence: occurrenceOf(committed), corpus: corpus() }, signal))
        .kind,
    ).toBe("recovered");
    h.compile.mockClear();
    h.setDiscovery({ projectCandidates: Object.freeze(["flex", "p-4"]) });
    const styled = await h.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: id("npr2_b3:", "in-process-B"),
        corpus: corpus(),
        accepted: committed,
      },
      signal,
    );
    if (styled.kind !== "prepared") throw new Error(JSON.stringify(styled));
    // The next style edit compiles the whole accumulator fresh.
    expect(h.compile.mock.calls.map(([request]) => request.purpose)).toEqual(["recovery"]);
    expect(h.compile.mock.calls[0]![0].submittedCandidates).toEqual(["flex", "p-4"]);
  });

  test("recovery holds a durable artifact bound to another URL rewrite policy without compiling", async () => {
    const h = harness({ candidates: ["p-4"] });
    const basis = fromHistory(await opening(h), "accepted-A");
    h.setAccepted(basis);
    h.compile.mockClear();
    const other = corpus();
    const result = await h.provider.recover(
      {
        occurrence: occurrenceOf(basis),
        corpus: Object.freeze({
          ...other,
          authority: Object.freeze({
            ...other.authority,
            urlRewritePolicyId: id("b3:", "other-url-policy"),
          }),
        }),
      },
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH" }],
    });
    expect(h.compile).not.toHaveBeenCalled();
  });

  test("scanner, NF, and catalog populations remain separated", async () => {
    const h = harness({ candidates: ["scanner-only"], catalog: ["catalog-owned"] });
    const selected = corpus({ candidateDiscovery: "tailwind-scanner" });
    const result = await opening(h, selected);
    expect(result.value.material.epoch.candidateDiscovery).toBe("tailwind-scanner");
    expect(result.value.material.accumulator.candidates).toEqual(["scanner-only"]);
    expect(h.compile.mock.calls[0]![0].catalogCandidates).toEqual(["catalog-owned"]);

    const nf = harness({ candidates: ["nf-owned"], catalog: ["catalog-owned"] });
    const nfResult = await opening(nf, corpus({ candidateDiscovery: "nf" }));
    expect(nfResult.value.material.accumulator.candidates).toEqual(["nf-owned"]);
    expect(nfResult.value.binding.epochId).not.toBe(result.value.binding.epochId);
  });

  test.each([
    ["KST_STYLE_DEPENDENCY_MISSING", "missing CSS import", "create-style-dependency"],
    ["KST_STYLE_IMPORT_CYCLE", "CSS import cycle", "break-style-cycle"],
  ] as const)(
    "discovery refusal %s propagates without frontier publication",
    async (code, message, repair) => {
      const h = harness();
      h.discover.mockImplementationOnce(async () => ({
        ok: false as const,
        diagnostics: [
          {
            code,
            fault: "user" as const,
            message,
            repair: { id: repair, params: { path: "styles/a.css" } },
          },
        ],
        work: {
          candidateSourceUnitsScanned: 0,
          styleEvidenceUnitsRecomputed: 0,
        },
      }));
      const result = await h.provider.prepare(
        {
          kind: "opening",
          normalizedProjectRevisionId: id("npr2_b3:", "bad-css"),
          corpus: corpus(),
        },
        new AbortController().signal,
      );
      expect(result.kind).toBe("refused");
      if (result.kind !== "refused") throw new Error("CSS refusal did not propagate");
      expect(result.diagnostics[0].code).toBe(code);
      expect(h.compile).not.toHaveBeenCalled();
      expect("value" in result).toBe(false);
    },
  );

  test("compiler refusal reports only work completed by the compiler port", async () => {
    const h = harness({ candidates: ["p-4"] });
    h.compile.mockImplementationOnce(async (request) => ({
      ok: false as const,
      diagnostics: [
        {
          code: "KST_STYLE_PATH_ESCAPE",
          fault: "user" as const,
          message: "style asset is missing",
          repair: { id: "restore-style-asset", params: { path: "assets/font.woff2" } },
        },
      ],
      work: {
        tailwindBuilds: 1,
        tailwindCandidatesSubmitted: request.submittedCandidates.length,
        tailwindCompilerRebuilds: 0,
        lightningPasses: 0,
        assetRewritePasses: 1,
        finalStyleInspections: 0,
      },
    }));

    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "compile-refusal"),
        corpus: corpus(),
      },
      new AbortController().signal,
    );

    expect(result.kind).toBe("refused");
    if (result.kind !== "refused") throw new Error("compiler refusal did not propagate");
    expect(result.diagnostics[0]).toMatchObject({ code: "KST_STYLE_PATH_ESCAPE", fault: "user" });
    expect(result.work).toMatchObject({
      tailwindBuilds: 1,
      tailwindCandidatesSubmitted: 1,
      lightningPasses: 0,
      assetRewritePasses: 1,
      finalStyleInspections: 0,
    });
    expect("value" in result).toBe(false);
  });

  test.each([
    {
      label: "compiler construction failure after asset rewrite",
      work: {
        tailwindBuilds: 0,
        tailwindCandidatesSubmitted: 0,
        tailwindCompilerRebuilds: 1,
        lightningPasses: 0,
        assetRewritePasses: 1,
        finalStyleInspections: 0,
      },
    },
    {
      label: "final inspection refusal",
      work: {
        tailwindBuilds: 1,
        tailwindCandidatesSubmitted: 1,
        tailwindCompilerRebuilds: 0,
        lightningPasses: 2,
        assetRewritePasses: 1,
        finalStyleInspections: 1,
      },
    },
  ])("preserves exact $label work", async ({ work }) => {
    const h = harness({ candidates: ["p-4"] });
    h.compile.mockImplementationOnce(async () => ({
      ok: false as const,
      diagnostics: [
        {
          code: "KST_STYLE_ASSET_MISSING",
          fault: "user" as const,
          message: "style output refused",
          repair: { id: "add-style-asset", params: { path: "styles/app.css" } },
        },
      ],
      work,
    }));

    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", `exact-work-${work.finalStyleInspections}`),
        corpus: corpus(),
      },
      new AbortController().signal,
    );

    expect(result.kind).toBe("refused");
    expect(result.work).toMatchObject(work);
  });

  test("cancellation after discovery returns observed work and publishes no settlement", async () => {
    const controller = new AbortController();
    const h = harness();
    h.discover.mockImplementationOnce(async () => {
      controller.abort("cancel style");
      return {
        ok: true as const,
        value: {
          projectCandidates: ["p-4"],
          catalogCandidates: [],
          evidence: evidence("cancelled"),
        },
        work: {
          candidateSourceUnitsScanned: 1,
          styleEvidenceUnitsRecomputed: 1,
        },
      };
    });
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "cancelled"),
        corpus: corpus(),
      },
      controller.signal,
    );
    expect(result.kind).toBe("cancelled");
    expect(h.compile).not.toHaveBeenCalled();
    expect("value" in result).toBe(false);
    expect(result.work).toMatchObject({
      candidateSourceUnitsScanned: 1,
      styleEvidenceUnitsRecomputed: 1,
    });
  });

  test("compiler identity mutation holds before a settlement can escape", async () => {
    const h = harness();
    h.compile.mockImplementationOnce(async (request) => {
      const compiled = compileMaterial(request);
      const wrong = finalStyleSafetyCertificateV1({
        revision: 1,
        compileInputId: request.compileInput.compileInputId,
        artifactId: compiled.artifact.artifactId,
        safetyPolicyId: id("b3:", "wrong-safety-policy"),
        inputTrustClasses: ["open-workspace"],
      });
      return {
        ok: true as const,
        artifact: compiled.artifact,
        safetyCertificate: wrong,
        frontier: Object.freeze({ kind: "cold-style-compiler-frontier" as const }),
        work: {
          tailwindBuilds: 1,
          tailwindCandidatesSubmitted: request.submittedCandidates.length,
          tailwindCompilerRebuilds: 0,
          lightningPasses: 2,
          assetRewritePasses: 1,
          finalStyleInspections: 1,
        },
      };
    });
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "compiler-mismatch"),
        corpus: corpus(),
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("held");
    if (result.kind !== "held") throw new Error("compiler mismatch did not hold");
    expect(result.diagnostics[0].code).toBe("KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH");
    expect("value" in result).toBe(false);
    expect(h.discarded).toHaveLength(1);
  });

  test("a compiler cannot substitute another URL rewrite authority", async () => {
    const h = harness();
    h.compile.mockImplementationOnce(async (request) => {
      const compiled = compileMaterial(request);
      const artifact = finalStyleArtifactV1({
        revision: 1,
        cssContentId: compiled.artifact.cssContentId,
        emittedAssetManifestId: compiled.artifact.emittedAssetManifestId,
        urlRewritePolicyId: id("b3:", "attacker-policy"),
        css: compiled.artifact.css,
        emittedAssets: compiled.artifact.emittedAssets,
      });
      return {
        ok: true as const,
        artifact,
        safetyCertificate: finalStyleSafetyCertificateV1({
          revision: 1,
          compileInputId: request.compileInput.compileInputId,
          artifactId: artifact.artifactId,
          safetyPolicyId: request.compileInput.safetyPolicyId,
          inputTrustClasses: ["open-workspace"],
        }),
        frontier: Object.freeze({ kind: "cold-style-compiler-frontier" as const }),
        work: {
          tailwindBuilds: 1,
          tailwindCandidatesSubmitted: request.submittedCandidates.length,
          tailwindCompilerRebuilds: 0,
          lightningPasses: 2,
          assetRewritePasses: 1,
          finalStyleInspections: 1,
        },
      };
    });
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "wrong-url-policy"),
        corpus: corpus(),
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("held");
    expect(h.discarded).toHaveLength(1);
    expect("value" in result).toBe(false);
  });

  test("caller limit fields cannot change behavior under the frozen limits identity", async () => {
    const normal = harness({ candidates: ["p-4"] });
    const attacked = harness({ candidates: ["p-4"] });
    const base = corpus();
    const forgedAuthority = Object.freeze({
      ...base.authority,
      candidateCountLimit: 0,
      candidateByteLimit: 0,
    }) as ColdStyleCorpusV1["authority"];
    const normalized = id("npr2_b3:", "same-limits-authority");
    const [expected, actual] = await Promise.all([
      normal.provider.prepare(
        { kind: "opening", normalizedProjectRevisionId: normalized, corpus: base },
        new AbortController().signal,
      ),
      attacked.provider.prepare(
        {
          kind: "opening",
          normalizedProjectRevisionId: normalized,
          corpus: corpus({ authority: forgedAuthority }),
        },
        new AbortController().signal,
      ),
    ]);
    expect(expected.kind).toBe("prepared");
    expect(actual.kind).toBe("prepared");
    if (expected.kind !== "prepared" || actual.kind !== "prepared")
      throw new Error("limit authority comparison failed");
    expect(actual.value.binding).toEqual(expected.value.binding);
    expect(attacked.compile.mock.calls[0]![0].corpus.authority).not.toHaveProperty(
      "candidateCountLimit",
    );
  });

  test("recovery refuses an authenticated occurrence substitution before compiling", async () => {
    const h = harness({ candidates: ["p-4"] });
    const basis = accepted(await opening(h), "real-occurrence");
    h.compile.mockClear();
    h.loadAccepted.mockResolvedValueOnce({ kind: "loaded", material: basis });
    const result = await h.provider.recover(
      {
        occurrence: {
          acceptedRevisionId: id("apr2_b3:", "substituted-occurrence"),
          acceptedRecordId: basis.acceptedRecordId,
          acceptedStyleStateId: basis.acceptedStyleState.acceptedStyleStateId,
        },
        corpus: corpus(),
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("held");
    expect(h.compile).not.toHaveBeenCalled();
  });

  test("a retained settlement id cannot bind mutated artifact material", async () => {
    const h = harness();
    const result = await opening(h);
    const forged = Object.freeze({
      ...result.value.settlement,
      artifactId: id("b3:", "mutated-artifact"),
    });
    const preparedId = hashCanonicalId("prep3_b3:", E.encode("forged")) as `prep3_b3:${string}`;
    expect((await h.provider.bindSettlement(forged, preparedId)).kind).toBe("held");

    const bound = exactBound(await h.provider.bindSettlement(result.value.settlement, preparedId));
    const committed = {
      kind: "committed" as const,
      preparedRevisionId: preparedId,
      acceptedRevisionId: id("apr2_b3:", "accepted"),
    };
    expect(await h.provider.settle(bound, committed)).toEqual({ kind: "settled" });
    const conflict = await h.provider.settle(bound, {
      kind: "not-committed",
      preparedRevisionId: preparedId,
    });
    expect(conflict.kind).toBe("held");
  });

  test("cancellation after compilation discards the private frontier and reports completed work", async () => {
    const controller = new AbortController();
    const h = harness();
    h.compile.mockImplementationOnce(async (request) => {
      const compiled = compileMaterial(request);
      controller.abort("cancel after compiler output");
      return {
        ok: true as const,
        ...compiled,
        frontier: Object.freeze({ kind: "cold-style-compiler-frontier" as const }),
        work: {
          tailwindBuilds: 1,
          tailwindCandidatesSubmitted: request.submittedCandidates.length,
          tailwindCompilerRebuilds: 0,
          lightningPasses: 2,
          assetRewritePasses: 1,
          finalStyleInspections: 1,
        },
      };
    });
    const result = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "cancel-after-compile"),
        corpus: corpus(),
      },
      controller.signal,
    );
    expect(result.kind).toBe("cancelled");
    expect(result.work).toMatchObject({ tailwindBuilds: 1, lightningPasses: 2 });
    expect(h.discarded).toHaveLength(1);
    expect("value" in result).toBe(false);
  });

  test("returned artifact bytes and candidate populations are detached from caller mutation", async () => {
    const candidateInput = ["p-4"];
    const h = harness({ candidates: candidateInput });
    const result = await opening(h);
    candidateInput[0] = "grid";
    const firstBytes = result.value.material.artifact.css.bytes;
    firstBytes.fill(0);
    expect(result.value.material.accumulator.candidates).toEqual(["p-4"]);
    expect(new TextDecoder().decode(result.value.material.artifact.css.bytes)).toBe(".p-4{}");
    expect(Object.isFrozen(result.value.material)).toBe(true);
    expect(Object.isFrozen(result.value.binding)).toBe(true);
  });

  test("A to B to A preserves the final accumulated frontier and creates a distinct style root", async () => {
    const aCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const bCorpus = await realCorpusFor({ source: 'const App = <div class="p-4 grid">x</div>;' });
    if (aCorpus.kind !== "selected" || bCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const a1 = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "A"),
        corpus: aCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (a1.kind !== "prepared") throw new Error("A1 did not prepare");
    const a1Basis = await commitPrepared(provider, a1, "linear-A1");
    const b = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "B"),
        corpus: bCorpus.corpus,
        accepted: a1Basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (b.kind !== "prepared") throw new Error("B did not prepare");
    expect(b.work).toMatchObject({ tailwindBuilds: 1, acceptedFrontierReconstructions: 0 });
    const bBasis = await commitPrepared(provider, b, "linear-B");
    const a2 = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "A"),
        corpus: aCorpus.corpus,
        accepted: bBasis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (a2.kind !== "prepared") throw new Error("A2 did not prepare");
    expect(a2.value.material.accumulator.candidates).toEqual(["grid", "p-4"]);
    expect(a2.value.material.evidence).toEqual(a1.value.material.evidence);
    expect(a2.value.binding.artifactId).toBe(b.value.binding.artifactId);
    expect(a2.value.binding.acceptedStyleStateId).not.toBe(a1.value.binding.acceptedStyleStateId);
    const a2Basis = await commitPrepared(provider, a2, "linear-A2");
    expect(runtime.acceptedFrontierCount()).toBe(1);
    const cCorpus = await realCorpusFor({ source: 'const App = <div class="p-4 flex">x</div>;' });
    if (cCorpus.kind !== "selected") throw new Error("C corpus refused");
    const c = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "C"),
        corpus: cCorpus.corpus,
        accepted: a2Basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (c.kind !== "prepared") throw new Error("C did not prepare");
    expect(c.work).toMatchObject({
      tailwindBuilds: 1,
      tailwindCandidatesSubmitted: 1,
      acceptedFrontierReconstructions: 0,
    });
  });

  test("warm class deletion replaces current evidence and reuses the exact artifact with zero output work", async () => {
    const firstCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
    });
    const nextCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4">x</div>;',
    });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "warm-delete-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const basis = await commitPrepared(provider, opened, "warm-delete-A");
    const next = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "warm-delete-B"),
        corpus: nextCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (next.kind !== "prepared") throw new Error(JSON.stringify(next));
    expect(next.value.material.accumulator.candidates).toEqual(["grid", "p-4"]);
    expect(next.value.binding.artifactId).toBe(opened.value.binding.artifactId);
    expect(next.value.binding.evidenceId).not.toBe(opened.value.binding.evidenceId);
    expect(next.work).toMatchObject({
      candidateSourceUnitsScanned: 1,
      candidateAdditions: 0,
      tailwindBuilds: 0,
      lightningPasses: 0,
      assetRewritePasses: 0,
      finalStyleInspections: 0,
      compilerMutationLocks: 0,
    });
  });

  test("one warm class addition consumes the accepted frontier under one mutation lock", async () => {
    const firstCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const nextCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
    });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "warm-add-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const basis = await commitPrepared(provider, opened, "warm-add-A");
    const next = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "warm-add-B"),
        corpus: nextCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (next.kind !== "prepared") throw new Error(JSON.stringify(next));
    expect(next.value.binding.candidateAdditions).toEqual(["grid"]);
    expect(new TextDecoder().decode(next.value.material.artifact.css.bytes)).toContain(".grid");
    expect(next.work).toMatchObject({
      candidateSourceUnitsScanned: 1,
      candidateAdditions: 1,
      tailwindBuilds: 1,
      tailwindCandidatesSubmitted: 1,
      lightningPasses: 2,
      compilerMutationLocks: 1,
      acceptedFrontierReconstructions: 0,
      prospectiveFrontiersCreated: 1,
      assetRewritePasses: 1,
      finalStyleInspections: 1,
    });
  });

  test("warm additions that add no rule reuse the accepted artifact, consumed or reconstructed, and match a cold successor", async () => {
    const source = (title: string, classes = "p-4") =>
      `const App = <div class="${classes}" title="${title}">x</div>;`;
    const corpusOf = async (text: string) => {
      const built = await realCorpusFor({ source: text, mode: "tailwind-scanner" });
      if (built.kind !== "selected") throw new Error("corpus refused");
      return built.corpus;
    };
    const firstCorpus = await corpusOf(source("alpha"));
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "no-rule-A"),
        corpus: firstCorpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const basis = await commitPrepared(provider, opened, "no-rule-A");
    const coldSuccessor = async (corpus: ColdStyleCorpusV1, label: string) => {
      const oracleRuntime = createPinnedColdStyleRuntime({
        catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        native: styleCompileNativeAuthority(),
        admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      });
      const oracle = createColdStyleProvider({
        ...oracleRuntime,
        async loadAccepted() {
          throw new Error("not used");
        },
      });
      const prepared = await oracle.prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: id("npr2_b3:", label),
          corpus,
          accepted: basis,
        },
        new AbortController().signal,
      );
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      return prepared.value.material;
    };
    const warmFrom = (corpus: ColdStyleCorpusV1, label: string) =>
      provider.prepareWarm(
        {
          normalizedProjectRevisionId: id("npr2_b3:", label),
          corpus,
          accepted: basis,
          changedSourcePaths: ["src/app.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
    const noRuleCorpus = await corpusOf(source("bravo"));
    // The first consumes the accepted frontier and its discard hands it back unchanged, so the
    // second consumes it too. A discarded preview that adds a rule keeps the compiler it changed,
    // so the third reconstructs the accepted frontier.
    for (const [label, reconstructions] of [
      ["no-rule-B", 0],
      ["no-rule-B2", 0],
      ["no-rule-B3", 1],
    ] as const) {
      if (label === "no-rule-B3") {
        const ruledPreview = await warmFrom(await corpusOf(source("bravo", "p-4 flex")), "flex");
        if (ruledPreview.kind !== "prepared") throw new Error(JSON.stringify(ruledPreview));
        expect(ruledPreview.work.acceptedFrontierReconstructions).toBe(0);
        expect(await provider.discardSettlement(ruledPreview.value.settlement)).toEqual({
          kind: "discarded",
        });
      }
      const warm = await warmFrom(noRuleCorpus, label);
      if (warm.kind !== "prepared") throw new Error(JSON.stringify(warm));
      expect(warm.value.binding.candidateAdditions).toEqual(["bravo"]);
      expect(warm.work).toMatchObject({
        tailwindBuilds: 1 + reconstructions,
        lightningPasses: 2 * reconstructions,
        finalStyleInspections: reconstructions,
        acceptedFrontierReconstructions: reconstructions,
      });
      expect(warm.value.material.artifact).toEqual(basis.artifact);
      expect(warm.value.material.safetyCertificate.compileInputId).toBe(
        warm.value.material.compileInput.compileInputId,
      );
      expect(warm.value.material.compileInput.compileInputId).not.toBe(
        basis.compileInput.compileInputId,
      );
      const cold = await coldSuccessor(noRuleCorpus, label);
      expect(warm.value.material.accumulator).toEqual(cold.accumulator);
      expect(warm.value.material.compileInput).toEqual(cold.compileInput);
      expect(warm.value.material.artifact).toEqual(cold.artifact);
      expect(warm.value.material.safetyCertificate).toEqual(cold.safetyCertificate);
      expect(await provider.discardSettlement(warm.value.settlement)).toEqual({
        kind: "discarded",
      });
    }
    // A real rule in the same edit recompiles and still matches the cold successor. The discarded
    // sibling reconstructed its own compiler, which a discard never hands back, so this edit
    // verifies the reconstruction and runs its own output.
    const ruleCorpus = await corpusOf(source("charlie", "p-4 grid"));
    const ruled = await warmFrom(ruleCorpus, "no-rule-C");
    if (ruled.kind !== "prepared") throw new Error(JSON.stringify(ruled));
    expect(ruled.work).toMatchObject({
      lightningPasses: 4,
      finalStyleInspections: 2,
      acceptedFrontierReconstructions: 1,
    });
    expect(ruled.value.material.artifact.artifactId).not.toBe(basis.artifact.artifactId);
    expect(new TextDecoder().decode(ruled.value.material.artifact.css.bytes)).toContain(".grid");
    const ruledCold = await coldSuccessor(ruleCorpus, "no-rule-C");
    expect(ruled.value.material.artifact).toEqual(ruledCold.artifact);
    expect(ruled.value.material.safetyCertificate).toEqual(ruledCold.safetyCertificate);
  });

  test("one changed source in a large retained corpus performs constant addressed evidence work", async () => {
    const sources = Array.from({ length: 192 }, (_, index) => ({
      path: `src/unit-${String(index).padStart(3, "0")}.tsx`,
      source: 'const View = <div class="p-4">x</div>;',
    }));
    const changedPath = sources[96]!.path;
    const nextSources = sources.map((file) =>
      file.path === changedPath
        ? { ...file, source: 'const View = <div class="p-4 grid">x</div>;' }
        : file,
    );
    const firstCorpus = await realCorpusForModules(sources);
    const nextCorpus = await realCorpusForModules(nextSources);
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "locality-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "locality-A");
    const overlay: ColdStyleCorpusV1 = Object.freeze({
      ...firstCorpus.corpus,
      providerInput: Object.freeze({
        ...firstCorpus.corpus.providerInput,
        warmChangedModules: Object.freeze([
          Object.freeze({
            path: changedPath,
            module: nextCorpus.corpus.providerInput.modules[96]!,
          }),
        ]),
      }),
    });
    const warm = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "locality-B"),
        corpus: overlay,
        accepted: basis,
        changedSourcePaths: [changedPath],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (warm.kind !== "prepared") throw new Error(JSON.stringify(warm));
    expect(warm.work.candidateSourceUnitsScanned).toBe(1);
    expect(warm.work.changedSelectedSourceUnits).toBe(1);
    expect(warm.work.styleEvidenceUnitsRecomputed).toBeGreaterThan(0);
    expect(warm.work.styleEvidenceUnitsRecomputed).toBeLessThan(96);
    expect(warm.work.retainedEvidenceUnitsReused).toBeGreaterThanOrEqual(191);
    expect(warm.value.binding.candidateAdditions).toEqual(["grid"]);
  });

  test("sibling previews never consume each other's prospective compiler", async () => {
    const firstCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const gridCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
    });
    const flexCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 flex">x</div>;',
    });
    if (
      firstCorpus.kind !== "selected" ||
      gridCorpus.kind !== "selected" ||
      flexCorpus.kind !== "selected"
    ) {
      throw new Error("corpus refused");
    }
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "siblings-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
    const basis = await commitPrepared(provider, opened, "siblings-A");
    const request = (selected: typeof gridCorpus & { readonly kind: "selected" }, label: string) =>
      provider.prepareWarm(
        {
          normalizedProjectRevisionId: id("npr2_b3:", label),
          corpus: selected.corpus,
          accepted: basis,
          changedSourcePaths: ["src/app.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
    const [grid, flex] = await Promise.all([
      request(gridCorpus, "siblings-grid"),
      request(flexCorpus, "siblings-flex"),
    ]);
    if (grid.kind !== "prepared" || flex.kind !== "prepared") throw new Error("sibling refused");
    const gridCss = new TextDecoder().decode(grid.value.material.artifact.css.bytes);
    const flexCss = new TextDecoder().decode(flex.value.material.artifact.css.bytes);
    expect(gridCss).toContain(".grid");
    expect(gridCss).not.toContain(".flex");
    expect(flexCss).toContain(".flex");
    expect(flexCss).not.toContain(".grid");
    expect(
      [grid.work.acceptedFrontierReconstructions, flex.work.acceptedFrontierReconstructions].sort(),
    ).toEqual([0, 1]);
  });

  test("a sibling acquires the compiler lock while the first preview is still in output processing", async () => {
    const firstCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const gridCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
    });
    const flexCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 flex">x</div>;',
    });
    if (
      firstCorpus.kind !== "selected" ||
      gridCorpus.kind !== "selected" ||
      flexCorpus.kind !== "selected"
    ) {
      throw new Error("corpus refused");
    }
    let outputEntries = 0;
    let firstEntered!: () => void;
    let secondEntered!: () => void;
    let releaseFirst!: () => void;
    const firstAtOutput = new Promise<void>((resolve) => {
      firstEntered = resolve;
    });
    const secondAtOutput = new Promise<void>((resolve) => {
      secondEntered = resolve;
    });
    const firstOutputGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      async warmOutputBarrier() {
        outputEntries += 1;
        if (outputEntries === 1) {
          firstEntered();
          await firstOutputGate;
        } else {
          secondEntered();
        }
      },
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "lock-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "lock-A");
    const first = provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "lock-grid"),
        corpus: gridCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    await firstAtOutput;
    const second = provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "lock-flex"),
        corpus: flexCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    await secondAtOutput;
    releaseFirst();
    const [grid, flex] = await Promise.all([first, second]);
    expect(grid.kind).toBe("prepared");
    expect(flex.kind).toBe("prepared");
    expect(outputEntries).toBe(2);
  });

  test("a committed no-add winner records a reconstructable frontier after a sibling consumes the old one", async () => {
    const firstCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const gridCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
    });
    const flexCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 flex">x</div>;',
    });
    if (
      firstCorpus.kind !== "selected" ||
      gridCorpus.kind !== "selected" ||
      flexCorpus.kind !== "selected"
    ) {
      throw new Error("corpus refused");
    }
    let entered!: () => void;
    let release!: () => void;
    let block = true;
    const atOutput = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const outputGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      async warmOutputBarrier() {
        if (!block) return;
        entered();
        await outputGate;
      },
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "wal-no-add-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "wal-no-add-A");
    const sibling = provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "wal-no-add-sibling"),
        corpus: gridCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    await atOutput;
    const noAdd = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "wal-no-add-B"),
        corpus: firstCorpus.corpus,
        accepted: basis,
        changedSourcePaths: [],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (noAdd.kind !== "prepared") throw new Error(JSON.stringify(noAdd));
    const winner = await commitPrepared(provider, noAdd, "wal-no-add-B");
    expect(runtime.acceptedFrontierCount()).toBe(1);
    block = false;
    release();
    const siblingResult = await sibling;
    if (siblingResult.kind !== "prepared") throw new Error(JSON.stringify(siblingResult));
    expect(await provider.discardSettlement(siblingResult.value.settlement)).toEqual({
      kind: "discarded",
    });

    const next = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "wal-no-add-C"),
        corpus: flexCorpus.corpus,
        accepted: winner,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (next.kind !== "prepared") throw new Error(JSON.stringify(next));
    expect(next.work).toMatchObject({
      acceptedFrontierReconstructions: 1,
      tailwindBuilds: 2,
      tailwindCandidatesSubmitted: 2,
      lightningPasses: 4,
      finalStyleInspections: 2,
    });
  });

  test("a noncommitted warm addition is discarded and a sibling reconstructs accepted state", async () => {
    const firstCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const gridCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
    });
    const flexCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 flex">x</div>;',
    });
    if (
      firstCorpus.kind !== "selected" ||
      gridCorpus.kind !== "selected" ||
      flexCorpus.kind !== "selected"
    )
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "discard-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "discard-A");
    const grid = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "discard-grid"),
        corpus: gridCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (grid.kind !== "prepared") throw new Error("grid refused");
    const gridPrepared = id("prep3_b3:", "discard-grid");
    const bound = await provider.bindSettlement(grid.value.settlement, gridPrepared);
    if (bound.kind !== "bound") throw new Error("binding refused");
    expect(
      await provider.settle(bound.value, {
        kind: "not-committed",
        preparedRevisionId: gridPrepared,
      }),
    ).toEqual({ kind: "settled" });
    expect(provider.lifecycleWork(grid.value.settlement)).toEqual({
      settlementAttempts: 1,
      committedPromotions: 0,
      notCommittedDiscards: 1,
      abandonmentDiscards: 0,
      rejectedDiscards: 0,
    });
    const flex = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "discard-flex"),
        corpus: flexCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (flex.kind !== "prepared") throw new Error(JSON.stringify(flex));
    expect(flex.work.acceptedFrontierReconstructions).toBe(1);
    expect(new TextDecoder().decode(flex.value.material.artifact.css.bytes)).not.toContain(".grid");
  });

  describe("a discarded candidate's accepted compiler", () => {
    const RECONSTRUCTIONS = "style-engine.accepted-frontier-reconstructions";
    /** Count reconstructions during one step through the work sink. */
    const reconstructionsDuring = async <T>(step: () => Promise<T>) => {
      let count = 0;
      (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === RECONSTRUCTIONS) count += amount;
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        const value = await step();
        return { value, count };
      } finally {
        delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
      }
    };
    const session = async (
      basisCorpus: ColdStyleCorpusV1,
      label: string,
      hooks: {
        readonly warmOutputBarrier?: () => Promise<void>;
        readonly afterCompileWarm?: () => void;
      } = {},
    ) => {
      const runtime = createPinnedColdStyleRuntime({
        catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        native: styleCompileNativeAuthority(),
        admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
        ...(hooks.warmOutputBarrier === undefined
          ? {}
          : { warmOutputBarrier: hooks.warmOutputBarrier }),
      });
      const provider = createColdStyleProvider({
        ...runtime,
        async compileWarm(request, signal) {
          const attempt = await runtime.compileWarm(request, signal);
          hooks.afterCompileWarm?.();
          return attempt;
        },
        async loadAccepted() {
          throw new Error("not used");
        },
      });
      const opened = await provider.prepare(
        {
          kind: "opening",
          normalizedProjectRevisionId: id("npr2_b3:", label),
          corpus: basisCorpus,
        },
        new AbortController().signal,
      );
      if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
      const basis = await commitPrepared(provider, opened, label);
      const attempt = (
        corpus: ColdStyleCorpusV1,
        from: Awaited<ReturnType<typeof commitPrepared>>,
        name: string,
        changedSourcePaths: readonly string[] = ["src/app.tsx"],
        signal = new AbortController().signal,
      ) =>
        provider.prepareWarm(
          {
            normalizedProjectRevisionId: id("npr2_b3:", name),
            corpus,
            accepted: from,
            changedSourcePaths,
            changedAssetPaths: [],
          },
          signal,
        );
      const warm = async (...args: Parameters<typeof attempt>) => {
        const prepared = await attempt(...args);
        if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
        return prepared;
      };
      const discard = async (prepared: Awaited<ReturnType<typeof warm>>) =>
        expect(await provider.discardSettlement(prepared.value.settlement)).toEqual({
          kind: "discarded",
        });
      return { runtime, provider, basis, attempt, warm, discard };
    };
    const scannerCorpus = async (classes: string, title: string) => {
      const built = await realCorpusFor({
        source: `const App = <div class="${classes}" title="${title}" data-v="${title}">x</div>;`,
        mode: "tailwind-scanner",
      });
      if (built.kind !== "selected") throw new Error(JSON.stringify(built));
      return built.corpus;
    };
    const css = (prepared: {
      readonly value: { readonly material: Pick<AcceptedColdStyleMaterialV1, "artifact"> };
    }) => new TextDecoder().decode(prepared.value.material.artifact.css.bytes);

    test("is handed back when unchanged and builds what a reconstructed compiler builds, byte for byte", async () => {
      const basisCorpus = await scannerCorpus("p-4 mt-2 bg-red-500", "alpha");
      // Invalid utilities (plain, important, negative), valid utilities under invalid variants,
      // junk and arbitrary variants, words, a theme variable the basis already emits and an
      // external variable: no rule, no key and the same Tailwind output, though the compiler sees
      // and parses every one of them.
      const junk = [
        "text-nope",
        "grid-cols-nope",
        "!text-nope",
        "text-nope!",
        "-text-nope",
        "-mt-nope",
        "zz:bg-blue-500",
        "zz:animate-spin",
        "min-nope:p-4",
        "group-zz:p-4",
        "[@supports(display:grid)]:nope",
        "min-[48.5rem]:nope",
      ];
      const discardedCorpus = await scannerCorpus(
        `p-4 mt-2 bg-red-500 ${junk.join(" ")}`,
        "zulu yankee --color-red-500 --undefined-var",
      );
      // Additions that sort before, between and after the accepted candidates, a tie broken only by
      // the candidate name (p-4, p-[16px]), variant rules whose ranks the discarded variants
      // shifted (min-[48rem] ties min-[48.5rem] by value), and candidates the discarded build
      // already submitted.
      const firstCorpus = await scannerCorpus(
        "p-4 mt-2 bg-red-500 grid p-[16px] m-2 text-nope md:p-2 min-[48rem]:block hover:m-2 max-md:mt-2 [@supports(display:grid)]:flex zz:bg-blue-500",
        "zulu",
      );
      const secondCorpus = await scannerCorpus(
        "p-4 mt-2 bg-red-500 grid p-[16px] m-2 text-nope flex block mt-[3px]",
        "zulu yankee",
      );

      const handed = await session(basisCorpus, "hand-back-A");
      const discarded = await handed.warm(discardedCorpus, handed.basis, "hand-back-D");
      expect(discarded.value.binding.candidateAdditions).toEqual(
        expect.arrayContaining([...junk, "zulu", "yankee", "--color-red-500", "--undefined-var"]),
      );
      expect(discarded.value.material.artifact).toEqual(handed.basis.artifact);
      expect(discarded.work.acceptedFrontierReconstructions).toBe(0);
      expect(handed.runtime.acceptedFrontierCount()).toBe(0);
      await handed.discard(discarded);
      expect(handed.runtime.acceptedFrontierCount()).toBe(1);
      expect(handed.runtime.prospectiveFrontierCount()).toBe(0);
      const handedFirst = await reconstructionsDuring(() =>
        handed.warm(firstCorpus, handed.basis, "hand-back-X1"),
      );
      expect(handedFirst.count).toBe(0);
      expect(handedFirst.value.work).toMatchObject({
        acceptedFrontierReconstructions: 0,
        tailwindCompilerRebuilds: 0,
        tailwindBuilds: 1,
      });

      // The oracle: the same history, but its preview adds a rule, so its compiler is not handed
      // back and the first save reconstructs the accepted frontier from the accumulator.
      const rebuilt = await session(basisCorpus, "hand-back-A");
      expect(rebuilt.basis).toEqual(handed.basis);
      const ruled = await rebuilt.warm(
        await scannerCorpus("p-4 mt-2 bg-red-500 flex", "alpha"),
        rebuilt.basis,
        "hand-back-D",
      );
      expect(css(ruled)).toContain(".flex");
      await rebuilt.discard(ruled);
      expect(rebuilt.runtime.acceptedFrontierCount()).toBe(0);
      const rebuiltFirst = await reconstructionsDuring(() =>
        rebuilt.warm(firstCorpus, rebuilt.basis, "hand-back-X1"),
      );
      expect(rebuiltFirst.count).toBe(1);
      expect(rebuiltFirst.value.work.acceptedFrontierReconstructions).toBe(1);

      const same = (
        left: Awaited<ReturnType<typeof handed.warm>>,
        right: Awaited<ReturnType<typeof handed.warm>>,
      ) => {
        expect(css(left)).toBe(css(right));
        expect(left.value.material.artifact).toEqual(right.value.material.artifact);
        expect(left.value.material.safetyCertificate).toEqual(
          right.value.material.safetyCertificate,
        );
        expect(left.value.material.warnings).toEqual(right.value.material.warnings);
      };
      same(handedFirst.value, rebuiltFirst.value);
      const firstCss = css(handedFirst.value);
      for (const rule of [".grid", ".m-2", ".p-\\[16px\\]", ".md\\:p-2", ".hover\\:m-2"])
        expect(firstCss).toContain(rule);
      expect(firstCss.indexOf(".p-4")).toBeLessThan(firstCss.indexOf(".p-\\[16px\\]"));

      // Both compilers carry on through a committed save and a following one.
      const handedNext = await commitPrepared(handed.provider, handedFirst.value, "hand-back-X1");
      const rebuiltNext = await commitPrepared(
        rebuilt.provider,
        rebuiltFirst.value,
        "hand-back-X1",
      );
      const handedSecond = await handed.warm(secondCorpus, handedNext, "hand-back-X2");
      const rebuiltSecond = await rebuilt.warm(secondCorpus, rebuiltNext, "hand-back-X2");
      expect(handedSecond.work.acceptedFrontierReconstructions).toBe(0);
      expect(rebuiltSecond.work.acceptedFrontierReconstructions).toBe(0);
      same(handedSecond, rebuiltSecond);
      expect(css(handedSecond)).toContain(".flex");
    });

    test("is not handed back after a build that added a rule or an unthemed catalog class", async () => {
      const corpusOf = async (classes: string) => {
        const built = await catalogCorpusFor(
          `const App = <div class="${classes}">x</div>;`,
          '@import "tailwindcss";\n',
          { catalog: false },
        );
        if (built.kind !== "selected") throw new Error(JSON.stringify(built));
        return built.corpus;
      };
      const project = await session(await corpusOf("p-4"), "no-hand-back-A");
      // bg-primary produces no rule without the catalog theme: the output is the accepted one, but
      // the compiler now warns KST_CATALOG_THEME_MISSING for it.
      const unthemed = await project.warm(
        await corpusOf("p-4 bg-primary"),
        project.basis,
        "unthemed",
      );
      expect(unthemed.value.material.artifact).toEqual(project.basis.artifact);
      expect((unthemed.value.material.warnings ?? []).map((row) => row.code)).toContain(
        "KST_CATALOG_THEME_MISSING",
      );
      await project.discard(unthemed);
      expect(project.runtime.acceptedFrontierCount()).toBe(0);
      const gridCorpus = await corpusOf("p-4 grid");
      const next = await reconstructionsDuring(() =>
        project.warm(gridCorpus, project.basis, "after-unthemed"),
      );
      expect(next.count).toBe(1);
      expect(next.value.work.acceptedFrontierReconstructions).toBe(1);
      expect((next.value.value.material.warnings ?? []).map((row) => row.code)).not.toContain(
        "KST_CATALOG_THEME_MISSING",
      );
      // The reconstructed compiler was never taken from the accepted revision: discarding it keeps
      // nothing, and neither does discarding one that added a rule.
      await project.discard(next.value);
      expect(project.runtime.acceptedFrontierCount()).toBe(0);
    });

    test("is not handed back after an acceptance or a sibling reconstruction since the take", async () => {
      const project = await session(await scannerCorpus("p-4", "alpha"), "taken-A");
      const noRule = await scannerCorpus("p-4", "bravo");
      // An acceptance: a sibling that changes no styles commits and moves the accepted entry on.
      const taken = await project.warm(noRule, project.basis, "taken-D");
      expect(taken.work.acceptedFrontierReconstructions).toBe(0);
      const unchanged = await project.warm(
        await scannerCorpus("p-4", "alpha"),
        project.basis,
        "taken-B",
        [],
      );
      const winner = await commitPrepared(project.provider, unchanged, "taken-B");
      expect(project.runtime.acceptedFrontierCount()).toBe(1);
      await project.discard(taken);
      expect(project.runtime.acceptedFrontierCount()).toBe(1);
      const grid = await project.warm(await scannerCorpus("p-4 grid", "alpha"), winner, "taken-C");
      expect(grid.work.acceptedFrontierReconstructions).toBe(1);
      const ruled = await commitPrepared(project.provider, grid, "taken-C");
      expect(project.runtime.acceptedFrontierCount()).toBe(1);

      // A sibling reconstruction: while the compiler is taken a sibling of the same revision
      // builds its own; the take's discard then hands nothing back, so the sibling's commit leaves
      // only its own revision.
      const second = await project.warm(
        await scannerCorpus("p-4 grid", "bravo"),
        ruled,
        "taken-D2",
      );
      expect(second.work.acceptedFrontierReconstructions).toBe(0);
      const sibling = await project.warm(
        await scannerCorpus("p-4 grid flex", "alpha"),
        ruled,
        "taken-E",
      );
      expect(sibling.work.acceptedFrontierReconstructions).toBe(1);
      await project.discard(second);
      expect(project.runtime.acceptedFrontierCount()).toBe(0);
      await commitPrepared(project.provider, sibling, "taken-E");
      expect(project.runtime.acceptedFrontierCount()).toBe(1);
    });

    test("is not handed back after a promotion since the take", async () => {
      const project = await session(await scannerCorpus("p-4", "alpha"), "promoted-A");
      const taken = await project.warm(
        await scannerCorpus("p-4", "bravo"),
        project.basis,
        "promoted-D",
      );
      expect(taken.work.acceptedFrontierReconstructions).toBe(0);
      // A cold successor replays the accepted accumulator without touching the accepted compilers;
      // only its promotion at commit tells the runtime the taken revision is superseded.
      const cold = await project.provider.prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: id("npr2_b3:", "promoted-B"),
          corpus: await scannerCorpus("p-4 grid", "alpha"),
          accepted: project.basis,
        },
        new AbortController().signal,
      );
      if (cold.kind !== "prepared") throw new Error(JSON.stringify(cold));
      expect(project.runtime.acceptedFrontierCount()).toBe(0);
      await commitPrepared(project.provider, cold, "promoted-B");
      expect(project.runtime.acceptedFrontierCount()).toBe(1);
      await project.discard(taken);
      expect(project.runtime.acceptedFrontierCount()).toBe(1);
    });

    test("is not handed back to a revision released while a candidate held its compiler", async () => {
      const project = await session(await scannerCorpus("p-4", "alpha"), "released-A");
      const taken = await project.warm(
        await scannerCorpus("p-4", "bravo"),
        project.basis,
        "released-D",
      );
      expect(taken.work.acceptedFrontierReconstructions).toBe(0);
      expect(project.runtime.acceptedFrontierCount()).toBe(0);
      // What a retained recovery of this revision does: it releases the compiler held for it.
      await project.runtime.discardAcceptedFrontier(project.basis.acceptedRevisionId);
      await project.discard(taken);
      expect(project.runtime.acceptedFrontierCount()).toBe(0);
    });

    test("a cancelled preparation hands back an unchanged compiler only once it has a frontier", async () => {
      let abort = new AbortController();
      let abortAt: "output" | "returned" | undefined;
      const project = await session(await scannerCorpus("p-4", "alpha"), "cancel-A", {
        async warmOutputBarrier() {
          if (abortAt === "output") abort.abort();
        },
        afterCompileWarm() {
          if (abortAt === "returned") abort.abort();
        },
      });
      const noRule = await scannerCorpus("p-4", "bravo");
      // Cancelled after the warm compile returned its frontier: the provider discards the frontier
      // and the unchanged compiler goes back to the accepted revision.
      abortAt = "returned";
      const late = await project.attempt(
        noRule,
        project.basis,
        "cancel-late",
        undefined,
        abort.signal,
      );
      expect(late.kind).toBe("cancelled");
      expect(project.runtime.prospectiveFrontierCount()).toBe(0);
      expect(project.runtime.acceptedFrontierCount()).toBe(1);
      // Cancelled inside the warm compile, after its build and before any frontier exists: the
      // compiler it took is dropped.
      abort = new AbortController();
      abortAt = "output";
      const early = await project.attempt(
        noRule,
        project.basis,
        "cancel-early",
        undefined,
        abort.signal,
      );
      expect(early.kind).toBe("cancelled");
      expect(early.work.acceptedFrontierReconstructions).toBe(0);
      expect(project.runtime.prospectiveFrontierCount()).toBe(0);
      expect(project.runtime.acceptedFrontierCount()).toBe(0);
      abortAt = undefined;
      const gridCorpus = await scannerCorpus("p-4 grid", "alpha");
      const next = await reconstructionsDuring(() =>
        project.warm(gridCorpus, project.basis, "cancel-next"),
      );
      expect(next.count).toBe(1);
    });
  });

  test("reachable asset change resets while an unreferenced asset edit reuses style", async () => {
    const css = '@import "tailwindcss";\n.logo { background: url("../assets/logo.png") }\n';
    const source = 'const App = <div class="p-4 logo">x</div>;';
    const firstCorpus = await realCorpusFor({
      source,
      css,
      assets: [{ path: "assets/logo.png", bytes: PNG, mimeType: "image/png" }],
    });
    const changedReachable = await realCorpusFor({
      source,
      css,
      assets: [{ path: "assets/logo.png", bytes: OTHER_PNG, mimeType: "image/png" }],
    });
    if (firstCorpus.kind !== "selected" || changedReachable.kind !== "selected")
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "asset-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "asset-A");
    const unreferenced = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "asset-unreferenced"),
        corpus: firstCorpus.corpus,
        accepted: basis,
        changedSourcePaths: [],
        changedAssetPaths: ["assets/unused.png"],
      },
      new AbortController().signal,
    );
    if (unreferenced.kind !== "prepared") throw new Error(JSON.stringify(unreferenced));
    expect(unreferenced.work).toMatchObject({
      tailwindBuilds: 0,
      assetRewritePasses: 0,
      finalStyleInspections: 0,
    });
    expect(unreferenced.value.binding.artifactId).toBe(opened.value.binding.artifactId);
    const reachable = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "asset-reachable"),
        corpus: changedReachable.corpus,
        accepted: basis,
        changedSourcePaths: [],
        changedAssetPaths: ["assets/logo.png"],
      },
      new AbortController().signal,
    );
    if (reachable.kind !== "prepared") throw new Error(JSON.stringify(reachable));
    expect(reachable.work).toMatchObject({
      styleAccumulatorReset: true,
      tailwindBuilds: 1,
      assetRewritePasses: 1,
      finalStyleInspections: 1,
    });
    expect(reachable.value.binding.artifactId).not.toBe(opened.value.binding.artifactId);
  });

  test("a warm addition with a reachable asset matches cold with one prospective output pipeline", async () => {
    const css = '@import "tailwindcss";\n.logo { background: url("../assets/logo.png") }\n';
    const firstCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 logo">x</div>;',
      css,
      assets: [{ path: "assets/logo.png", bytes: PNG, mimeType: "image/png" }],
    });
    const nextCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid logo">x</div>;',
      css,
      assets: [{ path: "assets/logo.png", bytes: PNG, mimeType: "image/png" }],
    });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const warmRuntime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const warmProvider = createColdStyleProvider({
      ...warmRuntime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const coldRuntime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const coldProvider = createColdStyleProvider({
      ...coldRuntime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await warmProvider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "asset-add-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(warmProvider, opened, "asset-add-A");
    const warm = await warmProvider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "asset-add-B"),
        corpus: nextCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    const cold = await coldProvider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "asset-add-B"),
        corpus: nextCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (warm.kind !== "prepared" || cold.kind !== "prepared")
      throw new Error("style preparation refused");
    expect(warm.value.material.artifact).toEqual(cold.value.material.artifact);
    expect(warm.value.material.safetyCertificate).toEqual(cold.value.material.safetyCertificate);
    expect(warm.work).toMatchObject({
      tailwindBuilds: 1,
      tailwindCandidatesSubmitted: 1,
      lightningPasses: 2,
      assetRewritePasses: 1,
      finalStyleInspections: 1,
      compilerMutationLocks: 1,
      acceptedFrontierReconstructions: 0,
    });
    const nextBasis = await commitPrepared(warmProvider, warm, "asset-add-B");
    const thirdCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid flex logo">x</div>;',
      css,
      assets: [{ path: "assets/logo.png", bytes: PNG, mimeType: "image/png" }],
    });
    if (thirdCorpus.kind !== "selected") throw new Error("third corpus refused");
    const [secondWarm, secondCold] = await Promise.all([
      warmProvider.prepareWarm(
        {
          normalizedProjectRevisionId: id("npr2_b3:", "asset-add-C"),
          corpus: thirdCorpus.corpus,
          accepted: nextBasis,
          changedSourcePaths: ["src/app.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      ),
      coldProvider.prepare(
        {
          kind: "opening",
          normalizedProjectRevisionId: id("npr2_b3:", "asset-add-C"),
          corpus: thirdCorpus.corpus,
        },
        new AbortController().signal,
      ),
    ]);
    if (secondWarm.kind !== "prepared" || secondCold.kind !== "prepared") {
      throw new Error("second style addition refused");
    }
    expect(secondWarm.value.material.artifact).toEqual(secondCold.value.material.artifact);
    expect(secondWarm.work).toMatchObject({
      tailwindBuilds: 1,
      assetRewritePasses: 1,
      lightningPasses: 2,
      finalStyleInspections: 1,
      acceptedFrontierReconstructions: 0,
    });
  });

  test("asset rewrite refusal before compiler mutation reports zero locks", async () => {
    const css = '@import "tailwindcss";\n.logo { background: url("../assets/logo.png") }\n';
    const firstCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 logo">x</div>;',
      css,
      assets: [{ path: "assets/logo.png", bytes: PNG, mimeType: "image/png" }],
    });
    const nextCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid logo">x</div>;',
      css,
      assets: [{ path: "assets/logo.png", bytes: PNG, mimeType: "image/png" }],
    });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "prelock-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "prelock-A");
    const forged: ColdStyleCorpusV1 = Object.freeze({
      ...nextCorpus.corpus,
      providerInput: Object.freeze({
        ...nextCorpus.corpus.providerInput,
        frozenAssets: Object.freeze([]),
      }),
    });
    const result = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "prelock-B"),
        corpus: forged,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (result.kind !== "refused") throw new Error(JSON.stringify(result));
    expect(result.work).toMatchObject({
      assetRewritePasses: 1,
      compilerMutationLocks: 0,
      tailwindBuilds: 0,
      lightningPasses: 0,
      finalStyleInspections: 0,
    });
  });

  test("warm evidence and compiler state are nominal to their exact provider", async () => {
    const selected = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    if (selected.kind !== "selected") throw new Error("corpus refused");
    const make = () => {
      const runtime = createPinnedColdStyleRuntime({
        catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        native: styleCompileNativeAuthority(),
        admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      });
      return createColdStyleProvider({
        ...runtime,
        async loadAccepted() {
          throw new Error("not used");
        },
      });
    };
    const owner = make();
    const other = make();
    const opened = await owner.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "nominal-A"),
        corpus: selected.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(owner, opened, "nominal-A");
    const substituted = await other.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "nominal-B"),
        corpus: selected.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(substituted).toMatchObject({
      kind: "cold-required",
      reason: "accepted-style-evidence-missing",
    });
  });

  test("accepted reconstruction refuses output, artifact, asset, and certificate mismatches", async () => {
    const css = '@import "tailwindcss";\n.logo { background: url("../assets/logo.png") }\n';
    const firstCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 logo">x</div>;',
      css,
      assets: [{ path: "assets/logo.png", bytes: PNG, mimeType: "image/png" }],
    });
    const nextCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid logo">x</div>;',
      css,
      assets: [{ path: "assets/logo.png", bytes: PNG, mimeType: "image/png" }],
    });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    let captured: Parameters<typeof runtime.compileWarm>[0] | undefined;
    const provider = createColdStyleProvider({
      ...runtime,
      async compileWarm(request) {
        captured = request;
        return {
          ok: false,
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: "capture only",
              repair: { id: "report-system-fault", params: { component: "test" } },
            },
          ],
          work: {
            tailwindBuilds: 0,
            tailwindCandidatesSubmitted: 0,
            tailwindCompilerRebuilds: 0,
            lightningPasses: 0,
            assetRewritePasses: 0,
            finalStyleInspections: 0,
          },
          warmWork: { compilerMutationLocks: 0, acceptedFrontierReconstructions: 0 },
        };
      },
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "reconstruct-mismatch-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "reconstruct-mismatch-A");
    await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "reconstruct-mismatch-B"),
        corpus: nextCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (captured === undefined) throw new Error("warm compile request was not captured");
    const request = captured;
    const alternateCss = finalStyleCssV1({ revision: 1, bytes: E.encode(".forged{}") });
    const alternateAssets = finalStyleEmittedAssetManifestV1({
      revision: 1,
      assets: [
        {
          path: "assets/logo.png",
          contentId: finalProjectAssetContentIdV1(OTHER_PNG),
          byteLength: OTHER_PNG.byteLength,
          mimeType: "image/png",
        },
      ],
    });
    const artifactWith = (
      cssValue: typeof request.accepted.artifact.css,
      assets: typeof request.accepted.artifact.emittedAssets,
    ) =>
      finalStyleArtifactV1({
        revision: 1,
        cssContentId: cssValue.cssContentId,
        emittedAssetManifestId: assets.manifestId,
        urlRewritePolicyId: request.accepted.artifact.urlRewritePolicyId,
        css: cssValue,
        emittedAssets: assets,
      });
    const safetyFor = (
      artifactId: `b3:${string}`,
      trust = request.accepted.safetyCertificate.inputTrustClasses,
    ) =>
      finalStyleSafetyCertificateV1({
        revision: 1,
        compileInputId: request.accepted.compileInput.compileInputId,
        artifactId,
        safetyPolicyId: request.accepted.compileInput.safetyPolicyId,
        inputTrustClasses: trust,
      });
    const outputArtifact = artifactWith(alternateCss, request.accepted.artifact.emittedAssets);
    const assetArtifact = artifactWith(request.accepted.artifact.css, alternateAssets);
    const variants = [
      {
        label: "accepted output",
        artifact: outputArtifact,
        safetyCertificate: safetyFor(outputArtifact.artifactId),
      },
      {
        label: "artifact identity",
        artifact: Object.freeze({
          ...request.accepted.artifact,
          artifactId: id("b3:", "forged-accepted-artifact"),
        }),
        safetyCertificate: request.accepted.safetyCertificate,
      },
      {
        label: "reachable asset manifest",
        artifact: assetArtifact,
        safetyCertificate: safetyFor(assetArtifact.artifactId),
      },
      {
        label: "safety certificate",
        artifact: request.accepted.artifact,
        safetyCertificate: safetyFor(request.accepted.artifact.artifactId, ["open-workspace"]),
      },
    ] as const;
    for (const variant of variants) {
      const attempt = await runtime.compileWarm(
        {
          ...request,
          accepted: Object.freeze({
            ...request.accepted,
            artifact: variant.artifact,
            safetyCertificate: variant.safetyCertificate,
          }),
        },
        new AbortController().signal,
      );
      expect(attempt.ok, variant.label).toBe(false);
      expect(attempt.warmWork.acceptedFrontierReconstructions, variant.label).toBe(1);
      expect(attempt.work).toMatchObject({
        tailwindBuilds: 1,
        lightningPasses: 2,
        assetRewritePasses: 2,
        finalStyleInspections: 1,
      });
      expect(runtime.prospectiveFrontierCount()).toBe(0);
    }
  });

  test("an addressed warm overlay matches an independent cold oracle", async () => {
    const firstCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const nextCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
    });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const make = () => {
      const runtime = createPinnedColdStyleRuntime({
        catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        native: styleCompileNativeAuthority(),
        admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      });
      return createColdStyleProvider({
        ...runtime,
        async loadAccepted() {
          throw new Error("not used");
        },
      });
    };
    const warmProvider = make();
    const coldProvider = make();
    const opened = await warmProvider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "overlay-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(warmProvider, opened, "overlay-A");
    const overlayCorpus: ColdStyleCorpusV1 = Object.freeze({
      ...firstCorpus.corpus,
      providerInput: Object.freeze({
        ...firstCorpus.corpus.providerInput,
        warmChangedModules: Object.freeze([
          Object.freeze({
            path: "src/app.tsx",
            module: nextCorpus.corpus.providerInput.modules[0]!,
          }),
        ]),
      }),
    });
    const warm = await warmProvider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "overlay-B"),
        corpus: overlayCorpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    const cold = await coldProvider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "overlay-B"),
        corpus: nextCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (warm.kind !== "prepared" || cold.kind !== "prepared")
      throw new Error("style oracle refused");
    expect(warm.value.material.evidence).toEqual(cold.value.material.evidence);
    expect(warm.value.material.accumulator).toEqual(cold.value.material.accumulator);
    expect(warm.value.material.artifact).toEqual(cold.value.material.artifact);
    expect(warm.value.material.safetyCertificate).toEqual(cold.value.material.safetyCertificate);
    expect(warm.value.material.artifact.css.bytes).toEqual(cold.value.material.artifact.css.bytes);
    expect(overlayCorpus.providerInput.modules).toBe(firstCorpus.corpus.providerInput.modules);
  });

  test("a cold reset over a warm overlay scans the exact prospective module set", async () => {
    const firstCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const nextCorpus = await realCorpusFor({ source: 'const App = <div class="grid">x</div>;' });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const overlay: ColdStyleCorpusV1 = Object.freeze({
      ...firstCorpus.corpus,
      providerInput: Object.freeze({
        ...firstCorpus.corpus.providerInput,
        warmChangedModules: Object.freeze([
          Object.freeze({
            path: "src/app.tsx",
            module: nextCorpus.corpus.providerInput.modules[0]!,
          }),
        ]),
      }),
    });
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });

    const discovered = await runtime.discover(overlay, new AbortController().signal);

    if (!discovered.ok) throw new Error(JSON.stringify(discovered));
    expect(discovered.value.projectCandidates).toEqual(["grid"]);
    expect(discovered.work.candidateSourceUnitsScanned).toBe(1);
  });

  test("an identical resave with no changed source has zero warm style work", async () => {
    const selected = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    if (selected.kind !== "selected") throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "resave-A"),
        corpus: selected.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "resave-A");
    const warm = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "resave-A"),
        corpus: selected.corpus,
        accepted: basis,
        changedSourcePaths: [],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (warm.kind !== "prepared") throw new Error(JSON.stringify(warm));
    expect(warm.work).toEqual({
      candidateSourceUnitsScanned: 0,
      candidateAdditions: 0,
      styleAccumulatorReset: false,
      tailwindBuilds: 0,
      tailwindCandidatesSubmitted: 0,
      tailwindCompilerRebuilds: 0,
      lightningPasses: 0,
      styleEvidenceUnitsRecomputed: 0,
      changedSelectedSourceUnits: 0,
      retainedEvidenceUnitsReused: 0,
      assetRewritePasses: 0,
      finalStyleInspections: 0,
      compilerMutationLocks: 0,
      acceptedFrontierReconstructions: 0,
      prospectiveFrontiersCreated: 0,
    });
    expect(warm.value.material.artifact).toEqual(opened.value.material.artifact);
    expect(warm.value.material.evidence).toEqual(opened.value.material.evidence);
  });

  test("a scanner-excluded changed source performs no candidate or output work", async () => {
    const css = '@import "tailwindcss";\n@source not "../src/app.tsx";\n';
    const firstCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4">x</div>;',
      css,
      mode: "tailwind-scanner",
    });
    const nextCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
      css,
      mode: "tailwind-scanner",
    });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "excluded-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "excluded-A");
    const warm = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "excluded-B"),
        corpus: nextCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (warm.kind !== "prepared") throw new Error(JSON.stringify(warm));
    expect(warm.work).toMatchObject({
      candidateSourceUnitsScanned: 0,
      candidateAdditions: 0,
      tailwindBuilds: 0,
      lightningPasses: 0,
      assetRewritePasses: 0,
      finalStyleInspections: 0,
    });
    expect(warm.value.binding.artifactId).toBe(opened.value.binding.artifactId);
  });

  test("warm cancellation after compilation discards the prospective compiler", async () => {
    const firstCorpus = await realCorpusFor({ source: 'const App = <div class="p-4">x</div>;' });
    const nextCorpus = await realCorpusFor({
      source: 'const App = <div class="p-4 grid">x</div>;',
    });
    if (firstCorpus.kind !== "selected" || nextCorpus.kind !== "selected")
      throw new Error("corpus refused");
    const controller = new AbortController();
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const provider = createColdStyleProvider({
      ...runtime,
      async compileWarm(request, signal) {
        const compiled = await runtime.compileWarm(request, signal);
        controller.abort("cancel after warm output");
        return compiled;
      },
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "warm-cancel-A"),
        corpus: firstCorpus.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "warm-cancel-A");
    const warm = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "warm-cancel-B"),
        corpus: nextCorpus.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      controller.signal,
    );
    expect(warm.kind).toBe("cancelled");
    expect(warm.work).toMatchObject({ tailwindBuilds: 1, prospectiveFrontiersCreated: 1 });
    expect(runtime.prospectiveFrontierCount()).toBe(0);
  });
});

describe("deferred selected style providers", () => {
  async function nativeProviders() {
    const [css, scanner] = await Promise.all([
      import("lightningcss"),
      import("../src/oxide-scanner"),
    ]);
    const cssTransformProvider = { features: css.Features, transform: vi.fn(css.transform) };
    const classScannerProvider = {
      observeDocumentScans: scanner.observeDocumentScans,
      discoverProjectCandidates: vi.fn(scanner.discoverProjectCandidates),
    };
    return {
      cssTransformProvider,
      classScannerProvider,
      loadClassScannerProvider: vi.fn(async () => classScannerProvider),
      loadCssTransformProvider: vi.fn(async () => cssTransformProvider),
    };
  }

  test("construction, NF discovery and accepted frontier bookkeeping do not initialize providers", async () => {
    const providers = await nativeProviders();
    const h = await realHarness(providers);
    if (h.built.kind !== "selected") throw new Error("corpus refused");
    expect((await h.runtime.discover(h.built.corpus, new AbortController().signal)).ok).toBe(true);

    const previous = await realHarness({});
    if (previous.built.kind !== "selected") throw new Error("corpus refused");
    const prepared = await previous.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "lazy-bookkeeping"),
        corpus: previous.built.corpus,
      },
      new AbortController().signal,
    );
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    await h.runtime.rekeyAcceptedFrontier(
      id("apr2_b3:", "previous"),
      id("apr2_b3:", "next"),
      prepared.value.material,
    );
    expect(h.runtime.acceptedFrontierCount()).toBe(1);
    expect(h.runtime.prospectiveFrontierCount()).toBe(0);
    expect(providers.loadClassScannerProvider).not.toHaveBeenCalled();
    expect(providers.loadCssTransformProvider).not.toHaveBeenCalled();
  });

  test("compilation acquires only the CSS transform, once, and preserves frozen binding and output identity", async () => {
    const providers = await nativeProviders();
    const [lazy, ordinary] = await Promise.all([realHarness(providers), realHarness({})]);
    if (lazy.built.kind !== "selected" || ordinary.built.kind !== "selected")
      throw new Error("corpus refused");
    const request = {
      kind: "opening" as const,
      normalizedProjectRevisionId: id("npr2_b3:", "lazy-identical"),
    };
    const expected = await ordinary.provider.prepare(
      { ...request, corpus: ordinary.built.corpus },
      new AbortController().signal,
    );
    const actual = await lazy.provider.prepare(
      { ...request, corpus: lazy.built.corpus },
      new AbortController().signal,
    );
    if (expected.kind !== "prepared" || actual.kind !== "prepared")
      throw new Error("style preparation refused");
    expect(actual.value.binding).toEqual(expected.value.binding);
    expect(actual.value.material.artifact).toEqual(expected.value.material.artifact);
    expect(actual.value.material.safetyCertificate).toEqual(
      expected.value.material.safetyCertificate,
    );
    expect(providers.loadCssTransformProvider).toHaveBeenCalledTimes(1);
    expect(providers.loadClassScannerProvider).not.toHaveBeenCalled();
    expect(providers.cssTransformProvider.transform).toHaveBeenCalledTimes(2);
    const basis = await commitPrepared(lazy.provider, actual, "lazy-identical");
    const resaved = await lazy.provider.prepareWarm(
      {
        normalizedProjectRevisionId: request.normalizedProjectRevisionId,
        corpus: lazy.built.corpus,
        accepted: basis,
        changedSourcePaths: [],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(resaved.kind).toBe("prepared");
    expect(resaved.work).toMatchObject({ tailwindBuilds: 0, lightningPasses: 0 });
    expect(providers.loadCssTransformProvider).toHaveBeenCalledTimes(1);

    // The runtime keeps the transform it captured; a caller's later replacement is never called.
    const transform = providers.cssTransformProvider.transform;
    const replaced = vi.fn(() => {
      throw new Error("mutated CSS provider");
    });
    providers.cssTransformProvider.transform = replaced as never;
    const next = await realCorpusFor({ source: 'const App = <div class="p-4 grid">x</div>;' });
    if (next.kind !== "selected") throw new Error("corpus refused");
    const warm = await lazy.provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "lazy-captured-css"),
        corpus: next.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(warm.kind).toBe("prepared");
    expect(warm.work.lightningPasses).toBeGreaterThan(0);
    expect(transform).toHaveBeenCalledTimes(2 + warm.work.lightningPasses);
    expect(replaced).not.toHaveBeenCalled();
    expect(providers.loadCssTransformProvider).toHaveBeenCalledTimes(1);
  });

  test("scanner discovery acquires only the scanner, coalesced, and keeps it after caller mutation", async () => {
    const providers = await nativeProviders();
    const scanner = providers.classScannerProvider.discoverProjectCandidates;
    const h = await realHarness({ ...providers, mode: "tailwind-scanner" });
    if (h.built.kind !== "selected") throw new Error("corpus refused");
    const selected = h.built.corpus;
    const found = await Promise.all([
      h.runtime.discover(selected, new AbortController().signal),
      h.runtime.discover(selected, new AbortController().signal),
    ]);
    expect(found.every((result) => result.ok)).toBe(true);
    expect(providers.loadClassScannerProvider).toHaveBeenCalledTimes(1);
    expect(providers.loadCssTransformProvider).not.toHaveBeenCalled();
    expect(scanner).toHaveBeenCalledTimes(2);
    providers.classScannerProvider.discoverProjectCandidates = vi.fn(() => {
      throw new Error("mutated scanner");
    });
    const prepared = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "captured-provider"),
        corpus: selected,
      },
      new AbortController().signal,
    );
    expect(prepared.kind).toBe("prepared");
    expect(scanner).toHaveBeenCalledTimes(3);
    expect(providers.loadClassScannerProvider).toHaveBeenCalledTimes(1);
    expect(providers.loadCssTransformProvider).toHaveBeenCalledTimes(1);
  });

  test("cancelled and substituted-authority scanner requests refuse before initialization", async () => {
    const providers = await nativeProviders();
    const h = await realHarness({ ...providers, mode: "tailwind-scanner" });
    if (h.built.kind !== "selected") throw new Error("corpus refused");
    const controller = new AbortController();
    controller.abort();
    expect((await h.runtime.discover(h.built.corpus, controller.signal)).ok).toBe(false);
    const substituted = {
      ...h.built.corpus,
      authority: {
        ...h.built.corpus.authority,
        nativeBindingAuthorityId: id("b3:", "other-native"),
      },
    };
    expect((await h.runtime.discover(substituted, new AbortController().signal)).ok).toBe(false);
    expect(providers.loadClassScannerProvider).not.toHaveBeenCalled();
  });

  test("cancellation during initialization prevents scanner work and preserves the acquired selection", async () => {
    const providers = await nativeProviders();
    let entered!: () => void;
    let release!: () => void;
    const loading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const loadClassScannerProvider = vi.fn(async () => {
      entered();
      await gate;
      return providers.classScannerProvider;
    });
    const h = await realHarness({ mode: "tailwind-scanner", loadClassScannerProvider });
    if (h.built.kind !== "selected") throw new Error("corpus refused");
    const controller = new AbortController();
    const discovering = h.runtime.discover(h.built.corpus, controller.signal);
    await loading;
    controller.abort();
    release();
    expect((await discovering).ok).toBe(false);
    expect(providers.classScannerProvider.discoverProjectCandidates).not.toHaveBeenCalled();
    expect((await h.runtime.discover(h.built.corpus, new AbortController().signal)).ok).toBe(true);
    expect(loadClassScannerProvider).toHaveBeenCalledTimes(1);
  });

  test("initialization failure remains a system refusal without native fallback and retries only on the next request", async () => {
    const providers = await nativeProviders();
    providers.loadClassScannerProvider.mockRejectedValueOnce(
      new Error("selected provider unavailable"),
    );
    const h = await realHarness({ ...providers, mode: "tailwind-scanner" });
    if (h.built.kind !== "selected") throw new Error("corpus refused");
    const request = {
      kind: "opening" as const,
      normalizedProjectRevisionId: id("npr2_b3:", "lazy-retry"),
      corpus: h.built.corpus,
    };
    const first = await h.provider.prepare(request, new AbortController().signal);
    expect(first).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN", fault: "system" }],
    });
    expect(providers.loadClassScannerProvider).toHaveBeenCalledTimes(1);
    expect(providers.loadCssTransformProvider).not.toHaveBeenCalled();
    expect(providers.classScannerProvider.discoverProjectCandidates).not.toHaveBeenCalled();
    expect(providers.cssTransformProvider.transform).not.toHaveBeenCalled();
    expect(h.runtime.prospectiveFrontierCount()).toBe(0);
    expect((await h.provider.prepare(request, new AbortController().signal)).kind).toBe("prepared");
    expect(providers.loadClassScannerProvider).toHaveBeenCalledTimes(2);
  });

  test("cancelled compilation and a failed warm acquisition leave frontier bookkeeping intact", async () => {
    const previous = await realHarness({});
    if (previous.built.kind !== "selected") throw new Error("corpus refused");
    let cold: Parameters<typeof previous.runtime.compile>[0] | undefined;
    let warm: Parameters<typeof previous.runtime.compileWarm>[0] | undefined;
    const provider = createColdStyleProvider({
      ...previous.runtime,
      async compile(request, signal) {
        cold = request;
        return previous.runtime.compile(request, signal);
      },
      async compileWarm(request, signal) {
        warm = request;
        return previous.runtime.compileWarm(request, signal);
      },
      async loadAccepted() {
        throw new Error("not used");
      },
    });
    const opened = await provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "lazy-warm-A"),
        corpus: previous.built.corpus,
      },
      new AbortController().signal,
    );
    if (opened.kind !== "prepared") throw new Error("opening refused");
    const basis = await commitPrepared(provider, opened, "lazy-warm-A");
    const next = await realCorpusFor({ source: 'const App = <div class="p-4 grid">x</div>;' });
    if (next.kind !== "selected") throw new Error("corpus refused");
    await provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "lazy-warm-B"),
        corpus: next.corpus,
        accepted: basis,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (cold === undefined || warm === undefined) throw new Error("compile requests missing");
    const { loadCssTransformProvider } = await nativeProviders();
    loadCssTransformProvider.mockRejectedValueOnce(new Error("selected provider unavailable"));
    const runtime = createPinnedColdStyleRuntime({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      loadCssTransformProvider,
    });
    await runtime.rekeyAcceptedFrontier(
      id("apr2_b3:", "absent"),
      basis.acceptedRevisionId,
      opened.value.material,
    );
    const cancelled = new AbortController();
    cancelled.abort();
    expect((await runtime.compile(cold, cancelled.signal)).ok).toBe(false);
    expect(loadCssTransformProvider).not.toHaveBeenCalled();
    const failed = await runtime.compileWarm(warm, new AbortController().signal);
    expect(failed).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN", fault: "system" }],
      warmWork: { compilerMutationLocks: 0, acceptedFrontierReconstructions: 0 },
    });
    expect(runtime.acceptedFrontierCount()).toBe(1);
    expect(runtime.prospectiveFrontierCount()).toBe(0);
    expect(loadCssTransformProvider).toHaveBeenCalledTimes(1);
    expect((await runtime.compileWarm(warm, new AbortController().signal)).ok).toBe(true);
    expect(loadCssTransformProvider).toHaveBeenCalledTimes(2);
  });
});

describe("final style output faults", () => {
  test("final CSS that does not parse is a system fault, not an unsafe-style refusal", async () => {
    const h = await realHarness({});
    if (h.built.kind !== "selected") throw new Error("corpus refused");
    // The final parse is the one with options over CSS carrying the generated-utilities slot.
    const parse = postcss.parse;
    const spy = vi.spyOn(postcss, "parse").mockImplementation((css, options) => {
      if (options !== undefined && String(css).includes("host-generated-utilities-slot"))
        throw new Error("unparsable toolchain output");
      return parse(css, options);
    });
    try {
      const prepared = await h.provider.prepare(
        {
          kind: "opening",
          normalizedProjectRevisionId: id("npr2_b3:", "unparsable-final-css"),
          corpus: h.built.corpus,
        },
        new AbortController().signal,
      );
      expect(prepared).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
            fault: "system",
            repair: { id: "report-system-fault" },
          },
        ],
      });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("accepted style output reuse", () => {
  const basis = {
    basisCss: ".p-4{padding:1rem}",
    basisKeyCount: 2,
    css: ".p-4{padding:1rem}",
    keyCount: 2,
    acceptedUrlRewritePolicyId: "b3:policy",
    urlRewritePolicyId: "b3:policy",
  };
  // Each clause is necessary: dropping any one would reuse a stale artifact for that change.
  test.each([
    ["the Tailwind output changed", { css: ".p-4{padding:1rem}.grid{display:grid}" }],
    ["the rule-key count changed", { keyCount: 3 }],
    ["the basis has no output", { basisCss: undefined }],
    [
      "the output names an asset route",
      {
        basisCss: '.l{background:url("/__karst/style/sci2_b3:00/ab")}',
        css: '.l{background:url("/__karst/style/sci2_b3:00/ab")}',
      },
    ],
    ["the URL rewrite policy changed", { urlRewritePolicyId: "b3:other" }],
  ])("refuses reuse when %s", (_name, change) => {
    expect(reusesAcceptedStyleOutputV1(basis)).toBe(true);
    expect(reusesAcceptedStyleOutputV1({ ...basis, ...change })).toBe(false);
  });
});

describe("style evidence index", () => {
  // Built at once, the index is the treap one-by-one insertion builds, so its root id is the same.
  test("builds the root id insertion builds, from unsorted rows with a repeated key", () => {
    const rows = Array.from({ length: 300 }, (_, index) => ({
      key: `src/m${(index * 7919) % 211}.tsx`,
      value: [index],
      units: 1 + (index % 3),
    }));
    const [bulk, inserted] = evidenceIndexRootsV1(rows);
    expect(bulk).toBe(inserted);
    const [single, singleInserted] = evidenceIndexRootsV1(rows.slice(0, 1));
    expect(single).toBe(singleInserted);
    expect(evidenceIndexRootsV1([])[0]).toBe(evidenceIndexRootsV1([])[1]);
    expect(evidenceIndexRootsV1(rows.slice(0, 50))[0]).not.toBe(bulk);
  });
});
