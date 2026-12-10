/**
 * Server-operation placement at the gate (#1195). Whether a top-level helper may use `karst/db`,
 * `Storage` or `currentUser` depends on every module that reaches it, so KST_SERVER_FUNCTION_INVALID placement is a
 * fact of the complete project. A warm edit derives only the modules it changed; the same source
 * must get the same KST_SERVER_FUNCTION_INVALID outcome warm (the preparer's bounded derivation, then affected owner
 * preparation) and cold (complete derivation, then complete owner preparation).
 */
import {
  acceptedProjectRevisionIdV2,
  asReleaseImageId,
  sourceCompleteAcceptedTransitionV3,
} from "@karst/atlas";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import { hashCanonicalId } from "@karst/crypto";
import { NormalizeError, sourceContentHash } from "@karst/nf-transform";
import { beforeAll, describe, expect, test } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import {
  currentClientEntrySelectionV1,
  currentOwnerCompilerFactsV1,
} from "../src/project-revision-preparer-join.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  retainedInvalidationScheduleV1,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
  type ColdFactSnapshot,
} from "../src/project-revision-preparer.js";
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";

const E = new TextEncoder();
const SESSION = "server-operation-placement";
const signal = () => new AbortController().signal;
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));

const CONTEXT = resolvedDerivationContextV1({
  revision: 1,
  admissionConfiguration: {
    ...DEFAULT_ADMISSION_CONFIGURATION_V1,
    routing: { directory: "src/routes", pages: "explicit" },
  },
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
        components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(kind) }],
      }),
    ]),
  ) as unknown as Omit<
    Parameters<typeof resolvedDerivationContextV1>[0],
    "revision" | "admissionConfiguration"
  >),
});

type Sources = Readonly<Record<string, string>>;

const sourceOf = (sources: Sources) => ({
  revision: 1 as const,
  files: Object.entries(sources).map(([path, text]) => ({
    path,
    kind: "module" as const,
    bytes: E.encode(text),
  })),
});

async function factsOf(sources: Sources) {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: sourceOf(sources),
        assets: { revision: 1, assets: [] },
        derivationContext: CONTEXT,
      },
      signal(),
    )
  ).facts;
}

/** An opening accepted revision of `sources`; `seq` names its WAL epoch, so revisions differ. */
async function acceptedMaterial(sources: Sources, seq: number): Promise<ColdAcceptedMaterial> {
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: sourceOf(sources),
      assets: { revision: 1, assets: [] },
      derivationContext: CONTEXT,
    },
    signal(),
  );
  const head = {
    sessionId: SESSION,
    walEpoch: `wal-${seq}`,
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
  const revision = acceptedProjectRevisionV3({
    revision: 3,
    acceptedRevisionId,
    head,
    admissionConfiguration: CONTEXT.admissionConfiguration,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: CONTEXT.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", `${SESSION}-prepared-${seq}`),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", `${SESSION}-assessment-${seq}`),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: { rosterId: roster.rosterId, lineageWitnessIds: [] },
  });
  return {
    accepted: revision,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
  } as ColdAcceptedMaterial;
}

/**
 * The accepted `sources` and a fact preparer over them, whose source change derives warm (bounded).
 * The preparer first recovers each of `earlier`, an earlier accepted revision, so it retains their
 * semantic units for reuse.
 */
async function accepted(sources: Sources, earlier: readonly Sources[] = []) {
  const materials = await Promise.all(
    [...earlier, sources].map((revision, seq) => acceptedMaterial(revision, seq)),
  );
  let material = materials[0]!;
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
            head: material.accepted.head,
            acceptedRevisionId: material.accepted.acceptedRevisionId,
            sourceManifestId: material.accepted.sourceManifestId,
            projectAssetManifestId: material.accepted.projectAssetManifestId,
            normalizedProjectRevisionId: material.accepted.normalizedProjectRevisionId,
          },
        }),
      },
    }),
  };
  const preparer = createColdProjectRevisionPreparer(provider);
  let before: ColdFactSnapshot | undefined;
  for (const next of materials) {
    material = next;
    const recovered = await preparer.recover(
      {
        kind: "accepted-revision",
        acceptedRevision: material.accepted,
        derivationContext: CONTEXT,
      },
      "accepted-facts-missing",
      signal(),
    );
    if (recovered.kind !== "recovered") throw new Error(`recovery ${recovered.kind}`);
    before = recovered.recovered[0].facts;
  }
  const { acceptedRevisionId, acceptedRecordId, head } = material.accepted;
  /** Replaces the module at `path`, or removes it on `null`, and adds the modules of `created`. */
  const replace = async (path: string, text: string | null, created: Sources = {}) => {
    const file = material.source.files.find((candidate) => candidate.path === path)!;
    return preparer.prepare(
      {
        kind: "project-source",
        change: {
          kind: "source-change",
          version: 1,
          basis: {
            revision: 3,
            accepted: { acceptedRevisionId, acceptedRecordId },
            head,
            derivationContextId: CONTEXT.id,
          },
          changes: [
            text === null
              ? {
                  operation: "remove-source-unit",
                  path,
                  expectedContentHash: await sourceContentHash(file.bytes),
                }
              : {
                  operation: "replace-source-unit",
                  path,
                  expectedContentHash: await sourceContentHash(file.bytes),
                  source: E.encode(text),
                },
            ...Object.entries(created).map(([createdPath, source]) => ({
              operation: "create-source-unit",
              path: createdPath,
              source: E.encode(source),
            })),
          ],
        },
        derivationContext: CONTEXT,
      } as unknown as PreparationRequest,
      signal(),
    );
  };
  return { before: before!, replace };
}

/** The fixture builder, naming the installed candidate that emission persists. */
async function installedEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const base = await clientEcosystemBuilderFixture();
  const installedGraphIdentity = `b3:${"a".repeat(32)}` as const;
  return Object.assign((options: Parameters<EcosystemBundleBuilder>[0]) => base(options), {
    library: base.library,
    installedGraphIdentity,
    candidateFor(
      options: Parameters<EcosystemBundleBuilder>[0],
      module: Awaited<ReturnType<EcosystemBundleBuilder>>,
    ) {
      return {
        revision: 1 as const,
        installedGraphIdentity,
        ecosystemCandidateDigest: hashCanonicalId("b3:", E.encode(module.hash)),
        sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
        baseClientLibraryHash: options.libraryHash as `b3:${string}`,
        ecosystemModuleHash: module.hash as `b3:${string}`,
        ecosystemModuleUrl: module.url,
      };
    },
  });
}

/** The outcome's kind and its diagnostics' code, repair and message. */
function outcome(attempt: {
  readonly kind: string;
  readonly diagnostics?: readonly {
    readonly code: string;
    readonly message: string;
    readonly repair?: unknown;
  }[];
}) {
  return attempt.kind === "refused"
    ? {
        kind: "refused",
        diagnostics: attempt.diagnostics!.map(({ code, message, repair }) => ({
          code,
          message,
          repair,
        })),
      }
    : { kind: attempt.kind };
}

const APP =
  'import { read } from "./ops";\nexport default function App() { return <button onClick={() => read()}>Go</button>; }\n';
/** The refusal of `find` in `label` of src/helper.ts at line 2, `column`, warm and cold alike. */
const DB_REFUSAL = (column: number) => ({
  code: "KST_SERVER_FUNCTION_INVALID",
  message:
    "KST_SERVER_FUNCTION_INVALID: `find`, a karst/db collection operation, runs only inside a server function " +
    "or inside a top-level function that only server functions call; its use in `label` in src/helper.ts is in neither. " +
    "Write `label` as a server function: " +
    '`const label = GET(async (id: string) => { "use server"; return find(...); });` ' +
    '(`import { GET } from "@solidjs/web/server-functions"`; export it when another module imports it). ' +
    'Read it through a Router query declared at module level, `const labelQuery = query(label, "label");`, ' +
    "and in the component call `labelQuery(id)` where it called `label(id)`, as `const row = createMemo(() => labelQuery(params.id));`. " +
    `Check: the result's status is "saved". (candidate src/helper.ts:2:${column})`,
  repair: {
    id: "fix-server-operation",
    params: {
      reason: "imported collection operation requires a compiled server function",
      callSite: "find",
      modulePath: "src/helper.ts",
      candidateFile: "src/helper.ts",
      candidateLine: 2,
      candidateColumn: column,
      // Line 1, `import { find } from "karst/db";`, is 33 characters with its line break.
      candidateStart: 32 + column,
      candidateEnd: 36 + column,
    },
  },
});
const MODULE_SCOPE_CURRENT_USER =
  'import { currentUser } from "karst/auth";\nconst who = currentUser();\nexport function stamp() { return String(who); }\n';
const CURRENT_USER_REFUSAL = {
  code: "KST_SERVER_FUNCTION_INVALID",
  message:
    "KST_SERVER_FUNCTION_INVALID: server-operation admission refused: imported currentUser is not an admitted server-operation placement",
  repair: {
    id: "fix-server-operation",
    params: {
      reason: "imported currentUser is not an admitted server-operation placement",
      callSite: "currentUser",
    },
  },
};

describe("server-operation placement at the gate, warm and cold", () => {
  let provider: ReturnType<typeof createProjectOwnerProviderV1>;

  beforeAll(async () => {
    provider = createProjectOwnerProviderV1({
      projectId: SESSION,
      tenantId: SESSION,
      activationId: `b3:${"a".repeat(64)}`,
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "src/App.tsx",
      clientEcosystemBuilder: await installedEcosystemBuilder(),
      clientPorts: {
        publish: async (modules) => ({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
          ),
        }),
      },
      sourceRosterHead: (projectId) => ({
        sessionId: SESSION,
        walEpoch: "epoch",
        seq: 1,
        projectId,
      }),
    });
  });

  /** Cold: complete derivation of the edited project, then complete owner preparation. */
  async function cold(sources: Sources) {
    let facts: Awaited<ReturnType<typeof factsOf>>;
    try {
      facts = await factsOf(sources);
    } catch (error) {
      // A derivation refusal, as the preparer reports it (its coded cause).
      const { code, message, repair } = (
        error as { readonly cause: { code: string; message: string; repair: unknown } }
      ).cause;
      return { kind: "refused", diagnostics: [{ code, message, repair }] };
    }
    return outcome(await provider.prepare(facts, signal()));
  }

  /** Warm: the preparer's bounded derivation of the edit, then affected owner preparation. */
  async function warm(
    opening: Sources,
    path: string,
    text: string | null,
    earlier: readonly Sources[] = [],
    created: Sources = {},
  ) {
    const { before, replace } = await accepted(opening, earlier);
    const prepared = await provider.prepare(before, signal());
    if (prepared.kind !== "prepared")
      throw new Error(`opening was not prepared: ${JSON.stringify(prepared)}`);
    const emitted = await provider.emit(before, prepared.prepared, signal());
    if (emitted.kind !== "prepared")
      throw new Error(`opening was not emitted: ${JSON.stringify(emitted)}`);
    // The module count of each normalization: the first is the edited module alone (bounded).
    const normalizations: number[] = [];
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      span: () => {},
      mark: () => {},
      count: (name: string, amount: number) => {
        if (name === "nf.normalize-project.modules") normalizations.push(amount);
      },
    };
    let attempt: Awaited<ReturnType<typeof replace>>;
    try {
      attempt = await replace(path, text, created);
    } finally {
      delete sink.__karstWorkSinkV1;
    }
    if (earlier.length === 0 && text !== null && Object.keys(created).length === 0)
      expect(normalizations[0]).toBe(1);
    if (attempt.kind !== "prepared") return outcome(attempt);
    expect(attempt.mode).toBe("warm");
    const prospective = attempt.prepared.facts;
    const invalidations = retainedInvalidationScheduleV1(prospective)!;
    const entry = currentClientEntrySelectionV1(
      before,
      prospective,
      invalidations.map((item) => item.owner),
      emitted.owners.client,
      () => {},
    );
    return outcome(
      await provider.prepareAffected!(
        {
          beforeFacts: before,
          before: emitted.owners,
          prospective,
          affectedPaths: entry.affectedPaths,
          workItems: invalidations,
          currentEntryChanged: entry.changed,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            entry.affectedPaths,
            entry.entry,
            () => {},
          ),
          observe() {},
        },
        signal(),
      ),
    );
  }

  test(
    "an edit to a db helper only a server function calls is admitted",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/App.tsx": APP,
        "src/ops.ts":
          '"use server";\nimport { listTasks } from "./tasks";\nexport async function read() { return listTasks(); }\n',
        "src/tasks.ts":
          'import { find } from "karst/db";\nexport function listTasks() { return find({ collection: "tasks" }); }\n',
      };
      const edited =
        'import { find } from "karst/db";\nexport function listTasks() { return find({ collection: "tasks", limit: 10 }); }\n';
      expect(await cold({ ...opening, "src/tasks.ts": edited })).toEqual({ kind: "prepared" });
      expect(await warm(opening, "src/tasks.ts", edited)).toEqual({ kind: "prepared" });
    },
  );

  // A guard saved before the server functions that will call it (sweep17 physio): its repair names
  // those callers, not a client query; saved with them in one write, it is admitted.
  test(
    "a db helper no code calls yet refuses naming its server callers, and saves with them",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/App.tsx": APP,
        "src/ops.ts": '"use server";\nexport async function read() { return "tasks"; }\n',
      };
      const guard = [
        'import { find } from "karst/db";',
        "export async function assertFree(day: string): Promise<void> {",
        '  const rows = await find({ collection: "tasks" });',
        '  if (rows.length > 0 && day === "") throw new Error("taken");',
        "}",
        "",
      ].join("\n");
      const refused = {
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SERVER_FUNCTION_INVALID",
            message:
              "KST_SERVER_FUNCTION_INVALID: `find`, a karst/db collection operation, runs only inside a server function " +
              "or inside a top-level function that only server functions call; its use in `assertFree` in src/guard.ts is in neither. " +
              "No server function calls `assertFree` yet. Keep it, and in the same write add the server functions that call it, " +
              'such as an action\'s `async (data) => { "use server"; await assertFree(data); ... }`: ' +
              "a function only server functions call may use `find`. " +
              'Check: the result\'s status is "saved". (candidate src/guard.ts:3:22)',
            repair: {
              id: "fix-server-operation",
              params: {
                reason: "imported collection operation requires a compiled server function",
                callSite: "find",
                modulePath: "src/guard.ts",
                candidateFile: "src/guard.ts",
                candidateLine: 3,
                candidateColumn: 22,
                candidateStart: 117,
                candidateEnd: 121,
              },
            },
          },
        ],
      };
      const created = { "src/guard.ts": guard };
      expect(await cold({ ...opening, ...created })).toEqual(refused);
      expect(await warm(opening, "src/ops.ts", opening["src/ops.ts"], [], created)).toEqual(
        refused,
      );
      const calling =
        '"use server";\nimport { assertFree } from "./guard";\n' +
        'export async function read() { await assertFree("mon"); return "tasks"; }\n';
      expect(await cold({ ...opening, ...created, "src/ops.ts": calling })).toEqual({
        kind: "prepared",
      });
      expect(await warm(opening, "src/ops.ts", calling, [], created)).toEqual({
        kind: "prepared",
      });
    },
  );

  // A helper only an uncalled helper calls: no server function calls it yet either.
  test(
    "a db helper only an uncalled helper calls refuses naming its server callers",
    { timeout: 120_000 },
    async () => {
      const guard = [
        'import { find } from "karst/db";',
        'async function inner() { return find({ collection: "tasks" }); }',
        "export async function outer() { return inner(); }",
        "",
      ].join("\n");
      const idle = '"use server";\nexport async function read() { return "tasks"; }\n';
      const opening = { "src/App.tsx": APP, "src/ops.ts": idle, "src/guard.ts": guard };
      expect(await cold(opening)).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SERVER_FUNCTION_INVALID",
            message: expect.stringContaining(
              "its use in `inner` in src/guard.ts is in neither. No server function calls `inner` yet. " +
                'Keep it, and in the same write add the server functions that call it, such as an action\'s `async (data) => { "use server"; await inner(data); ... }`',
            ),
          },
        ],
      });
      const ops =
        '"use server";\nimport { outer } from "./guard";\nexport async function read() { return outer(); }\n';
      expect(await cold({ ...opening, "src/ops.ts": ops })).toEqual({ kind: "prepared" });
    },
  );

  // A `const`-bound guard is client code to the client projection, which ships every declaration
  // no server code reaches; only a function declaration can be a server-only helper.
  test(
    "a db read in a const arrow or function expression only server functions call refuses naming the function declaration; declared so, it saves",
    { timeout: 120_000 },
    async () => {
      const guard = (form: "arrow" | "expression" | "declaration") =>
        [
          'import { find } from "karst/db";',
          form === "arrow"
            ? "export const assertFree = async (day: string) => {"
            : form === "expression"
              ? "export const assertFree = async function (day: string) {"
              : "export async function assertFree(day: string) {",
          '  if ((await find({ collection: "tasks" })).length > 0 && day === "") throw new Error("taken");',
          form === "declaration" ? "}" : "};",
          "",
        ].join("\n");
      const idle = '"use server";\nexport async function read() { return "tasks"; }\n';
      const ops =
        '"use server";\nimport { assertFree } from "./guard";\n' +
        'export async function read() { await assertFree("mon"); return "tasks"; }\n';
      const opening = { "src/App.tsx": APP, "src/ops.ts": idle };
      const declare =
        "Declare `assertFree` with `function` instead of `const`, as `async function assertFree(...) { ... }` " +
        "with the same parameters and body (keep its `export`), and call it only from server functions: " +
        "a function declaration only server functions call may use `find`; a `const` bound to a function never may. ";
      for (const form of ["arrow", "expression"] as const) {
        const created = { "src/guard.ts": guard(form) };
        const refused = {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_SERVER_FUNCTION_INVALID",
              message: expect.stringContaining(
                `its use in \`assertFree\` in src/guard.ts is in neither. ${declare}`,
              ),
            },
          ],
        };
        expect(await cold({ ...opening, ...created, "src/ops.ts": ops })).toMatchObject(refused);
        expect(await warm(opening, "src/ops.ts", ops, [], created)).toMatchObject(refused);
        // Uncalled, it reads the same.
        expect(await cold({ ...opening, ...created })).toMatchObject(refused);
        // Called from the client, it gets the client repair.
        const app = APP.replace(
          "export default function App",
          'import { assertFree } from "./guard";\nvoid assertFree("mon");\nexport default function App',
        );
        expect(await cold({ ...opening, ...created, "src/App.tsx": app })).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_SERVER_FUNCTION_INVALID",
              message: expect.stringContaining("Write `assertFree` as a server function"),
            },
          ],
        });
      }
      const declared = { "src/guard.ts": guard("declaration") };
      expect(await cold({ ...opening, ...declared, "src/ops.ts": ops })).toEqual({
        kind: "prepared",
      });
      // A module-private, non-async one: the declaration it names has neither `export` nor `async`.
      const local = [
        'import { find } from "karst/db";',
        'const count = (day: string) => find({ collection: day === "" ? "none" : "tasks" });',
        'export async function read() { "use server"; return (await count("mon")).length; }',
        "",
      ].join("\n");
      expect(await cold({ ...opening, "src/guard.ts": local })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SERVER_FUNCTION_INVALID",
            message: expect.stringContaining(
              "its use in `count` in src/guard.ts is in neither. Declare `count` with `function` " +
                "instead of `const`, as `function count(...) { ... }` with the same parameters and body, " +
                "and call it only from server functions: ",
            ),
          },
        ],
      });
    },
  );

  // The client runs a default export as an entry or a page though no module references it.
  test(
    "a db read in a default export no code calls gets the server function repair",
    { timeout: 120_000 },
    async () => {
      const entry = [
        'import { find } from "karst/db";',
        'export default function app() { return <p>{String(find({ collection: "tasks" }))}</p>; }',
        "",
      ].join("\n");
      const result = await cold({ "src/App.tsx": entry });
      expect(result).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SERVER_FUNCTION_INVALID",
            message: expect.stringContaining("Write `app` as a server function"),
            repair: { params: { callSite: "find", modulePath: "src/App.tsx" } },
          },
        ],
      });
    },
  );

  test(
    "an edit giving a client-called helper a db read refuses",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/App.tsx":
          'import { label } from "./helper";\nexport default function App() { return <p>{label()}</p>; }\n',
        "src/helper.ts": 'export function label() { return "tasks"; }\n',
      };
      const edited = [
        'import { find } from "karst/db";',
        'export function label() { return String(find({ collection: "tasks" })); }',
        'export async function load() { "use server"; return label(); }',
        "",
      ].join("\n");
      expect(await cold({ ...opening, "src/helper.ts": edited })).toEqual({
        kind: "refused",
        diagnostics: [DB_REFUSAL(41)],
      });
      expect(await warm(opening, "src/helper.ts", edited)).toEqual({
        kind: "refused",
        diagnostics: [DB_REFUSAL(41)],
      });
    },
  );

  // A bounded derivation reads an unchanged module as stored NF, which holds no source position:
  // its refusal names the same use, without the candidate position a cold one adds.
  test(
    "an edit making client code call an unchanged db helper refuses at that helper, warm and cold",
    { timeout: 120_000 },
    async () => {
      const helper = [
        'import { find } from "karst/db";',
        'export function label() { return String(find({ collection: "tasks" })); }',
        'export async function load() { "use server"; return label(); }',
        "",
      ].join("\n");
      const opening = {
        "src/App.tsx":
          'import { load } from "./helper";\nexport default function App() { return <button onClick={() => load()}>Go</button>; }\n',
        "src/helper.ts": helper,
      };
      const edited =
        'import { label } from "./helper";\nexport default function App() { return <p>{label()}</p>; }\n';
      const unplaced = (result: unknown) => {
        const { diagnostics } = result as {
          diagnostics: { message: string; repair: { params: Record<string, unknown> } }[];
        };
        return diagnostics.map(({ message, repair }) => ({
          message: message.replace(/ \(candidate [^)]*\)$/u, ""),
          params: Object.fromEntries(
            Object.entries(repair.params).filter(([key]) => !key.startsWith("candidate")),
          ),
        }));
      };
      const expected = DB_REFUSAL(41);
      const once = [
        {
          message: expected.message.replace(/ \(candidate [^)]*\)$/u, ""),
          params: {
            reason: expected.repair.params.reason,
            callSite: "find",
            modulePath: "src/helper.ts",
          },
        },
      ];
      const fresh = await cold({ ...opening, "src/App.tsx": edited });
      expect(fresh).toEqual({ kind: "refused", diagnostics: [expected] });
      expect(unplaced(fresh)).toEqual(once);
      expect(unplaced(await warm(opening, "src/App.tsx", edited))).toEqual(once);
    },
  );

  // A module a server module loads runs its top level on the server, outside any request.
  test(
    "an edit reading currentUser at module scope of a module a server module loads refuses",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/App.tsx": APP,
        "src/ops.ts":
          '"use server";\nimport { stamp } from "./clock";\nexport async function read() { return stamp(); }\n',
        "src/clock.ts": 'export function stamp() { return "now"; }\n',
      };
      const refused = { kind: "refused", diagnostics: [CURRENT_USER_REFUSAL] };
      expect(await cold({ ...opening, "src/clock.ts": MODULE_SCOPE_CURRENT_USER })).toEqual(
        refused,
      );
      expect(await warm(opening, "src/clock.ts", MODULE_SCOPE_CURRENT_USER)).toEqual(refused);
    },
  );

  // A re-export loads its target with the server module too (#1196). Server code cannot reach a
  // project module through `import()`: effects analysis refuses that KST_UNSUPPORTED_SOURCE_FORM.
  test(
    "an edit reading currentUser at module scope of a module a server module loads through a re-export refuses",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/App.tsx": APP,
        "src/ops.ts":
          '"use server";\nimport { label } from "./barrel";\nexport async function read() { return label(); }\n',
        "src/barrel.ts":
          'export { stamp } from "./clock";\nexport function label() { return "tasks"; }\n',
        "src/clock.ts": 'export function stamp() { return "now"; }\n',
      };
      const refused = { kind: "refused", diagnostics: [CURRENT_USER_REFUSAL] };
      expect(await cold({ ...opening, "src/clock.ts": MODULE_SCOPE_CURRENT_USER })).toEqual(
        refused,
      );
      expect(await warm(opening, "src/clock.ts", MODULE_SCOPE_CURRENT_USER)).toEqual(refused);
    },
  );

  // The handler executor loads a route file's whole module graph on the server.
  test(
    "an edit reading currentUser at module scope of a module an HTTP route file loads refuses",
    { timeout: 120_000 },
    async () => {
      const opening = {
        "src/App.tsx": "export default function App() { return <p>tasks</p>; }\n",
        "src/routes/api/stamp.ts":
          'import { stamp } from "../../clock";\nexport function GET() { return Response.json({ at: stamp() }); }\n',
        "src/clock.ts": 'export function stamp() { return "now"; }\n',
      };
      const refused = { kind: "refused", diagnostics: [CURRENT_USER_REFUSAL] };
      expect(await cold({ ...opening, "src/clock.ts": MODULE_SCOPE_CURRENT_USER })).toEqual(
        refused,
      );
      expect(await warm(opening, "src/clock.ts", MODULE_SCOPE_CURRENT_USER)).toEqual(refused);
    },
  );

  // A warm edit back to content an earlier revision derived reuses that derivation instead of
  // normalizing again. Who reaches the helper may have changed since, so the reuse must not skip
  // placement.
  test(
    "an edit back to a db helper derived while no client code called it refuses",
    { timeout: 120_000 },
    async () => {
      const serverOnly = [
        'import { find } from "karst/db";',
        'export function label(): string { return String(find({ collection: "tasks" })); }',
        'export async function load(): Promise<string> { "use server"; return label(); }',
        "",
      ].join("\n");
      const clientSafe = [
        'import { find } from "karst/db";',
        'export function label(): string { return "tasks"; }',
        'export async function load(): Promise<string> { "use server"; return String(await find({ collection: "tasks" })); }',
        "",
      ].join("\n");
      // Earlier: no client code calls `label`, so its db read is admitted.
      const earlier = {
        "src/App.tsx": "export default function App() { return <p>tasks</p>; }\n",
        "src/helper.ts": serverOnly,
      };
      const opening = {
        "src/App.tsx":
          'import { label } from "./helper";\nexport default function App() { return <p>{label()}</p>; }\n',
        "src/helper.ts": clientSafe,
      };
      expect(await cold({ ...opening, "src/helper.ts": serverOnly })).toEqual({
        kind: "refused",
        diagnostics: [DB_REFUSAL(49)],
      });
      expect(await warm(opening, "src/helper.ts", serverOnly, [earlier])).toEqual({
        kind: "refused",
        diagnostics: [DB_REFUSAL(49)],
      });
    },
  );

  describe("an edit that removes what an unchanged module imports", () => {
    // `src/schema.ts` imports a placed capability, so a bounded derivation reads the declaration
    // index of the whole project while the unchanged importers still name the removed export.
    const opening = {
      "src/App.tsx":
        'import { read } from "./ops";\n' +
        "export default function App() { return <button onClick={() => read()}>Go</button>; }\n",
      "src/card.tsx": "export default function Card() { return <i>card</i>; }\n",
      "src/cardName.ts": 'import Card from "./card";\nexport const cardName = Card.name;\n',
      "src/format.ts": "export function heading(label: string): string { return label; }\n",
      "src/ops.ts":
        '"use server";\nimport { heading } from "./format";\nexport async function read(): Promise<string> { return heading("r"); }\n',
      "src/schema.ts":
        'import { collection } from "karst/db";\nexport const Note = collection("note", { title: { type: "text", required: true } });\n',
    };
    /** The outcome of `run`, or its coded refusal: owner preparation throws one, as the preparer reports it. */
    const settled = async (run: () => Promise<unknown>) => {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof NormalizeError)) throw error;
        const { code, message, repair } = error;
        return { kind: "refused", diagnostics: [{ code, message, repair }] };
      }
    };
    const fixImport = (name: string, candidates: readonly string[]) => ({
      kind: "refused",
      diagnostics: [
        expect.objectContaining({
          code: "KST_UNRESOLVED_IMPORT",
          repair: {
            id: "fix-import",
            params: expect.objectContaining({ name, candidates }),
          },
        }),
      ],
    });

    test(
      "a renamed export refuses with its repair, warm and cold",
      { timeout: 120_000 },
      async () => {
        const edited = opening["src/format.ts"].replaceAll("heading", "headingTwo");
        const refused = fixImport("heading", ["headingTwo"]);
        expect(await settled(() => cold({ ...opening, "src/format.ts": edited }))).toEqual(refused);
        expect(await settled(() => warm(opening, "src/format.ts", edited))).toEqual(refused);
      },
    );

    test(
      "a removed default export refuses with its repair, warm and cold",
      { timeout: 120_000 },
      async () => {
        const edited = "export function Card() { return <i>card</i>; }\n";
        const refused = fixImport("default", ["Card"]);
        expect(await settled(() => cold({ ...opening, "src/card.tsx": edited }))).toEqual(refused);
        expect(await settled(() => warm(opening, "src/card.tsx", edited))).toEqual(refused);
      },
    );

    // The created module is normalized while the removed module's importers are still outside.
    test(
      "a removed module refuses with its repair, warm and cold",
      { timeout: 120_000 },
      async () => {
        const created = { "src/added.ts": "export const added = 1;\n" };
        const { "src/format.ts": _removed, ...rest } = opening;
        const refused = fixImport("heading", []);
        expect(await settled(() => cold({ ...rest, ...created }))).toEqual(refused);
        expect(await settled(() => warm(opening, "src/format.ts", null, [], created))).toEqual(
          refused,
        );
      },
    );

    test(
      "a name removed behind a re-export refuses with its repair, warm and cold",
      { timeout: 120_000 },
      async () => {
        const reExporting = {
          ...opening,
          "src/barrel.ts": 'export { heading } from "./format";\n',
          "src/viaBarrel.tsx":
            'import { heading } from "./barrel";\nexport function ViaBarrel() { return <p>{heading("b")}</p>; }\n',
        };
        const edited = opening["src/format.ts"].replaceAll("heading", "headingTwo");
        const refused = fixImport("heading", ["headingTwo"]);
        expect(await settled(() => cold({ ...reExporting, "src/format.ts": edited }))).toEqual(
          refused,
        );
        expect(await settled(() => warm(reExporting, "src/format.ts", edited))).toEqual(refused);
      },
    );

    // The created module imports `App`, which reaches `src/ops.ts`: that importer of the removed
    // module is support of the created module's derivation before it is derived itself.
    test(
      "a removed module refuses while another derivation reads its importer as support",
      { timeout: 120_000 },
      async () => {
        const created = {
          "src/added.tsx":
            'import App from "./App";\nexport function Added() { return <App />; }\n',
        };
        const { "src/format.ts": _removed, ...rest } = opening;
        const refused = fixImport("heading", []);
        expect(await settled(() => cold({ ...rest, ...created }))).toEqual(refused);
        expect(await settled(() => warm(opening, "src/format.ts", null, [], created))).toEqual(
          refused,
        );
      },
    );

    // A bounded derivation answers a chained or type re-export from modules it does not normalize.
    test(
      "an edit that keeps every re-exported name is admitted",
      { timeout: 120_000 },
      async () => {
        const reExporting = {
          ...opening,
          "src/barrel.ts": 'export { heading } from "./format";\n',
          "src/chain.ts":
            'export { heading } from "./barrel";\nexport { type Thing } from "./types";\n',
          "src/types.ts": "export interface Thing { name: string }\n",
          "src/viaChain.ts":
            'import { heading, type Thing } from "./chain";\nexport const name = (thing: Thing) => heading(thing.name);\n',
        };
        const prepared = { kind: "prepared" };
        const widened = `${opening["src/format.ts"]}export function extra(): number { return 1; }\n`;
        expect(await warm(reExporting, "src/format.ts", widened)).toEqual(prepared);
        expect(
          await warm(
            reExporting,
            "src/chain.ts",
            `${reExporting["src/chain.ts"]}export const own = 1;\n`,
          ),
        ).toEqual(prepared);
      },
    );
  });
});
