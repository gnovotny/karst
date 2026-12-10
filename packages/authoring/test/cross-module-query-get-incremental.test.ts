/**
 * Incremental preparation of a query source declared in another module than its `query()` call.
 * KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION: a warm owner preparation (`prepareAffected`) checks only the
 * affected modules, and must refuse what a complete preparation of the same successor refuses when
 * an edit removes `GET(...)` at a definition the page reads, directly or behind a re-export, or when
 * a page-only edit starts reading a plain server function of another module. An admitted edit of a
 * `GET(...)` definition (the named server function it lowers to) or of the page that reads it
 * prepares warm as cold: the same verdict and the same client partition ids.
 */
import { hashCanonicalId } from "@karst/crypto";
import {
  acceptedProjectRevisionIdV2,
  asReleaseImageId,
  sourceCompleteAcceptedTransitionV3,
} from "@karst/atlas";
import type {
  EcosystemBundleBuilder,
  EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { sourceContentHash } from "@karst/nf-transform";
import { describe, expect, it } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import {
  clientRevisionClaimPartitionV1,
  type CompileRevisionPorts,
} from "../src/client-revision-core.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
} from "../src/project-revision-preparer.js";
import {
  adaptPreparationFailureV1,
  currentClientEntrySelectionV1,
  currentOwnerCompilerFactsV1,
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerCompileAttemptV1,
} from "../src/project-revision-preparer-join.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { uiEcosystemBuilder } from "../../client-compiler/test/ui-render-fixture.js";

const E = new TextEncoder();
const SESSION = "cross-module-query-get-incremental";
const assets = { revision: 1 as const, assets: [] };
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));

type ProjectSource = Parameters<typeof deriveColdProjectFacts>[0]["source"];
const project = (files: Readonly<Record<string, string>>): ProjectSource => ({
  revision: 1,
  files: Object.entries(files).map(([path, text]) => ({
    path,
    kind: "module" as const,
    bytes: E.encode(text),
  })),
});

async function ecosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const original = await clientEcosystemBuilderFixture();
  const library = original.library!;
  const root = await original({
    specifiers: [],
    libraryHash: library.hash,
    libraryUrl: library.url,
    dev: false,
  });
  const base = uiEcosystemBuilder(library, root);
  const candidates = new WeakMap<object, EcosystemCandidateIdentityV1>();
  const installedGraphIdentity = id("b3:", `${SESSION}-installed-graph`) as `b3:${string}`;
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      const module = await base(options);
      const sortedRequestedSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(options.specifiers);
      candidates.set(
        module,
        Object.freeze({
          revision: 1 as const,
          ecosystemCandidateDigest: hashCanonicalId(
            "b3:",
            E.encode(
              JSON.stringify({
                installedGraphIdentity,
                sortedRequestedSpecifiers,
                library: options.libraryHash,
                module: module.hash,
              }),
            ),
          ),
          installedGraphIdentity,
          sortedRequestedSpecifiers,
          baseClientLibraryHash: options.libraryHash as `b3:${string}`,
          ecosystemModuleHash: module.hash as `b3:${string}`,
          ecosystemModuleUrl: module.url,
        }),
      );
      return module;
    },
    {
      library: base.library,
      libraryModulesOf: base.libraryModulesOf,
      installedGraphIdentity,
      candidateFor: (
        _options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(module),
    },
  );
}

const contextFor = (ssr: boolean) =>
  resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr,
    }),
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

async function material(files: ProjectSource, context = contextFor(false)) {
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: files,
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
  const value: ColdAcceptedMaterial = {
    accepted,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
  };
  return { accepted: value, facts: result.facts };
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

async function emitted(
  owners: ReturnType<typeof createProjectOwnerProviderV1>,
  pending: Promise<ColdPreparationOwnerCompileAttemptV1>,
): Promise<ColdPreparationOwnerAttemptV1> {
  const prepared = await pending;
  if (prepared.kind !== "prepared") return prepared;
  return owners.emit(prepared.prepared.facts, prepared.prepared, new AbortController().signal);
}

/**
 * Outcome as the join would report it: the adapted diagnostic code and message of a refusal, or the
 * verdict and each of `paths`' compiled client partition id.
 */
async function outcome(
  run: () => Promise<ColdPreparationOwnerAttemptV1>,
  paths: readonly string[],
): Promise<unknown> {
  try {
    const result = await run();
    if (result.kind !== "prepared") return result.kind;
    return {
      kind: result.kind,
      partitions: Object.fromEntries(
        paths.map((path) => [
          path,
          clientRevisionClaimPartitionV1(result.owners.client, path)?.authorityId ?? null,
        ]),
      ),
    };
  } catch (error) {
    const adapted = adaptPreparationFailureV1(error);
    return `${adapted.kind} ${adapted.diagnostics.map((row) => `${row.code}: ${row.message}`).join("; ")}`;
  }
}

async function scenario(
  opening: Readonly<Record<string, string>>,
  changes: Readonly<Record<string, string>>,
  ssr: boolean,
) {
  const context = contextFor(ssr);
  const initial = await material(project(opening), context);
  const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
  const recovered = await preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: initial.accepted.accepted,
      derivationContext: context,
    },
    "accepted-facts-missing",
    new AbortController().signal,
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  const heads = new Map([
    [initial.accepted.accepted.head.projectId, initial.accepted.accepted.head],
  ]);
  const owners = createProjectOwnerProviderV1({
    projectId: SESSION,
    tenantId: SESSION,
    activationId: id("b3:", `${SESSION}-activation`),
    linkedProfile: BOUNDED_SERVER_NF_PROFILE,
    preferredModule: "src/App.tsx",
    clientPorts: Object.freeze({
      publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
        Object.freeze({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
          ),
        }),
    }),
    sourceRosterHead: (projectId) => {
      const head = heads.get(projectId);
      if (head === undefined) throw new Error(`no source-roster head for ${projectId}`);
      return head;
    },
    clientEcosystemBuilder: await ecosystemBuilder(),
  });
  const initialOwners = await emitted(
    owners,
    owners.prepare(initial.facts, new AbortController().signal),
  );
  if (initialOwners.kind !== "prepared")
    throw new Error(`initial owner preparation ${initialOwners.kind}`);

  const attempt = await preparer.prepare(
    {
      kind: "project-source",
      change: {
        kind: "source-change",
        version: 1,
        basis: {
          revision: 3,
          accepted: {
            acceptedRevisionId: initial.accepted.accepted.acceptedRevisionId,
            acceptedRecordId: initial.accepted.accepted.acceptedRecordId,
          },
          head: initial.accepted.accepted.head,
          derivationContextId: context.id,
        },
        changes: await Promise.all(
          Object.entries(changes).map(async ([path, text]) => {
            const prior = initial.accepted.source.files.find((file) => file.path === path);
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
  if (attempt.kind !== "prepared") throw new Error(`source edit preparation ${attempt.kind}`);
  const prospective = attempt.prepared.facts;
  heads.set(
    prospective.normalized.revision.normalizedProjectRevisionId,
    attempt.prepared.authoredSites!.nextRoster.head,
  );
  const entry = currentClientEntrySelectionV1(
    initial.facts,
    prospective,
    prospective.impact.affectedPaths,
    initialOwners.owners.client,
    () => {},
  );
  const fresh = (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: project({ ...opening, ...changes }),
        assets,
        derivationContext: context,
      },
      new AbortController().signal,
    )
  ).facts;
  heads.set(
    fresh.normalized.revision.normalizedProjectRevisionId,
    attempt.prepared.authoredSites!.nextRoster.head,
  );
  const paths = Object.keys({ ...opening, ...changes }).sort();
  return {
    warm: () =>
      outcome(
        () =>
          emitted(
            owners,
            owners.prepareAffected!(
              {
                beforeFacts: initial.facts,
                before: initialOwners.owners,
                prospective,
                affectedPaths: entry.affectedPaths,
                currentEntryChanged: entry.changed,
                currentCompilerFacts: currentOwnerCompilerFactsV1(
                  prospective,
                  entry.affectedPaths,
                  entry.entry,
                  () => {},
                ),
                observe: () => {},
              },
              new AbortController().signal,
            ),
          ),
        paths,
      ),
    cold: () =>
      outcome(() => emitted(owners, owners.prepare(fresh, new AbortController().signal)), paths),
  };
}

const GET_OPS = `import { GET } from "@solidjs/web/server-functions";
export const listTasks = GET(async (): Promise<string> => { "use server"; return "ok"; });
`;
const NAMED_GET_OPS = `import { GET } from "@solidjs/web/server-functions";
export const listTasks = GET(async function listTasks(): Promise<string> { "use server"; return "ok"; });
`;
const PLAIN_OPS = `export async function listTasks(): Promise<string> { "use server"; return "ok"; }
`;
const ARROW_OPS = `export const listTasks = async (): Promise<string> => { "use server"; return "ok"; };
`;
const QUERY_APP = `import { query } from "@solidjs/router";
import { listTasks } from "./ops";
const tasks = query(listTasks, "tasks");
export default function App() { return <main>{tasks()}</main>; }
`;
const LOCAL_APP = `import { query } from "@solidjs/router";
async function listTasks(): Promise<string> { "use server"; return "ok"; }
const tasks = query(listTasks, "tasks");
export default function App() { return <main>{tasks()}</main>; }
`;
const DIRECT_APP = `import { listTasks } from "./ops";
export default function App() { return <main><button onClick={() => void listTasks()}>x</button></main>; }
`;
const DIRECT_GET_APP = `import { GET } from "@solidjs/web/server-functions";
import { listTasks } from "./ops";
export default function App() { return <main><button onClick={() => void listTasks()}>x</button><button onClick={() => void GET(listTasks)()}>y</button></main>; }
`;

describe("incremental cross-module query source check (KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION)", () => {
  const cases: readonly (readonly [
    name: string,
    opening: Readonly<Record<string, string>>,
    changes: Readonly<Record<string, string>>,
  ])[] = [
    [
      "the definition drops GET for a function declaration, the page unchanged",
      { "src/App.tsx": QUERY_APP, "src/ops.ts": GET_OPS },
      { "src/ops.ts": PLAIN_OPS },
    ],
    [
      "the definition drops GET and keeps its arrow, the page unchanged",
      { "src/App.tsx": QUERY_APP, "src/ops.ts": GET_OPS },
      { "src/ops.ts": ARROW_OPS },
    ],
    [
      "the definition drops GET behind an export-from re-export",
      {
        "src/App.tsx": QUERY_APP.replace('"./ops"', '"./via"'),
        "src/via.ts": 'export { listTasks } from "./ops";\n',
        "src/ops.ts": GET_OPS,
      },
      { "src/ops.ts": PLAIN_OPS },
    ],
    [
      "the page switches from its own source to an imported plain one",
      { "src/App.tsx": LOCAL_APP, "src/ops.ts": PLAIN_OPS },
      { "src/App.tsx": QUERY_APP },
    ],
    [
      "a page-only edit adds GET(imported)() beside a direct call",
      { "src/App.tsx": DIRECT_APP, "src/ops.ts": PLAIN_OPS },
      { "src/App.tsx": DIRECT_GET_APP },
    ],
  ];
  for (const [name, opening, changes] of cases) {
    it(name, { timeout: 300_000 }, async () => {
      const run = await scenario(opening, changes, false);
      const warm = await run.warm();
      expect(warm).toMatch(
        /^refused KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION: .*"listTasks" \(src\/ops\.ts\)/u,
      );
      expect(await run.cold()).toBe(warm);
    });
  }
});

describe("an admitted GET(...) definition or page edit prepares warm as cold", () => {
  const INLINE_APP = `import { query } from "@solidjs/router";
const tasks = query(async (): Promise<string> => { "use server"; return "ok"; }, "tasks");
export default function App() { return <main>{tasks()}</main>; }
`;
  const bodyEdit = (text: string) => text.replace('return "ok";', 'return "ok2";');
  const cases: readonly (readonly [
    name: string,
    opening: Readonly<Record<string, string>>,
    changes: Readonly<Record<string, string>>,
    ssr: readonly boolean[],
  ])[] = [
    [
      "an arrow definition's body edit",
      { "src/App.tsx": QUERY_APP, "src/ops.ts": GET_OPS },
      { "src/ops.ts": bodyEdit(GET_OPS) },
      [false, true],
    ],
    [
      "a named function definition's body edit",
      { "src/App.tsx": QUERY_APP, "src/ops.ts": NAMED_GET_OPS },
      { "src/ops.ts": bodyEdit(NAMED_GET_OPS) },
      [false, true],
    ],
    [
      "a directly called definition's body edit",
      { "src/App.tsx": DIRECT_APP, "src/ops.ts": GET_OPS },
      { "src/ops.ts": bodyEdit(GET_OPS) },
      [false],
    ],
    [
      "the definition's module gains a second definition",
      { "src/App.tsx": QUERY_APP, "src/ops.ts": GET_OPS },
      {
        "src/ops.ts": `${GET_OPS}export const other = GET(async (): Promise<string> => { "use server"; return "x"; });\n`,
      },
      [false],
    ],
    [
      "the page starts reading a definition it called directly",
      { "src/App.tsx": DIRECT_APP, "src/ops.ts": GET_OPS },
      { "src/App.tsx": QUERY_APP },
      [false],
    ],
    [
      "the page stops reading a definition",
      { "src/App.tsx": QUERY_APP, "src/ops.ts": GET_OPS },
      { "src/App.tsx": DIRECT_APP },
      [false],
    ],
    // A same-module inline source keeps its inline callable.
    [
      "a same-module inline source's body edit",
      { "src/App.tsx": INLINE_APP },
      { "src/App.tsx": bodyEdit(INLINE_APP) },
      [false],
    ],
  ];
  for (const [name, opening, changes, modes] of cases) {
    for (const ssr of modes) {
      it(`${name}${ssr ? " (ssr)" : ""}`, { timeout: 300_000 }, async () => {
        const run = await scenario(opening, changes, ssr);
        const cold = await run.cold();
        expect(cold).toMatchObject({ kind: "prepared" });
        expect(await run.warm()).toEqual(cold);
      });
    }
  }
});
