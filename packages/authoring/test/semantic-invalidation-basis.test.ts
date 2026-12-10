/**
 * The semantic-invalidation seam runs the application preparer's rules. Each case
 * prepares an edit warm through the application preparer, then advances a basis bound cold over the
 * same accepted NF with the same changed NF: the seam's schedule must equal the preparer's, and
 * the modules it asks `renormalize` for must be exactly the unchanged modules the preparer
 * re-parsed.
 */
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash, type NormFile } from "@karst/nf-transform";
import { declarationLocalNames, moduleStatements, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { acceptedProjectRevisionIdV2, sourceCompleteAcceptedTransitionV3 } from "@karst/atlas";
import { describe, expect, it } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import { normalizedSourceFileForDerivedV1 } from "../src/project-derive.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  observeResolutionInputOperationsV1,
  retainedInvalidationScheduleV1,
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
import {
  bindSemanticInvalidationBasisV1,
  normalizeBoundedForDeriveV1,
  semanticInvalidationSuccessorV1,
  type SemanticBasisAuthorityV1,
} from "../src/semantic-invalidation-basis.js";

const E = new TextEncoder();
const SESSION = "semantic-invalidation-basis";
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

const authority = (basisId: string): SemanticBasisAuthorityV1 => ({
  basisId,
  derivationContextId: context.id,
  importResolution: context.importResolution.authorityId,
});

async function material(files: Readonly<Record<string, string>>): Promise<ColdAcceptedMaterial> {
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

/** The application preparer's warm successor: accepted facts, successor facts and the parsed paths. */
async function preparerSuccessor(
  opening: Readonly<Record<string, string>>,
  changes: Readonly<Record<string, string | null>>,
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
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  const request = {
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
  } as unknown as PreparationRequest;
  const parsed = new Set<string>();
  const attempt = await observeResolutionInputOperationsV1(
    (operation) => {
      if (operation.kind === "source-parsed") parsed.add(operation.path);
    },
    () => preparer.prepare(request, new AbortController().signal),
  );
  if (attempt.kind !== "prepared") {
    throw new Error(
      `warm preparation ${attempt.kind}: ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : [])}`,
    );
  }
  // A cold fallback would re-parse every module: the comparison is with the warm successor.
  expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
  return { before: recovered.recovered[0]!.facts, after: attempt.prepared.facts, parsed };
}

const fileAt = (facts: ColdFactSnapshot, path: string): NormFile | undefined => {
  const file = facts.derived.files.find((candidate) => candidate.path === path);
  return file === undefined ? undefined : normalizedSourceFileForDerivedV1(file);
};

/** Advance a basis bound over `before` with the application successor's NF. */
async function seam(
  before: ColdFactSnapshot,
  after: ColdFactSnapshot,
  changes: Readonly<Record<string, string | null>>,
) {
  const basis = bindSemanticInvalidationBasisV1({
    authority: authority("basis-0"),
    files: before.derived.files.map(normalizedSourceFileForDerivedV1),
  });
  const requests: string[][] = [];
  const successor = await semanticInvalidationSuccessorV1(basis, {
    authority: authority("basis-1"),
    changed: new Map(
      Object.entries(changes).map(
        ([path, text]) => [path, text === null ? null : fileAt(after, path)!] as const,
      ),
    ),
    async renormalize(paths, view) {
      requests.push([...paths]);
      for (const path of paths) expect(view.knownPaths.has(path)).toBe(true);
      return new Map(paths.map((path) => [path, fileAt(after, path)!] as const));
    },
  });
  return { basis, successor, requests };
}

const changedPaths = (changes: Readonly<Record<string, string | null>>) =>
  new Set(Object.keys(changes));

const API = "export function value(): number { return 1; }\n";
const USE = 'import { value } from "./api";\nexport const out = value();\n';

const cases: ReadonlyArray<
  readonly [
    name: string,
    opening: Readonly<Record<string, string>>,
    changes: Readonly<Record<string, string | null>>,
    redriven: readonly string[],
  ]
> = [
  [
    "a body edit behind an annotated return type",
    { "src/api.ts": API, "src/main.ts": USE },
    { "src/api.ts": "export function value(): number { return 2; }\n" },
    [],
  ],
  [
    "an export rename re-derives no importer that reads neither name",
    { "src/api.ts": `${API}export const extra = 1;\n`, "src/main.ts": USE },
    { "src/api.ts": `${API}export const renamed = 1;\n` },
    [],
  ],
  [
    "a changed export re-derives the importers that read it",
    {
      "src/api.ts": `${API}export const extra = 1;\n`,
      "src/main.ts": USE,
      "src/other.ts": 'import { extra } from "./api";\nexport const twice = extra * 2;\n',
    },
    { "src/api.ts": `${API}export const extra = 2;\n` },
    ["src/other.ts"],
  ],
  [
    "a re-export retarget re-routes its importer",
    {
      "src/api.ts": API,
      "src/barrel.ts": 'export { value } from "./api";\n',
      "src/main.ts": 'import { value } from "./barrel";\nexport const out = value();\n',
    },
    {
      "src/api.ts": "export const unrelated = 0;\n",
      "src/other.ts": API,
      "src/barrel.ts": 'export { value } from "./other";\n',
    },
    ["src/main.ts"],
  ],
  [
    "an import target change re-derives the unchanged importer",
    {
      "src/util.ts": "export const util = 1;\n",
      "src/main.ts": 'import { util } from "./util";\nexport const out = util;\n',
    },
    { "src/util.ts": null, "src/util.tsx": "export const util = 2;\n" },
    ["src/main.ts"],
  ],
  [
    "a component's changed declarator type re-derives its importer",
    {
      "src/card.tsx":
        "type Comp<P> = (props: P) => unknown;\nexport const Card: Comp<{ n: number }> = (props) => <i>{props.n}</i>;\n",
      "src/main.tsx": 'import { Card } from "./card";\nexport const out = <Card n={1} />;\n',
    },
    {
      "src/card.tsx":
        "type Comp<P> = (props: P) => unknown;\nexport const Card: Comp<{ n: string }> = (props) => <i>{props.n}</i>;\n",
    },
    ["src/main.tsx"],
  ],
  ["a module removal", { "src/api.ts": API, "src/main.ts": USE }, { "src/main.ts": null }, []],
  [
    "a module addition",
    { "src/api.ts": API, "src/main.ts": USE },
    { "src/extra.ts": 'import { value } from "./api";\nexport const twice = value() * 2;\n' },
    [],
  ],
];

describe("semantic invalidation seam", () => {
  for (const [name, opening, changes, redriven] of cases) {
    it(`schedules ${name} as the application preparer does`, { timeout: 120_000 }, async () => {
      const { before, after, parsed } = await preparerSuccessor(opening, changes);
      const { successor } = await seam(before, after, changes);
      expect(successor.affected).toEqual(retainedInvalidationScheduleV1(after));
      const changed = changedPaths(changes);
      const reparsed = [...parsed].filter((path) => !changed.has(path)).sort();
      expect(reparsed).toEqual(redriven);
      expect(successor.redriven.filter((path) => !changed.has(path))).toEqual(reparsed);
      expect(successor.basis.files.map((file) => file.path)).toEqual(
        after.derived.files.map((file) => file.path),
      );
      for (const file of successor.basis.files)
        expect(file.module.nf).toBe(fileAt(after, file.path)!.nf);
    });
  }

  // A `typeof`-derived type takes its meaning from a value declaration. The schedule is module
  // grain: every transitive importer of an edited module is affected, so the type's users are
  // checked again whether or not the edited value is exported.
  it.each([
    [
      "an exported value another module queries",
      {
        "src/data.ts": 'export const mails = [{ id: "1" }];\n',
        "src/types.ts":
          'import { mails } from "./data";\nexport type Mail = (typeof mails)[number];\n',
        "src/main.ts":
          'import type { Mail } from "./types";\nexport const first: Mail = { id: "2" };\n',
      },
      { "src/data.ts": "export const mails = [{ id: 1 }];\n" },
      ["src/main.ts", "src/types.ts"],
    ],
    [
      "a value a type-only import queries",
      {
        "src/data.ts": 'export const mails = [{ id: "1" }];\n',
        "src/types.ts":
          'import type { mails } from "./data";\nexport type Mail = (typeof mails)[number];\n',
        "src/main.ts":
          'import type { Mail } from "./types";\nexport const first: Mail = { id: "2" };\n',
      },
      { "src/data.ts": "export const mails = [{ id: 1 }];\n" },
      ["src/main.ts", "src/types.ts"],
    ],
    [
      "a value an inline type import queries",
      {
        "src/data.ts": 'export const mails = [{ id: "1" }];\n',
        "src/types.ts":
          'import { type mails } from "./data";\nexport type Mail = (typeof mails)[number];\n',
        "src/main.ts":
          'import type { Mail } from "./types";\nexport const first: Mail = { id: "2" };\n',
      },
      { "src/data.ts": "export const mails = [{ id: 1 }];\n" },
      ["src/main.ts", "src/types.ts"],
    ],
    [
      "a module-private value behind an exported type",
      {
        "src/types.ts":
          'const mails = [{ id: "1" }];\nexport type Mail = (typeof mails)[number];\n',
        "src/main.ts":
          'import type { Mail } from "./types";\nexport const first: Mail = { id: "2" };\n',
      },
      {
        "src/types.ts": "const mails = [{ id: 1 }];\nexport type Mail = (typeof mails)[number];\n",
      },
      ["src/main.ts"],
    ],
  ] as const)(
    "affects the users of a typeof-derived type after an edit to %s",
    { timeout: 120_000 },
    async (_name, opening, changes, dependents) => {
      const { before, after } = await preparerSuccessor(opening, changes);
      const { successor } = await seam(before, after, changes);
      expect(after.impact.affectedPaths).toEqual([...Object.keys(changes), ...dependents].sort());
      expect(successor.affected.map((item) => item.owner)).toEqual(after.impact.affectedPaths);
    },
  );

  it(
    "keeps unchanged modules' basis entries across a successor",
    { timeout: 120_000 },
    async () => {
      const changes = { "src/api.ts": "export function value(): number { return 2; }\n" };
      const { before, after } = await preparerSuccessor(
        { "src/api.ts": API, "src/main.ts": USE },
        changes,
      );
      const { basis, successor, requests } = await seam(before, after, changes);
      expect(requests).toEqual([]);
      expect(successor.basis.files.find((file) => file.path === "src/main.ts")).toBe(
        basis.files.find((file) => file.path === "src/main.ts"),
      );
      expect(successor.basis.authority.basisId).toBe("basis-1");
    },
  );

  it("refuses a basis it did not issue", async () => {
    const forged = { authority: authority("forged"), files: [] };
    await expect(
      semanticInvalidationSuccessorV1(forged, {
        authority: authority("forged-1"),
        changed: new Map(),
        renormalize: async () => new Map(),
      }),
    ).rejects.toThrow(/not issued/u);
  });

  it("normalizes a bounded module as full derivation does", { timeout: 120_000 }, async () => {
    const files = { "src/api.ts": API, "src/main.ts": USE };
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: project(files),
        assets,
        derivationContext: context,
      },
      new AbortController().signal,
    );
    const api = fileAt(cold.facts, "src/api.ts")!;
    const main = [{ path: "src/main.ts", source: USE }];
    const bounded = await normalizeBoundedForDeriveV1(main, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      fullProjectPaths: new Set(Object.keys(files)),
      resolveOutsideImports(path, imports) {
        return {
          rows: imports.flatMap((row) => {
            if (row.target !== api.path) return [];
            const declaration =
              row.imported === null
                ? null
                : moduleStatements(api.nf).find(
                    (node) =>
                      node.exported === true && declarationLocalNames(node).includes(row.imported!),
                  );
            return declaration === undefined
              ? []
              : [
                  {
                    path,
                    imported: row.imported,
                    target: api,
                    targetLocalName: row.imported,
                    declaration,
                  },
                ];
          }),
          support: [api],
        };
      },
      outsideModules: () => [api],
    });
    expect(bounded.files.map((file) => file.path)).toEqual(["src/main.ts"]);
    expect(bounded.files[0]!.nf.id).toBe(fileAt(cold.facts, "src/main.ts")!.nf.id);
  });
});
