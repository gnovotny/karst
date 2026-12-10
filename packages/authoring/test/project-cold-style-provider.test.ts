import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "@karst/style-engine/catalog-style-contract";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import { readStarter } from "@karst/catalog/starters";
import { hashCanonicalId } from "@karst/crypto";
import { importTargetOf, isImportStatement, moduleStatements } from "@karst/nf-core";

import {
  createProjectColdStyleProvider,
  isAuthenticProjectColdStyleRecoveryAttemptV1,
  projectColdStylePreparedCorpusV1,
  type ProjectColdStyleCorpusProvider,
} from "../src/project-cold-style-provider";
import type { ColdFactSnapshot } from "../src/project-revision-preparer";
import {
  createColdStyleProvider,
  type AcceptedColdStyleMaterialV1,
  type ColdStyleCorpusV1,
  type ColdStyleProvider,
  type ColdStyleSettlementDiscardAttempt,
  type PreparedColdStyleV1,
  type StagedColdStyleRecoveryV2,
} from "@karst/style-engine/cold-style-provider";
import { createT3fColdStyleCorpusProvider } from "../src/project-cold-style-corpus";
import {
  createPinnedColdStyleRuntime,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "@karst/style-engine/cold-style-runtime";
import {
  deriveColdProjectFacts,
  retainedFileRouteInventoryV1,
} from "../src/project-revision-preparer";
import { nativeFileRoutePagesV1 } from "@karst/nf-transform";
import { derivationAuthorityV1, resolvedDerivationContextV1 } from "../src/project-revision-codecs";
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { CATALOG_THEME_ADMITTED_MANIFEST } from "../../style-engine/test/catalog-theme-fixture.js";

const EMPTY_WORK = Object.freeze({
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
});

const E = new TextEncoder();
function normalizedId(label: string): `npr2_b3:${string}` {
  return hashCanonicalId("npr2_b3:", E.encode(label)) as `npr2_b3:${string}`;
}

function facts(id = normalizedId("normalized")): ColdFactSnapshot {
  return Object.freeze({
    projectFactSnapshotId: "b3:facts",
    normalized: Object.freeze({
      revision: Object.freeze({ normalizedProjectRevisionId: id }),
    }),
  }) as unknown as ColdFactSnapshot;
}

function corpus(): ColdStyleCorpusV1 {
  return Object.freeze({
    selectedCssGraphId: "b3:css",
    projectAssetGraphId: "b3:assets",
    candidateDiscovery: "nf",
    catalogActive: false,
    selectedAssets: Object.freeze([]),
    authority: Object.freeze({}),
    providerInput: Object.freeze({}),
  }) as unknown as ColdStyleCorpusV1;
}

function styleProvider() {
  const prepare = vi.fn<ColdStyleProvider["prepare"]>(async () => ({
    kind: "cancelled" as const,
    work: EMPTY_WORK,
  }));
  const recover = vi.fn<ColdStyleProvider["recover"]>(async (request) => ({
    kind: "recovered" as const,
    acceptedRevisionId: request.occurrence.acceptedRevisionId,
    acceptedRecordId: request.occurrence.acceptedRecordId,
    acceptedStyleStateId: request.occurrence.acceptedStyleStateId,
    work: EMPTY_WORK,
  }));
  const stageRecovery = vi.fn<ColdStyleProvider["stageRecovery"]>(async (request) => ({
    kind: "recovered" as const,
    staged: Object.freeze({
      recoveryId: "b3:recovery" as const,
      acceptedRevisionId: request.occurrence.acceptedRevisionId,
      acceptedRecordId: request.occurrence.acceptedRecordId,
      acceptedStyleStateId: request.occurrence.acceptedStyleStateId,
    }),
    work: EMPTY_WORK,
  }));
  const settleRecovery = vi.fn<ColdStyleProvider["settleRecovery"]>(async () => ({
    kind: "settled" as const,
  }));
  const bindSettlement = vi.fn<ColdStyleProvider["bindSettlement"]>();
  const discardSettlement = vi.fn<ColdStyleProvider["discardSettlement"]>();
  const settle = vi.fn<ColdStyleProvider["settle"]>();
  return {
    prepare,
    recover,
    stageRecovery,
    settleRecovery,
    bindSettlement,
    discardSettlement,
    settle,
  } satisfies ColdStyleProvider;
}

function derivationContext(
  candidateDiscovery: "nf" | "tailwind-scanner" = "nf",
  routing?: RoutingConfigurationV1,
  catalogCss?: "compiled",
) {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(kind) }],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: candidateDiscovery,
      ...(routing === undefined ? {} : { routing }),
      ...(catalogCss === undefined ? {} : { catalogCss }),
    },
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

async function derivedFacts(
  files: readonly { readonly path: string; readonly text: string }[],
  assets: readonly { readonly path: string; readonly bytes: Uint8Array }[] = [],
  candidateDiscovery: "nf" | "tailwind-scanner" = "nf",
  routing?: RoutingConfigurationV1,
  catalogCss?: "compiled",
): Promise<ColdFactSnapshot> {
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: {
        revision: 1,
        files: files.map((file) => ({
          path: file.path,
          kind: file.path.endsWith(".css") ? ("stylesheet" as const) : ("module" as const),
          bytes: E.encode(file.text),
        })),
      },
      assets: { revision: 1, assets },
      derivationContext: derivationContext(candidateDiscovery, routing, catalogCss),
    },
    new AbortController().signal,
  );
  return facts;
}

async function selectedCssEntryOrder(
  facts: ColdFactSnapshot,
  pattern = /src\/[a-z]+\.css/u,
): Promise<readonly (string | undefined)[]> {
  const result = await createT3fColdStyleCorpusProvider({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    candidateDiscovery: "nf",
    provenance: { origin: "session", generationTier: "workspace-author" },
    native: NATIVE,
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    preferredModule: "src/App.tsx",
  }).select(facts, new AbortController().signal);
  if (result.kind !== "selected")
    throw new Error(`style corpus was not selected: ${JSON.stringify(result)}`);
  // The internal CSS entry imports each selected stylesheet in selection order.
  const entryPath = Object.keys(result.corpus.providerInput.bytes).find((path) =>
    path.endsWith("/css-entry.css"),
  )!;
  const entry = new TextDecoder().decode(result.corpus.providerInput.bytes[entryPath]);
  return entry
    .split("\n")
    .filter((line) => line.startsWith("@import"))
    .map((line) => line.match(pattern)?.[0]);
}

async function concreteFacts(
  input: {
    readonly withCss?: boolean;
    readonly className?: string;
    readonly css?: string;
    readonly assetBytes?: Uint8Array;
    readonly includeUnusedAsset?: boolean;
    readonly includeUnusedCss?: boolean;
    readonly candidateDiscovery?: "nf" | "tailwind-scanner";
  } = {},
): Promise<ColdFactSnapshot> {
  const withCss = input.withCss ?? true;
  const className = input.className ?? "p-4";
  const component = `export function App() { return <div class="${className}">x</div>; }\n`;
  const assetBytes =
    input.assetBytes ??
    Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
  return derivedFacts(
    [
      {
        path: "src/app.tsx",
        text: withCss ? `import "../styles/app.css";\n${component}` : component,
      },
      ...(withCss
        ? [
            {
              path: "styles/app.css",
              text:
                input.css ??
                '@import "tailwindcss";\n.logo { background: url("../assets/logo.png") }\n',
            },
          ]
        : []),
      ...(input.includeUnusedCss ? [{ path: "styles/unused.css", text: ".unused {}\n" }] : []),
    ],
    [
      { path: "assets/logo.png", bytes: assetBytes },
      ...(input.includeUnusedAsset ? [{ path: "assets/unused.png", bytes: assetBytes }] : []),
    ],
    input.candidateDiscovery,
  );
}

const NATIVE = Object.freeze({
  oxide: Object.freeze({
    role: "oxide",
    wrapper: { name: "@tailwindcss/oxide", version: "4.3.2", integrity: "test" },
    binding: { name: "oxide-test", version: "4.3.2", integrity: "test" },
    policyVersion: "native-binding-selection/1",
  }),
  lightningcss: Object.freeze({
    role: "lightningcss",
    wrapper: { name: "lightningcss", version: "1.32.0", integrity: "test" },
    binding: { name: "lightning-test", version: "1.32.0", integrity: "test" },
    policyVersion: "native-binding-selection/1",
  }),
  policyVersion: "native-binding-selection/1",
}) as never;

describe("daemon cold-style bridge", () => {
  test("concrete adapter derives selected CSS, NF sources, and reachable assets from cold facts", async () => {
    const result = await createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: NATIVE,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    }).select(await concreteFacts(), new AbortController().signal);
    expect(result.kind).toBe("selected");
    if (result.kind !== "selected") throw new Error("T3F style corpus was not selected");
    expect(result.corpus.providerInput.modules.map((file) => file.path)).toEqual(["src/app.tsx"]);
    expect(result.corpus.selectedAssets.map((asset) => asset.path)).toEqual(["assets/logo.png"]);
    expect(result.corpus.selectedAssets[0]!.contentId).toBe(
      "pa1_b3:445d666c2b9d955e16cef7cd4de0a70e",
    );
    expect(result.corpus.providerInput.sources.map((source) => source.logicalPath)).toContain(
      "styles/app.css",
    );
  });

  test("cold derivation keeps static import source order and selects stylesheets in order", async () => {
    const app =
      'import "./a.css";\nimport { X } from "./X";\nexport function App() { return <X />; }\n';
    const facts = await derivedFacts([
      { path: "src/App.tsx", text: app },
      {
        path: "src/X.tsx",
        text: 'import "./b.css";\nexport function X() { return <div class="p-4" />; }\n',
      },
      { path: "src/a.css", text: ".a { color: red; }\n" },
      { path: "src/b.css", text: ".b { color: blue; }\n" },
    ]);
    const statements = moduleStatements(
      facts.derived.files.find((file) => file.path === "src/App.tsx")!.module.nf,
    );
    expect(
      statements
        .filter(isImportStatement)
        .map((statement) => [statement.kind, importTargetOf(statement)]),
    ).toEqual([
      ["SideEffectImport", { kind: "project", target: "src/a.css" }],
      ["ImportDecl", { kind: "project", target: "src/X.tsx" }],
    ]);
    const stored = facts.source.source.files.find((file) => file.path === "src/App.tsx")!;
    expect(stored.bytes).toEqual(E.encode(app));
    expect(await selectedCssEntryOrder(facts)).toEqual(["src/a.css", "src/b.css"]);
  });

  test("CSS selection follows the ES-module evaluation walk from the client entry", async () => {
    // Stock ES order evaluates ./Z (and its z.css) before App's own a.css; path order would not.
    const facts = await derivedFacts([
      {
        path: "src/App.tsx",
        text: 'import { Z } from "./Z";\nimport "./a.css";\nexport function App() { return <Z />; }\n',
      },
      {
        path: "src/Z.tsx",
        text: 'import "./z.css";\nexport function Z() { return <div class="p-4" />; }\n',
      },
      { path: "src/a.css", text: ".a { color: red; }\n" },
      { path: "src/z.css", text: ".z { color: blue; }\n" },
    ]);
    expect(await selectedCssEntryOrder(facts)).toEqual(["src/z.css", "src/a.css"]);
  });

  test("CSS order follows authored statement order across two importers", async () => {
    // App reaches B first; B evaluates S before its own b.css; A's a.css precedes its S import,
    // but S was already visited through B. Path order would give a, b, s.
    const facts = await derivedFacts([
      {
        path: "src/App.tsx",
        text: 'import { B } from "./B";\nimport { A } from "./A";\nexport function App() { return <div><A /><B /></div>; }\n',
      },
      {
        path: "src/A.tsx",
        text: 'import "./a.css";\nimport { S } from "./S";\nexport function A() { return <S />; }\n',
      },
      {
        path: "src/B.tsx",
        text: 'import { S } from "./S";\nimport "./b.css";\nexport function B() { return <S />; }\n',
      },
      {
        path: "src/S.tsx",
        text: 'import "./s.css";\nexport function S() { return <div class="p-4" />; }\n',
      },
      ...["a", "b", "s"].map((name) => ({
        path: `src/${name}.css`,
        text: `.${name} { color: red; }\n`,
      })),
    ]);
    expect(await selectedCssEntryOrder(facts)).toEqual(["src/s.css", "src/b.css", "src/a.css"]);
  });

  test("CSS walk routes value bindings through barrels and follows no type-only import", async () => {
    // App's value import routes past the barrel to X; the barrel and the type-only
    // target are not evaluated by the walk, so their CSS follows in path order.
    const facts = await derivedFacts([
      {
        path: "src/App.tsx",
        text: 'import type { T } from "./T";\nimport { X } from "./barrel";\nimport "./app.css";\nexport function App(props: { t?: T }) { return <X />; }\n',
      },
      { path: "src/barrel.ts", text: 'import "./barrel.css";\nexport { X } from "./X";\n' },
      {
        path: "src/X.tsx",
        text: 'import "./x.css";\nexport function X() { return <div class="p-4" />; }\n',
      },
      { path: "src/T.ts", text: 'import "./t.css";\nexport interface T { readonly n: number }\n' },
      ...["app", "barrel", "t", "x"].map((name) => ({
        path: `src/${name}.css`,
        text: `.${name} { color: red; }\n`,
      })),
    ]);
    expect(await selectedCssEntryOrder(facts)).toEqual([
      "src/x.css",
      "src/app.css",
      "src/t.css",
      "src/barrel.css",
    ]);
  });

  test("under file pages the manifest import is an ordered edge to each page module", async () => {
    const routing = { directory: "src/routes", pages: "files" } as const;
    const pageFile = (name: string) => ({
      path: `src/routes/${name.toLowerCase()}.tsx`,
      text: `import "./${name.toLowerCase()}.css";\nexport default function ${name}() { return <div class="p-4" />; }\n`,
    });
    // The client entry is not the router root: App's own CSS precedes the router's pages.
    const facts = await derivedFacts(
      [
        {
          path: "src/App.tsx",
          text:
            'import "./global.css";\nimport { Router } from "./router";\n' +
            "export default function App() { return <Router />; }\n",
        },
        {
          path: "src/router.ts",
          text:
            'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
            'import { pageRoutes } from "virtual:file-routes";\nimport "./router.css";\n' +
            "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n",
        },
        pageFile("Zeta"),
        pageFile("Alpha"),
        ...["global", "router"].map((name) => ({
          path: `src/${name}.css`,
          text: `.${name} { color: red; }\n`,
        })),
        ...["alpha", "zeta"].map((name) => ({
          path: `src/routes/${name}.css`,
          text: `.${name} { color: red; }\n`,
        })),
      ],
      [],
      "nf",
      routing,
    );
    // The manifest imports pages in its own order, not path order; the walk follows it.
    const manifestOrder = nativeFileRoutePagesV1(
      retainedFileRouteInventoryV1(facts)!.inventory,
    ).map((page) => page.file.replace(/\.tsx$/u, ".css"));
    expect(manifestOrder).toEqual(["src/routes/zeta.css", "src/routes/alpha.css"]);
    // Path order would differ; the walk evaluates the pages at the manifest import, before router.css.
    expect(await selectedCssEntryOrder(facts, /src\/[a-z/]+\.css/u)).toEqual([
      "src/global.css",
      ...manifestOrder,
      "src/router.css",
    ]);
  });

  test("CSS of a module the entry does not statically reach follows the entry's CSS", async () => {
    // A dynamic-only route or orphan still loads its CSS under a stock bundler
    // when its chunk loads, so it stays selected, after the entry walk.
    const facts = await derivedFacts([
      {
        path: "src/App.tsx",
        text: 'import "./a.css";\nexport function App() { return <div class="p-4" />; }\n',
      },
      {
        path: "src/0Orphan.tsx",
        text: 'import "./orphan.css";\nexport function Orphan() { return <div />; }\n',
      },
      { path: "src/a.css", text: ".a { color: red; }\n" },
      { path: "src/orphan.css", text: ".orphan { color: blue; }\n" },
    ]);
    expect(await selectedCssEntryOrder(facts)).toEqual(["src/a.css", "src/orphan.css"]);
  });

  test("a diamond with a cycle selects each stylesheet once at its first occurrence", async () => {
    // App -> B -> D, App -> C -> D, D -> B (cycle). shared.css is imported by B and C.
    const facts = await derivedFacts([
      {
        path: "src/App.tsx",
        text: 'import { B } from "./B";\nimport { C } from "./C";\nimport "./app.css";\nexport function App() { return <div><B /><C /></div>; }\n',
      },
      {
        path: "src/B.tsx",
        text: 'import { D } from "./D";\nimport "./shared.css";\nimport "./b.css";\nexport function B() { return <D />; }\n',
      },
      {
        path: "src/C.tsx",
        text: 'import "./c.css";\nimport "./shared.css";\nimport { D } from "./D";\nexport function C() { return <D />; }\n',
      },
      {
        path: "src/D.tsx",
        text: 'import "./d.css";\nimport { B } from "./B";\nexport function D() { return <div class="p-4" />; }\nexport function E() { return <B />; }\n',
      },
      ...["app", "b", "c", "d", "shared"].map((name) => ({
        path: `src/${name}.css`,
        text: `.${name} { color: red; }\n`,
      })),
    ]);
    expect(await selectedCssEntryOrder(facts)).toEqual([
      "src/d.css",
      "src/shared.css",
      "src/b.css",
      "src/c.css",
      "src/app.css",
    ]);
  });

  test("concrete adapter returns unselected when cold facts contain no CSS import", async () => {
    const result = await createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: NATIVE,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    }).select(await concreteFacts({ withCss: false }), new AbortController().signal);
    expect(result).toEqual({ kind: "unselected" });
  });

  test("warm corpus projection replaces only the addressed module and shares retained style facts", async () => {
    const adapter = createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: NATIVE,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const before = await concreteFacts({ className: "p-4" });
    const prospective = await concreteFacts({ className: "p-4 grid" });
    const selected = await adapter.select(before, new AbortController().signal);
    if (selected.kind !== "selected" || adapter.warmSelect === undefined)
      throw new Error("style corpus unavailable");
    const warm = await adapter.warmSelect(
      {
        before,
        prospective,
        acceptedCorpus: selected.corpus,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (warm.kind !== "selected") throw new Error(JSON.stringify(warm));
    expect(warm.corpus.providerInput.sources).toBe(selected.corpus.providerInput.sources);
    expect(warm.corpus.providerInput.frozenAssets).toBe(selected.corpus.providerInput.frozenAssets);
    expect(warm.corpus.providerInput.sourceSet).toBe(selected.corpus.providerInput.sourceSet);
    expect(warm.corpus.providerInput.warmChangedModules?.map((row) => row.path)).toEqual([
      "src/app.tsx",
    ]);
    expect(warm.corpus.providerInput.warmChangedModules?.[0]?.module?.nf).toBe(
      prospective.derived.files[0]!.module.nf,
    );
  });

  test("warm corpus drops prior module overlays before an unselected CSS edit", async () => {
    const adapter = createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: NATIVE,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const before = await concreteFacts({ className: "p-4", includeUnusedCss: true });
    const afterModule = await concreteFacts({ className: "p-4 grid", includeUnusedCss: true });
    const selected = await adapter.select(before, new AbortController().signal);
    if (selected.kind !== "selected" || adapter.warmSelect === undefined)
      throw new Error("style corpus unavailable");
    const first = await adapter.warmSelect(
      {
        before,
        prospective: afterModule,
        acceptedCorpus: selected.corpus,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (first.kind !== "selected") throw new Error(JSON.stringify(first));
    const second = await adapter.warmSelect(
      {
        before: afterModule,
        prospective: afterModule,
        acceptedCorpus: first.corpus,
        changedSourcePaths: ["styles/unused.css"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (second.kind !== "selected") throw new Error(JSON.stringify(second));
    expect(second.corpus.providerInput.warmChangedModules).toBeUndefined();
    expect(
      second.corpus.providerInput.modules.find((module) => module.path === "src/app.tsx")?.nf,
    ).toBe(afterModule.derived.files[0]!.module.nf);
  });

  test("a module-import edit that changes entry reachability rebuilds the cold selection", async () => {
    const adapter = createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: NATIVE,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      preferredModule: "src/App.tsx",
    });
    const shared = [
      {
        path: "src/Z.tsx",
        text: 'import "./z.css";\nexport function Z() { return <div class="p-4" />; }\n',
      },
      { path: "src/a.css", text: ".a { color: red; }\n" },
      { path: "src/z.css", text: ".z { color: blue; }\n" },
    ];
    const before = await derivedFacts([
      {
        path: "src/App.tsx",
        text: 'import "./a.css";\nexport function App() { return <div />; }\n',
      },
      ...shared,
    ]);
    const prospective = await derivedFacts([
      {
        path: "src/App.tsx",
        text: 'import { Z } from "./Z";\nimport "./a.css";\nexport function App() { return <Z />; }\n',
      },
      ...shared,
    ]);
    const selected = await adapter.select(before, new AbortController().signal);
    if (selected.kind !== "selected" || adapter.warmSelect === undefined)
      throw new Error("style corpus unavailable");
    const warm = await adapter.warmSelect(
      {
        before,
        prospective,
        acceptedCorpus: selected.corpus,
        changedSourcePaths: ["src/App.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    if (warm.kind !== "selected") throw new Error(JSON.stringify(warm));
    expect(warm.corpus.selectedCssGraphId).not.toBe(selected.corpus.selectedCssGraphId);
    expect(warm.corpus.providerInput.warmChangedModules).toBeUndefined();
    expect(await selectedCssEntryOrder(prospective)).toEqual(["src/z.css", "src/a.css"]);
  });

  test("an unreferenced asset edit reuses the exact accepted corpus", async () => {
    const adapter = createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: NATIVE,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const before = await concreteFacts({ includeUnusedAsset: true });
    const prospective = await concreteFacts({ includeUnusedAsset: true });
    const selected = await adapter.select(before, new AbortController().signal);
    if (selected.kind !== "selected" || adapter.warmSelect === undefined)
      throw new Error("style corpus unavailable");
    const warm = await adapter.warmSelect(
      {
        before,
        prospective,
        acceptedCorpus: selected.corpus,
        changedSourcePaths: [],
        changedAssetPaths: ["assets/unused.png"],
      },
      new AbortController().signal,
    );
    expect(warm).toEqual({ kind: "selected", corpus: selected.corpus });
    if (warm.kind === "selected") expect(warm.corpus).toBe(selected.corpus);
  });

  test("reachable asset and selected stylesheet edits rebuild the exact cold projection", async () => {
    const adapter = createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: NATIVE,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const before = await concreteFacts();
    const selected = await adapter.select(before, new AbortController().signal);
    if (selected.kind !== "selected" || adapter.warmSelect === undefined)
      throw new Error("style corpus unavailable");
    const changedBytes = new Uint8Array(before.assets.saved[0]!.bytes);
    changedBytes[changedBytes.length - 1] ^= 1;
    const assetFacts = await concreteFacts({ assetBytes: changedBytes });
    const assetWarm = await adapter.warmSelect(
      {
        before,
        prospective: assetFacts,
        acceptedCorpus: selected.corpus,
        changedSourcePaths: [],
        changedAssetPaths: ["assets/logo.png"],
      },
      new AbortController().signal,
    );
    expect(assetWarm.kind).toBe("selected");
    if (assetWarm.kind === "selected") {
      expect(assetWarm.corpus.projectAssetGraphId).not.toBe(selected.corpus.projectAssetGraphId);
    }
    const cssFacts = await concreteFacts({
      css: '@import "tailwindcss";\n.extra { color: red }\n',
    });
    const cssWarm = await adapter.warmSelect(
      {
        before,
        prospective: cssFacts,
        acceptedCorpus: selected.corpus,
        changedSourcePaths: ["styles/app.css"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(cssWarm.kind).toBe("selected");
    if (cssWarm.kind === "selected") {
      expect(cssWarm.corpus.selectedCssGraphId).not.toBe(selected.corpus.selectedCssGraphId);
    }
  });

  test("NF and scanner warm projections preserve their distinct discovery modes", async () => {
    for (const candidateDiscovery of ["nf", "tailwind-scanner"] as const) {
      const before = await concreteFacts({ className: "p-4", candidateDiscovery });
      const prospective = await concreteFacts({ className: "p-4 grid", candidateDiscovery });
      const adapter = createT3fColdStyleCorpusProvider({
        catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        candidateDiscovery,
        provenance: { origin: "session", generationTier: "workspace-author" },
        native: NATIVE,
        admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      });
      const selected = await adapter.select(before, new AbortController().signal);
      if (selected.kind !== "selected" || adapter.warmSelect === undefined)
        throw new Error("style corpus unavailable");
      const warm = await adapter.warmSelect(
        {
          before,
          prospective,
          acceptedCorpus: selected.corpus,
          changedSourcePaths: ["src/app.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      if (warm.kind !== "selected") throw new Error(JSON.stringify(warm));
      expect(warm.corpus.candidateDiscovery).toBe(candidateDiscovery);
      expect(warm.corpus.providerInput.warmChangedModules).toHaveLength(1);
    }
  });

  test("warm successors over the reused corpus equal a cold successor of the same candidate", async () => {
    const native = styleCompileNativeAuthority();
    const adapter = createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "tailwind-scanner",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      preferredModule: "src/App.tsx",
    });
    const styleProviderOf = () =>
      createColdStyleProvider({
        ...createPinnedColdStyleRuntime({
          native,
          admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
          catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        }),
        async loadAccepted() {
          throw new Error("not used");
        },
      });
    const warmProvider = styleProviderOf();
    const signal = new AbortController().signal;
    // A module entry imports and renders that component; a "./x.css" entry is a CSS import.
    const app = (modules: readonly string[], classes = "p-4") =>
      [
        'import "./app.css";',
        ...modules.map((name) =>
          name.startsWith("./") ? `import "${name}";` : `import { ${name} } from "./${name}";`,
        ),
        `export default function App() { return <main class="${classes}">${modules
          .filter((name) => !name.startsWith("./"))
          .map((name) => `<${name} />`)
          .join("")}</main>; }`,
        "",
      ].join("\n");
    const FILL = 'export function Fill() { return <section class="p-4">Fill notes</section>; }\n';
    const CARD = 'export function Card() { return <div class="flex gap-2 rounded">Card</div>; }\n';
    const SHOP =
      'import { Button } from "karst/catalog";\nexport function Shop() { return <Button>Shop</Button>; }\n';
    const KIOSK =
      'import { Button } from "karst/catalog";\nexport function Kiosk() { return <Button>kiosk notes</Button>; }\n';
    const shop = (text: string) => SHOP.replace(">Shop<", `>${text}<`);
    const BASE_CSS = '@import "tailwindcss";\n';
    // Karst keeps every authored theme variable, so only an unused utility leaves an asset unrouted.
    const HERO_CSS = `${BASE_CSS}@utility hero { background-image: url("../assets/hero.png"); }\n`;
    const HERO = [
      {
        path: "assets/hero.png",
        bytes: Uint8Array.from(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
            "base64",
          ),
        ),
      },
    ];
    type Files = Readonly<Record<string, string>>;
    type Assets = readonly { readonly path: string; readonly bytes: Uint8Array }[];
    // From the CSS import move on, App imports card.css right after Card.
    const moved = (classes: string, text: string, kiosk = false): Files => ({
      "src/App.tsx": app(["Card", "./card.css", "Shop", ...(kiosk ? ["Kiosk"] : [])], classes),
      "src/Card.tsx": CARD,
      "src/card.css": ".card { color: red; }\n",
      "src/Shop.tsx": shop(text),
      ...(kiosk ? { "src/Kiosk.tsx": KIOSK } : {}),
    });
    const steps: readonly {
      readonly name: string;
      readonly files: Files;
      readonly assets?: Assets;
      readonly catalogCss?: "compiled";
      /** The corpus is reused: no new selection, only the module overlay. */
      readonly reusesCorpus: boolean;
      /** Additions that add no rule reuse the accepted artifact without Lightning. */
      readonly reusesArtifact?: boolean;
      /** The CSS names an asset route, which carries the compile input id. */
      readonly routed?: boolean;
    }[] = [
      {
        name: "template fill",
        files: { "src/App.tsx": app(["Fill"]), "src/Fill.tsx": FILL },
        reusesCorpus: true,
        reusesArtifact: true,
      },
      { name: "fill removal", files: { "src/App.tsx": app([]) }, reusesCorpus: true },
      {
        name: "class edit",
        files: { "src/App.tsx": app([], "p-4 grid") },
        reusesCorpus: true,
        reusesArtifact: false,
      },
      {
        name: "template first use",
        files: { "src/App.tsx": app(["Card"], "p-4 grid"), "src/Card.tsx": CARD },
        reusesCorpus: true,
        reusesArtifact: false,
      },
      {
        name: "CSS import edit",
        files: {
          "src/App.tsx": app(["Card"], "p-4 grid"),
          "src/Card.tsx": `import "./card.css";\n${CARD}`,
          "src/card.css": ".card { color: red; }\n",
        },
        reusesCorpus: false,
      },
      {
        name: "catalog activation",
        files: {
          "src/App.tsx": app(["Card", "Shop"], "p-4 grid"),
          "src/Card.tsx": `import "./card.css";\n${CARD}`,
          "src/card.css": ".card { color: red; }\n",
          "src/Shop.tsx": SHOP,
        },
        reusesCorpus: false,
      },
      {
        name: "catalog fill",
        files: {
          "src/App.tsx": app(["Card", "Shop", "Kiosk"], "p-4 grid"),
          "src/Card.tsx": `import "./card.css";\n${CARD}`,
          "src/card.css": ".card { color: red; }\n",
          "src/Shop.tsx": SHOP,
          "src/Kiosk.tsx": KIOSK,
        },
        reusesCorpus: true,
        reusesArtifact: true,
      },
      {
        name: "catalog deactivation",
        files: {
          "src/App.tsx": app(["Card"], "p-4 grid"),
          "src/Card.tsx": `import "./card.css";\n${CARD}`,
          "src/card.css": ".card { color: red; }\n",
        },
        reusesCorpus: false,
      },
      {
        name: "CSS import moved into the importer's parent, same order, plus a class",
        files: {
          "src/App.tsx": app(["Card", "./card.css"], "p-4 grid flex-col"),
          "src/Card.tsx": CARD,
          "src/card.css": ".card { color: red; }\n",
        },
        reusesCorpus: true,
        reusesArtifact: false,
      },
      {
        name: "catalog reactivation by two importers",
        files: moved("p-4 grid flex-col", "Shop", true),
        reusesCorpus: false,
      },
      {
        name: "one of two catalog importers removed",
        files: moved("p-4 grid flex-col", "Shop"),
        reusesCorpus: true,
      },
      {
        name: "no-rule edit after the importer removal",
        files: moved("p-4 grid flex-col", "Shop items"),
        reusesCorpus: true,
        reusesArtifact: true,
      },
      {
        name: "asset under an unused utility",
        files: { ...moved("p-4 grid flex-col", "Shop items"), "src/app.css": HERO_CSS },
        assets: HERO,
        reusesCorpus: false,
      },
      {
        name: "no-rule addition beside an unused asset",
        files: { ...moved("p-4 grid flex-col", "Shop items today"), "src/app.css": HERO_CSS },
        assets: HERO,
        reusesCorpus: true,
        reusesArtifact: true,
      },
      {
        name: "class edit that emits an asset route",
        files: {
          ...moved("p-4 grid flex-col hero", "Shop items today"),
          "src/app.css": HERO_CSS,
        },
        assets: HERO,
        reusesCorpus: true,
        reusesArtifact: false,
        routed: true,
      },
      {
        name: "no-rule addition beside an asset route",
        files: {
          ...moved("p-4 grid flex-col hero", "Shop items today here"),
          "src/app.css": HERO_CSS,
        },
        assets: HERO,
        reusesCorpus: true,
        reusesArtifact: false,
        routed: true,
      },
      {
        name: "catalog CSS mode change",
        files: {
          ...moved("p-4 grid flex-col hero", "Shop items today here"),
          "src/app.css": HERO_CSS,
        },
        assets: HERO,
        catalogCss: "compiled",
        reusesCorpus: false,
        routed: true,
      },
    ];
    const factsOf = (files: Files, assets: Assets = [], catalogCss?: "compiled") =>
      derivedFacts(
        Object.entries(files).map(([path, text]) => ({ path, text })),
        assets,
        "tailwind-scanner",
        undefined,
        catalogCss,
      );
    const withBase = (step: Files): Files => ({ "src/app.css": BASE_CSS, ...step });
    let files: Files = withBase({ "src/App.tsx": app([]) });
    let assets: Assets = [];
    let facts = await factsOf(files);
    const opened = await adapter.select(facts, signal);
    if (opened.kind !== "selected") throw new Error(JSON.stringify(opened));
    let corpus = opened.corpus;
    const openedStyle = await warmProvider.prepare(
      { kind: "opening", normalizedProjectRevisionId: normalizedId("step-0"), corpus },
      signal,
    );
    if (openedStyle.kind !== "prepared") throw new Error(JSON.stringify(openedStyle));
    const commit = async (
      prepared: PreparedColdStyleV1,
      label: string,
    ): Promise<AcceptedColdStyleMaterialV1> => {
      const preparedRevisionId = hashCanonicalId("prep3_b3:", E.encode(label));
      const acceptedRevisionId = hashCanonicalId("apr2_b3:", E.encode(label));
      const bound = await warmProvider.bindSettlement(prepared.settlement, preparedRevisionId);
      if (bound.kind !== "bound") throw new Error(JSON.stringify(bound));
      const settled = await warmProvider.settle(bound.value, {
        kind: "committed",
        preparedRevisionId,
        acceptedRevisionId,
      });
      if (settled.kind !== "settled") throw new Error(JSON.stringify(settled));
      return Object.freeze({
        acceptedRevisionId,
        acceptedRecordId: hashCanonicalId("aprr3_b3:", E.encode(label)),
        ...prepared.material,
      });
    };
    let accepted = await commit(openedStyle.value, "step-0");
    for (const [index, step] of steps.entries()) {
      const label = `step-${index + 1}`;
      const stepFiles = withBase(step.files);
      const stepAssets = step.assets ?? [];
      const next = await factsOf(stepFiles, stepAssets, step.catalogCss);
      const changedSourcePaths = [...new Set([...Object.keys(files), ...Object.keys(stepFiles)])]
        .filter((path) => files[path] !== stepFiles[path])
        .sort();
      const changedAssetPaths = [...new Set([...assets, ...stepAssets].map((asset) => asset.path))]
        .filter(
          (path) =>
            assets.find((asset) => asset.path === path)?.bytes !==
            stepAssets.find((asset) => asset.path === path)?.bytes,
        )
        .sort();
      const selected = await adapter.warmSelect!(
        {
          before: facts,
          prospective: next,
          acceptedCorpus: corpus,
          changedSourcePaths,
          changedAssetPaths,
        },
        signal,
      );
      if (selected.kind !== "selected")
        throw new Error(`${step.name}: ${JSON.stringify(selected)}`);
      expect(
        selected.corpus.providerInput.warmChangedModules !== undefined,
        `${step.name} reuses the corpus`,
      ).toBe(step.reusesCorpus);
      const warm = await warmProvider.prepareWarm(
        {
          normalizedProjectRevisionId: normalizedId(label),
          corpus: selected.corpus,
          accepted,
          changedSourcePaths,
          changedAssetPaths,
        },
        signal,
      );
      if (warm.kind !== "prepared") throw new Error(`${step.name}: ${JSON.stringify(warm)}`);
      const coldCorpus = await adapter.select(next, signal);
      if (coldCorpus.kind !== "selected") throw new Error(JSON.stringify(coldCorpus));
      const cold = await styleProviderOf().prepare(
        {
          kind: "ordinary-successor",
          normalizedProjectRevisionId: normalizedId(label),
          corpus: coldCorpus.corpus,
          accepted,
        },
        signal,
      );
      if (cold.kind !== "prepared") throw new Error(`${step.name}: ${JSON.stringify(cold)}`);
      const warmMaterial = warm.value.material;
      const coldMaterial = cold.value.material;
      expect(warmMaterial.epoch, step.name).toEqual(coldMaterial.epoch);
      expect(warmMaterial.accumulator, step.name).toEqual(coldMaterial.accumulator);
      expect(warmMaterial.evidence, step.name).toEqual(coldMaterial.evidence);
      expect(warmMaterial.compileInput, step.name).toEqual(coldMaterial.compileInput);
      // The stylesheet compares as text: a deep equality walks a Uint8Array element by element,
      // about 4 s over these steps' catalog CSS.
      const cssOf = (material: typeof warmMaterial) =>
        new TextDecoder("utf-8", { fatal: true }).decode(material.artifact.css.bytes);
      const withoutCss = (material: typeof warmMaterial) => ({
        ...material.artifact,
        css: { ...material.artifact.css, bytes: undefined },
      });
      expect(cssOf(warmMaterial), step.name).toBe(cssOf(coldMaterial));
      expect(withoutCss(warmMaterial), step.name).toEqual(withoutCss(coldMaterial));
      expect(warmMaterial.safetyCertificate, step.name).toEqual(coldMaterial.safetyCertificate);
      // A reachable asset is emitted whether or not the CSS names its route.
      expect(warmMaterial.artifact.emittedAssets.assets.length, step.name).toBe(stepAssets.length);
      expect(
        new TextDecoder().decode(warmMaterial.artifact.css.bytes).includes("/__karst/style/"),
        step.name,
      ).toBe(step.routed ?? false);
      if (step.reusesArtifact !== undefined) {
        expect(warm.work.candidateAdditions, step.name).toBeGreaterThan(0);
        expect(warm.work.lightningPasses, step.name).toBe(step.reusesArtifact ? 0 : 2);
        expect(warmMaterial.artifact.artifactId === accepted.artifact.artifactId, step.name).toBe(
          step.reusesArtifact,
        );
      }
      accepted = await commit(warm.value, label);
      files = stepFiles;
      assets = stepAssets;
      facts = next;
      corpus = selected.corpus;
    }
  });

  test("the empty starter's ErrorState turns the catalog on; without it a component's edit and its removal equal fresh openings", async () => {
    const shipped = readStarter(
      "empty",
      fileURLToPath(new URL("../../catalog/starters/", import.meta.url)),
    );
    // The starter's root Errored renders the catalog's ErrorState; its entry without the Errored,
    // `provideApp` its one catalog import, is the catalog-off project this test edits.
    const entry = shipped.files.find((file) => file.path === "src/app.tsx")!.content;
    const plainEntry = entry
      .replace("import { ErrorState, provideApp } from", "import { provideApp } from")
      .replace("import { Errored, Show } from", "import { Show } from")
      .replace(/<Router>[\s\S]*<\/Router>/u, "<Router>{(props) => props.children}</Router>");
    expect(plainEntry).not.toMatch(/ErrorState|Errored/u);
    const starter = {
      ...shipped,
      files: shipped.files.map((file) =>
        file.path === "src/app.tsx" ? { ...file, content: plainEntry } : file,
      ),
    };
    const native = styleCompileNativeAuthority();
    const adapter = createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native,
      admitted: CATALOG_THEME_ADMITTED_MANIFEST,
      preferredModule: "src/app.tsx",
    });
    const providerOf = () =>
      createColdStyleProvider({
        ...createPinnedColdStyleRuntime({
          native,
          admitted: CATALOG_THEME_ADMITTED_MANIFEST,
          catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        }),
        async loadAccepted() {
          throw new Error("not used");
        },
      });
    const signal = new AbortController().signal;
    const PAGE = "src/routes/index.tsx";
    const page = (text: string) =>
      Object.freeze(
        starter.files.map((file) =>
          file.path === PAGE ? { path: file.path, text } : { path: file.path, text: file.content },
        ),
      );
    const starterFiles = page(starter.files.find((file) => file.path === PAGE)!.content);
    const factsOf = (files: readonly { path: string; text: string }[]) =>
      derivedFacts(files, [], "nf", starter.routing!);
    const selectedCorpus = async (facts: ColdFactSnapshot) => {
      const selected = await adapter.select(facts, signal);
      if (selected.kind !== "selected") throw new Error(JSON.stringify(selected));
      return selected.corpus;
    };
    const opening = async (files: readonly { path: string; text: string }[], label: string) => {
      const corpus = await selectedCorpus(await factsOf(files));
      const opened = await providerOf().prepare(
        { kind: "opening", normalizedProjectRevisionId: normalizedId(label), corpus },
        signal,
      );
      if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
      return { corpus, material: opened.value.material, settlement: opened.value.settlement };
    };
    const cssOf = (material: PreparedColdStyleV1["material"]) =>
      new TextDecoder("utf-8", { fatal: true }).decode(material.artifact.css.bytes);
    /** The stylesheet, verdict inputs and every style identity; the CSS compares as text. */
    const styleOf = (material: PreparedColdStyleV1["material"]) => ({
      css: cssOf(material),
      epoch: material.epoch,
      accumulator: material.accumulator,
      evidence: material.evidence,
      compileInput: material.compileInput,
      artifact: { ...material.artifact, css: { ...material.artifact.css, bytes: undefined } },
      warnings: material.warnings,
      safetyCertificate: material.safetyCertificate,
    });

    // The starter's only catalog import is `provideApp`: its CSS is the one it has without it.
    const opened = await opening(starterFiles, "starter");
    expect(opened.corpus.catalogActive).toBe(false);
    const shippedFacts = await factsOf(
      shipped.files.map((file) => ({ path: file.path, text: file.content })),
    );
    expect((await selectedCorpus(shippedFacts)).catalogActive).toBe(true);
    const withoutProvide = starterFiles.map((file) =>
      file.path === "src/app.tsx"
        ? {
            path: file.path,
            text: file.text
              .replace('import { provideApp } from "karst/catalog";\n', "")
              .replace("  provideApp(app);\n", ""),
          }
        : file,
    );
    expect(withoutProvide).not.toEqual(starterFiles);
    expect(cssOf((await opening(withoutProvide, "plain")).material)).toBe(cssOf(opened.material));
    /** Whether `css` holds a rule for the plain class `name`. */
    const ruleFor = (css: string, name: string) =>
      new RegExp(`\\.${name}(?![\\w-])`, "u").test(css);
    const catalogOnly = CATALOG_CANDIDATE_STYLE_CONTRACT.candidates.filter(
      (name) => /^[a-z][a-z0-9-]*$/u.test(name) && !ruleFor(cssOf(opened.material), name),
    );
    expect(catalogOnly.length).toBeGreaterThan(100);

    const warmProvider = providerOf();
    const reopened = await warmProvider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: normalizedId("starter"),
        corpus: opened.corpus,
      },
      signal,
    );
    if (reopened.kind !== "prepared") throw new Error(JSON.stringify(reopened));
    let accepted: AcceptedColdStyleMaterialV1 = await (async () => {
      const preparedRevisionId = hashCanonicalId("prep3_b3:", E.encode("starter"));
      const acceptedRevisionId = hashCanonicalId("apr2_b3:", E.encode("starter"));
      const bound = await warmProvider.bindSettlement(
        reopened.value.settlement,
        preparedRevisionId,
      );
      if (bound.kind !== "bound") throw new Error(JSON.stringify(bound));
      await warmProvider.settle(bound.value, {
        kind: "committed",
        preparedRevisionId,
        acceptedRevisionId,
      });
      return Object.freeze({
        acceptedRevisionId,
        acceptedRecordId: hashCanonicalId("aprr3_b3:", E.encode("starter")),
        ...reopened.value.material,
      });
    })();
    let facts = await factsOf(starterFiles);
    let corpus = opened.corpus;
    const counts = new Map<string, number>();
    /** Whether the last edit's selection continued the accepted corpus. */
    let reusedCorpus = false;
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    const edit = async (files: readonly { path: string; text: string }[], label: string) => {
      const next = await factsOf(files);
      const selected = await adapter.warmSelect!(
        {
          before: facts,
          prospective: next,
          acceptedCorpus: corpus,
          changedSourcePaths: [PAGE],
          changedAssetPaths: [],
        },
        signal,
      );
      if (selected.kind !== "selected") throw new Error(JSON.stringify(selected));
      reusedCorpus = selected.corpus.providerInput.warmChangedModules !== undefined;
      counts.clear();
      sink.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      const warm = await warmProvider
        .prepareWarm(
          {
            normalizedProjectRevisionId: normalizedId(label),
            corpus: selected.corpus,
            accepted,
            changedSourcePaths: [PAGE],
            changedAssetPaths: [],
          },
          signal,
        )
        .finally(() => delete sink.__karstWorkSinkV1);
      if (warm.kind !== "prepared") throw new Error(`${label}: ${JSON.stringify(warm)}`);
      // The normalized id is the compared opening's; the accepted ids are this edit's own.
      const preparedRevisionId = hashCanonicalId("prep3_b3:", E.encode(`${label} edit`));
      const acceptedRevisionId = hashCanonicalId("apr2_b3:", E.encode(`${label} edit`));
      const bound = await warmProvider.bindSettlement(warm.value.settlement, preparedRevisionId);
      if (bound.kind !== "bound") throw new Error(JSON.stringify(bound));
      await warmProvider.settle(bound.value, {
        kind: "committed",
        preparedRevisionId,
        acceptedRevisionId,
      });
      accepted = Object.freeze({
        acceptedRevisionId,
        acceptedRecordId: hashCanonicalId("aprr3_b3:", E.encode(`${label} edit`)),
        ...warm.value.material,
      });
      facts = next;
      corpus = selected.corpus;
      return warm.value.material;
    };

    // The page's first catalog component opens the catalog as a fresh opening of that source does.
    const starterPage = starter.files.find((file) => file.path === PAGE)!.content;
    expect(starterPage).toContain(" />");
    const withButton = page(
      `import { Button } from "karst/catalog";\n\n${starterPage.replace(" />", "><Button>Go</Button></main>")}`,
    );
    const buttonWarm = await edit(withButton, "button");
    expect(corpus.catalogActive).toBe(true);
    expect(reusedCorpus).toBe(false);
    expect(counts.get("style-engine.prebuilt-compositions")).toBe(1);
    expect(catalogOnly.filter((name) => ruleFor(cssOf(buttonWarm), name)).length).toBeGreaterThan(
      100,
    );
    expect(styleOf(buttonWarm)).toEqual(styleOf((await opening(withButton, "button")).material));

    // Removing it gives the starter's fresh opening.
    const removedWarm = await edit(starterFiles, "starter");
    expect(corpus.catalogActive).toBe(false);
    expect(reusedCorpus).toBe(false);
    expect(styleOf(removedWarm)).toEqual(styleOf(opened.material));

    // A class-adding edit before any catalog component continues the accepted corpus and runs no
    // prebuilt composition.
    const classed = page(starterPage.replace("min-h-screen", "min-h-screen underline"));
    const classedWarm = await edit(classed, "class");
    expect(reusedCorpus).toBe(true);
    expect(counts.get("style-engine.prebuilt-compositions") ?? 0).toBe(0);
    expect(cssOf(classedWarm)).toContain(".underline");
    expect(styleOf(classedWarm)).toEqual(styleOf((await opening(classed, "class")).material));
  });

  test("passes only the immutable cold fact projection and final normalized id", async () => {
    const selected = corpus();
    const select = vi.fn<ProjectColdStyleCorpusProvider["select"]>(async () => ({
      kind: "selected" as const,
      corpus: selected,
    }));
    const style = styleProvider();
    const exact = normalizedId("exact");
    await createProjectColdStyleProvider({ corpus: { select }, style }).prepare(
      {
        kind: "opening",
        facts: facts(exact),
      },
      new AbortController().signal,
    );
    expect(select).toHaveBeenCalledTimes(1);
    expect(style.prepare).toHaveBeenCalledWith(
      {
        kind: "opening",
        normalizedProjectRevisionId: exact,
        corpus: selected,
      },
      expect.any(AbortSignal),
    );
  });

  test("maps a no-CSS corpus to the style provider's unselected request", async () => {
    const style = styleProvider();
    style.prepare.mockResolvedValueOnce({ kind: "unselected", work: EMPTY_WORK });
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "unselected" };
        },
      },
      style,
    });
    const result = await provider.prepare(
      { kind: "opening", facts: facts() },
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: "unselected", work: EMPTY_WORK });
    expect(style.prepare.mock.calls[0]![0].corpus).toBeNull();
  });

  test("stops on corpus refusal without invoking style preparation", async () => {
    const style = styleProvider();
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return {
            kind: "refused" as const,
            diagnostics: [
              {
                code: "KST_STYLE_DEPENDENCY_MISSING",
                fault: "user" as const,
                message: "missing CSS import",
                repair: { id: "create-style-dependency", params: {} },
              },
            ],
          };
        },
      },
      style,
    });
    const result = await provider.prepare(
      { kind: "opening", facts: facts() },
      new AbortController().signal,
    );
    expect(result.kind).toBe("refused");
    expect(style.prepare).not.toHaveBeenCalled();
  });

  test("stops on corpus cancellation without publishing a style value", async () => {
    const style = styleProvider();
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "cancelled" };
        },
      },
      style,
    });
    const result = await provider.prepare(
      { kind: "opening", facts: facts() },
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: "cancelled", work: EMPTY_WORK });
    expect(style.prepare).not.toHaveBeenCalled();
  });

  test("maps a thrown corpus failure to a coded held outcome", async () => {
    const style = styleProvider();
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          throw new Error("broken graph provider");
        },
      },
      style,
    });
    const result = await provider.prepare(
      { kind: "ordinary-successor", facts: facts() },
      new AbortController().signal,
    );
    expect(result.kind).toBe("held");
    if (result.kind !== "held") throw new Error("expected held");
    expect(result.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      fault: "system",
    });
    expect(style.prepare).not.toHaveBeenCalled();
  });

  test("maps a thrown style preparation failure to a coded system hold", async () => {
    const style = styleProvider();
    style.prepare.mockRejectedValueOnce(new Error("broken style provider"));
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "selected", corpus: corpus() };
        },
      },
      style,
    });
    const result = await provider.prepare(
      { kind: "opening", facts: facts() },
      new AbortController().signal,
    );
    expect(result.kind).toBe("held");
    if (result.kind !== "held") throw new Error("expected held");
    expect(result.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      fault: "system",
    });
  });

  test("maps invalid normalized identity extraction to a coded system hold", async () => {
    const style = styleProvider();
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "selected", corpus: corpus() };
        },
      },
      style,
    });
    const result = await provider.prepare(
      {
        kind: "opening",
        facts: facts("npr2_b3:not-canonical" as `npr2_b3:${string}`),
      },
      new AbortController().signal,
    );
    expect(result.kind).toBe("held");
    expect(style.prepare).not.toHaveBeenCalled();
  });

  test("an already-aborted request performs no corpus or style work", async () => {
    const select = vi.fn<ProjectColdStyleCorpusProvider["select"]>();
    const style = styleProvider();
    const controller = new AbortController();
    controller.abort("cancelled");
    const result = await createProjectColdStyleProvider({ corpus: { select }, style }).prepare(
      {
        kind: "opening",
        facts: facts(),
      },
      controller.signal,
    );
    expect(result).toEqual({ kind: "cancelled", work: EMPTY_WORK });
    expect(select).not.toHaveBeenCalled();
    expect(style.prepare).not.toHaveBeenCalled();
  });

  test("fact recovery rejects a structural style-provider wrapper before it can stage a frontier", async () => {
    const style = styleProvider();
    const select = vi.fn<ProjectColdStyleCorpusProvider["select"]>();
    const provider = createProjectColdStyleProvider({ corpus: { select }, style });
    const result = await provider.recoverFacts(
      {
        facts: facts(),
        occurrence: {
          acceptedRevisionId: hashCanonicalId("apr2_b3:", E.encode("accepted")),
          acceptedRecordId: hashCanonicalId("aprr3_b3:", E.encode("accepted-record")),
          acceptedStyleStateId: hashCanonicalId("ass1_b3:", E.encode("style")),
        },
      },
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      kind: "held",
      diagnostics: [
        { code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN", repair: { id: "report-system-fault" } },
      ],
    });
    expect(isAuthenticProjectColdStyleRecoveryAttemptV1(provider, result)).toBe(true);
    expect(select).not.toHaveBeenCalled();
    expect(style.stageRecovery).not.toHaveBeenCalled();
  });

  test("preparation reuses a staged recovery's corpus and discovery only for its exact facts", async () => {
    const native = styleCompileNativeAuthority();
    const runtime = createPinnedColdStyleRuntime({
      native,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    });
    const discover = vi.fn(runtime.discover);
    let material: AcceptedColdStyleMaterialV1 | undefined;
    const corpora = createT3fColdStyleCorpusProvider({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    const select = vi.fn(corpora.select);
    const provider = createProjectColdStyleProvider({
      corpus: { select },
      style: createColdStyleProvider({
        ...runtime,
        discover,
        loadAccepted: async () => ({ kind: "loaded", material: material! }),
      }),
    });
    const source = (classes: string) => [
      { path: "src/app.css", text: ".p-4 { padding: 1rem; }\n" },
      {
        path: "src/App.tsx",
        text: `import "./app.css";\nexport default function App(){ return <main class="${classes}"/>; }\n`,
      },
    ];
    const signal = new AbortController().signal;
    const recoveredFacts = await derivedFacts(source("p-4"));
    const first = await provider.prepare({ kind: "opening", facts: recoveredFacts }, signal);
    if (first.kind !== "prepared") throw new Error(JSON.stringify(first));
    expect(await provider.discardSettlement(first.style.settlement)).toEqual({ kind: "discarded" });
    const acceptedRevisionId = hashCanonicalId(
      "apr2_b3:",
      E.encode("staged"),
    ) as `apr2_b3:${string}`;
    const acceptedRecordId = hashCanonicalId(
      "aprr3_b3:",
      E.encode("staged"),
    ) as `aprr3_b3:${string}`;
    material = Object.freeze({ acceptedRevisionId, acceptedRecordId, ...first.style.material });
    const stage = await provider.recoverFacts(
      {
        facts: recoveredFacts,
        occurrence: {
          acceptedRevisionId,
          acceptedRecordId,
          acceptedStyleStateId: material.acceptedStyleState.acceptedStyleStateId,
        },
      },
      signal,
    );
    if (stage.kind !== "recovered") throw new Error(JSON.stringify(stage));
    select.mockClear();
    discover.mockClear();
    const successor = (
      facts: ColdFactSnapshot,
      stagedRecovery: StagedColdStyleRecoveryV2 = stage.staged,
    ) =>
      provider.prepare(
        { kind: "ordinary-successor", facts, accepted: material!, stagedRecovery },
        signal,
      );

    const reused = await successor(recoveredFacts);
    if (reused.kind !== "prepared") throw new Error(JSON.stringify(reused));
    expect(select).not.toHaveBeenCalled();
    expect(discover).not.toHaveBeenCalled();
    expect(reused.style.binding).toMatchObject({ candidateAdditions: [] });
    expect(projectColdStylePreparedCorpusV1(provider, reused.style)).toBeDefined();

    // Facts with other sources would silently keep the staged candidates if the token decided.
    const otherFacts = await derivedFacts(source("p-4 grid"));
    const other = await successor(otherFacts);
    if (other.kind !== "prepared") throw new Error(JSON.stringify(other));
    expect(select).toHaveBeenCalledTimes(1);
    expect(select.mock.calls[0]![0]).toBe(otherFacts);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(other.style.binding.candidateAdditions).toEqual(["grid"]);

    // Another facts object with equal content is not the token's: identity decides.
    const equalFacts = await derivedFacts(source("p-4"));
    const equal = await successor(equalFacts);
    if (equal.kind !== "prepared") throw new Error(JSON.stringify(equal));
    expect(select).toHaveBeenCalledTimes(2);
    expect(discover).toHaveBeenCalledTimes(2);

    // A token this provider did not stage is no authority for the staged corpus.
    const cloned = await successor(recoveredFacts, Object.freeze({ ...stage.staged }));
    if (cloned.kind !== "prepared") throw new Error(JSON.stringify(cloned));
    expect(select).toHaveBeenCalledTimes(3);
    expect(discover).toHaveBeenCalledTimes(3);
  });

  test("recovery forwards the exact occurrence, style state, and accepted corpus", async () => {
    const style = styleProvider();
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "unselected" };
        },
      },
      style,
    });
    const acceptedRevisionId = hashCanonicalId(
      "apr2_b3:",
      E.encode("accepted"),
    ) as `apr2_b3:${string}`;
    const acceptedRecordId = hashCanonicalId(
      "aprr3_b3:",
      E.encode("accepted-record"),
    ) as `aprr3_b3:${string}`;
    const acceptedStyleStateId = hashCanonicalId(
      "ass1_b3:",
      E.encode("style"),
    ) as `ass1_b3:${string}`;
    const request = Object.freeze({
      occurrence: Object.freeze({
        acceptedRevisionId,
        acceptedRecordId,
        acceptedStyleStateId,
      }),
      corpus: corpus(),
    }) as unknown as Parameters<ColdStyleProvider["recover"]>[0];
    const result = await provider.recover(request, new AbortController().signal);
    expect(style.recover).toHaveBeenCalledWith(request, expect.any(AbortSignal));
    expect(result).toMatchObject({
      kind: "recovered",
      acceptedRevisionId,
      acceptedRecordId,
      acceptedStyleStateId,
    });
  });

  test("warm preparation starts only from the newest nine accepted corpora", async () => {
    const style = {
      ...styleProvider(),
      prepareWarm: vi.fn(),
    } as unknown as ColdStyleProvider;
    const warmSelect = vi.fn<NonNullable<ProjectColdStyleCorpusProvider["warmSelect"]>>(
      async () => ({ kind: "cancelled" }),
    );
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "unselected" };
        },
        warmSelect,
      },
      style,
    });
    const normalizedProjectRevisionId = normalizedId("warm-bound");
    const before = Object.freeze({
      ...facts(normalizedProjectRevisionId),
      derivationContextId: "b3:context",
    });
    const prospective = Object.freeze({
      ...before,
      impact: Object.freeze({ changedPaths: Object.freeze([]) }),
    });
    const accepted = (index: number) => {
      const occurrence = Object.freeze({
        acceptedRevisionId: hashCanonicalId("apr2_b3:", E.encode(`warm-${index}`)),
        acceptedRecordId: hashCanonicalId("aprr3_b3:", E.encode(`warm-record-${index}`)),
        acceptedStyleStateId: hashCanonicalId("ass1_b3:", E.encode(`warm-style-${index}`)),
      });
      return occurrence;
    };
    for (let index = 0; index < 10; index += 1) {
      const recovered = await provider.recover(
        { occurrence: accepted(index), corpus: corpus() } as unknown as Parameters<
          ColdStyleProvider["recover"]
        >[0],
        new AbortController().signal,
      );
      expect(recovered.kind).toBe("recovered");
    }
    const warm = (index: number) =>
      provider.prepareWarm!(
        {
          before,
          prospective,
          accepted: {
            acceptedRevisionId: accepted(index).acceptedRevisionId,
            acceptedStyleState: {
              acceptedStyleStateId: accepted(index).acceptedStyleStateId,
              normalizedProjectRevisionId,
            },
          },
        } as never,
        new AbortController().signal,
      );
    // The oldest corpus was dropped; the request falls back to a cold preparation.
    await expect(warm(0)).resolves.toMatchObject({
      kind: "cold-required",
      reason: "accepted-style-evidence-missing",
    });
    expect(warmSelect).not.toHaveBeenCalled();
    for (let index = 1; index < 10; index += 1) {
      await expect(warm(index)).resolves.toMatchObject({ kind: "cancelled" });
    }
    expect(warmSelect).toHaveBeenCalledTimes(9);
  });

  test("maps a thrown recovery failure to a coded system hold", async () => {
    const style = styleProvider();
    style.recover.mockRejectedValueOnce(new Error("broken recovery loader"));
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "unselected" };
        },
      },
      style,
    });
    const request = {
      occurrence: {
        acceptedRevisionId: hashCanonicalId("apr2_b3:", E.encode("accepted")),
        acceptedRecordId: hashCanonicalId("aprr3_b3:", E.encode("accepted-record")),
        acceptedStyleStateId: hashCanonicalId("ass1_b3:", E.encode("style")),
      },
      corpus: corpus(),
    } as Parameters<ColdStyleProvider["recover"]>[0];
    const result = await provider.recover(request, new AbortController().signal);
    expect(result.kind).toBe("held");
    if (result.kind !== "held") throw new Error("expected held");
    expect(result.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      fault: "system",
    });
  });

  test("invalid Prepared Revision binding awaits disposal before returning a typed hold", async () => {
    const style = styleProvider();
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "unselected" };
        },
      },
      style,
    });
    const settlement = Object.freeze({
      settlementId: hashCanonicalId("b3:", E.encode("settlement")),
      acceptedStyleStateId: hashCanonicalId("ass1_b3:", E.encode("style")),
      accumulatorId: hashCanonicalId("sca1_b3:", E.encode("accumulator")),
      compileInputId: hashCanonicalId("sci2_b3:", E.encode("compile")),
      artifactId: hashCanonicalId("b3:", E.encode("artifact")),
    }) as Parameters<typeof provider.bindSettlement>[0];
    let release!: () => void;
    const disposal = new Promise<ColdStyleSettlementDiscardAttempt>((resolve) => {
      release = () => resolve({ kind: "discarded" });
    });
    style.discardSettlement.mockReturnValueOnce(disposal);
    let returned = false;
    const pending = Promise.resolve(
      provider.bindSettlement(settlement, Object.freeze({}) as never),
    ).then((value) => {
      returned = true;
      return value;
    });
    await Promise.resolve();
    expect(returned).toBe(false);
    release();
    const result = await pending;
    expect(result.kind).toBe("held");
    if (result.kind !== "held") throw new Error("invalid Prepared Revision bound");
    expect(result.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      repair: { id: "report-system-fault" },
    });
    expect(style.bindSettlement).not.toHaveBeenCalled();
    expect(style.discardSettlement).toHaveBeenCalledWith(settlement);
  });

  test("raw prospective abandonment is forwarded for preparer-join cancellation cleanup", async () => {
    const style = styleProvider();
    style.discardSettlement.mockResolvedValueOnce({ kind: "discarded" });
    const provider = createProjectColdStyleProvider({
      corpus: {
        async select() {
          return { kind: "unselected" };
        },
      },
      style,
    });
    const settlement = Object.freeze({
      settlementId: hashCanonicalId("b3:", E.encode("discard-settlement")),
      acceptedStyleStateId: hashCanonicalId("ass1_b3:", E.encode("discard-style")),
      accumulatorId: hashCanonicalId("sca1_b3:", E.encode("discard-accumulator")),
      compileInputId: hashCanonicalId("sci2_b3:", E.encode("discard-compile")),
      artifactId: hashCanonicalId("b3:", E.encode("discard-artifact")),
    }) as Parameters<typeof provider.discardSettlement>[0];
    await expect(provider.discardSettlement(settlement)).resolves.toEqual({ kind: "discarded" });
    expect(style.discardSettlement).toHaveBeenCalledWith(settlement);
  });
});
