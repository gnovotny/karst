/**
 * Warm reclassification of data declarations. A warm admission
 * reclassifies only declarations in changed modules or depending on one: an edit that changes how
 * `query(getTodos)` classifies (its source module gains or loses `"use server"`, directly, through a
 * re-export hop or a `GET(...)` wrapper) re-derives the importer in the same admission, and an
 * unrelated edit checks nothing. Each warm successor equals a cold derivation of the same source
 * and never falls back to cold derivation.
 */
import { hashCanonicalId } from "@karst/crypto";
import { acceptedProjectRevisionIdV2, sourceCompleteAcceptedTransitionV3 } from "@karst/atlas";
import { isDataDeclarationKind, sourceContentHash } from "@karst/nf-transform";
import { moduleStatements } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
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
const SESSION = "native-data-reclassification";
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

/** What a warm successor must reproduce: the normal form (kinds included) and its diagnostics. */
const outcome = (facts: ColdFactSnapshot) => ({
  normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
  kinds: facts.derived.files.flatMap((file) =>
    moduleStatements(file.module.nf)
      .filter((statement) => isDataDeclarationKind(statement.kind))
      .map((statement) => `${file.path} ${statement.kind}`),
  ),
  diagnostics: facts.diagnostics.map((row) => `${row.code}: ${row.message}`),
  nativeFacts: nativeFactRowsV1(facts.derived),
});

const refused = (error: unknown): string =>
  `refused ${(error as { cause?: { code?: string } }).cause?.code ?? String(error)}`;

/** Prepare `changes` warm from an accepted `opening` and derive the same source cold. */
async function warmAndCold(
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
  const attempt = await preparer.prepare(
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
  );
  const next = Object.fromEntries(
    Object.entries({ ...opening, ...changes }).flatMap(([path, text]) =>
      text === null ? [] : [[path, text] as const],
    ),
  );
  const fresh = await cold(next).then((result) => outcome(result.facts), refused);
  const warm =
    attempt.kind === "prepared"
      ? outcome(attempt.prepared.facts)
      : `${attempt.kind} ${"diagnostics" in attempt ? attempt.diagnostics.map((row) => row.code).join(",") : ""}`;
  return { warm, fresh, work: attempt.work };
}

const ROUTER = 'import { query } from "@solidjs/router";\n';
const SERVER_API =
  '"use server";\nexport async function getTodos(): Promise<string[]> { return []; }\n';
const CLIENT_API = "export async function getTodos(): Promise<string[]> { return []; }\n";
const MAIN = `${ROUTER}import { getTodos } from "./api";\nexport const todos = query(getTodos, "todos");\n`;
const VIA_BARREL = `${ROUTER}import { getTodos } from "./barrel";\nexport const todos = query(getTodos, "todos");\n`;
const BARREL = 'export { getTodos } from "./api";\n';
const VIA_GET = `${ROUTER}import { load } from "./get";\nexport const todos = query(load, "todos");\n`;
const GET_MODULE =
  'import { GET } from "@solidjs/web/server-functions";\nimport { getTodos } from "./api";\n' +
  "export const load = GET(getTodos);\n";
/** `export const getTodos = impl`: the public contract id is the same with or without the directive. */
const ALIAS_API =
  "async function impl(): Promise<string[]> { return []; }\nexport const getTodos: () => Promise<string[]> = impl;\n";

const kinds = (value: unknown): readonly string[] => (value as { kinds: readonly string[] }).kinds;

describe("warm data declaration reclassification equals cold derivation", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      Readonly<Record<string, string>>,
      Readonly<Record<string, string>>,
      readonly string[],
    ]
  > = [
    [
      'the source module loses "use server"',
      { "src/main.ts": MAIN, "src/api.ts": SERVER_API },
      { "src/api.ts": CLIENT_API },
      ["src/main.ts RouterClientQueryDecl"],
    ],
    [
      'the source module gains "use server"',
      { "src/main.ts": MAIN, "src/api.ts": CLIENT_API },
      { "src/api.ts": SERVER_API },
      ["src/main.ts RouterServerQueryDecl"],
    ],
    [
      'the source module behind a re-export hop loses "use server"',
      { "src/main.ts": VIA_BARREL, "src/barrel.ts": BARREL, "src/api.ts": SERVER_API },
      { "src/api.ts": CLIENT_API },
      ["src/main.ts RouterClientQueryDecl"],
    ],
    [
      'the source module behind a re-export hop gains "use server"',
      { "src/main.ts": VIA_BARREL, "src/barrel.ts": BARREL, "src/api.ts": CLIENT_API },
      { "src/api.ts": SERVER_API },
      ["src/main.ts RouterServerQueryDecl"],
    ],
    [
      'the module a GET(...) wrapper reads loses "use server"',
      { "src/main.ts": VIA_GET, "src/get.ts": GET_MODULE, "src/api.ts": SERVER_API },
      { "src/api.ts": CLIENT_API },
      ["src/main.ts RouterClientQueryDecl"],
    ],
    [
      'the module a GET(...) wrapper reads gains "use server"',
      { "src/main.ts": VIA_GET, "src/get.ts": GET_MODULE, "src/api.ts": CLIENT_API },
      { "src/api.ts": SERVER_API },
      ["src/main.ts RouterServerQueryDecl"],
    ],
    [
      'an exported alias\'s module gains "use server"',
      { "src/main.ts": MAIN, "src/api.ts": ALIAS_API },
      { "src/api.ts": `"use server";\n${ALIAS_API}` },
      ["src/main.ts RouterServerQueryDecl"],
    ],
    [
      'an exported alias\'s module loses "use server"',
      { "src/main.ts": MAIN, "src/api.ts": `"use server";\n${ALIAS_API}` },
      { "src/api.ts": ALIAS_API },
      ["src/main.ts RouterClientQueryDecl"],
    ],
  ];
  for (const [name, opening, changes, expected] of cases) {
    it(name, { timeout: 120_000 }, async () => {
      const { warm, fresh, work } = await warmAndCold(opening, changes);
      expect(kinds(fresh)).toEqual(expected);
      expect(warm).toEqual(fresh);
      expect(work.resolution.resolutionFallbacks).toBe(0);
    });
  }

  // An importer's import resolution changes with the module it names (deleted, created, moved, or
  // losing the imported name); its NF and its classification read the change in the same admission.
  const MID = 'import { getTodos as g } from "./api";\nexport const fetchTodos = g;\n';
  const VIA_MID = `${ROUTER}import { fetchTodos } from "./mid";\nexport const todos = query(fetchTodos, "todos");\n`;
  const resolutionCases: ReadonlyArray<
    readonly [
      string,
      Readonly<Record<string, string>>,
      Readonly<Record<string, string | null>>,
      readonly string[],
    ]
  > = [
    [
      "the server module behind a const alias is deleted",
      { "src/main.ts": VIA_MID, "src/mid.ts": MID, "src/api.ts": SERVER_API },
      { "src/api.ts": null },
      ["src/main.ts RouterClientQueryDecl"],
    ],
    [
      "the server module behind a const alias is created",
      { "src/main.ts": VIA_MID, "src/mid.ts": MID },
      { "src/api.ts": SERVER_API },
      ["src/main.ts RouterServerQueryDecl"],
    ],
    [
      "the server module a GET(...) wrapper reads is created",
      { "src/main.ts": VIA_GET, "src/get.ts": GET_MODULE },
      { "src/api.ts": SERVER_API },
      ["src/main.ts RouterServerQueryDecl"],
    ],
    [
      "the server module a GET(...) wrapper reads is deleted",
      { "src/main.ts": VIA_GET, "src/get.ts": GET_MODULE, "src/api.ts": SERVER_API },
      { "src/api.ts": null },
      ["src/main.ts RouterClientQueryDecl"],
    ],
    [
      "the server module behind a const alias moves to a directory index",
      { "src/main.ts": VIA_MID, "src/mid.ts": MID, "src/api.ts": SERVER_API },
      { "src/api.ts": null, "src/api/index.ts": SERVER_API },
      ["src/main.ts RouterClientQueryDecl"],
    ],
    [
      "the server module behind a const alias stops exporting the name",
      { "src/main.ts": VIA_MID, "src/mid.ts": MID, "src/api.ts": SERVER_API },
      { "src/api.ts": SERVER_API.replace("getTodos", "listTodos") },
      ["src/main.ts RouterClientQueryDecl"],
    ],
    [
      "the server module behind a const alias stops exporting the name while the importer is edited",
      { "src/main.ts": VIA_MID, "src/mid.ts": MID, "src/api.ts": SERVER_API },
      {
        "src/api.ts": SERVER_API.replace("getTodos", "listTodos"),
        "src/main.ts": `${VIA_MID}export const more = 1;\n`,
      },
      ["src/main.ts RouterClientQueryDecl"],
    ],
  ];
  for (const [name, opening, changes, expected] of resolutionCases) {
    it(name, { timeout: 120_000 }, async () => {
      const { warm, fresh, work } = await warmAndCold(opening, changes);
      expect(kinds(fresh)).toEqual(expected);
      expect(warm).toEqual(fresh);
      expect(work.resolution.resolutionFallbacks).toBe(0);
    });
  }

  it(
    "an edit of a module that queries through a GET(...) wrapper",
    { timeout: 120_000 },
    async () => {
      const { warm, fresh, work } = await warmAndCold(
        { "src/main.ts": VIA_GET, "src/get.ts": GET_MODULE, "src/api.ts": SERVER_API },
        { "src/main.ts": `${VIA_GET}export const more = 1;\n` },
      );
      expect(kinds(fresh)).toEqual(["src/main.ts RouterServerQueryDecl"]);
      expect(warm).toEqual(fresh);
      expect(work.resolution.resolutionFallbacks).toBe(0);
    },
  );

  it("an edit to an unrelated module reclassifies nothing", { timeout: 120_000 }, async () => {
    const { warm, fresh, work } = await warmAndCold(
      {
        "src/main.ts": MAIN,
        "src/api.ts": SERVER_API,
        "src/other.ts": "export const other = 1;\n",
      },
      { "src/other.ts": "export const other = 2;\n" },
    );
    expect(warm).toEqual(fresh);
    expect(work.resolution.resolutionFallbacks).toBe(0);
    expect(work.resolution.dataReclassificationChecks).toBe(0);
    expect(work.resolution.resolutionParseUnits).toBe(1);
  });

  it("a body edit of the source module reclassifies nothing", { timeout: 120_000 }, async () => {
    const { warm, fresh, work } = await warmAndCold(
      { "src/main.ts": MAIN, "src/api.ts": SERVER_API },
      { "src/api.ts": SERVER_API.replace("return []", 'return ["x"]') },
    );
    expect(warm).toEqual(fresh);
    expect(work.resolution.resolutionFallbacks).toBe(0);
    expect(work.resolution.dataReclassificationChecks).toBe(0);
    expect(work.resolution.resolutionParseUnits).toBe(1);
  });

  // A new use of a GET(...) wrapper in another module: the call resolves through the wrapper on
  // read, so the edited module alone is re-derived.
  it(
    "the first use of a GET(...) wrapper in another module stays warm",
    { timeout: 120_000 },
    async () => {
      const { warm, fresh, work } = await warmAndCold(
        {
          "src/main.ts": "export const unused = 1;\n",
          "src/get.ts": GET_MODULE,
          "src/api.ts": SERVER_API,
        },
        { "src/main.ts": VIA_GET },
      );
      expect(kinds(fresh)).toEqual(["src/main.ts RouterServerQueryDecl"]);
      expect(warm).toEqual(fresh);
      expect(work.resolution.resolutionFallbacks).toBe(0);
    },
  );

  // The target's declaration kind decides how an importer's uses lower (`isNativeRouterQueryTarget`).
  const target = {
    ordinary:
      "export async function read(value: number): Promise<number> { return value; }\n" +
      "export async function mutate(): Promise<number> { return 1; }\n",
    data:
      'import { query, action } from "@solidjs/router";\n' +
      'export const read = query(async (value: number): Promise<number> => { "use server"; return value; }, "read");\n' +
      'export const mutate = action(async (): Promise<number> => { "use server"; return 1; });\n',
  };
  const user = (from: string) =>
    `import { read, mutate } from "${from}";\n` +
    "export function current(): unknown { return [(read)(1), (mutate)()]; }\n";
  const kindCases: ReadonlyArray<
    readonly [string, Readonly<Record<string, string>>, Readonly<Record<string, string>>]
  > = [
    [
      "a target that becomes query/action syntax re-derives its user",
      { "src/main.ts": user("./target"), "src/target.ts": target.ordinary },
      { "src/target.ts": target.data },
    ],
    [
      "a target that stops being query/action syntax re-derives its user",
      { "src/main.ts": user("./target"), "src/target.ts": target.data },
      { "src/target.ts": target.ordinary },
    ],
    [
      "a kind change reaches a user through a barrel",
      {
        "src/main.ts": user("./barrel"),
        "src/barrel.ts": 'export { read, mutate } from "./target";\n',
        "src/target.ts": target.ordinary,
      },
      { "src/target.ts": target.data },
    ],
  ];
  for (const [name, opening, changes] of kindCases) {
    it(name, { timeout: 120_000 }, async () => {
      const { warm, fresh, work } = await warmAndCold(opening, changes);
      expect(typeof fresh).toBe("object");
      expect(warm).toEqual(fresh);
      expect(work.resolution.resolutionFallbacks).toBe(0);
    });
  }
});
