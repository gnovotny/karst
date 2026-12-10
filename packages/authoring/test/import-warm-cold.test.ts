/**
 * Warm and cold derivation agree on import facts. A warm
 * successor reuses unchanged modules, so every import fact it keeps must not depend on state the
 * edit changed: a module's extension (spelling) or the content of a module an import routes
 * through (re-export routing). Each case prepares an edit through the warm preparer and compares
 * it with a fresh cold derivation of the same source. The save gate refuses `.ts`/`.tsx` twins.
 */
import { hashCanonicalId } from "@karst/crypto";
import { acceptedProjectRevisionIdV2, sourceCompleteAcceptedTransitionV3 } from "@karst/atlas";
import { buildDeclIndex, resetClosureAnalysisMemoV1 } from "@karst/nf-core";
import { sourceContentHash } from "@karst/nf-transform";
import { describe, expect, it } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import { environmentReadRefusalV1 } from "../src/environment-read-admission.js";
import { projectNormalizationSnapshotV1 } from "../src/project-normalization-restore.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  prepareProjectFactAnalysisSnapshotV1,
  projectFactAnalysisSnapshotV1,
  retainedCurrentOwnerFactsV1,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
  type ColdFactSnapshot,
} from "../src/project-revision-preparer.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { nativeFactRowsV1 } from "./support/native-fact-rows.js";

const E = new TextEncoder();
const SESSION = "import-warm-cold";
const assets = { revision: 1 as const, assets: [] };
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));

type ProjectSource = Parameters<typeof deriveColdProjectFacts>[0]["source"];
const project = (files: Readonly<Record<string, string>>): ProjectSource => ({
  revision: 1,
  files: Object.entries(files)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, text]) => ({ path, kind: "module" as const, bytes: E.encode(text) })),
});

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

const cold = async (files: Readonly<Record<string, string>>) =>
  deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: project(files),
      assets,
      derivationContext: context,
    },
    new AbortController().signal,
  );

async function material(files: Readonly<Record<string, string>>): Promise<ColdAcceptedMaterial> {
  const result = await cold(files);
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
  const roster = deriveAuthoredSiteRoster(result.facts.derived, head);
  const accepted = acceptedProjectRevisionV3({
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
    authoredSites: { rosterId: roster.rosterId, lineageWitnessIds: [] },
  });
  return {
    accepted,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
  };
}

function provider(value: ColdAcceptedMaterial): ColdFactProvider {
  return {
    readCatalogRecords: () => new Map(),
    accepted: () => value.accepted,
    loadAccepted: async () => ({ kind: "loaded", material: value }),
    loadAcceptedTransitionAuthority: async () => ({
      kind: "loaded",
      authority: {
        accepted: value.accepted,
        transition: sourceCompleteAcceptedTransitionV3({
          revision: 3,
          kind: "opening",
          from: null,
          to: {
            head: value.accepted.head,
            acceptedRevisionId: value.accepted.acceptedRevisionId,
            sourceManifestId: value.accepted.sourceManifestId,
            projectAssetManifestId: value.accepted.projectAssetManifestId,
            normalizedProjectRevisionId: value.accepted.normalizedProjectRevisionId,
          },
        }),
      },
    }),
  };
}

const byKey = <V>(entries: Iterable<readonly [string, V]>) =>
  [...entries].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

/**
 * What a module's derivation produced beside its NF: its closure rows, lifted nodes and retained
 * compiled expressions. A warm successor keeps an unchanged importer's derived module, so none of
 * these may depend on a body the importer's contract reads do not cover.
 */
const derivedModules = (facts: ColdFactSnapshot) =>
  Object.fromEntries(
    facts.derived.files.map((file) => [
      file.path,
      {
        admittedClosures: byKey(file.module.admittedClosures.entries()),
        liftedNodes: byKey(
          [...file.module.liftedNodes].map(([key, node]) => [key, node.nf.id] as const),
        ).map(([key, nf]) => `${key} ${nf}`),
        retainedCompiledExpressions: [...(file.module.retainedCompiledExpressions ?? [])]
          .map((node) => node.id)
          .sort(),
      },
    ]),
  );

/**
 * The import facts a warm successor must reproduce: resolutions, diagnostics, manifests, the
 * revision id, and each file's derived module.
 */
const importFacts = (facts: ColdFactSnapshot) => ({
  derivedModules: derivedModules(facts),
  normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
  resolutions: facts.resolutions.map((row) => ({
    sourcePath: row.sourcePath,
    specifier: row.specifier,
    imported: row.imported,
    local: row.local,
    status: row.status,
    targetPath: row.targetPath,
    targetId: row.targetId,
  })),
  diagnostics: facts.diagnostics.map((row) => `${row.code}: ${row.message}`),
  manifests: Object.fromEntries(facts.derived.files.map((file) => [file.path, file.imports])),
  nativeFacts: nativeFactRowsV1(facts.derived),
  dependencies: facts.dependencies,
});

type NormalizationSnapshot = NonNullable<ReturnType<typeof projectNormalizationSnapshotV1>>;

/** The closure analysis parts of the last snapshot {@link restoredNormalization} stored, as text. */
let storedClosureText = "";

/**
 * Restart input that restores `files`' normalization and analysis instead of parsing them;
 * `damage` alters the stored snapshot first.
 */
async function restoredNormalization(
  files: Readonly<Record<string, string>>,
  damage: (snapshot: NormalizationSnapshot) => NormalizationSnapshot = (snapshot) => snapshot,
) {
  const { facts } = await cold(files);
  await prepareProjectFactAnalysisSnapshotV1(facts);
  const snapshot = damage(
    projectNormalizationSnapshotV1(facts.derived, projectFactAnalysisSnapshotV1(facts))!,
  );
  storedClosureText = snapshot.analysis.closureParts
    .map((part) => new TextDecoder().decode(part.bytes))
    .join("\n");
  // The restarted process holds no closure analysis: restore may decode the same NF objects.
  resetClosureAnalysisMemoV1();
  return { restoreNormalization: async () => ({ kind: "loaded" as const, snapshot }) };
}

/**
 * Prepare `changes` (text, or null to remove) warm from an accepted `opening`, and derive the
 * same source cold. A cold derivation that refuses is reported by its diagnostic code. `restore`
 * recovers the opening from its normalization snapshot, as a restart does, parsing no unit;
 * with `damage`, from an altered snapshot, which recovery rejects and derives cold.
 */
async function warmAndCold(
  opening: Readonly<Record<string, string>>,
  changes: Readonly<Record<string, string | null>>,
  options: {
    readonly restore?: boolean;
    readonly damage?: (snapshot: NormalizationSnapshot) => NormalizationSnapshot;
  } = {},
) {
  const initial = await material(opening);
  const preparer = createColdProjectRevisionPreparer(provider(initial));
  const recovered = await preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: initial.accepted,
      derivationContext: context,
    },
    "accepted-facts-missing",
    new AbortController().signal,
    options.restore === true ? await restoredNormalization(opening, options.damage) : undefined,
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  if (options.restore === true && options.damage === undefined)
    expect(recovered.work.parsedSourceUnits).toBe(0);
  if (options.damage !== undefined) expect(recovered.work.analysisSnapshotsRejected).toBe(1);
  // The preparation's own work counters (`authoring.callable-rebind.*`, `nf-core.*`).
  const counts: Record<string, number> = {};
  const slot = globalThis as { __karstWorkSinkV1?: unknown };
  const priorSink = slot.__karstWorkSinkV1;
  slot.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      counts[name] = (counts[name] ?? 0) + amount;
    },
    span() {},
    mark() {},
  };
  const attempt = await preparer
    .prepare(
      {
        kind: "project-source",
        change: {
          kind: "source-change",
          version: 1,
          basis: {
            revision: 3,
            accepted: {
              acceptedRevisionId: initial.accepted.acceptedRevisionId,
              acceptedRecordId: initial.accepted.acceptedRecordId,
            },
            head: initial.accepted.head,
            derivationContextId: context.id,
          },
          changes: await Promise.all(
            Object.entries(changes).map(async ([path, text]) => {
              const prior = initial.source.files.find((file) => file.path === path);
              if (text === null) {
                return {
                  operation: "remove-source-unit",
                  path,
                  expectedContentHash: await sourceContentHash(prior!.bytes),
                };
              }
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
      } as unknown as PreparationRequest,
      new AbortController().signal,
    )
    .finally(() => {
      slot.__karstWorkSinkV1 = priorSink;
    });
  const next = Object.fromEntries(
    Object.entries({ ...opening, ...changes }).flatMap(([path, text]) =>
      text === null ? [] : [[path, text] as const],
    ),
  );
  // A cold derivation reuses no closure analysis, in-process or restored.
  resetClosureAnalysisMemoV1();
  const fresh = await cold(next).then(
    (result) => importFacts(result.facts),
    (error: unknown) =>
      `refused ${(error as { cause?: { code?: string } }).cause?.code ?? String(error)}`,
  );
  const warm =
    attempt.kind === "prepared"
      ? importFacts(attempt.prepared.facts)
      : `${attempt.kind} ${"diagnostics" in attempt ? attempt.diagnostics.map((row) => row.code).join(",") : ""}`;
  return { warm, fresh, attempt, counts };
}

const API = "export const value = 1;\n";
const TWIN = "export const other = 2;\n";
const USE = "export const out = value;\n";

// A project holds at most one of `x.ts` and `x.tsx`:
// both would make an extensionless import of `x` ambiguous and share one module stem.
describe("the save gate refuses .ts / .tsx twins", () => {
  // An explicit importer, an extensionless one, an extensionless re-export, and a side-effect import of the sibling.
  it.each([
    ["an explicit import", { "src/main.ts": `import { value } from "./api.ts";\n${USE}` }],
    ["an extensionless import", { "src/main.ts": `import { value } from "./api";\n${USE}` }],
    [
      "an extensionless re-export",
      {
        "src/main.ts": `import { value } from "./barrel";\n${USE}`,
        "src/barrel.ts": `export { value } from "./api";\n`,
      },
    ],
    ["a side-effect import", { "src/main.ts": `import "./api";\nexport const out = 1;\n` }],
  ])(
    "adding the .tsx twin of a module with %s refuses KST_MODULE_PATH_INVALID module-twin, warm and cold",
    { timeout: 120_000 },
    async (_name, importers) => {
      const { warm, fresh, attempt } = await warmAndCold(
        { ...importers, "src/api.ts": API },
        { "src/api.tsx": TWIN },
      );
      expect(fresh).toBe("refused KST_MODULE_PATH_INVALID");
      expect(warm).toBe("refused KST_MODULE_PATH_INVALID");
      expect("diagnostics" in attempt ? attempt.diagnostics : []).toMatchObject([
        {
          code: "KST_MODULE_PATH_INVALID",
          fault: "user",
          repair: {
            id: "fix-path",
            params: { path: "src/api.tsx", reason: "module-twin", otherPath: "src/api.ts" },
          },
        },
      ]);
    },
  );

  it("a module renamed to its twin in one change is admitted", { timeout: 120_000 }, async () => {
    const { warm, fresh, attempt } = await warmAndCold(
      { "src/main.ts": `import { value } from "./api";\n${USE}`, "src/api.ts": API },
      { "src/api.ts": null, "src/api.tsx": API },
    );
    expect(attempt.kind).toBe("prepared");
    expect(warm).toEqual(fresh);
  });
});

// `<Show>` always renders Solid's control, so an import binding `Show` to anything else would
// never be what the tag renders.
describe("an import named after a platform control", () => {
  it(
    "refuses KST_RESERVED_BINDING_NAME rename-declaration, warm and cold",
    { timeout: 120_000 },
    async () => {
      const { warm, fresh, attempt } = await warmAndCold(
        {
          "src/main.tsx": "export const out = 1;\n",
          "src/ui.tsx": "export function Panel() {\n  return <div />;\n}\n",
        },
        { "src/main.tsx": 'import { Panel as Show } from "./ui";\nexport const out = Show;\n' },
      );
      expect(fresh).toBe("refused KST_RESERVED_BINDING_NAME");
      expect(warm).toBe("refused KST_RESERVED_BINDING_NAME");
      expect("diagnostics" in attempt ? attempt.diagnostics : []).toMatchObject([
        {
          code: "KST_RESERVED_BINDING_NAME",
          fault: "user",
          repair: { id: "rename-declaration", params: { name: "Show" } },
        },
      ]);
    },
  );
});

describe("warm import facts equal cold import facts", () => {
  const ROUTED = {
    "src/main.ts": `import { value } from "./barrel";\n${USE}`,
    "src/barrel.ts": `export { value } from "./api";\n`,
  };
  it(
    "creating the module a barrel re-exports from re-routes its importers",
    { timeout: 120_000 },
    async () => {
      const { warm, fresh, attempt } = await warmAndCold(ROUTED, { "src/api.ts": API });
      expect(warm).toEqual(fresh);
      expect((fresh as { manifests: Record<string, unknown> }).manifests["src/main.ts"]).toEqual([
        { local: "value", imported: "value", specifier: "./api.ts" },
      ]);
      // The barrel's re-export changed target; its one importer's manifest is derived again.
      expect(attempt.work.resolution.importManifestsDerived).toBe(1);
    },
  );

  it(
    "deleting the module a barrel re-exports from re-routes its importers",
    { timeout: 120_000 },
    async () => {
      const { warm, fresh } = await warmAndCold(
        { ...ROUTED, "src/api.ts": API },
        { "src/api.ts": null },
      );
      expect(warm).toEqual(fresh);
    },
  );

  it(
    "an edit that moves a declaration behind a second barrel re-routes transitively",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/main.ts": `import { value } from "./outer";\n${USE}`,
        "src/outer.ts": `export { value } from "./inner";\n`,
        "src/inner.ts": `export const value = 1;\n`,
        "src/api.ts": "export const unrelated = 1;\n",
      };
      const { warm, fresh } = await warmAndCold(opening, {
        "src/inner.ts": `export { value } from "./api";\n`,
        "src/api.ts": API,
      });
      expect(warm).toEqual(fresh);
    },
  );

  // A re-export row binds no local, so it never stands in for the import binding of the same name
  // (here it sorts first and does not resolve).
  it(
    "an import and a re-export of one name from different modules",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/main.ts": `import { value } from "./z";\nexport { value } from "./b";\n${USE}`,
        "src/z.ts": API,
        "src/b.ts": "export const unrelated = 1;\n",
      };
      const { warm, fresh } = await warmAndCold(opening, {
        "src/b.ts": "export const unrelated = 2;\n",
      });
      expect(warm).toEqual(fresh);
      const rows = (
        fresh as {
          resolutions: readonly {
            sourcePath: string;
            imported: string | null;
            local: string | null;
            specifier: string;
            status: string;
          }[];
        }
      ).resolutions.filter((row) => row.sourcePath === "src/main.ts" && row.imported === "value");
      expect(rows).toEqual([
        expect.objectContaining({ specifier: "./b.ts", local: null, status: "missing" }),
        expect.objectContaining({ specifier: "./z.ts", local: "value", status: "resolved" }),
      ]);
    },
  );

  it("an unrelated edit re-derives no import manifest", { timeout: 120_000 }, async () => {
    const opening = {
      ...ROUTED,
      "src/api.ts": API,
      "src/other.ts": "export const unrelated = 1;\n",
    };
    const { warm, fresh, attempt } = await warmAndCold(opening, {
      "src/other.ts": "export const unrelated = 2;\n",
    });
    expect(warm).toEqual(fresh);
    expect(attempt.kind).toBe("prepared");
    expect(attempt.work.resolution.importManifestsDerived).toBe(0);
    // Only the edited module is parsed.
    expect(attempt.work.resolution.resolutionParseUnits).toBe(1);
  });

  // The isolated attempt keeps the prior unit's resolution facts, so an edit that makes a
  // module with no project imports name one goes to the resolution successor, which reuses the
  // attempt's derivation of the module instead of normalizing it again.
  const firstImportCases: ReadonlyArray<readonly [string, string]> = [
    [
      "an import",
      `import { value } from "./api";\nexport function out(): number { return value; }\n`,
    ],
    ["an import() call", `export const load = () => import("./api");\n`],
    ["an import() type", `export type Value = typeof import("./api").value;\n`],
    ["a path reference", `/// <reference path="api.ts" />\nexport const out = 1;\n`],
  ];
  for (const [name, edited] of firstImportCases) {
    it(
      `adding ${name} to a module without project imports parses it once`,
      { timeout: 120_000 },
      async () => {
        const opening = { "src/main.ts": "export const out = 1;\n", "src/api.ts": API };
        const { warm, fresh, attempt } = await warmAndCold(opening, { "src/main.ts": edited });
        expect(typeof fresh).toBe("object");
        expect(warm).toEqual(fresh);
        expect((fresh as ReturnType<typeof importFacts>).resolutions).toContainEqual(
          expect.objectContaining({
            sourcePath: "src/main.ts",
            status: "resolved",
            targetPath: "src/api.ts",
          }),
        );
        expect(attempt.work.resolution.resolutionParseUnits).toBe(1);
      },
    );
  }

  const chain = (files: Readonly<Record<string, string>>) => ({
    "src/main.ts": `import { value } from "./b1";\n${USE}`,
    "src/b1.ts": `export { value } from "./b2";\n`,
    "src/b2.ts": `export { value } from "./api";\n`,
    ...files,
  });
  const chainCases: ReadonlyArray<
    readonly [string, Readonly<Record<string, string>>, Readonly<Record<string, string | null>>]
  > = [
    ["creating the module two barrels re-export from", chain({}), { "src/api.ts": API }],
    [
      "deleting the module two barrels re-export from",
      chain({ "src/api.ts": API }),
      { "src/api.ts": null },
    ],
    [
      "renaming the module two barrels re-export from",
      chain({ "src/api.ts": API }),
      { "src/api.ts": null, "src/api.tsx": API },
    ],
    [
      "renaming the inner barrel of a chain",
      chain({ "src/api.ts": API }),
      { "src/b2.ts": null, "src/b2.tsx": `export { value } from "./api";\n` },
    ],
    [
      "renaming the module an exported alias names",
      {
        "src/main.ts": `import { x } from "./b1";\nexport const out = x;\n`,
        "src/b1.ts": `import { value } from "./api";\nexport const x = value;\n`,
        "src/api.ts": API,
      },
      { "src/api.ts": null, "src/api.tsx": API },
    ],
    [
      "moving the declaration two barrels re-export",
      chain({ "src/api.ts": API }),
      { "src/api.ts": "export const zz = 0;\nexport const value = 1;\n" },
    ],
    [
      "moving the declaration an exported alias names",
      {
        "src/main.ts": `import { x } from "./b1";\nexport const out = x;\n`,
        "src/b1.ts": `import { value } from "./api";\nexport const x = value;\n`,
        "src/api.ts": API,
      },
      { "src/api.ts": "export const zz = 0;\nexport const value = 1;\n" },
    ],
    [
      "creating the module an importer's importer imports",
      {
        "src/main.ts": `import { x } from "./b1";\nexport const out = x;\n`,
        "src/b1.ts": `import { value } from "./api";\nexport const x = 1;\nexport const y = () => value;\n`,
        "src/other.ts": "export const o = 1;\n",
      },
      { "src/api.ts": API },
    ],
  ];
  for (const [name, opening, changes] of chainCases) {
    it(name, { timeout: 120_000 }, async () => {
      const { warm, fresh } = await warmAndCold(opening, changes);
      expect(warm).toEqual(fresh);
    });
  }

  // #1060: the barrel's specifier stops resolving (cold reports KST_UNRESOLVED_IMPORT); the warm retained-callable
  // index must read each import's resolution as the parse-time index does.
  it("renaming a barrel's target to a directory index", { timeout: 120_000 }, async () => {
    const { warm, fresh } = await warmAndCold(
      { ...ROUTED, "src/barrel.ts": `export { value } from "./x";\n`, "src/x.ts": API },
      { "src/x.ts": null, "src/x/index.ts": API },
    );
    expect(warm).toEqual(fresh);
    expect(
      (fresh as { diagnostics: readonly string[] }).diagnostics.some((row) =>
        row.startsWith("KST_UNRESOLVED_IMPORT:"),
      ),
    ).toBe(true);
  });

  // #1061: each module calls the function the previous one exports; the edited module's closure
  // analysis reaches the whole chain through support modules.
  for (const length of [2, 20]) {
    it(`editing the end of a ${length}-module call chain`, { timeout: 120_000 }, async () => {
      const module = (at: number, delta: number) =>
        at === 0
          ? `export function value0(): number { return ${delta}; }\n`
          : `import { value${at - 1} } from "./m${at - 1}";\nexport function value${at}(): number { return value${at - 1}() + ${delta}; }\n`;
      const opening = Object.fromEntries(
        Array.from({ length: length + 1 }, (_, at) => [`src/m${at}.ts`, module(at, 1)]),
      );
      const { warm, fresh } = await warmAndCold(opening, {
        [`src/m${length}.ts`]: module(length, 2),
      });
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
    });
  }

  it(
    "creating the leaf of an exported-alias chain re-derives only the leaf's importer",
    { timeout: 120_000 },
    async () => {
      const length = 8;
      const files: Record<string, string> = {
        "src/main.ts": 'import { a1 } from "./m1";\nexport const out = a1;\n',
      };
      for (let at = 1; at <= length; at += 1) {
        const [next, imported] = at === length ? ["./leaf", "a"] : [`./m${at + 1}`, `a${at + 1}`];
        files[`src/m${at}.ts`] =
          `import { ${imported} } from "${next}";\nexport const a${at} = ${imported};\n`;
      }
      const { warm, fresh, attempt } = await warmAndCold(files, {
        "src/leaf.ts": "export const a = 1;\n",
      });
      expect(warm).toEqual(fresh);
      // The leaf alone, then its importer, whose import target changed. Native facts resolve on
      // read, so the rest of the chain keeps its NF and is not parsed.
      expect(attempt.work.resolution.resolutionParseUnits).toBe(2);
    },
  );

  it("a change along a chain parses no module outside it", { timeout: 120_000 }, async () => {
    const parses = async (extra: Readonly<Record<string, string>>) => {
      const { warm, fresh, attempt } = await warmAndCold(chain({ ...extra }), {
        "src/api.ts": API,
      });
      expect(warm).toEqual(fresh);
      return attempt.work.resolution.resolutionParseUnits;
    };
    // Modules that import and re-export, reaching nothing the change reaches.
    const unrelated = await parses({
      "src/other.ts": `import { z } from "./z";\nexport const o = z;\n`,
      "src/z.ts": "export const z = 1;\n",
      "src/w.ts": `export { q } from "./q";\n`,
      "src/q.ts": "export const q = 1;\n",
    });
    expect(unrelated).toBe(await parses({}));
  });

  // A public contract id is read from NF and includes the module's `"use server"` and
  // reference atoms, so an edit to them alone changes the importers' resolution target ids. A path
  // reference is a resolution row keyed by the target its atom stores, and a lib reference is read
  // lowercase from the atom.
  for (const [name, edited] of [
    ["a lib reference", `/// <reference lib="DOM" />\n${API}`],
    ["a path reference", `/// <reference path="types.ts" />\n${API}`],
  ] as const) {
    it(
      `adding ${name} to an imported module reaches its importer's target id`,
      { timeout: 120_000 },
      async () => {
        const opening = {
          "src/main.ts": `import { value } from "./api";\n${USE}`,
          "src/api.ts": API,
          "src/types.ts": "export type Label = string;\n",
        };
        const { warm, fresh } = await warmAndCold(opening, { "src/api.ts": edited });
        expect(warm).toEqual(fresh);
        const targetOf = (facts: ReturnType<typeof importFacts>) =>
          facts.resolutions.find(
            (row) => row.sourcePath === "src/main.ts" && row.imported === "value",
          )?.targetId;
        expect(targetOf(fresh as ReturnType<typeof importFacts>)).not.toBe(
          targetOf(importFacts((await cold(opening)).facts)),
        );
        const after = (await cold({ ...opening, "src/api.ts": edited })).facts;
        expect(retainedCurrentOwnerFactsV1(after, "src/api.ts")?.libReferenceDirectives).toEqual(
          name === "a lib reference" ? ["dom"] : [],
        );
        if (name === "a path reference") {
          expect((fresh as ReturnType<typeof importFacts>).resolutions).toContainEqual(
            expect.objectContaining({
              sourcePath: "src/api.ts",
              specifier: "./types.ts",
              imported: null,
              status: "resolved",
              targetPath: "src/types.ts",
            }),
          );
        }
      },
    );
  }
  // Route component and preload targets resolve through import bindings: a restored opening's
  // warm successor must refresh their coordinates when the target moves and clear them when its
  // exports go, and a restart from that successor's own snapshot must keep them.
  it.each([
    [
      "named aliases",
      'import { Page as View, load as fetch } from "./target";',
      "View",
      "fetch",
      "",
    ],
    [
      "local aliases",
      'import { Page as View, load as fetch } from "./target";',
      "Alias",
      "loader",
      "const Alias = View; const loader = fetch;",
    ],
    [
      "named barrel",
      'import { Page as View, load as fetch } from "./barrel";',
      "View",
      "fetch",
      "",
    ],
    [
      "shadowed local",
      'import { Page as View, load as fetch } from "./target";',
      "View",
      "fetch",
      "function unused(View: unknown) { return View; }",
    ],
  ])(
    "rebinds route component and preload targets after restored edits: %s",
    { timeout: 120_000 },
    async (_label, imports, component, preload, aliases) => {
      const main =
        'import { defineRoutes } from "@solidjs/router";\n' +
        imports +
        "\n" +
        aliases +
        "\n" +
        "export function App(){ return <main />; }\n" +
        `export const routes = defineRoutes([{ path: "/", component: ${component}, preload: ${preload} }]);`;
      const target =
        "export function Page(){ return <p>one</p>; }\nexport function load(){ return 1; }";
      const opening = {
        "app/main.tsx": main,
        "app/target.tsx": target,
        "app/barrel.ts": 'export { Page, load } from "./target";',
      };
      const moved =
        "\n\n" + target.replace("one", "longer label").replace("return 1", "return 12345");
      for (const next of [moved, "export function Gone(){ return <p>gone</p>; }"]) {
        const { warm, fresh, attempt } = await warmAndCold(
          opening,
          { "app/target.tsx": next },
          { restore: true },
        );
        expect(typeof fresh).toBe("object");
        expect(warm).toEqual(fresh);
        if (next !== moved || attempt.kind !== "prepared") continue;
        const current = attempt.prepared.facts;
        await prepareProjectFactAnalysisSnapshotV1(current);
        const snapshot = projectNormalizationSnapshotV1(
          current.derived,
          projectFactAnalysisSnapshotV1(current),
        )!;
        const restored = await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: project({ ...opening, "app/target.tsx": next }),
            assets,
            derivationContext: context,
            restoredNormalization: { normalized: current.normalized, snapshot },
          },
          new AbortController().signal,
        );
        expect(restored.work.parsedSourceUnits).toBe(0);
        expect(nativeFactRowsV1(restored.facts.derived)).toEqual(
          (fresh as ReturnType<typeof importFacts>).nativeFacts,
        );
      }
    },
  );

  // A bounded parse normalizes one module. It learns which unparsed modules export a name that no
  // import binds, as cold derivation reads them from the whole project. Without them a
  // known package claims the name, or the read is reported as an unresolved reference.
  it(
    "dropping the import of a tag the catalog also names refuses with the project module",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/main.tsx":
          'import { Card } from "./Card";\nexport function App() { return <Card title="x" />; }\n',
        "src/Card.tsx":
          "export function Card(props: { title: string }) { return <section>{props.title}</section>; }\n",
      };
      const edited = { "src/main.tsx": 'export function App() { return <Card title="x" />; }\n' };
      const { attempt } = await warmAndCold(opening, edited);
      // Cold normalization admits the tag; the authored-site roster refuses it.
      const { facts } = await cold({ ...opening, ...edited });
      let coldRefusal: unknown;
      try {
        deriveAuthoredSiteRoster(facts.derived, {
          sessionId: SESSION,
          walEpoch: "wal",
          seq: 0,
          projectId: facts.normalized.revision.normalizedProjectRevisionId,
        });
      } catch (error) {
        coldRefusal = error;
      }
      const refusal = {
        code: "KST_UNRESOLVED_IMPORT",
        fault: "user",
        repair: {
          id: "fix-import",
          params: { name: "Card", candidates: ["./Card#Card"], candidateFile: "src/main.tsx" },
        },
      };
      expect(coldRefusal).toMatchObject(refusal);
      expect(attempt).toMatchObject({ kind: "refused", diagnostics: [refusal] });
    },
  );

  it.each([
    [
      "a JSX child",
      "src/main.tsx",
      'export function App() { return <p>{formatLabel("x")}</p>; }\n',
    ],
    ["a function body", "src/main.ts", 'export function f() { return formatLabel("x"); }\n'],
  ])(
    "an unimported read in %s of a value an unparsed module exports refuses as cold does",
    { timeout: 120_000 },
    async (_label, path, edited) => {
      const opening = {
        [path]: `import { formatLabel } from "./format";\n${edited}`,
        "src/format.ts": "export function formatLabel(s: string) { return s; }\n",
      };
      const { warm, fresh, attempt } = await warmAndCold(opening, { [path]: edited });
      expect(fresh).toBe("refused KST_UNRESOLVED_IMPORT");
      expect(warm).toBe("refused KST_UNRESOLVED_IMPORT");
      expect(attempt).toMatchObject({
        diagnostics: [
          {
            repair: {
              id: "fix-import",
              params: {
                name: "formatLabel",
                candidates: ["./format#formatLabel"],
                candidateFile: path,
              },
            },
          },
        ],
      });
    },
  );
});

// An importer's derived module may hold nothing of an imported function's body that its contract
// read does not cover: a closure calling the function, or a binding of a primitive it returns.
describe("an importer's derived module and an imported function's body", () => {
  const CALLER = `import { fmt } from "./fmt";
export function Page() {
  return <button onClick={() => fmt()}>x</button>;
}
`;
  // Neither body can return a Solid primitive, so `fmt`'s contract is its header and the edit
  // derives `fmt`'s module alone: the page's closure rows must still equal cold.
  const fmt = (body: string, extra = "") => `function other() {
  return "a";
}
function third() {
  return "t";
}
export function fmt() {
${body}
}
${extra}`;
  const BEFORE = `  return "x" + other();`;
  const MOVED = `  const y = third();\n  return "x" + other() + y;`;
  const OWN = `export function Uses() {\n  return <button onClick={() => fmt()}>u</button>;\n}\n`;

  for (const [name, path, extra] of [
    ["a closure calling an imported helper whose body moves a reference", "src/fmt.ts", ""],
    ["the same helper also reached from its own module's closure", "src/fmt.tsx", OWN],
  ] as const) {
    it(name, { timeout: 120_000 }, async () => {
      const { warm, fresh, attempt } = await warmAndCold(
        { "src/page.tsx": CALLER, [path]: fmt(BEFORE, extra) },
        { [path]: fmt(MOVED, extra) },
      );
      expect(attempt.work.parsedSourceUnits).toBe(1);
      expect(warm).toEqual(fresh);
    });
  }

  // Signal detection follows an imported sync helper's return: `pick()(0)` is a native
  // `createSignal` call when `pick` returns the constructor. A module-level binding reaches a
  // closure through the module layer, whose resolution carries that capture decision (`store`), so
  // the page's closure rows show it. (`return createSignal(0)` from a hook is not followed: its
  // return is a call result, not the constructor, at component and module level alike.)
  const MODULE_PAGE = `import { pick } from "./counter";
const [count, setCount] = pick()(0);
export function Page() {
  return <button onClick={() => setCount(count() + 1)}>{count()}</button>;
}
`;
  const SIGNAL = "  return createSignal;";
  const PLAIN = "  return (value: number) => [() => value, (_next: number) => {}];";
  const counter = (
    body: string,
    exported = "export function pick(): any {\n  return inner();\n}",
  ) =>
    `import { createSignal } from "solid-js";\nfunction inner(): any {\n${body}\n}\nfunction make(): any {\n  return inner();\n}\n${exported}\n`;

  it(
    "an importer's closure rows record a helper's signal capture",
    { timeout: 120_000 },
    async () => {
      const rows = async (body: string) =>
        importFacts(
          (await cold({ "src/page.tsx": MODULE_PAGE, "src/counter.ts": counter(body) })).facts,
        ).derivedModules["src/page.tsx"];
      expect(JSON.stringify(await rows(SIGNAL))).toContain('"kind":"store"');
      expect(JSON.stringify(await rows(PLAIN))).not.toContain('"kind":"store"');
    },
  );

  // The helper's contract keeps its body and the private functions it reaches, so an edit that
  // changes what it returns derives the page again, however the helper is spelled.
  for (const [name, exported] of [
    ["a function", "export function pick(): any {\n  return make();\n}"],
    ["a variable", "export const pick = () => make();"],
  ] as const) {
    it(
      `a helper (${name}) whose return stops being a signal constructor re-derives its importer`,
      { timeout: 120_000 },
      async () => {
        const { warm, fresh, attempt } = await warmAndCold(
          { "src/page.tsx": MODULE_PAGE, "src/counter.ts": counter(SIGNAL, exported) },
          { "src/counter.ts": counter(PLAIN, exported) },
        );
        expect(typeof fresh).toBe("object");
        expect(warm).toEqual(fresh);
        expect(attempt.work.parsedSourceUnits).toBe(2);
      },
    );
  }
});

// A function's or component's public contract is its header, so a body edit derives the edited
// module alone, and a header edit derives its importers again; either way warm equals cold.
describe("body and header edits of an imported function or component", () => {
  const button = (body: string, props = "{ label: string }") =>
    `export function Button(props: ${props}) {\n  return <button>{props.label} ${body}</button>;\n}\n`;
  const format = (body: string, params = "label: string") =>
    `export function format(${params}) {\n  return "${body} " + label;\n}\n`;
  const OPENING = {
    "src/button.tsx": button("a"),
    "src/format.ts": format("a"),
    "src/barrel.ts": `export { Button } from "./button";\n`,
    "src/page.tsx": `import { Button } from "./barrel";
import { format } from "./format";
export function Page() {
  return <Button label={format("p")} />;
}
`,
    "src/calls.tsx": `import { Button } from "./button";
import { format } from "./format";
export function Calls() {
  return <div onClick={() => format("c")}>{Button({ label: "c" })}</div>;
}
`,
    "src/data.ts": `import { query } from "@solidjs/router";
import { format } from "./format";
export const getLabel = query(async (label: string) => format(label), "label");
`,
  };

  for (const [name, change] of [
    ["an unannotated function", { "src/format.ts": format("b") }],
    ["a component", { "src/button.tsx": button("b") }],
  ] as const) {
    it(`a body edit of ${name} derives no importer`, { timeout: 120_000 }, async () => {
      const { warm, fresh, attempt } = await warmAndCold(OPENING, change);
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
      expect(attempt.work.parsedSourceUnits).toBe(1);
    });
  }

  for (const [name, change] of [
    ["an unannotated function", { "src/format.ts": format("a", 'label: string, suffix = ""') }],
    ["a component", { "src/button.tsx": button("a", "{ label: string; title?: string }") }],
  ] as const) {
    it(`a header edit of ${name} derives its importers again`, { timeout: 120_000 }, async () => {
      const { warm, fresh, attempt } = await warmAndCold(OPENING, change);
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
      expect(attempt.work.parsedSourceUnits).toBeGreaterThan(1);
    });
  }
});

// A changed public contract re-derives only the importers that read a changed export: one whose
// public summary, existence or default binding differs, or that names such an export of its
// module. A side-effect import reads every export; a `"use server"` change changes every export; a
// re-exporting barrel that reads a changed export re-derives its own importers too. A namespace
// import and `export *` of a project module are refused (KST_IMPORT_EXPORT_FORM_UNSUPPORTED). Each case compares warm with cold; `parsedSourceUnits` counts the edited
// module and the importers derived again.
describe("an importer re-derives only for a changed export it reads", () => {
  const format = (params = "label: string") =>
    `export function format(${params}) {\n  return "a " + label;\n}\n`;
  const SHOUT = `export function shout(label: string) {\n  return label + "!";\n}\n`;
  const reader = (name: string, from: string, read = `${name}("p")`) =>
    `import { ${name} } from "${from}";\nexport function Reader() {\n  return <p>{${read}}</p>;\n}\n`;
  const OPENING = {
    "src/util.ts": `${format()}${SHOUT}`,
    "src/a.tsx": reader("format", "./util"),
    "src/b.tsx": reader("format", "./util"),
  };
  const parsed = async (
    opening: Readonly<Record<string, string>>,
    change: Readonly<Record<string, string>>,
  ) => {
    const { warm, fresh, attempt } = await warmAndCold(opening, change);
    expect(typeof fresh).toBe("object");
    expect(warm).toEqual(fresh);
    return attempt.work.parsedSourceUnits;
  };

  it("an added export derives no importer", { timeout: 120_000 }, async () => {
    const added = `export function title(label: string) {\n  return label.toUpperCase();\n}\n`;
    expect(await parsed(OPENING, { "src/util.ts": `${format()}${SHOUT}${added}` })).toBe(1);
  });

  it("a removed export no importer reads derives no importer", { timeout: 120_000 }, async () => {
    expect(await parsed(OPENING, { "src/util.ts": format() })).toBe(1);
  });

  // Owner preparation refuses the broken import (KST_UNRESOLVED_IMPORT); the facts derive it again.
  it("a removed export an importer reads derives that importer", async () => {
    expect(await parsed(OPENING, { "src/util.ts": SHOUT })).toBe(3);
  });

  it("a header change of a read export derives each importer of it", async () => {
    const edited = `${format('label: string, suffix = ""')}${SHOUT}`;
    expect(await parsed(OPENING, { "src/util.ts": edited })).toBe(3);
  });

  it("a header change of another export derives no importer", { timeout: 120_000 }, async () => {
    const shout = SHOUT.replace("label: string", 'label: string, mark = "!"');
    expect(await parsed(OPENING, { "src/util.ts": `${format()}${shout}` })).toBe(1);
  });

  it("a side-effect import reads every export", { timeout: 120_000 }, async () => {
    const opening = { ...OPENING, "src/effect.ts": `import "./util";\nexport const e = 1;\n` };
    const shout = SHOUT.replace("label: string", 'label: string, mark = "!"');
    expect(await parsed(opening, { "src/util.ts": `${format()}${shout}` })).toBe(2);
  });

  it("a barrel re-derives with its importers only for an export it re-exports", async () => {
    const opening = {
      ...OPENING,
      "src/barrel.ts": `export { format } from "./util";\n`,
      "src/c.tsx": reader("format", "./barrel"),
    };
    const shout = SHOUT.replace("label: string", 'label: string, mark = "!"');
    expect(await parsed(opening, { "src/util.ts": `${format()}${shout}` })).toBe(1);
    // util, a, b, the barrel and c.
    const edited = `${format('label: string, suffix = ""')}${SHOUT}`;
    expect(await parsed(opening, { "src/util.ts": edited })).toBe(5);
  });

  it("a default export is read by its default importers", { timeout: 120_000 }, async () => {
    const card = (props: string, extra = "") =>
      `export default function Card(props: ${props}) {\n  return <h2>{props.title}</h2>;\n}\n${extra}`;
    const opening = {
      "src/card.tsx": card("{ title: string }"),
      "src/page.tsx": `import Card from "./card";\nexport function Page() {\n  return <Card title="t" />;\n}\n`,
    };
    expect(await parsed(opening, { "src/card.tsx": card("{ title: string }", SHOUT) })).toBe(1);
    expect(await parsed(opening, { "src/card.tsx": card("{ title: string; sub?: string }") })).toBe(
      2,
    );
  });

  it("a type export is read by name, and through each signature that names it", async () => {
    const types = (label: string) =>
      `export type Label = ${label};\nexport type Other = number;\nexport function format(label: Label) {\n  return "a " + label;\n}\n`;
    const opening = {
      "src/types.ts": types("string"),
      "src/typed.ts": `import type { Label } from "./types";\nexport const label: Label = "l";\n`,
      "src/a.tsx": reader("format", "./types"),
    };
    expect(
      await parsed(opening, { "src/types.ts": types("string").replace("number", "boolean") }),
    ).toBe(1);
    // `format`'s header names `Label`: both importers derive again.
    expect(await parsed(opening, { "src/types.ts": types("string | number") })).toBe(3);
  });

  it("a private type an exported signature names is read with the signature", async () => {
    const util = (label: string, extra = "") =>
      `type Label = ${label};\n${extra}export function format(label: Label) {\n  return "a " + label;\n}\n`;
    const opening = { "src/util.ts": util("string"), "src/a.tsx": reader("format", "./util") };
    expect(await parsed(opening, { "src/util.ts": util("string | number") })).toBe(2);
    // A private type no exported signature names (the late refusal's shape) reaches no importer.
    expect(
      await parsed(opening, {
        "src/util.ts": util("string", "type Spare = 1;\nexport type Late = Spare;\n"),
      }),
    ).toBe(1);
  });

  it('a "use server" change derives every importer', { timeout: 120_000 }, async () => {
    const api = (directive: string) =>
      `${directive}export async function getTodos(): Promise<string[]> {\n  return [];\n}\nexport async function other(): Promise<number> {\n  return 1;\n}\n`;
    const opening = {
      "src/api.ts": api(""),
      "src/main.ts": `import { query } from "@solidjs/router";\nimport { getTodos } from "./api";\nexport const todos = query(getTodos, "todos");\n`,
    };
    expect(await parsed(opening, { "src/api.ts": api('"use server";\n') })).toBeGreaterThan(1);
  });
});

// A body edit of a module that imports no project module re-analyzes only the closure rows that
// read it: its own, and those of the importers whose rows reach one of its callables. Every other
// row reads only its unchanged contract. Each case compares warm with cold; an edit outside the
// scoped rebind's conditions takes the component rebind or the resolution successor.
describe("a helper body edit rebinds only the rows that reach the helper", () => {
  const format = (body: string, header = "label: string") => `function local(): string {
  return "l";
}
function other(): string {
  return "o";
}
export function heading(${header}): string {
${body}
}
`;
  const BEFORE = `  return "a" + label;`;
  const MOVED = `  return "a" + local() + label;`;
  const rebind = (counts: Readonly<Record<string, number>>) => ({
    scoped: counts["authoring.callable-rebind.scoped"] ?? 0,
    component: counts["authoring.callable-rebind.component"] ?? 0,
    modules: counts["authoring.callable-rebind.modules"] ?? 0,
  });
  const QUIET = `export function Quiet() {\n  return <p>q</p>;\n}\n`;
  const APP = (pages: readonly string[]) =>
    `${pages.map((page) => `import { ${page} } from "./${page.toLowerCase()}";`).join("\n")}
export default function App() {
  return <main>${pages.map((page) => `<${page} />`).join("")}</main>;
}
`;

  for (const [name, opening, change, modules] of [
    [
      "a helper reached from two importers",
      {
        "src/format.ts": format(BEFORE),
        "src/page.tsx": `import { heading } from "./format";
export function Page() {
  return <button onClick={() => heading("p")}>p</button>;
}
`,
        "src/calls.tsx": `import { heading } from "./format";
export function Calls() {
  return <h1>{heading("c")}</h1>;
}
`,
        "src/quiet.tsx": QUIET,
        "src/app.tsx": APP(["Page", "Calls", "Quiet"]),
      },
      { "src/format.ts": format(MOVED) },
      3,
    ],
    [
      "a helper reached through another module's helper",
      {
        "src/format.ts": format(BEFORE),
        "src/x.ts": `import { heading } from "./format";
export function h1(label: string): string {
  return heading(label) + "!";
}
`,
        "src/page.tsx": `import { h1 } from "./x";
export function Page() {
  return <h1>{h1("p")}</h1>;
}
`,
      },
      { "src/format.ts": format(MOVED) },
      3,
    ],
    [
      "a helper body that adds one module-local call and drops another",
      {
        "src/format.ts": format(`  return local() + label;`),
        "src/page.tsx": `import { heading } from "./format";
export function Page() {
  return <h1>{heading("p")}</h1>;
}
`,
      },
      { "src/format.ts": format(`  return other() + label;`) },
      2,
    ],
    [
      "a helper reached only from one page's JSX expression",
      {
        "src/format.ts": format(BEFORE),
        "src/page0.tsx": `import { heading } from "./format";
export function Page0() {
  return <h1>{heading("0")}</h1>;
}
`,
        "src/page1.tsx": `export function Page1() {\n  return <h1>{"title 1"}</h1>;\n}\n`,
        "src/app.tsx": APP(["Page0", "Page1"]),
      },
      { "src/format.ts": format(MOVED) },
      2,
    ],
  ] as const) {
    it(`${name} re-analyzes the reaching rows alone`, { timeout: 120_000 }, async () => {
      const { warm, fresh, attempt, counts } = await warmAndCold(opening, change);
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
      expect(attempt.work.parsedSourceUnits).toBe(1);
      expect(rebind(counts)).toEqual({ scoped: 1, component: 0, modules });
    });
  }

  // A callable reached through a traced value (`api.save()` where `const api = { save: … }`) is
  // reached from a row that lists no callable of the edited module. Rooting only the importers
  // whose rows list one would miss that row's root, so the component rebind runs.
  it(
    "a helper reached through an object literal member takes the component rebind",
    { timeout: 120_000 },
    async () => {
      const { warm, fresh, attempt, counts } = await warmAndCold(
        {
          "src/format.ts": format(BEFORE),
          "src/b.ts": `import { heading } from "./format";
export const api = { save: () => heading("b") };
`,
          "src/page.tsx": `import { api } from "./b";
export function Page() {
  return <button onClick={() => api.save()}>p</button>;
}
`,
        },
        { "src/format.ts": format(MOVED) },
      );
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
      expect(attempt.work.parsedSourceUnits).toBe(1);
      expect(rebind(counts)).toMatchObject({ scoped: 0, component: 1 });
    },
  );

  // Reach the edited module through a barrel, an import cycle among its importers, and a traced
  // value inside a root module: each reaching row lies in a root, so the rebind stays scoped.
  for (const [name, opening, modules] of [
    [
      "a helper reached through a re-export",
      {
        "src/format.ts": format(BEFORE),
        "src/barrel.ts": `export { heading } from "./format";\n`,
        "src/page.tsx": `import { heading } from "./barrel";
export function Page() {
  return <h1>{heading("p")}</h1>;
}
`,
      },
      3,
    ],
    [
      "a helper reached from an import cycle",
      {
        "src/format.ts": format(BEFORE),
        "src/a.tsx": `import { heading } from "./format";
import { twice } from "./b";
export const label = "x";
export function A() {
  return <h1>{heading("a")}{twice()}</h1>;
}
`,
        "src/b.ts": `import { label } from "./a";
export function twice(): string {
  return label + label;
}
`,
      },
      3,
    ],
    [
      "a helper reached through a traced value inside a root module",
      {
        "src/format.ts": format(BEFORE),
        "src/page.tsx": `import { heading } from "./format";
const api = { save: () => heading("t") };
export function Page() {
  return <button onClick={() => api.save()}>{heading("p")}</button>;
}
`,
      },
      2,
    ],
  ] as const) {
    it(`${name} re-analyzes the reaching rows alone`, { timeout: 120_000 }, async () => {
      const { warm, fresh, attempt, counts } = await warmAndCold(opening, {
        "src/format.ts": format(MOVED),
      });
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
      expect(attempt.work.parsedSourceUnits).toBe(1);
      expect(rebind(counts)).toEqual({ scoped: 1, component: 0, modules });
    });
  }

  // A traced chain of two hops (`outer.run()` reaches `api.save()`, which calls the helper) puts a
  // reaching row in a module that is no root; its member sibling changes nothing.
  it(
    "a helper reached through a multi-hop traced chain takes the component rebind",
    { timeout: 120_000 },
    async () => {
      const { warm, fresh, attempt, counts } = await warmAndCold(
        {
          "src/format.ts": format(BEFORE),
          "src/c.ts": `import { heading } from "./format";
export const api = { save: () => heading("c") };
`,
          "src/b.ts": `import { api } from "./c";
export const outer = { run: () => api.save(), idle: () => "i" };
`,
          "src/page.tsx": `import { outer } from "./b";
export function Page() {
  return <button onClick={() => outer.run()}>{outer.idle()}</button>;
}
`,
        },
        { "src/format.ts": format(MOVED) },
      );
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
      expect(attempt.work.parsedSourceUnits).toBe(1);
      expect(rebind(counts)).toMatchObject({ scoped: 0, component: 1 });
    },
  );

  const CHAIN = {
    "src/format.ts": format(BEFORE),
    "src/x.ts": `import { heading } from "./format";
export function h1(label: string): string {
  return heading(label) + "!";
}
`,
    "src/page.tsx": `import { h1 } from "./x";
export function Page() {
  return <h1>{h1("p")}</h1>;
}
`,
  };
  const EXTRA = `export function extra(): string {\n  return "e";\n}\n`;
  for (const [name, opening, change] of [
    [
      "a module that imports a project module",
      CHAIN,
      {
        "src/x.ts": `import { heading } from "./format";
export function h1(label: string): string {
  return heading(label) + "?";
}
`,
      },
    ],
    [
      "an edit that changes a function's header",
      CHAIN,
      { "src/format.ts": format(BEFORE, 'label: string, suffix = ""') },
    ],
    ["an added export", CHAIN, { "src/format.ts": `${format(BEFORE)}${EXTRA}` }],
    [
      "a removed export",
      { ...CHAIN, "src/format.ts": `${format(BEFORE)}${EXTRA}` },
      { "src/format.ts": format(BEFORE) },
    ],
  ] as const) {
    it(`${name} does not take the scoped rebind`, { timeout: 120_000 }, async () => {
      const { warm, fresh, counts } = await warmAndCold(opening, change);
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
      expect(rebind(counts).scoped).toBe(0);
    });
  }
});

// BUGS #1437: an exported `const` handler's body is its public contract, so a body edit
// re-derives each importer that binds it. Before cd59f6119 the importer's capture admission
// followed `onClick={onTap}` into `format.ts`'s body, where a bounded derivation indexes only
// exports, and refused KST_UNRESOLVED_IDENTIFIER warm while cold admitted.
describe("a body edit of an imported handler binding admits warm as cold", () => {
  const FORMAT = (body: string, imports = "") => `${imports}function local(): void {
  console.log("l");
}
const LABEL = "c";
export const onTap = (): void => {
${body}
};
`;
  const PAGE = `import { onTap } from "./format";
export function Page() {
  return <button onClick={onTap}>p</button>;
}
`;
  for (const [name, body, imports] of [
    ["a module-local function call", `  local();`, ""],
    ["a module-local constant read", `  console.log(LABEL);`, ""],
    ["a nested function", `  const inner = () => console.log("i");\n  inner();`, ""],
    ["a module-local import", `  helper();`, `import { helper } from "./helper";\n`],
    ["a literal-only body change", `  console.log("u");`, ""],
  ] as const) {
    it(`the body gains ${name}`, { timeout: 120_000 }, async () => {
      const { warm, fresh } = await warmAndCold(
        {
          "src/format.ts": FORMAT(`  console.log("t");`),
          "src/helper.ts": `export function helper(): void {}\n`,
          "src/page.tsx": PAGE,
        },
        { "src/format.ts": FORMAT(body, imports) },
      );
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
    });
  }

  it("the edit adds the module-local function it calls", { timeout: 120_000 }, async () => {
    const { warm, fresh } = await warmAndCold(
      {
        "src/format.ts": `export const onTap = (): void => {\n  console.log("t");\n};\n`,
        "src/page.tsx": PAGE,
      },
      {
        "src/format.ts": `function local(): void {\n  console.log("l");\n}\nexport const onTap = (): void => {\n  local();\n};\n`,
      },
    );
    expect(typeof fresh).toBe("object");
    expect(warm).toEqual(fresh);
  });
});

/**
 * A restart restores each module's KST_SERVER_FUNCTION_INVALID placement tables and its `process` and
 * `import.meta.env` reads with its normalization unit (`project-normalization-restore.ts`). A save
 * after the restart walks only the modules it changed and joins the stored tables of the others;
 * each case's refusing module is unchanged by the edit. Its verdict and its environment-read
 * refusals (KST_CLIENT_READS_PROCESS, KST_STRICT_MODULE_READS_ENV, read from the whole snapshot as the owner provider reads them)
 * equal a cold derivation's.
 */
describe("placement and environment tables restored at a restart", () => {
  const HELPER =
    'import { find } from "karst/db";\n' +
    'export async function readItems() { return await find({ collection: "items" }); }\n' +
    "export function bridge() { return readItems(); }\n";
  const OPENING = {
    "src/helper.ts": HELPER,
    "src/secret.ts": 'export function secret() { return process.env.SECRET ?? ""; }\n',
    "src/store.ts": 'import { Storage } from "karst/storage";\nexport const bucket = Storage;\n',
    "src/ops.ts":
      'import { bridge } from "./helper";\nimport { secret } from "./secret";\n' +
      'export async function listItems() { "use server"; secret(); return await bridge(); }\n',
    "src/strict.ts":
      '"use server";\n"use interpreter";\n"use strict-profile";\n' +
      'export function read() { return String(import.meta.env.PUBLIC_DOCS ?? ""); }\n',
    "src/App.tsx": "export function App() { return <p>app</p>; }\n",
    "src/other.ts": "export const other = 1;\n",
  };
  // `bridge` reaches `readItems` in its body: the stored reach of the unchanged helper module.
  const CLIENT_READS_HELPER = {
    "src/App.tsx":
      'import { bridge } from "./helper";\n' +
      "export function App() { return <button onClick={() => bridge()}>r</button>; }\n",
  };
  const environmentRefusals = (facts: ColdFactSnapshot) =>
    (
      environmentReadRefusalV1(facts, () =>
        buildDeclIndex(
          facts.derived.files.map((file) => ({
            path: file.path,
            module: file.module.nf,
            imports: file.imports,
          })),
        ),
      ) ?? []
    ).map((row) => ({ code: row.code, file: row.file, params: row.repair?.params }));
  const restartThenEdit = async (
    changes: Readonly<Record<string, string>>,
    damage?: (snapshot: NormalizationSnapshot) => NormalizationSnapshot,
  ) => {
    const result = await warmAndCold(OPENING, changes, {
      restore: true,
      ...(damage === undefined ? {} : { damage }),
    });
    expect(result.warm).toEqual(result.fresh);
    if (typeof result.fresh === "string") return { ...result, environment: undefined };
    if (result.attempt.kind !== "prepared") throw new Error(`warm ${result.attempt.kind}`);
    const environment = environmentRefusals(result.attempt.prepared.facts);
    expect(environment).toEqual(
      environmentRefusals((await cold({ ...OPENING, ...changes })).facts),
    );
    return { ...result, environment };
  };
  const STRICT_REFUSAL = {
    code: "KST_STRICT_MODULE_READS_ENV",
    file: "src/strict.ts",
    params: { modulePath: "src/strict.ts", form: "import.meta.env", declaration: "read" },
  };

  it(
    "an unrelated edit keeps the server-only db helper admitted and walks only the changed module",
    { timeout: 120_000 },
    async () => {
      const { environment, counts } = await restartThenEdit({
        "src/other.ts": "export const other = 2;\n",
      });
      // The unchanged strict module's stored `import.meta.env` read still refuses.
      expect(environment).toEqual([STRICT_REFUSAL]);
      expect(counts["nf.server-placement.reach-modules-derived"] ?? 0).toBeLessThanOrEqual(1);
      expect(counts["nf.server-placement.modules-walked"] ?? 0).toBe(0);
    },
  );

  it(
    "an edit that makes the unchanged db helper client-reached refuses KST_SERVER_FUNCTION_INVALID",
    { timeout: 120_000 },
    async () => {
      expect((await restartThenEdit(CLIENT_READS_HELPER)).warm).toBe(
        "refused KST_SERVER_FUNCTION_INVALID",
      );
    },
  );

  it(
    "an edit that makes the server load the unchanged Storage module refuses KST_SERVER_FUNCTION_INVALID",
    { timeout: 120_000 },
    async () => {
      const { warm } = await restartThenEdit({
        "src/ops.ts":
          'import { bridge } from "./helper";\nimport { bucket } from "./store";\n' +
          'export async function listItems() { "use server"; void bucket; return await bridge(); }\n',
      });
      expect(warm).toBe("refused KST_SERVER_FUNCTION_INVALID");
    },
  );

  it(
    "an edit that calls the unchanged process reader from client code refuses KST_CLIENT_READS_PROCESS",
    { timeout: 120_000 },
    async () => {
      const { environment } = await restartThenEdit({
        "src/App.tsx":
          'import { secret } from "./secret";\nexport function App() { return <p>{secret()}</p>; }\n',
      });
      expect(environment).toEqual([
        STRICT_REFUSAL,
        expect.objectContaining({ code: "KST_CLIENT_READS_PROCESS", file: "src/secret.ts" }),
      ]);
    },
  );

  it(
    "a stored table that does not fit its module is rejected and derived cold",
    { timeout: 120_000 },
    async () => {
      const decoder = new TextDecoder();
      const { warm } = await restartThenEdit(CLIENT_READS_HELPER, (snapshot) => {
        const units = snapshot.units.map((bytes) => JSON.parse(decoder.decode(bytes)));
        const helper = units.find((unit) => unit.sidecar.path === "src/helper.ts");
        helper.tables = { ...helper.tables, reaches: helper.tables.reaches.slice(1) };
        return { ...snapshot, units: units.map((unit) => E.encode(JSON.stringify(unit))) };
      });
      expect(warm).toBe("refused KST_SERVER_FUNCTION_INVALID");
    },
  );
});

// BUGS #1481: a client function reaches a callable in an unchanged module that reads a package
// import. A warm edit derives the edited module alone and takes the reached modules as support, so
// a support module's package imports must bind its free references as they do cold.
describe("a reached callable's package import in an unchanged module", () => {
  const VEC = `import * as THREE from "three";
export function makeVec() {
  return new THREE.Vector2(1, 2);
}
`;
  const MID = `import { makeVec } from "./vec";
export function mid() {
  return makeVec();
}
`;
  const system = (target: string, from: string) => `import { ${target} } from "./${from}";
export function createSystem() {
  return ${target}();
}
`;

  for (const [name, target, from] of [
    ["one hop", "makeVec", "vec"],
    ["two hops", "mid", "mid"],
  ] as const) {
    it(
      `${name}: a comment-only edit of the reaching module is admitted as cold admits it`,
      {
        timeout: 120_000,
      },
      async () => {
        const { warm, fresh } = await warmAndCold(
          { "src/system.ts": system(target, from), "src/mid.ts": MID, "src/vec.ts": VEC },
          { "src/system.ts": `${system(target, from)}// trivial edit\n` },
        );
        expect(typeof fresh).toBe("object");
        expect(warm).toEqual(fresh);
      },
    );
  }

  // The rebind direction: the module holding the package import changes, and the closures that
  // reach it from unchanged modules are analyzed again.
  it(
    "a body edit of the module holding the package import is admitted as cold admits it",
    { timeout: 120_000 },
    async () => {
      const { warm, fresh } = await warmAndCold(
        { "src/system.ts": system("mid", "mid"), "src/mid.ts": MID, "src/vec.ts": VEC },
        { "src/vec.ts": VEC.replace("Vector2(1, 2)", "Vector2(2, 3)") },
      );
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
    },
  );
});

/**
 * A restart stores each module's closure analyses with the analysis snapshot and reads them on the
 * first lookup of one of the module's owners (`closureAnalysisPartV1`). A save after the restart
 * reuses a stored analysis only when the owner's content id, the key and every read it recorded
 * replay. Each case's edit leaves the analysing modules unchanged; its warm result after the
 * restart equals the same save without a restart and a cold derivation.
 */
describe("closure analyses restored at a restart", () => {
  const format = (body: string) =>
    `export function heading(label: string): string {\n${body}\n}\n` +
    'export function local(): string {\n  return "l";\n}\n';
  const PAGE = (name: string) =>
    `import { heading } from "./format";\nexport function ${name}() {\n` +
    `  return <button onClick={() => heading("${name}")}>{heading("t")}</button>;\n}\n`;
  const APP = (pages: readonly string[]) =>
    `${pages.map((page) => `import { ${page} } from "./${page.toLowerCase()}";`).join("\n")}\n` +
    `export default function App() {\n  return <main>${pages.map((page) => `<${page} />`).join("")}</main>;\n}\n`;
  const OPENING = {
    "src/format.ts": format('  return "a" + label;'),
    "src/page.tsx": PAGE("Page"),
    "src/calls.tsx": PAGE("Calls"),
    "src/other.ts": "export const other = 1;\n",
    "src/app.tsx": APP(["Page", "Calls"]),
  };
  const analyzed = (counts: Readonly<Record<string, number>>) =>
    counts["nf-core.closure-analysis.analyzed"] ?? 0;
  // A component whose closures read its module's Solid import facts (a `solid` read).
  const COUNTER = (imports: string, extra = "") =>
    `import { ${imports} } from "solid-js";\n${extra}export function Counter() {\n` +
    "  const [n, setN] = createSignal(0);\n" +
    "  return <button onClick={() => setN(n() + 1)}>{n()}</button>;\n}\n";
  const SOLID_OPENING = {
    "src/counter.tsx": COUNTER("createSignal"),
    "src/app.tsx":
      'import { Counter } from "./counter";\n' +
      "export default function App() {\n  return <main><Counter /></main>;\n}\n",
  };

  // [case, opening, edit, whether the save reuses stored analyses, a read kind they store]
  for (const [name, opening, change, reuses, kind] of [
    // The component rebind analyses the pages' unchanged closures again.
    [
      "an edit to the importing component",
      OPENING,
      { "src/app.tsx": APP(["Calls", "Page"]) },
      true,
      "decl",
    ],
    // Every stored analysis of the same keys read `heading`: its new content id fails the replay.
    [
      "an edit to a declaration a stored analysis read",
      OPENING,
      { "src/format.ts": format("  return local() + label;") },
      false,
      "decl",
    ],
    [
      "a removed module",
      OPENING,
      { "src/calls.tsx": null, "src/app.tsx": APP(["Page"]) },
      true,
      "decl",
    ],
    // `Counter` keeps its content id; its module's Solid facts gain a name another declaration
    // reads (an unread binding is a type binding and adds none), so no stored analysis that read
    // them replays.
    [
      "a change to the Solid import facts a stored analysis read",
      SOLID_OPENING,
      {
        "src/counter.tsx": COUNTER(
          "createMemo, createSignal",
          "export const memo = () => createMemo(() => 1);\n",
        ),
      },
      false,
      "solid",
    ],
  ] as const) {
    it(`${name} after a restart equals the save without one`, { timeout: 120_000 }, async () => {
      const restarted = await warmAndCold(opening, change, { restore: true });
      expect(storedClosureText).toContain(`"${kind}"`);
      const running = await warmAndCold(opening, change);
      expect(restarted.warm).toEqual(restarted.fresh);
      expect(restarted.warm).toEqual(running.warm);
      if (restarted.attempt.kind !== "prepared" || running.attempt.kind !== "prepared")
        throw new Error(`warm ${restarted.attempt.kind} ${running.attempt.kind}`);
      expect(restarted.attempt.prepared.facts.projectFactSnapshotId).toBe(
        running.attempt.prepared.facts.projectFactSnapshotId,
      );
      // The restarted save reads the analysing modules' stored parts and analyses what the
      // running save analyses; it reuses stored analyses where the running one reuses its own.
      expect(restarted.counts["nf-core.closure-analysis.parts-read"]).toBeGreaterThan(0);
      expect(analyzed(restarted.counts)).toBe(analyzed(running.counts));
      expect((restarted.counts["nf-core.closure-analysis.restored"] ?? 0) > 0).toBe(reuses);
    });
  }
});
