import { describe, expect, test, vi } from "vitest";

const TYPESCRIPT_PARSES = vi.hoisted(() => [] as string[]);
/** The source text of each entry of `TYPESCRIPT_PARSES`. */
const PARSED_TEXTS = vi.hoisted(() => [] as string[]);
/** The texts each `checkKeptProjectNfV1` call parsed. */
const KEPT_CHECK_PARSES = vi.hoisted(() => [] as string[][]);
const PREPROCESSED_SOURCES = vi.hoisted(() => [] as string[]);

vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@typescript/typescript6")>();
  const compiler = new Proxy((actual as unknown as { readonly default: typeof actual }).default, {
    get(target, property, receiver) {
      if (property === "preProcessFile")
        return (...args: Parameters<typeof target.preProcessFile>) => {
          PREPROCESSED_SOURCES.push(args[0]);
          return target.preProcessFile(...args);
        };
      if (property !== "createSourceFile") return Reflect.get(target, property, receiver);
      return (...args: Parameters<typeof target.createSourceFile>) => {
        TYPESCRIPT_PARSES.push(args[0]);
        PARSED_TEXTS.push(args[1]);
        return target.createSourceFile(...args);
      };
    },
  });
  return { ...actual, default: compiler };
});

/** Normalization's parse visits in preparer derivations, by kind and module path. */
const NORMALIZATION_VISITS_SEEN = vi.hoisted(() => [] as { kind: string; path: string }[]);

vi.mock("@karst/nf-transform/project", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/nf-transform/project")>();
  return {
    ...actual,
    checkKeptProjectNfV1(...args: Parameters<typeof actual.checkKeptProjectNfV1>) {
      const start = PARSED_TEXTS.length;
      try {
        return actual.checkKeptProjectNfV1(...args);
      } finally {
        KEPT_CHECK_PARSES.push(PARSED_TEXTS.slice(start));
      }
    },
    normalizeProjectModulesForColdDerivation(
      ...args: Parameters<typeof actual.normalizeProjectModulesForColdDerivation>
    ) {
      const [
        files,
        options,
        observeSourceUnitParse,
        observeAdditionalSourceParse = observeSourceUnitParse,
        fullProjectPaths,
      ] = args;
      return actual.normalizeProjectModulesForColdDerivation(
        files,
        options,
        (path) => {
          NORMALIZATION_VISITS_SEEN.push({ kind: "normalization", path });
          observeSourceUnitParse(path);
        },
        (path) => {
          NORMALIZATION_VISITS_SEEN.push({ kind: "normalization-probe", path });
          observeAdditionalSourceParse(path);
        },
        fullProjectPaths,
      );
    },
  };
});

import { hashCanonicalId } from "@karst/crypto";
import { normalizeSource, sourceContentHash } from "@karst/nf-transform";
import { acceptedProjectRevisionIdV2, sourceCompleteAcceptedTransitionV3 } from "@karst/atlas";
import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import type { SourceUnitChangeV1 } from "../src/project-source-change.js";
import {
  deriveColdSemanticProject,
  normalizedSourceFileForDerivedV1,
  normalizeProjectSourcesForDerive,
} from "../src/project-derive";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
} from "../src/project-revision-preparer.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import {
  deriveProjectOperationsV1,
  type ProjectOperationsServiceV1,
} from "../src/project-template-fill.js";
import { NO_CATALOG_RECORDS_V1, type NormNode } from "@karst/nf-core";
import { applyNfOperationsV1, nfOutcomeWrittenSourcesV1 } from "@karst/nf-transform/nf-operations";

/** Normalization's own parses: the module parse and its validation probes. */
const NORMALIZATION_VISITS: readonly string[] = ["normalization", "normalization-probe"];

describe("source derivation records every actual TypeScript parse", () => {
  test.each([
    ["function spans", "export function countedFunction() { return 1; }"],
    ["new binding probes", "export const countedFreshBinding = 1;"],
    [
      "component contracts",
      "export function CountedCard(props: { label: string }) { return <div>{props.label}</div>; }",
    ],
    [
      "compiled component annotations",
      "export function CountedContract(props: { value: unknown }) { return <div/>; }",
    ],
    [
      "server transport contracts",
      'export async function countedServer(value: string): Promise<string> { "use server"; return value; }',
    ],
    [
      "nested JSX id normalization",
      'const countedRoot = <Stack><Text id="counted-child" label="child" /></Stack>;',
    ],
    ["handler source congruence", "const countedButton = <Button onClick={() => {}} />;"],
    [
      "memo source congruence",
      'import { createSignal } from "solid-js"; const [countedValue, setCountedValue] = createSignal(0); const countedText = <Text label={countedValue() + 1} />;',
    ],
  ])("observes %s under its owning path", async (_description, source) => {
    const path = "app/counted.tsx";
    const observed: string[] = [];
    const kinds = new Set<string>();
    TYPESCRIPT_PARSES.length = 0;
    PREPROCESSED_SOURCES.length = 0;
    const project = await deriveColdSemanticProject([{ path, source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      observeParseVisit: (visit) => {
        expect(observed.length).toBe(TYPESCRIPT_PARSES.length);
        observed.push(visit.path);
        kinds.add(visit.kind);
      },
    });
    expect(project.files).toHaveLength(1);
    expect(PREPROCESSED_SOURCES).toEqual([]);
    expect([...kinds].filter((kind) => !NORMALIZATION_VISITS.includes(kind))).toEqual([]);
    expect(observed.length).toBe(TYPESCRIPT_PARSES.length);
    expect(observed).toEqual(Array.from({ length: TYPESCRIPT_PARSES.length }, () => path));
    expect(TYPESCRIPT_PARSES.length).toBeGreaterThanOrEqual(1);
  });

  test("preserves actual work on malformed-binding refusal and clears its scope", async () => {
    const observed: string[] = [];
    TYPESCRIPT_PARSES.length = 0;
    await expect(
      deriveColdSemanticProject([{ path: "app/refused.ts", source: "const enum = 1;" }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        observeParseVisit: (visit) => observed.push(visit.path),
      }),
    ).rejects.toThrow();
    expect(observed.length).toBe(TYPESCRIPT_PARSES.length);
    expect(observed).toEqual(Array.from({ length: observed.length }, () => "app/refused.ts"));
    const before = observed.length;
    await normalizeSource("export function afterRefusal() { return 1; }", {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    expect(observed).toHaveLength(before);
  });

  test("retains separate observer ownership across asynchronous module derivation", async () => {
    const first: string[] = [];
    const second: string[] = [];
    TYPESCRIPT_PARSES.length = 0;
    await Promise.all([
      deriveColdSemanticProject(
        [{ path: "app/first.tsx", source: "const firstRoot = <Button onClick={() => {}} />;" }],
        {
          catalogRecords: NO_CATALOG_RECORDS_V1,
          observeParseVisit: (visit) => first.push(visit.path),
        },
      ),
      deriveColdSemanticProject(
        [{ path: "app/second.tsx", source: "const secondRoot = <Button onClick={() => {}} />;" }],
        {
          catalogRecords: NO_CATALOG_RECORDS_V1,
          observeParseVisit: (visit) => second.push(visit.path),
        },
      ),
    ]);
    expect(first.length + second.length).toBe(TYPESCRIPT_PARSES.length);
    expect(first).toEqual(Array.from({ length: first.length }, () => "app/first.tsx"));
    expect(second).toEqual(Array.from({ length: second.length }, () => "app/second.tsx"));
  });
});

const E = new TextEncoder();
const SESSION = "project-derivation-work";
const assets = { revision: 1 as const, assets: [] };
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));
const context = resolvedDerivationContextV1({
  revision: 1,
  admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
  ...(Object.fromEntries(
    [
      "parser-compiler",
      "catalog-contracts",
      "import-resolution",
      "correspondence-impact",
      "claim-extraction",
      "authority-input-derivation",
      "preparation-algorithm",
    ].map((kind) => [
      kind.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase()),
      derivationAuthorityV1({
        revision: 1,
        kind: kind as Parameters<typeof derivationAuthorityV1>[0]["kind"],
        components: [
          { revision: 1, name: `${kind}-fixture`, version: "v1", bytes: E.encode(kind) },
        ],
      }),
    ]),
  ) as unknown as Omit<
    Parameters<typeof resolvedDerivationContextV1>[0],
    "revision" | "admissionConfiguration"
  >),
});
const project = (files: Readonly<Record<string, string>>) => ({
  revision: 1 as const,
  files: Object.entries(files)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, text]) => ({ path, kind: "module" as const, bytes: E.encode(text) })),
});

/** An accepted revision of `files` and a preparer recovered at it. */
async function accepted(files: Readonly<Record<string, string>>) {
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: project(files),
      assets,
      derivationContext: context,
    },
    new AbortController().signal,
  );
  const head = {
    sessionId: SESSION,
    walEpoch: "wal",
    seq: 0,
    projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const revision = acceptedProjectRevisionV3({
    revision: 3,
    acceptedRevisionId,
    head,
    admissionConfiguration: context.admissionConfiguration,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: context.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", `${SESSION}-prepared`),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", `${SESSION}-assessment`),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: {
      rosterId: deriveAuthoredSiteRoster(result.facts.derived, head).rosterId,
      lineageWitnessIds: [],
    },
  });
  const material: ColdAcceptedMaterial = {
    accepted: revision,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
  };
  const provider: ColdFactProvider = {
    readCatalogRecords: () => new Map(),
    accepted: () => material.accepted,
    loadAccepted: async () => ({ kind: "loaded", material }),
    loadAcceptedTransitionAuthority: async () => ({
      kind: "loaded",
      authority: {
        accepted: material.accepted,
        transition: sourceCompleteAcceptedTransitionV3({
          revision: 3,
          kind: "opening",
          from: null,
          to: {
            head,
            acceptedRevisionId,
            sourceManifestId: revision.sourceManifestId,
            projectAssetManifestId: revision.projectAssetManifestId,
            normalizedProjectRevisionId: head.projectId,
          },
        }),
      },
    }),
  };
  const preparer = createColdProjectRevisionPreparer(provider);
  const recovered = await preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: revision,
      derivationContext: context,
    },
    "accepted-facts-missing",
    new AbortController().signal,
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  const change = async (changes: Readonly<Record<string, string>>) =>
    ({
      kind: "project-source",
      change: {
        kind: "source-change",
        version: 1,
        basis: {
          revision: 3,
          accepted: { acceptedRevisionId, acceptedRecordId: revision.acceptedRecordId },
          head,
          derivationContextId: context.id,
        },
        changes: await Promise.all(
          Object.entries(changes).map(async ([path, text]) => {
            const prior = material.source.files.find((file) => file.path === path);
            return prior === undefined
              ? { operation: "create-source-unit", path, source: E.encode(text) }
              : {
                  operation: "replace-source-unit",
                  path,
                  expectedContentHash: await sourceContentHash(prior.bytes),
                  source: E.encode(text),
                };
          }),
        ),
      },
      derivationContext: context,
    }) as unknown as PreparationRequest;
  return { facts: result.facts, preparer, change };
}

function resetParses(): void {
  TYPESCRIPT_PARSES.length = 0;
  PARSED_TEXTS.length = 0;
  KEPT_CHECK_PARSES.length = 0;
  PREPROCESSED_SOURCES.length = 0;
  NORMALIZATION_VISITS_SEEN.length = 0;
}

/** Normalization is the only TypeScript parse in derivation. */
describe("preparer derivation parses only to normalize", () => {
  const API = "export function value(): number { return 1; }\n";
  const BARREL = 'export { value } from "./api";\n';
  const MAIN =
    'import { value } from "./barrel";\nexport function App() { return <main>{value()}</main>; }\n';

  test("cold derivation parses each module once, plus normalization's own probes", async () => {
    resetParses();
    const { work } = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: project({ "app/api.ts": API, "app/barrel.ts": BARREL, "app/main.tsx": MAIN }),
        assets,
        derivationContext: context,
      },
      new AbortController().signal,
    );
    expect(PREPROCESSED_SOURCES).toEqual([]);
    expect(
      [...new Set(NORMALIZATION_VISITS_SEEN.map((visit) => visit.kind))].filter(
        (kind) => !NORMALIZATION_VISITS.includes(kind),
      ),
    ).toEqual([]);
    expect(
      NORMALIZATION_VISITS_SEEN.filter((visit) => visit.kind === "normalization").map(
        (visit) => visit.path,
      ),
    ).toEqual(["app/api.ts", "app/barrel.ts", "app/main.tsx"]);
    expect(TYPESCRIPT_PARSES).toHaveLength(NORMALIZATION_VISITS_SEEN.length);
    expect(work.parsedSourceUnits).toBe(NORMALIZATION_VISITS_SEEN.length);
  });

  test("a warm body edit parses the edited module once", { timeout: 120_000 }, async () => {
    const { preparer, change } = await accepted({
      "app/api.ts": API,
      "app/barrel.ts": BARREL,
      "app/main.tsx": MAIN,
    });
    const request = await change({ "app/api.ts": API.replace("return 1", "return 2") });
    resetParses();
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    expect(attempt.work.mode).toBe("warm");
    expect(NORMALIZATION_VISITS_SEEN).toEqual([{ kind: "normalization", path: "app/api.ts" }]);
    expect(TYPESCRIPT_PARSES).toHaveLength(1);
    expect(PREPROCESSED_SOURCES).toEqual([]);
  });

  test(
    "a warm kind change through a barrel parses each re-derived module once",
    { timeout: 120_000 },
    async () => {
      const ordinary =
        "export async function read(value: number): Promise<number> { return value; }\n";
      const data =
        'import { query } from "@solidjs/router";\n' +
        'export const read = query(async (value: number): Promise<number> => { "use server"; return value; }, "read");\n';
      const { preparer, change } = await accepted({
        "app/target.ts": ordinary,
        "app/barrel.ts": 'export { read } from "./target";\n',
        "app/main.ts":
          'import { read } from "./barrel";\nexport function current(): unknown { return read(1); }\n',
      });
      // The target's public contract changes: the barrel and the importer, whose `read` now names a
      // query declaration, are re-derived with it, each parsed once.
      const request = await change({ "app/target.ts": data });
      resetParses();
      const attempt = await preparer.prepare(request, new AbortController().signal);
      expect(attempt.kind).toBe("prepared");
      expect(attempt.work.mode).toBe("warm");
      expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
      expect(
        NORMALIZATION_VISITS_SEEN.filter((visit) => visit.kind === "normalization")
          .map((visit) => visit.path)
          .sort(),
      ).toEqual(["app/barrel.ts", "app/main.ts", "app/target.ts"]);
      expect(
        [...new Set(NORMALIZATION_VISITS_SEEN.map((visit) => visit.kind))].filter(
          (kind) => !NORMALIZATION_VISITS.includes(kind),
        ),
      ).toEqual([]);
      expect(TYPESCRIPT_PARSES).toHaveLength(NORMALIZATION_VISITS_SEEN.length);
      expect(PREPROCESSED_SOURCES).toEqual([]);
    },
  );

  // A `checked` rename of a component 31 modules import (the largest batch): the gate keeps every
  // changed module's NF, so preparation normalizes none of the 32.
  test(
    "a rename over 32 modules keeps every changed module's NF",
    { timeout: 120_000 },
    async () => {
      const files: Record<string, string> = {
        "app/widget.tsx": "export function Widget() {\n  return <section>w</section>;\n}\n",
      };
      for (let page = 1; page <= 31; page += 1)
        files[`app/page-${String(page).padStart(2, "0")}.tsx`] =
          'import { Widget } from "./widget";\n' +
          `export function Page${page}() {\n  return <main><Widget /></main>;\n}\n`;
      const { facts, preparer, change } = await accepted(files);
      const acceptedNorm = {
        files: facts.derived.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: 0,
        rewrites: [],
        classDegrades: [],
      };
      const widget = acceptedNorm.files.find((file) => file.path === "app/widget.tsx")!;
      const outcome = applyNfOperationsV1({
        catalogRecords: NO_CATALOG_RECORDS_V1,
        files: acceptedNorm.files,
        operations: [
          {
            kind: "rename",
            target: {
              kind: "node",
              path: widget.path,
              id: widget.nf.children[0]!.id,
              occurrence: [0],
            },
            name: "Panel",
          },
        ],
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
      expect(outcome.verification).toBe("checked");
      expect(outcome.changed).toHaveLength(32);
      const sources = Object.entries(files).map(([path, source]) => ({ path, source }));
      const written = nfOutcomeWrittenSourcesV1(outcome, sources);
      const edits = Object.fromEntries(outcome.changed.map((row) => [row.path, row.text]));
      const [first, ...rest] = await Promise.all(
        outcome.changed.map(async (row): Promise<SourceUnitChangeV1> => ({
          operation: "replace-source-unit",
          path: row.path,
          expectedContentHash: await sourceContentHash(E.encode(files[row.path]!)),
          source: E.encode(row.text),
        })),
      );
      const filled: Extract<
        Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
        { kind: "applied" }
      > = {
        kind: "applied",
        files: written,
        covered: false,
        unqualified: false,
        libraryPaths: [],
        templates: [],
        modules: [],
        change: {
          kind: "source-change",
          version: 1,
          changes: [first!, ...rest],
        },
        outcome,
      };
      const request = await change(edits);
      resetParses();
      const result = await deriveProjectOperationsV1(
        filled,
        acceptedNorm,
        { nodeBuiltinImports: "refused" },
        (current) => preparer.prepare(request, new AbortController().signal, current),
      );
      expect(result.value.kind).toBe("prepared");
      expect(result.skippedChecks.normalization).toEqual(Object.keys(edits).sort());
      expect(result.skippedChecks.moduleTypeChecks).toEqual([]);
      // Assert mode normalizes the kept batch cold outside preparation; preparation itself does not.
      expect(NORMALIZATION_VISITS_SEEN).toEqual([]);
    },
  );

  // The gate bounds the AST nodes (KST_PROJECT_TOO_LARGE) by each module's recorded count, from the accepted
  // derivation's normalization, or 2 per character for a text without one (the changed module).
  // Within the bound it parses nothing; past it, it parses only the changed module.
  test.each([
    { long: "app/notes.ts", parses: "nothing" },
    { long: "app/main.tsx", parses: "the changed module" },
  ])(
    "a kept batch with 130,000 characters in $long parses $parses",
    { timeout: 120_000 },
    async ({ long }) => {
      const comment = `// ${"n".repeat(130_000)}\n`;
      const files: Record<string, string> = {
        "app/main.tsx": "export function App() {\n  return <main><b>x</b><p>y</p></main>;\n}\n",
        "app/notes.ts": "export const note = 1;\n",
        "app/widget.tsx": "export function Widget() {\n  return <section>w</section>;\n}\n",
      };
      files[long] = comment + files[long]!;
      const { facts, preparer, change } = await accepted(files);
      const acceptedNorm = {
        files: facts.derived.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: 0,
        rewrites: [],
        classDegrades: [],
      };
      const main = acceptedNorm.files.find((file) => file.path === "app/main.tsx")!;
      let paragraph: { id: string; occurrence: number[] } | undefined;
      const visit = (node: NormNode, occurrence: number[]): void => {
        if (node.kind === "Element" && node.atoms[0] === "p")
          paragraph = { id: node.id, occurrence };
        node.children.forEach((child, index) => visit(child, [...occurrence, index]));
      };
      visit(main.nf, []);
      const outcome = applyNfOperationsV1({
        catalogRecords: NO_CATALOG_RECORDS_V1,
        files: acceptedNorm.files,
        operations: [
          { kind: "jsx.remove", target: { kind: "node", path: main.path, ...paragraph! } },
        ],
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
      expect(outcome.verification).toBe("checked");
      const text = outcome.changed[0]!.text;
      const filled: Extract<
        Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
        { kind: "applied" }
      > = {
        kind: "applied",
        files: nfOutcomeWrittenSourcesV1(
          outcome,
          Object.entries(files).map(([path, source]) => ({ path, source })),
        ),
        covered: false,
        unqualified: false,
        libraryPaths: [],
        templates: [],
        modules: [],
        change: {
          kind: "source-change",
          version: 1,
          changes: [
            {
              operation: "replace-source-unit",
              path: main.path,
              expectedContentHash: await sourceContentHash(E.encode(files[main.path]!)),
              source: E.encode(text),
            },
          ],
        },
        outcome,
      };
      const request = await change({ [main.path]: text });
      resetParses();
      // Assert mode normalizes the kept batch again; this test counts the gate's own parses.
      vi.stubEnv("KARST_NF_PARITY", "");
      const result = await deriveProjectOperationsV1(
        filled,
        acceptedNorm,
        { nodeBuiltinImports: "refused" },
        (current) => preparer.prepare(request, new AbortController().signal, current),
      ).finally(() => vi.unstubAllEnvs());
      expect(result.value.kind).toBe("prepared");
      expect(result.skippedChecks.normalization).toEqual([main.path]);
      expect(KEPT_CHECK_PARSES).toEqual([long === main.path ? [text] : []]);
    },
  );

  test("a covered template fill parses nothing", { timeout: 120_000 }, async () => {
    const main = { path: "app/main.tsx", source: "export function App() { return <main />; }\n" };
    const { facts, preparer, change } = await accepted({ [main.path]: main.source });
    const path = "app/Filled.ts";
    const source = "export function filled(): number { return 1; }\n";
    // The installed fill service hands the gate its trusted normal form (built before counting).
    const norm = await normalizeProjectSourcesForDerive([{ path, source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const file = norm.files[0]!;
    const filled: Extract<
      Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
      { kind: "applied" }
    > = {
      kind: "applied",
      // The candidate's complete source, as the fill service returns it.
      files: [main, { path, source }],
      covered: true,
      unqualified: false,
      libraryPaths: [path],
      templates: [],
      modules: [],
      change: {
        kind: "source-change",
        version: 1,
        changes: [{ operation: "create-source-unit", path, source: E.encode(source) }],
      },
      outcome: {
        kind: "applied",
        verification: "trusted",
        files: norm.files,
        changed: [{ path, created: true, file, text: source }],
        operations: [],
        aliases: {},
      },
    };
    const acceptedNorm = {
      files: facts.derived.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: 0,
      rewrites: [],
      classDegrades: [],
    };
    const request = await change({ [path]: source });
    resetParses();
    // NF parity assert mode normalizes the kept fill again; this test counts the product's parses.
    vi.stubEnv("KARST_NF_PARITY", "");
    const result = await deriveProjectOperationsV1(
      filled,
      acceptedNorm,
      { nodeBuiltinImports: "refused" },
      (current) => preparer.prepare(request, new AbortController().signal, current),
    ).finally(() => vi.unstubAllEnvs());
    expect(result.value.kind).toBe("prepared");
    expect(result.skippedChecks.normalization).toEqual([path]);
    expect(NORMALIZATION_VISITS_SEEN).toEqual([]);
    expect(TYPESCRIPT_PARSES).toEqual([]);
    expect(PREPROCESSED_SOURCES).toEqual([]);
  });
});
