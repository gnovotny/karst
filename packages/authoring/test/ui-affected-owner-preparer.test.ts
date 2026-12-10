/**
 * UI-bearing affected-owner preparation driven by the real revision preparer:
 * the successor's affected closure comes from the preparer's invalidation
 * schedule, not from a hand-written path list. Every successor is compared
 * with cold preparation of the same prospective facts.
 */
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import {
  acceptedProjectRevisionIdV2,
  asReleaseImageId,
  authoredSiteRefKey,
  decodeNativeSolidDataOperations,
  decodeUiArtifactV1,
  bindInterpreterUnitSourceOriginsV1,
  composeInterpreterSourceOriginsFromUnitsV1,
  deriveInterpreterStateCorrespondenceFromRecordsV1,
  sourceCompleteAcceptedTransitionV3,
  type InterpreterSourceOriginsV1,
  type UiPlanV1,
} from "@karst/atlas";
import type {
  EcosystemBundleBuilder,
  EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { beforeAll, describe, expect, it } from "vitest";

import { projectNormalizationSnapshotV1 } from "../src/project-normalization-restore.js";
import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import { admittedNfClaimOwnerV1 } from "@karst/nf-interpreter";
import {
  clientRevisionCompileUnitsV1,
  clientRevisionApplicationClientV1,
  clientRevisionApplicationTransitionV1,
  materializeClientRevisionPublicationOwnerV1,
  prepareClientRevisionClaimPartitionV1,
  type CompileRevisionPorts,
} from "../src/client-revision-core.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import {
  createProjectOwnerProviderV1,
  type ProjectOwnerWorkEventV1,
} from "../src/project-owner-provider.js";
import { retainedInterpretedReportsV1 } from "../src/interpreted-successor-application.js";
import {
  createProjectAnalysisCacheOwnerV1,
  type ProjectAnalysisCacheOwnerV1,
} from "../src/project-analysis-cache.js";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { serverAnalysisRetentionsOfV1 } from "../src/server-analysis-retention.js";
import { canonicalAcceptedServerArtifactPieceJson } from "@karst/app-host/publication";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  prepareProjectFactAnalysisSnapshotV1,
  projectFactAnalysisSnapshotV1,
  retainedInvalidationScheduleV1,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
  type ColdFactSnapshot,
} from "../src/project-revision-preparer.js";
import {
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
import {
  deriveProjectOperationsV1,
  type ProjectOperationsDerivationV1,
} from "../src/project-template-fill.js";
import { normalizeProjectSourcesForDerive } from "../src/project-derive.js";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import {
  forEachChild,
  INTERPRETER_ORIGIN_NF_READER,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import {
  serverOperationClaimOwnerMatchesColdFactsV1,
  serverOperationRetainedNativeSolidDataOperationsV1,
} from "../src/server-operation-artifact.js";
import { producedDeliveryArtifactV2 } from "../../project-service/src/produced-delivery-artifact.js";
import { ownDeliveryArtifactV2 } from "../../project-service/src/project-authoring-host.js";
import { uiEcosystemBuilder } from "../../client-compiler/test/ui-render-fixture.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { computeReleaseImage } from "../../app-host/src/artifact-image.js";
import { deriveServerExecutionManifest } from "../../app-host/src/selected-artifact-admission.js";

const E = new TextEncoder();
const SESSION = "ui-affected-owner-preparer";
const assets = { revision: 1 as const, assets: [] };
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));

type ProjectSource = Parameters<typeof deriveColdProjectFacts>[0]["source"];
type PreparedOwners = Extract<ColdPreparationOwnerAttemptV1, { kind: "prepared" }>["owners"];

const sourceOf = (files: Readonly<Record<string, string>>): ProjectSource => ({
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

type Executor = "esm" | "interpreter";

/** A scalar executor runs on both hosts; a pair names each host's. */
function contextFor(
  ssr: boolean,
  defaultExecutor: Executor | { readonly client: Executor; readonly server: Executor } = "esm",
  configuration: Partial<typeof DEFAULT_ADMISSION_CONFIGURATION_V1> = {},
) {
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ...configuration,
      ssr,
      defaultExecutor:
        typeof defaultExecutor === "string"
          ? { client: defaultExecutor, server: defaultExecutor }
          : defaultExecutor,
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
}

const context = contextFor(true);

/** Cold facts accepted at seq 0 of this test's session. */
async function material(files: ProjectSource, derivationContext = context) {
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: files,
      assets,
      derivationContext,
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
    admissionConfiguration: derivationContext.admissionConfiguration,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: derivationContext.id },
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
    accepted: {
      accepted,
      source: result.facts.source.source,
      assets: result.facts.assets.complete,
      normalized: result.facts.normalized,
    } as ColdAcceptedMaterial,
    facts: result.facts,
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

async function emitted(
  owners: ReturnType<typeof createProjectOwnerProviderV1>,
  pending: Promise<ColdPreparationOwnerCompileAttemptV1>,
  observe?: (event: ProjectOwnerWorkEventV1) => void,
): Promise<PreparedOwners> {
  const prepared = await pending;
  if (prepared.kind !== "prepared") throw new Error(`owner preparation ${prepared.kind}`);
  const attempt = await owners.emit(
    prepared.prepared.facts,
    prepared.prepared,
    new AbortController().signal,
    observe,
  );
  if (attempt.kind !== "prepared") throw new Error(`owner emission ${attempt.kind}`);
  return attempt.owners;
}

type Change =
  | { readonly operation: "create"; readonly path: string; readonly text: string }
  | { readonly operation: "replace"; readonly path: string; readonly text: string }
  | { readonly operation: "remove"; readonly path: string };

async function prepareChanges(
  initial: { readonly accepted: ColdAcceptedMaterial },
  preparer: ReturnType<typeof createColdProjectRevisionPreparer>,
  changes: readonly Change[],
  derivationContext = context,
  basisContext = context,
  templateFill?: ProjectOperationsDerivationV1,
) {
  const acceptedHead = initial.accepted.accepted.head;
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
          head: acceptedHead,
          derivationContextId: basisContext.id,
        },
        changes: await Promise.all(
          changes.map(async (change) => {
            if (change.operation === "create") {
              return {
                operation: "create-source-unit",
                path: change.path,
                source: E.encode(change.text),
              };
            }
            const file = initial.accepted.source.files.find((row) => row.path === change.path)!;
            if (change.operation === "remove") {
              return {
                operation: "remove-source-unit",
                path: change.path,
                expectedContentHash: await sourceContentHash(file.bytes),
              };
            }
            return {
              operation: "replace-source-unit",
              path: change.path,
              expectedContentHash: await sourceContentHash(file.bytes),
              source: E.encode(change.text),
            };
          }),
        ),
      },
      derivationContext,
    } as unknown as PreparationRequest,
    new AbortController().signal,
    templateFill,
  );
  if (attempt.kind !== "prepared") {
    throw new Error(
      `source change preparation ${attempt.kind}: ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : [])}`,
    );
  }
  if (attempt.prepared.authoredSites === undefined)
    throw new Error("source change lacks its roster transition");
  return attempt;
}

/** Work counts of one run (a span counts its calls as `<name>.calls`), through a temporary `@karst/crypto/work` sink. */
async function counted<T>(
  run: () => Promise<T>,
): Promise<{ value: T; counts: Record<string, number> }> {
  const holder = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = holder.__karstWorkSinkV1;
  const counts: Record<string, number> = {};
  holder.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      counts[name] = (counts[name] ?? 0) + amount;
    },
    span: (name: string) => {
      counts[`${name}.calls`] = (counts[`${name}.calls`] ?? 0) + 1;
    },
    mark: () => {},
  };
  try {
    return { value: await run(), counts };
  } finally {
    holder.__karstWorkSinkV1 = previous;
  }
}

/** The owner provider every harness uses; each call owns its own retained server analysis. */
async function ownerProvider(
  heads: ReadonlyMap<string, ColdAcceptedMaterial["accepted"]["head"]>,
  options: {
    readonly helmRoot?: boolean;
    readonly analysisCache?: ProjectAnalysisCacheOwnerV1;
  } = {},
) {
  return createProjectOwnerProviderV1({
    projectId: SESSION,
    tenantId: SESSION,
    activationId: id("b3:", `${SESSION}-activation`),
    linkedProfile: BOUNDED_SERVER_NF_PROFILE,
    preferredModule: "app/main.tsx",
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
    ...(options.helmRoot === true ? { helmRoot: true } : {}),
    ...(options.analysisCache === undefined ? {} : { analysisCache: options.analysisCache }),
  });
}

/** Install a work sink for `run` alone and return the server-analysis module counters it saw. */
async function serverAnalysisCounts<T>(run: () => Promise<T>): Promise<{
  readonly value: T;
  readonly counts: Readonly<Record<"reused" | "rederived" | "cold", number>>;
  readonly work: Readonly<Record<string, number>>;
}> {
  const counts: Record<string, number> = {};
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      counts[name] = (counts[name] ?? 0) + amount;
    },
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    const value = await run();
    return {
      value,
      work: counts,
      counts: Object.freeze({
        reused: counts["service.server-analysis.modules.reused"] ?? 0,
        rederived: counts["service.server-analysis.modules.rederived"] ?? 0,
        cold: counts["service.server-analysis.modules.cold"] ?? 0,
      }),
    };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

/** Server modules the server-emission retention reused, re-emitted and emitted cold. */
function emissionCounts(work: Readonly<Record<string, number>>) {
  return Object.fromEntries(
    ["reused", "rederived", "cold"].map((kind) => [
      kind,
      work[`service.server-emission.modules.${kind}`] ?? 0,
    ]),
  );
}

/** Route modules whose metadata the route-metadata retention reused, re-derived and derived cold. */
function routeMetadataCounts(work: Readonly<Record<string, number>>) {
  return Object.fromEntries(
    ["reused", "rederived", "cold"].map((kind) => [
      kind,
      work[`service.server-route-metadata.modules.${kind}`] ?? 0,
    ]),
  );
}

/** Whole-artifact encodes, admissions, hashes and decodes of one edit. */
function wholeArtifactWork(work: Readonly<Record<string, number>>) {
  return {
    encodes: work["server-host.artifact-codec-encode"] ?? 0,
    admissions: work["server-host.admit-preview-artifact"] ?? 0,
    hashes: work["service.server-claim-owner-hash"] ?? 0,
  };
}

/**
 * Accepted seq-0 project with UI delivery on. `opening` selects the owner
 * preparation of the accepted occurrence: an ordinary preparation, or the
 * restart path that recovers accepted facts and prepares their owners.
 */
async function uiHarness(
  files: Readonly<Record<string, string>>,
  opening: "prepare" | "restart" | "restore",
  options: {
    readonly helmRoot?: boolean;
    readonly analysisCache?: ProjectAnalysisCacheOwnerV1;
    /** The accepted and successor derivation context (default: SSR on, ESM on both hosts). */
    readonly derivationContext?: ReturnType<typeof contextFor>;
  } = {},
) {
  const derivation = options.derivationContext ?? context;
  const initial = await material(sourceOf(files), derivation);
  const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
  if (opening === "restore") await prepareProjectFactAnalysisSnapshotV1(initial.facts);
  const restored =
    opening !== "restore"
      ? undefined
      : {
          restoreNormalization: async () => ({
            kind: "loaded" as const,
            snapshot: projectNormalizationSnapshotV1(
              initial.facts.derived,
              projectFactAnalysisSnapshotV1(initial.facts),
            )!,
          }),
        };
  const recovered = await preparer.recover(
    {
      kind: "accepted-revision",
      acceptedRevision: initial.accepted.accepted,
      derivationContext: derivation,
    },
    "accepted-facts-missing",
    new AbortController().signal,
    restored,
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  if (opening === "restore") expect(recovered.work.parsedSourceUnits).toBe(0);
  const acceptedHead = initial.accepted.accepted.head;
  const heads = new Map([[acceptedHead.projectId, acceptedHead]]);
  const owners = await ownerProvider(heads, options);
  // The cold oracle runs on its own provider: its complete preparation must not replace the
  // contributions the next incremental successor reuses.
  const coldOwners = await ownerProvider(
    heads,
    options.helmRoot === true ? { helmRoot: true } : {},
  );
  const beforeFacts = opening !== "prepare" ? recovered.recovered[0].facts : initial.facts;
  const before =
    opening !== "prepare"
      ? await emitted(
          owners,
          owners.prepareAccepted(beforeFacts, acceptedHead, new AbortController().signal),
        )
      : await emitted(owners, owners.prepare(beforeFacts, new AbortController().signal));
  // An interpreted client has no UI plan: its NF record carries the page. Nor has CSR.
  const uiPlan =
    derivation.admissionConfiguration.defaultExecutor.client === "esm" &&
    derivation.admissionConfiguration.ssr;
  expect(before.server.artifact.uiArtifact === undefined).toBe(!uiPlan);

  const expectUiAssets = (artifact: PreparedOwners["server"]["artifact"]) => {
    if (!uiPlan) return;
    const plan = decodeUiArtifactV1(artifact.uiArtifact!).plan;
    const expected = plan.modules
      .filter((module) => module.side === "client")
      .map((module) => module.entryKey.slice("assets/".length))
      .sort();
    expect(
      (artifact.assets ?? [])
        .filter((asset) => asset.path.startsWith("m/"))
        .map((asset) => asset.path)
        .sort(),
    ).toEqual(expected);
  };
  expectUiAssets(before.server.artifact);

  return Object.assign(
    async (changes: readonly Change[], derivationContext = derivation) => {
      const attempt = await prepareChanges(
        initial,
        preparer,
        changes,
        derivationContext,
        derivation,
      );
      if (attempt.prepared.authoredSites === undefined)
        throw new Error("source change lacks its roster transition");
      const prospective = attempt.prepared.facts;
      heads.set(
        prospective.normalized.revision.normalizedProjectRevisionId,
        attempt.prepared.authoredSites.nextRoster.head,
      );
      const entry = currentClientEntrySelectionV1(
        beforeFacts,
        prospective,
        prospective.impact.affectedPaths,
        before.client,
        () => {},
      );
      const workItems = retainedInvalidationScheduleV1(prospective);
      const events: ProjectOwnerWorkEventV1[] = [];
      const { value: successor, counts: work } = await counted(() =>
        emitted(
          owners,
          owners.prepareAffected!(
            {
              beforeFacts,
              before,
              prospective,
              affectedPaths: entry.affectedPaths,
              ...(workItems === undefined ? {} : { workItems }),
              currentEntryChanged: entry.changed,
              currentCompilerFacts: currentOwnerCompilerFactsV1(
                prospective,
                entry.affectedPaths,
                entry.entry,
                () => {},
              ),
              observe: (event) => events.push(event),
            },
            new AbortController().signal,
          ),
          (event) => events.push(event),
        ),
      );
      // Read before the cold oracle prepares the same snapshot again.
      const reports = retainedInterpretedReportsV1(prospective)?.map(
        (report) => [report.projection, report.mode, report.prepared] as const,
      );
      const cold = await emitted(
        coldOwners,
        coldOwners.prepare(prospective, new AbortController().signal),
      );
      expect(successor.server.artifact.uiArtifact === undefined).toBe(!uiPlan);
      expectUiAssets(successor.server.artifact);
      expectUiAssets(cold.server.artifact);
      // The authority id hashes the encoded artifact, UI plan bytes included (no byte deep-equal).
      expect(successor.server.artifactAuthorityId).toBe(cold.server.artifactAuthorityId);
      expect(successor.client.artifactAuthorityId).toBe(cold.client.artifactAuthorityId);
      expect(successor.client.manifest.authorityId).toBe(cold.client.manifest.authorityId);
      expect(clientRevisionApplicationClientV1(successor.client)?.id).toBe(
        clientRevisionApplicationClientV1(cold.client)?.id,
      );
      const pathsOf = (kind: ProjectOwnerWorkEventV1["kind"]) =>
        events
          .filter((event) => event.kind === kind)
          .map((event) => event.path!)
          .sort();
      return {
        facts: prospective,
        impact: prospective.impact,
        affectedPaths: entry.affectedPaths,
        complete: events.some((event) => event.kind === "complete-roster"),
        compiled: pathsOf("producer-compile"),
        uiCompile: pathsOf("producer-ui-compile"),
        uiAnalysis: pathsOf("producer-ui-analysis"),
        uiSeal: pathsOf("producer-ui-seal"),
        work,
        serverAnalysis: pathsOf("producer-server-analysis"),
        serverAnalysisModules: Object.fromEntries(
          ["reused", "rederived", "cold"].map((kind) => [
            kind,
            work[`service.server-analysis.modules.${kind}`] ?? 0,
          ]),
        ),
        serverEmit: pathsOf("producer-server-emit"),
        serverEmitModules: emissionCounts(work),
        serverPieceModules: Object.fromEntries(
          ["reused", "rederived", "cold"].map((kind) => [
            kind,
            work[`service.server-artifact-pieces.modules.${kind}`] ?? 0,
          ]),
        ),
        routeMetadataModules: routeMetadataCounts(work),
        get plan() {
          return decodeUiArtifactV1(successor.server.artifact.uiArtifact!).plan;
        },
        server: successor.server,
        coldServer: cold.server,
        client: successor.client,
        reports,
      };
    },
    {
      beforeFacts,
      before,
      retentions: serverAnalysisRetentionsOfV1(owners),
      /** Cold owner preparation of a successor, for cases the incremental path refuses. */
      cold: async (changes: readonly Change[]) =>
        emitted(
          coldOwners,
          coldOwners.prepare(
            (await prepareChanges(initial, preparer, changes, derivation, derivation)).prepared
              .facts,
            new AbortController().signal,
          ),
        ),
    },
  );
}

/** The entry's default App rendering the module's `Router` table. */
const entry =
  "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n";

/** The entry and home page of a project whose `Router` table lives in `tablePath`. */
const outsideEntry = (tablePath: string): Record<string, string> => ({
  "app/main.tsx": `import { Router } from "./${tablePath.slice("app/".length, -".tsx".length)}";\n${entry}`,
  "app/home.tsx": "export function Home(){ return <main>app</main>; }\n",
});

const files = (page: string) => ({
  "app/main.tsx":
    'import { Page } from "./page";\nimport { Other } from "./other";\n' +
    "export function App(){ return <main><Page /><Other /></main>; }\n",
  "app/page.tsx": page,
  "app/other.tsx": "export function Other(){ return <p>other</p>; }\n",
});

describe("UI-bearing affected owners from the revision preparer", () => {
  it(
    "prepares a warm interpreted successor with record-keyed evidence and no complete pass, equal to cold",
    { timeout: 300_000 },
    async () => {
      const derivationContext = contextFor(false, "interpreter");
      const source =
        'import { createSignal } from "solid-js"; import { Badge } from "./badge"; export default function App() { const [count, setCount] = createSignal(0); return <button title="before" onClick={() => setCount(count() + 1)}>{count()}<Badge /></button>; }';
      const badge = "export function Badge() { return <b>badge</b>; }";
      const initial = await material(
        sourceOf({ "app/main.tsx": source, "app/badge.tsx": badge }),
        derivationContext,
      );
      const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
      const recovered = await preparer.recover(
        {
          kind: "accepted-revision",
          acceptedRevision: initial.accepted.accepted,
          derivationContext,
        },
        "accepted-facts-missing",
        new AbortController().signal,
      );
      if (recovered.kind !== "recovered") throw new Error(`ordinary recovery ${recovered.kind}`);
      const head = initial.accepted.accepted.head;
      const heads = new Map([[head.projectId, head]]);
      const owners = createProjectOwnerProviderV1({
        projectId: SESSION,
        tenantId: SESSION,
        activationId: id("b3:", "ordinary-source-transition"),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: "app/main.tsx",
        clientEcosystemBuilder: await ecosystemBuilder(),
        sourceRosterHead: (projectId) => {
          const value = heads.get(projectId);
          if (value === undefined) throw new Error("unknown source head");
          return value;
        },
        clientPorts: {
          publish: async (modules) => ({
            imageId: asReleaseImageId(
              hashCanonicalId("b3:", E.encode(modules.map((row) => row.hash).join("\0"))),
            ),
          }),
        },
      });
      const beforeFacts = recovered.recovered[0].facts;
      const before = await emitted(
        owners,
        owners.prepareAccepted(beforeFacts, head, new AbortController().signal),
      );
      const change = await prepareChanges(
        initial,
        preparer,
        [
          {
            operation: "replace",
            path: "app/main.tsx",
            text: source.replace('title="before"', 'title="after"'),
          },
        ],
        derivationContext,
        derivationContext,
      );
      if (change.prepared.authoredSites === undefined) throw new Error("no roster transition");
      const prospective = change.prepared.facts;
      heads.set(
        prospective.normalized.revision.normalizedProjectRevisionId,
        change.prepared.authoredSites.nextRoster.head,
      );
      const entry = currentClientEntrySelectionV1(
        beforeFacts,
        prospective,
        prospective.impact.affectedPaths,
        before.client,
        () => {},
      );
      const workItems = retainedInvalidationScheduleV1(prospective);
      expect(workItems?.map((item) => item.owner)).toEqual(["app/main.tsx"]);
      const events: ProjectOwnerWorkEventV1[] = [];
      const compiled = await owners.prepareAffected!(
        {
          beforeFacts,
          before,
          prospective,
          authoredSiteTransition: change.prepared.authoredSites,
          affectedPaths: entry.affectedPaths,
          workItems,
          currentEntryChanged: entry.changed,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            entry.affectedPaths,
            entry.entry,
            () => {},
          ),
          observe: (event) => events.push(event),
        },
        new AbortController().signal,
      );
      if (compiled.kind !== "prepared") throw new Error(`ordinary successor ${compiled.kind}`);
      // The interpreted edit no longer selects the complete owner pass.
      expect(compiled.prepared.scope).toBe("affected");
      const after = await emitted(owners, Promise.resolve(compiled), (event) => events.push(event));
      expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
      // A warm successor from the accepted basis: only the edited unit is prepared and written; the
      // unchanged importee keeps its unit object. No declaration is server-owned.
      const reports = retainedInterpretedReportsV1(prospective);
      expect(
        reports?.map((report) => [report.projection, report.mode, report.prepared, report.changed]),
      ).toEqual([
        ["client", { kind: "warm", closure: "local" }, ["app/main.tsx"], ["app/main.tsx"]],
        ["server", { kind: "none" }, [], []],
      ]);
      const code = clientRevisionCompileUnitsV1(after.client)
        .map((bytes) => new TextDecoder().decode(bytes))
        .join("\n");
      // Interpreted modules are published as units and a record, never as JavaScript.
      expect(code).not.toContain("interpreterStateTransition");
      const previous = clientRevisionApplicationClientV1(before.client);
      const next = clientRevisionApplicationClientV1(after.client);
      expect(previous).toBeDefined();
      expect(next).toBeDefined();
      expect(next!.id).not.toBe(previous!.id);
      expect(next!.units.get("app/badge.tsx")).toBe(previous!.units.get("app/badge.tsx"));
      expect(clientRevisionApplicationTransitionV1(after.client)).toMatchObject({
        predecessor: previous!.id,
        breaks: [],
      });
      // Output equals a cold preparation of the same facts.
      const cold = await emitted(owners, owners.prepare(prospective, new AbortController().signal));
      expect(next!.id).toBe(clientRevisionApplicationClientV1(cold.client)!.id);
      expect(new TextDecoder().decode(next!.recordBytes)).toBe(
        new TextDecoder().decode(clientRevisionApplicationClientV1(cold.client)!.recordBytes),
      );
      expect(after.client.artifactAuthorityId).toBe(cold.client.artifactAuthorityId);
      expect(after.client.manifest.authorityId).toBe(cold.client.manifest.authorityId);
      expect(after.server.artifact.serverRecordId).toBe(cold.server.artifact.serverRecordId);
      expect(after.server.artifactAuthorityId).toBe(cold.server.artifactAuthorityId);
    },
  );

  // #1269: a move that changes the children of two same-tag siblings. The move's own evidence and
  // the matcher's literal-attribute rung each pair both `div`s, so `right` keeps its state.
  it(
    "carries the rows a jsx.move kept to the interpreted successor's state relation",
    { timeout: 300_000 },
    async () => {
      const derivationContext = contextFor(false, "interpreter");
      const source = `import { createSignal } from "solid-js";
function Counter(props: { name: string }) {
  const [count, setCount] = createSignal(0);
  return <button onClick={() => setCount(count() + 1)}>{props.name} {count()}</button>;
}
export default function App() {
  return (
    <main>
      <div class="counters">
        <Counter name="solo" />
        <p>between</p>
        <Counter name="right" />
      </div>
      <div class="empty">
        <i>slot</i>
      </div>
    </main>
  );
}
`;
      const path = "app/main.tsx";
      const initial = await material(sourceOf({ [path]: source }), derivationContext);
      const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
      const recovered = await preparer.recover(
        {
          kind: "accepted-revision",
          acceptedRevision: initial.accepted.accepted,
          derivationContext,
        },
        "accepted-facts-missing",
        new AbortController().signal,
      );
      if (recovered.kind !== "recovered") throw new Error(`ordinary recovery ${recovered.kind}`);
      const head = initial.accepted.accepted.head;
      const heads = new Map([[head.projectId, head]]);
      const owners = createProjectOwnerProviderV1({
        projectId: SESSION,
        tenantId: SESSION,
        activationId: id("b3:", "ordinary-move-transition"),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: path,
        clientEcosystemBuilder: await ecosystemBuilder(),
        sourceRosterHead: (projectId) => {
          const value = heads.get(projectId);
          if (value === undefined) throw new Error("unknown source head");
          return value;
        },
        clientPorts: {
          publish: async (modules) => ({
            imageId: asReleaseImageId(
              hashCanonicalId("b3:", E.encode(modules.map((row) => row.hash).join("\0"))),
            ),
          }),
        },
      });
      const beforeFacts = recovered.recovered[0].facts;
      const before = await emitted(
        owners,
        owners.prepareAccepted(beforeFacts, head, new AbortController().signal),
      );
      // The move as the batch path runs it: the executor over the accepted NF.
      const accepted = await normalizeProjectSourcesForDerive([{ path, source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const find = (test: (node: NormNode) => boolean): NormNode => {
        let found: NormNode | undefined;
        const visit = (node: NormNode): void => {
          if (node.kind === "Element" && test(node)) found = node;
          forEachChild(node, visit);
        };
        visit(accepted.files[0]!.nf);
        return found!;
      };
      const text = (node: NormNode) => JSON.stringify(node);
      const outcome = applyNfOperationsV1({
        catalogRecords: NO_CATALOG_RECORDS_V1,
        files: accepted.files,
        operations: [
          {
            kind: "jsx.move",
            target: {
              kind: "node",
              path,
              id: find((node) => node.atoms[0] === "Counter" && text(node).includes('"solo"')).id,
            },
            parent: {
              kind: "node",
              path,
              id: find((node) => node.atoms[0] === "div" && text(node).includes('"empty"')).id,
            },
            placement: { kind: "last" },
          },
        ],
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      const moved = outcome.changed[0]!;
      expect(moved.kept?.length).toBeGreaterThan(0);
      const fill = (keep: boolean, batch = outcome) =>
        deriveProjectOperationsV1(
          {
            kind: "applied",
            change: { kind: "source-change", version: 1, changes: [] as never },
            files: [{ path, source: batch.changed[0]!.text }],
            outcome: keep ? batch : { ...batch },
            modules: [],
            covered: false,
            unqualified: true,
            libraryPaths: [],
            templates: [],
          },
          accepted,
          { nodeBuiltinImports: "refused" },
          async (derivation) => derivation,
        );
      const derivation = (await fill(true)).value;
      expect(derivation?.keptNodes?.map((row) => row.path)).toEqual([path]);
      // A copied executor result is not the issued one, and reports nothing.
      expect((await fill(false)).value).toBeUndefined();

      const successor = async (
        templateFill?: ProjectOperationsDerivationV1,
        savedText = moved.text,
      ) => {
        const change = await prepareChanges(
          initial,
          preparer,
          [{ operation: "replace", path, text: savedText }],
          derivationContext,
          derivationContext,
          templateFill,
        );
        const sites = change.prepared.authoredSites!;
        const prospective = change.prepared.facts;
        heads.set(
          prospective.normalized.revision.normalizedProjectRevisionId,
          sites.nextRoster.head,
        );
        const entry = currentClientEntrySelectionV1(
          beforeFacts,
          prospective,
          prospective.impact.affectedPaths,
          before.client,
          () => {},
        );
        const compiled = await owners.prepareAffected!(
          {
            beforeFacts,
            before,
            prospective,
            authoredSiteTransition: sites,
            affectedPaths: entry.affectedPaths,
            workItems: retainedInvalidationScheduleV1(prospective),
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
        );
        if (compiled.kind !== "prepared") throw new Error(`ordinary successor ${compiled.kind}`);
        const after = await emitted(owners, Promise.resolve(compiled));
        const input = change.prepared.input;
        return {
          sites,
          client: after.client,
          changeId: input.kind === "project-change" ? input.changeId : undefined,
        };
      };
      /** The origins a page binds from a record's units, as `shared-client-adapter.ts` does. */
      const originsOf = (
        prepared: NonNullable<ReturnType<typeof clientRevisionApplicationClientV1>>,
      ): InterpreterSourceOriginsV1 =>
        composeInterpreterSourceOriginsFromUnitsV1({
          rosterId: prepared.record.siteRosterId!,
          units: prepared.record.units.map(({ path: unitPath }) => {
            const unit = prepared.units.get(unitPath)!;
            return bindInterpreterUnitSourceOriginsV1({
              path: unitPath,
              module: unit.node,
              sites: unit.unit.sites,
              reader: INTERPRETER_ORIGIN_NF_READER,
            });
          }),
        });
      const previous = clientRevisionApplicationClientV1(before.client)!;
      const usePairs = (client: typeof before.client, withBatchRows = true) => {
        const next = clientRevisionApplicationClientV1(client)!;
        const transition = clientRevisionApplicationTransitionV1(client)!;
        const from = originsOf(previous);
        const to = originsOf(next);
        const uses = (origins: InterpreterSourceOriginsV1) =>
          origins.origins.filter(
            (origin) => origin.kind === "component" && origin.relativePath.length === 0,
          );
        const proof = deriveInterpreterStateCorrespondenceFromRecordsV1({
          previous: { recordId: previous.id, origins: from },
          next: { recordId: next.id, origins: to },
          evidence: {
            previous: transition.predecessor,
            next: next.id,
            step: "accepted",
            breaks: transition.breaks,
            ...(transition.sitePairs === undefined ? {} : { sitePairs: transition.sitePairs }),
            ...(transition.batchRows === undefined || !withBatchRows
              ? {}
              : { batchRows: transition.batchRows }),
          },
        });
        // Uses in source order: before, solo then right; after, right then solo.
        return proof.pairs.flatMap((pair) => {
          const at = uses(from).findIndex((use) => use.originId === pair.previous);
          return at < 0 ? [] : [[at, uses(to).findIndex((use) => use.originId === pair.next)]];
        });
      };

      const withMove = await successor(derivation);
      expect(withMove.sites.keptNodes).toEqual(derivation!.keptNodes);
      expect(
        clientRevisionApplicationTransitionV1(withMove.client)?.sitePairs?.length,
      ).toBeGreaterThan(0);
      // `right` keeps its state; the moved `solo`, now under another parent, starts fresh.
      expect(usePairs(withMove.client)).toEqual([[1, 0]]);

      // The same bytes saved as a hand edit carry no such evidence: the matcher pairs the columns
      // by class and `right` by its name, so it gets the same use pair. The change is another one.
      const byHand = await successor();
      expect(byHand.sites.keptNodes).toBeUndefined();
      expect(clientRevisionApplicationTransitionV1(byHand.client)?.sitePairs).toBeUndefined();
      expect(usePairs(byHand.client)).toEqual([[1, 0]]);
      // The accepted correspondence of that save comes from the same matcher.
      const acceptedRow = (opening: string) => {
        const element = byHand.sites.previousRoster.rows.find(
          (row) =>
            row.kind === "element" &&
            source.slice(row.span.start, row.span.end).startsWith(opening),
        )!;
        const row = byHand.sites.correspondence.authoredSites.find(
          (candidate) =>
            candidate.kind !== "add" &&
            authoredSiteRefKey(candidate.previous) === authoredSiteRefKey(element.ref),
        )!;
        return row.kind === "preserve" && row.evidence.kind === "structural"
          ? row.evidence.rung
          : row.kind;
      };
      expect(acceptedRow('<div class="counters"')).toBe("literal-attributes");
      expect(acceptedRow('<div class="empty"')).toBe("literal-attributes");
      expect(acceptedRow('<Counter name="right"')).toBe("literal-attributes");
      expect(acceptedRow('<Counter name="solo"')).toBe("remove");
      // The batch's own save takes its kept nodes into the accepted correspondence too: the
      // columns and `right` keep their elements, and the moved `solo` breaks at its new parent.
      const keptRow = (opening: string) => {
        const element = withMove.sites.previousRoster.rows.find(
          (row) =>
            row.kind === "element" &&
            source.slice(row.span.start, row.span.end).startsWith(opening),
        )!;
        const row = withMove.sites.correspondence.authoredSites.find(
          (candidate) =>
            candidate.kind !== "add" &&
            authoredSiteRefKey(candidate.previous) === authoredSiteRefKey(element.ref),
        )!;
        return row.kind === "preserve" || row.kind === "break"
          ? `${row.kind} ${row.evidence.kind}`
          : row.kind;
      };
      expect(keptRow('<div class="counters"')).toBe("preserve operation");
      expect(keptRow('<div class="empty"')).toBe("preserve operation");
      expect(keptRow('<Counter name="right"')).toBe("preserve operation");
      expect(keptRow('<Counter name="solo"')).toBe("break operation");
      expect(withMove.changeId).toMatch(/^b3:/u);
      expect(byHand.changeId).not.toBe(withMove.changeId);

      // A module saved with another NF root than the executor's result keeps no nodes.
      const diverged = await successor({
        ...derivation!,
        keptNodes: derivation!.keptNodes!.map((module) => ({
          ...module,
          root: `b3:${"0".repeat(64)}`,
        })),
      });
      expect(diverged.sites.keptNodes).toBeUndefined();
      expect(clientRevisionApplicationTransitionV1(diverged.client)?.sitePairs).toBeUndefined();
      expect(usePairs(diverged.client)).toEqual([[1, 0]]);
      // A move names no row the batch removed or made.
      expect(clientRevisionApplicationTransitionV1(withMove.client)?.batchRows).toBeUndefined();

      // A batch that removes `solo` and inserts an equal `solo` use last: the transition names the
      // removed and the made use, so the new use starts fresh and `right` keeps its state.
      const reinserted = applyNfOperationsV1({
        catalogRecords: NO_CATALOG_RECORDS_V1,
        files: accepted.files,
        operations: [
          {
            kind: "jsx.remove",
            target: {
              kind: "node",
              path,
              id: find((node) => node.atoms[0] === "Counter" && text(node).includes('"solo"')).id,
            },
          },
          {
            kind: "jsx.insert",
            parent: {
              kind: "node",
              path,
              id: find((node) => node.atoms[0] === "div" && text(node).includes('"counters"')).id,
            },
            placement: { kind: "last" },
            source: '<Counter name="solo" />',
          },
        ],
      });
      if (reinserted.kind !== "applied") throw new Error(JSON.stringify(reinserted));
      const withReinsert = await successor(
        (await fill(true, reinserted)).value,
        reinserted.changed[0]!.text,
      );
      const batchRows = clientRevisionApplicationTransitionV1(withReinsert.client)?.batchRows;
      expect([batchRows?.removed.length, batchRows?.made.length]).toEqual([1, 1]);
      expect(usePairs(withReinsert.client)).toEqual([[1, 0]]);
      // Without them, the removed `solo`'s state would move into the new one.
      expect(usePairs(withReinsert.client, false)).toEqual([
        [0, 1],
        [1, 0],
      ]);
    },
  );

  it(
    "cold and incremental preparation agree for a direct server call inside a component memo",
    {
      timeout: 300_000,
    },
    async () => {
      const page = (label: string) =>
        'import { createMemo } from "solid-js";\n' +
        'import { readLabel, readOtherLabel } from "./read-label";\n' +
        `export function Page(){ const value = createMemo(() => readLabel("${label}")); return <p>{value()}</p>; }\n`;
      const authored = {
        ...files(page("one")),
        "app/read-label.ts":
          'export async function readLabel(label: string): Promise<string> { "use server"; return label; }\n' +
          'export async function readOtherLabel(label: string): Promise<string> { "use server"; return label; }\n',
      };
      const edit = await uiHarness(authored, "prepare");
      const result = await edit([
        { operation: "replace", path: "app/page.tsx", text: page("two") },
      ]);
      expect(result.plan.entry.client).toBeNull();
      expect(result.server.sourcePaths).toEqual(["app/read-label.ts"]);
      const unused = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: sourceOf({
            ...authored,
            "app/page.tsx":
              'import { createMemo } from "solid-js";\n' +
              'import { readLabel } from "./read-label";\n' +
              'export function Page(){ const value = createMemo(() => "unused"); return <p>{value()}</p>; }\n',
          }),
          assets,
          derivationContext: context,
        },
        new AbortController().signal,
      );
      expect(serverOperationClaimOwnerMatchesColdFactsV1(result.server, unused.facts)).toBe(false);
      const other = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: sourceOf({
            ...authored,
            "app/page.tsx": page("two").replace('readLabel("two")', 'readOtherLabel("two")'),
          }),
          assets,
          derivationContext: context,
        },
        new AbortController().signal,
      );
      expect(serverOperationClaimOwnerMatchesColdFactsV1(result.server, other.facts)).toBe(false);
    },
  );

  it(
    "matches multiple inline declarations in the exact cold operation roster",
    {
      timeout: 300_000,
    },
    async () => {
      const page = (label: string) =>
        'import { query } from "@solidjs/router";\n' +
        'import { createMemo } from "solid-js";\n' +
        'export const first = query(async (): Promise<string> => { "use server"; return "ok"; }, "first");\n' +
        'export const second = query(async (): Promise<string> => { "use server"; return "other"; }, "second");\n' +
        `export function Page(){ const value = createMemo(() => first() + second()); return <p>${label} {value()}</p>; }\n`;
      const result = await (
        await uiHarness(files(page("one")), "prepare")
      )([{ operation: "replace", path: "app/page.tsx", text: page("two") }]);
      expect(result.server.sourcePaths).toEqual(["app/page.tsx", "app/page.tsx"]);
      expect(new Set(result.server.rows.map((row) => row.declarationId)).size).toBe(2);
    },
  );

  it(
    "preserves one callable's operation and query references across the owner join",
    {
      timeout: 300_000,
    },
    async () => {
      const page = (label: string) =>
        'import { query } from "@solidjs/router";\n' +
        'import { createMemo } from "solid-js";\n' +
        'import { readLabel } from "./read-label";\n' +
        'export const wrapped = query(readLabel, "wrapped");\n' +
        `export function Page(){ const value = createMemo(() => readLabel("${label}") + wrapped("${label}")); return <p>{value()}</p>; }\n`;
      const edit = await uiHarness(
        {
          ...files(page("one")),
          "app/read-label.ts":
            'import { GET } from "@solidjs/web/server-functions";\n' +
            'export const readLabel = GET(async (label: string): Promise<string> => { "use server"; return label; });\n',
        },
        "prepare",
      );
      const result = await edit([
        { operation: "replace", path: "app/page.tsx", text: page("two") },
      ]);
      const artifact = decodeNativeSolidDataOperations(
        result.server.artifact.nativeSolidDataOperations!,
      );
      expect(artifact.serverReferences).toHaveLength(2);
      const references = [...artifact.serverReferences].sort((a, b) =>
        a.transport.localeCompare(b.transport),
      );
      expect(references.map((row) => [row.modulePath, row.exportName, row.transport])).toEqual([
        ["app/read-label.ts", "readLabel", "operation"],
        ["app/read-label.ts", "readLabel", "query"],
      ]);
      expect(references[0]!.serverReferenceId).not.toBe(references[1]!.serverReferenceId);
      expect(references[0]).toMatchObject({
        callableId: references[1]!.callableId,
        callableVersion: references[1]!.callableVersion,
        declarationId: references[1]!.declarationId,
      });
      expect(artifact.queries).toHaveLength(1);
      expect(artifact.queries[0]!.sourceServerReferenceId).toBe(references[1]!.serverReferenceId);
    },
  );

  it(
    "cold and incremental plans agree after a server-only edit beside an island",
    {
      timeout: 300_000,
    },
    async () => {
      const edit = await uiHarness(
        {
          "app/main.tsx":
            'import { Editor } from "./editor";\nexport default function App(){ return <main><p>server 1</p><Editor /></main>; }\n',
          "app/editor.tsx":
            'import { createSignal } from "solid-js";\nexport function Editor(){ const [value, setValue] = createSignal("draft"); return <button onClick={() => setValue("changed")}>{value()}</button>; }\n',
        },
        "prepare",
      );
      const result = await edit([
        {
          operation: "replace",
          path: "app/main.tsx",
          text: 'import { Editor } from "./editor";\nexport default function App(){ return <main><p>server 2</p><Editor /></main>; }\n',
        },
      ]);
      expect(result.uiCompile).not.toContain("app/editor.tsx");
      // The changed source owner and generated project entry link; the island owner is retained.
      expect(result.work["client-executor.ui-owner-link.linked"]).toBe(2);
      expect(result.work["client-executor.ui-owner-link.reused"]).toBeGreaterThan(0);
      expect(result.work["client-executor.client-whole-link.linked"] ?? 0).toBe(0);
      const beforeModules = decodeUiArtifactV1(
        edit.before.server.artifact.uiArtifact!,
      ).serverModules;
      const afterModules = decodeUiArtifactV1(result.server.artifact.uiArtifact!).serverModules;
      const shared = Object.keys(beforeModules).filter(
        (key) => /uiModules\/[0-9a-f]+\.js$/.test(key) && key in afterModules,
      );
      expect(shared.length).toBeGreaterThan(0);
      for (const key of shared) expect(afterModules[key]).toBe(beforeModules[key]);
    },
  );

  // An SSR publication carries the generated Helm root. A whole-root document
  // seals it as both entries; an island document renders it on the server only.
  it(
    "an SSR plan seals the generated Helm root as the entry of both projections",
    {
      timeout: 300_000,
    },
    async () => {
      const root = `${SESSION}#host-helm-root`;
      const counter = (label: string) =>
        'import { createSignal } from "solid-js";\n' +
        `export default function App(){ const [value, setValue] = createSignal("${label}"); ` +
        'return <main><button onClick={() => setValue("changed")}>{value()}</button></main>; }\n';
      const whole = await (
        await uiHarness({ "app/main.tsx": counter("one") }, "prepare", { helmRoot: true })
      )([{ operation: "replace", path: "app/main.tsx", text: counter("two") }]);
      expect(whole.plan.entry.server.declarationSlot).toBe(root);
      expect(whole.plan.entry.client?.declarationSlot).toBe(root);

      const page = (label: string) =>
        'import { Editor } from "./editor";\n' +
        `export default function App(){ return <main><p>${label}</p><Editor /></main>; }\n`;
      const islands = await (
        await uiHarness(
          {
            "app/main.tsx": page("server 1"),
            "app/editor.tsx":
              'import { createSignal } from "solid-js";\nexport function Editor(){ const [value, setValue] = createSignal("draft"); return <button onClick={() => setValue("changed")}>{value()}</button>; }\n',
          },
          "prepare",
          { helmRoot: true },
        )
      )([{ operation: "replace", path: "app/main.tsx", text: page("server 2") }]);
      expect(islands.plan.entry.server.declarationSlot).toBe(root);
      expect(islands.plan.entry.client).toBeNull();
    },
  );

  it.each(["prepare", "restore"] as const)(
    "cold and incremental route facts agree after a leaf edit under a server layout with an island (%s)",
    {
      timeout: 300_000,
    },
    async (opening) => {
      const main = (leafRoute: string) =>
        'import { createRouter } from "@solidjs/router";\nimport { Layout } from "./layout";\n' +
        'import { Leaf } from "./leaf";\n' +
        'const Router = createRouter({ routes: [{ path: "/projects/:id", component: Layout, children: [' +
        `${leafRoute}] }] });\n` +
        "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n";
      const routed = (leaf: string) => ({
        "app/main.tsx": main('{ path: "/tasks", component: Leaf }'),
        "app/layout.tsx":
          'import { Editor } from "./editor";\n' +
          "export function Layout(props: { children?: unknown }){ return <div><Editor /><section>{props.children}</section></div>; }\n",
        "app/editor.tsx":
          'import { createSignal } from "solid-js";\nexport function Editor(){ const [value, setValue] = createSignal("draft"); return <button onClick={() => setValue("changed")}>{value()}</button>; }\n',
        "app/leaf.tsx": leaf,
      });
      const edit = await uiHarness(
        routed("export function Leaf(){ return <p>leaf 1</p>; }\n"),
        opening,
      );
      const result = await edit([
        {
          operation: "replace",
          path: "app/leaf.tsx",
          text: "export function Leaf(){ return <p>leaf 2</p>; }\n",
        },
      ]);
      expect(result.complete).toBe(false);
      expect(
        result.plan.routes
          ?.map((route) => [route.render, route.params, route.search, route.slots.length])
          .sort(),
      ).toEqual([
        ["server", ["id"], false, 0],
        ["server", ["id"], false, 1],
      ]);
      // Declaring a search schema changes only that level's fact, identically on both paths.
      const searched = await edit([
        {
          operation: "replace",
          path: "app/main.tsx",
          text: main('{ path: "/tasks/:taskId?", component: Leaf, search: { "~standard": {} } }'),
        },
      ]);
      expect(
        searched.plan.routes
          ?.map((route) => [route.params, route.search, route.slots.length])
          .sort(),
      ).toEqual([
        [["id"], false, 1],
        [["id", "taskId"], true, 0],
      ]);
    },
  );

  it(
    "a route-less page reaching an action through useAction stays addressed beside the action module's query",
    {
      timeout: 300_000,
    },
    async () => {
      // The action's module declares a query and names its source in a third module. Neither
      // joins the page's compile: the page emits its own action uses only.
      const page = (label: string) =>
        'import { useAction } from "@solidjs/router";\n' +
        'import { act } from "./data";\n' +
        "export function Page(){ const run = useAction(act); " +
        `return <button onClick={() => { void run("a"); }}>${label}</button>; }\n`;
      const edit = await uiHarness(
        {
          "app/ops.ts":
            'import { GET } from "@solidjs/web/server-functions";\n' +
            'export async function save(id: string): Promise<boolean> { "use server"; return id.length > 0; }\n' +
            'export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
          "app/data.ts":
            'import { action, query } from "@solidjs/router";\nimport { save, load } from "./ops";\n' +
            'export const act = action(save, "act");\nexport const q = query(load, "q");\n',
          "app/page.tsx": page("one"),
          "app/main.tsx":
            'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
            'import { q } from "./data";\nfunction Home(){ return <main>app</main>; }\n' +
            'const Router = createRouter({ routes: [{ path: "/", component: Home },\n' +
            '  { path: "/p", preload: () => q("x"), component: Page }] });\n' +
            "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n",
        },
        "prepare",
      );
      const result = await edit([
        { operation: "replace", path: "app/page.tsx", text: page("two") },
      ]);
      expect(result.complete).toBe(false);
    },
  );

  // The browser applies a UI successor in place only while its entry key and client modules stay
  // the same. Client code names a query by source key; its read ids are per-release server
  // identities, so a query key edit changes only those.
  it(
    "keeps the browser entry across a text edit of an explicit-route page that reads a query",
    {
      timeout: 300_000,
    },
    async () => {
      const page = (key: string, note: string) =>
        'import { query } from "@solidjs/router";\n' +
        'import { createMemo } from "solid-js";\nimport { load } from "./ops";\nimport { Button } from "./button";\n' +
        `const q = query(load, "${key}");\n` +
        'export function Page(){ const value = createMemo(() => q("k"));\n' +
        `  return <article><p>{value()}</p><p>${note}</p><Button /></article>; }\n`;
      const edit = await uiHarness(
        {
          "app/ops.ts":
            'import { GET } from "@solidjs/web/server-functions";\n' +
            'export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
          "app/button.tsx":
            'import { createSignal } from "solid-js";\n' +
            "export function Button(){ const [n, setN] = createSignal(0); return <button onClick={() => setN(n() + 1)}>{n()}</button>; }\n",
          "app/page.tsx": page("q", "note 1"),
          "app/main.tsx":
            'import { createRouter, type RouteSectionProps } from "@solidjs/router";\nimport { Page } from "./page";\n' +
            "export function Shell(props: RouteSectionProps){ return <div>{props.children}</div>; }\n" +
            'const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/p", component: Page }] }] });\n' +
            "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n",
        },
        "prepare",
      );
      const before = decodeUiArtifactV1(edit.before.server.artifact.uiArtifact!).plan;
      const client = (plan: UiPlanV1) => plan.modules.filter((module) => module.side === "client");
      expect(before.queryUseSiteIds).toHaveLength(1);

      const text = await edit([
        { operation: "replace", path: "app/page.tsx", text: page("q", "note 2") },
      ]);
      expect(text.plan.browserEntryKey).toBe(before.browserEntryKey);
      expect(client(text.plan)).toEqual(client(before));
      expect(text.plan.queryUseSiteIds).toEqual(before.queryUseSiteIds);

      // A query key edit is a new query: the read's id changes, the entry and client modules do not.
      const rekeyed = await edit([
        { operation: "replace", path: "app/page.tsx", text: page("q2", "note 1") },
      ]);
      expect(rekeyed.plan.queryUseSiteIds).toHaveLength(1);
      expect(rekeyed.plan.queryUseSiteIds).not.toEqual(before.queryUseSiteIds);
      expect(rekeyed.plan.browserEntryKey).toBe(before.browserEntryKey);
      expect(client(rekeyed.plan)).toEqual(client(before));
    },
  );

  // The Router tree records each statement it reads by content id, so a text edit beside the
  // route table in the same module keeps the tree, and with it the native data artifact. The
  // reused artifact's module rows stay retained for the next assembly.
  it(
    "reuses the Router tree and native data across a text edit beside the route table, equal to cold",
    { timeout: 300_000 },
    async () => {
      const main = (title: string) =>
        'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
        'import { q } from "./data";\n' +
        `function Home(){ return <main><h1>${title}</h1></main>; }\n` +
        'const Router = createRouter({ routes: [{ path: "/", component: Home },\n' +
        '  { path: "/p", preload: () => q("x"), component: Page }] });\n' +
        "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n";
      const data = (extra: string) =>
        'import { query } from "@solidjs/router";\nimport { load } from "./ops";\n' +
        'export const q = query(load, "q");\n' +
        extra;
      const edit = await uiHarness(
        {
          "app/ops.ts":
            'import { GET } from "@solidjs/web/server-functions";\n' +
            'export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
          "app/data.ts": data(""),
          "app/page.tsx": "export function Page(){ return <p>page</p>; }\n",
          "app/main.tsx": main("one"),
        },
        "prepare",
      );
      const text = await edit([{ operation: "replace", path: "app/main.tsx", text: main("two") }]);
      expect(text.work["service.native-router-tree.reused"]).toBe(1);
      expect(text.work["service.native-router-tree.derived"] ?? 0).toBe(0);
      expect(text.work["service.native-solid-data-operations.reused"]).toBe(1);
      expect(text.work["service.native-solid-data-operations.assembled"] ?? 0).toBe(0);
      expect(
        decodeNativeSolidDataOperations(text.server.artifact.nativeSolidDataOperations!),
      ).toEqual(
        decodeNativeSolidDataOperations(text.coldServer.artifact.nativeSolidDataOperations!),
      );
      // The edited module's rows are retained under its new id, though nothing was assembled.
      expect(
        edit.retentions
          .flatMap((retention) => retention.retainedParts())
          .filter((part) => part.name === "native-data-rows")
          .map((part) => part.path),
      ).toContain("app/main.tsx");

      // A new query forces the next assembly, which reuses the edited module's retained rows and
      // their encoding (with them dropped, it encodes three parts and reuses one); a part whose
      // bytes equal its module's last encoded part takes that piece unhashed.
      const next = await edit([
        { operation: "replace", path: "app/main.tsx", text: main("two") },
        {
          operation: "replace",
          path: "app/data.ts",
          text: data('export const r = query(load, "r");\n'),
        },
      ]);
      expect(next.work["service.native-solid-data-operations.assembled"]).toBe(1);
      expect(next.work["program.native-data-module-part.encoded"]).toBe(1);
      expect(next.work["program.native-data-module-part.reused-by-bytes"]).toBe(1);
      expect(next.work["program.native-data-module-part.reused"]).toBe(2);
      expect(
        decodeNativeSolidDataOperations(next.server.artifact.nativeSolidDataOperations!),
      ).toEqual(
        decodeNativeSolidDataOperations(next.coldServer.artifact.nativeSolidDataOperations!),
      );
    },
  );

  // Project resolution has no directory index; `./b` resolves to exactly one
  // of `b.ts`/`b.tsx`. Renaming the target moves the resolution of an
  // importer whose own text does not change.
  it(
    "re-resolves an importer whose text is unchanged when its target module is renamed",
    {
      timeout: 300_000,
    },
    async () => {
      const edit = await uiHarness(
        {
          ...files(
            'import { LABEL } from "./b";\nexport function Page(){ return <p>{LABEL}</p>; }\n',
          ),
          "app/b.ts": 'export const LABEL = "ts";\n',
        },
        "prepare",
      );
      const result = await edit([
        { operation: "remove", path: "app/b.ts" },
        { operation: "create", path: "app/b.tsx", text: 'export const LABEL = "tsx";\n' },
      ]);
      expect(result.impact.changedPaths).toEqual(["app/b.ts", "app/b.tsx"]);
      // `./b` now resolves to `app/b.tsx`; the unchanged importer is affected.
      expect(result.affectedPaths).toContain("app/page.tsx");
      expect(result.uiCompile).toContain("app/page.tsx");
      expect(result.uiCompile).not.toContain("app/other.tsx");
    },
  );

  it(
    "continues incrementally after restart recovery of the accepted owners",
    {
      timeout: 300_000,
    },
    async () => {
      const edit = await uiHarness(
        files("export function Page(){ return <p>page 1</p>; }\n"),
        "restart",
      );
      const result = await edit([
        {
          operation: "replace",
          path: "app/page.tsx",
          text: "export function Page(){ return <p>page 2</p>; }\n",
        },
      ]);
      expect(result.complete).toBe(false);
      // The preparer's closure includes the importer; the unrelated owner is retained.
      expect(result.affectedPaths).toEqual(["app/main.tsx", "app/page.tsx"]);
      expect(result.uiCompile).toEqual(["app/main.tsx", "app/page.tsx"]);
      expect(result.uiAnalysis).toEqual(["app/main.tsx", "app/page.tsx"]);
    },
  );

  // Accepted reconstruction follows its genuine admitted configuration and
  // the durable server artifact's UI presence.
  it(
    "restart recovery follows the accepted configuration and durable UI presence",
    {
      timeout: 300_000,
    },
    async () => {
      const acceptedContext = contextFor(false);
      const initial = await material(
        sourceOf(files("export function Page(){ return <p>page 1</p>; }\n")),
        acceptedContext,
      );
      const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
      const recovered = await preparer.recover(
        {
          kind: "accepted-revision",
          acceptedRevision: initial.accepted.accepted,
          derivationContext: acceptedContext,
        },
        "accepted-facts-missing",
        new AbortController().signal,
      );
      if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
      const acceptedHead = initial.accepted.accepted.head;
      const heads = new Map([[acceptedHead.projectId, acceptedHead]]);
      const baseOptions = {
        projectId: SESSION,
        tenantId: SESSION,
        activationId: id("b3:", `${SESSION}-activation`),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: "app/main.tsx",
        clientPorts: Object.freeze({
          publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
            Object.freeze({
              imageId: asReleaseImageId(
                hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
              ),
            }),
        }),
        sourceRosterHead: (projectId: typeof acceptedHead.projectId) => {
          const head = heads.get(projectId);
          if (head === undefined) throw new Error(`no source-roster head for ${projectId}`);
          return head;
        },
      } as const;

      // Accepted with SSR off: the durable server artifact carries no UI carrier.
      const uiOff = createProjectOwnerProviderV1({
        ...baseOptions,
        clientEcosystemBuilder: await ecosystemBuilder(),
      });
      const before = await emitted(
        uiOff,
        uiOff.prepare(initial.facts, new AbortController().signal),
      );
      expect(before.server.artifact.uiArtifact).toBeUndefined();

      // The restarted supplier reconstructs the exact accepted configuration.
      const restarted = createProjectOwnerProviderV1({
        ...baseOptions,
        clientEcosystemBuilder: await ecosystemBuilder(),
        acceptedDelivery: async () => ({ uiArtifact: false, helmRoot: false }),
      });
      const attempt = await restarted.prepareAccepted(
        recovered.recovered[0].facts,
        acceptedHead,
        new AbortController().signal,
        undefined,
        initial.accepted.accepted,
      );
      if (attempt.kind !== "prepared") {
        throw new Error(
          `accepted restart recovery ${attempt.kind}: ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : [])}`,
        );
      }
      const after = await emitted(restarted, Promise.resolve(attempt));
      expect(after.server.artifact.uiArtifact).toBeUndefined();
      expect(after.server.artifactAuthorityId).toBe(before.server.artifactAuthorityId);
    },
  );

  // The generated Helm root follows the same rule. Flipping delivery.ssr on turns the
  // current `helmRoot` off; a reconstruction that recompiled the client unwrapped would drop
  // `karst/helm` from its ecosystem roster and select a different derivation context
  // (KST_AUTHORING_COORDINATION_FAILED). The first successor then follows the current setting.
  it(
    "restart recovery reproduces the accepted Helm root, and the next successor follows the current setting",
    {
      timeout: 300_000,
    },
    async () => {
      const initial = await material(
        sourceOf(files("export function Page(){ return <p>page 1</p>; }\n")),
      );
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
      const acceptedHead = initial.accepted.accepted.head;
      const heads = new Map([[acceptedHead.projectId, acceptedHead]]);
      const baseOptions = {
        projectId: SESSION,
        tenantId: SESSION,
        activationId: id("b3:", `${SESSION}-activation`),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: "app/main.tsx",
        clientPorts: Object.freeze({
          publish: async (modules: Parameters<CompileRevisionPorts["publish"]>[0]) =>
            Object.freeze({
              imageId: asReleaseImageId(
                hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
              ),
            }),
        }),
        sourceRosterHead: (projectId: typeof acceptedHead.projectId) => {
          const head = heads.get(projectId);
          if (head === undefined) throw new Error(`no source-roster head for ${projectId}`);
          return head;
        },
      } as const;

      // Accepted wrapped: the client entry is the generated Helm root.
      const wrapped = createProjectOwnerProviderV1({
        ...baseOptions,
        clientEcosystemBuilder: await ecosystemBuilder(),
        helmRoot: true,
      });
      const acceptedAttempt = await wrapped.prepare(initial.facts, new AbortController().signal);
      if (acceptedAttempt.kind !== "prepared")
        throw new Error(`accepted preparation ${acceptedAttempt.kind}`);
      expect(acceptedAttempt.prepared.requestedEcosystemSpecifiers).toContain("karst/helm");
      const before = await emitted(wrapped, Promise.resolve(acceptedAttempt));

      // Restart with Helm root now off: recovery reproduces the durable wrapped client.
      const restarted = createProjectOwnerProviderV1({
        ...baseOptions,
        clientEcosystemBuilder: await ecosystemBuilder(),
        helmRoot: false,
        acceptedDelivery: async () => ({ uiArtifact: false, helmRoot: true }),
      });
      const recoveredFacts = recovered.recovered[0].facts;
      const attempt = await restarted.prepareAccepted(
        recoveredFacts,
        acceptedHead,
        new AbortController().signal,
        undefined,
        initial.accepted.accepted,
      );
      if (attempt.kind !== "prepared") {
        throw new Error(
          `accepted restart recovery ${attempt.kind}: ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : [])}`,
        );
      }
      expect(attempt.prepared.requestedEcosystemSpecifiers).toEqual(
        acceptedAttempt.prepared.requestedEcosystemSpecifiers,
      );
      const reconstructed = await emitted(restarted, Promise.resolve(attempt));
      expect(reconstructed.client.artifactAuthorityId).toBe(before.client.artifactAuthorityId);
      expect(reconstructed.client.manifest.authorityId).toBe(before.client.manifest.authorityId);

      // The first successor is a new revision: it is compiled unwrapped, exactly as cold would.
      const change = await prepareChanges(initial, preparer, [
        {
          operation: "replace",
          path: "app/page.tsx",
          text: "export function Page(){ return <p>page 2</p>; }\n",
        },
      ]);
      if (change.prepared.authoredSites === undefined) throw new Error("no roster transition");
      const prospective = change.prepared.facts;
      heads.set(
        prospective.normalized.revision.normalizedProjectRevisionId,
        change.prepared.authoredSites.nextRoster.head,
      );
      const entry = currentClientEntrySelectionV1(
        recoveredFacts,
        prospective,
        prospective.impact.affectedPaths,
        reconstructed.client,
        () => {},
      );
      const successorAttempt = await restarted.prepareAffected!(
        {
          beforeFacts: recoveredFacts,
          before: reconstructed,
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
      );
      if (successorAttempt.kind !== "prepared")
        throw new Error(`successor preparation ${successorAttempt.kind}`);
      expect(successorAttempt.prepared.requestedEcosystemSpecifiers).not.toContain("karst/helm");
      const successor = await emitted(restarted, Promise.resolve(successorAttempt));
      const cold = await emitted(
        restarted,
        restarted.prepare(prospective, new AbortController().signal),
      );
      expect(successor.client.artifactAuthorityId).toBe(cold.client.artifactAuthorityId);
      expect(successor.client.manifest.authorityId).toBe(cold.client.manifest.authorityId);
    },
  );
});

// The UI plan seal reuses each unchanged owner's piece and reseals only owners whose input
// changed. Every successor's plan bytes equal cold preparation (`uiHarness`); `uiSeal` lists the
// resealed owners and `work` the seal's owner-piece counters.
const ownerPieces = (result: Awaited<ReturnType<Awaited<ReturnType<typeof uiHarness>>>>) => ({
  resealed: result.work["service.ui-seal.owner-pieces.resealed"] ?? 0,
  reused: result.work["service.ui-seal.owner-pieces.reused"] ?? 0,
  cold: result.work["service.ui-seal.owner-pieces.cold"] ?? 0,
  changed: result.work["service.ui-seal.owner-pieces.changed"] ?? 0,
  unkeyed: result.work["service.ui-seal.owner-pieces.unkeyed"] ?? 0,
});
const tokenChecks = (result: Awaited<ReturnType<Awaited<ReturnType<typeof uiHarness>>>>) => ({
  checked: result.work["client-executor.ui-token-check.checked"] ?? 0,
  reused: result.work["client-executor.ui-token-check.reused"] ?? 0,
});
const closureParses = (result: Awaited<ReturnType<Awaited<ReturnType<typeof uiHarness>>>>) => ({
  parsed: result.work["client-executor.ui-closure-parse.parsed"] ?? 0,
  reused: result.work["client-executor.ui-closure-parse.reused"] ?? 0,
  projectionChecked: result.work["client-executor.ui-projection-check.checked"] ?? 0,
  projectionReused: result.work["client-executor.ui-projection-check.reused"] ?? 0,
});
const piecesIsland =
  'import { createSignal } from "solid-js";\n' +
  "export function Island(){ const [count, setCount] = createSignal(0);\n" +
  "  return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }\n";
const piecesMain = (other = "./other") =>
  'import { Page } from "./page";\n' +
  `import { Other } from "${other}";\nimport { Island } from "./island";\n` +
  "export function App(){ return <main><Page /><Other /><Island /></main>; }\n";
const piecesFixture = {
  "app/main.tsx": piecesMain(),
  "app/page.tsx": "export function Page(){ return <p>page 1</p>; }\n",
  "app/other.tsx": "export function Other(){ return <p>other</p>; }\n",
  "app/island.tsx": piecesIsland,
  "app/unused.tsx": "export function Unused(){ return <p>unused</p>; }\n",
};
const piecesLocalEdit = [
  {
    operation: "replace",
    path: "app/other.tsx",
    text: "export function Other(){ return <p>other 2</p>; }\n",
  },
] as const;

describe("UI plan owner pieces on warm successors", () => {
  const main = piecesMain;
  const fixture = piecesFixture;
  const owners = Object.keys(fixture).sort();
  let edit: Awaited<ReturnType<typeof uiHarness>>;
  beforeAll(async () => {
    edit = await uiHarness(fixture, "prepare");
  }, 300_000);

  // Each warm successor reseals exactly the owners it recompiled (the edited module and its
  // importers); every other owner's piece is reused.
  it.each([
    [
      "a local edit",
      piecesLocalEdit,
      ["app/main.tsx", "app/other.tsx"],
      3,
      { checked: 6, reused: 6 },
    ],
    [
      "a plain new module",
      [
        {
          operation: "create",
          path: "app/extra.tsx",
          text: "export function Extra(){ return <p>extra</p>; }\n",
        },
      ],
      ["app/extra.tsx"],
      5,
      { checked: 4, reused: 10 },
    ],
    // No roster row names a module by a bare export, so removing an unimported module
    // leaves every other owner's rows, and their token checks, as they were.
    [
      "a removed module",
      [{ operation: "remove", path: "app/unused.tsx" }],
      [],
      4,
      { checked: 0, reused: 10 },
    ],
    [
      "a moved module",
      [
        { operation: "remove", path: "app/other.tsx" },
        { operation: "create", path: "app/moved/other.tsx", text: fixture["app/other.tsx"] },
        { operation: "replace", path: "app/main.tsx", text: main("./moved/other") },
      ],
      ["app/main.tsx", "app/moved/other.tsx"],
      3,
      { checked: 6, reused: 6 },
    ],
    [
      "a module dependency",
      [
        {
          operation: "replace",
          path: "app/page.tsx",
          text: 'import { Other } from "./other";\nexport function Page(){ return <p>page <Other /></p>; }\n',
        },
      ],
      ["app/main.tsx", "app/other.tsx", "app/page.tsx"],
      2,
      { checked: 8, reused: 4 },
    ],
  ] as const)(
    "%s reseals only its recompiled owners",
    { timeout: 300_000 },
    async (_label, changes, resealed, reused, tokens) => {
      const result = await edit(changes);
      expect(result.complete).toBe(false);
      expect(result.uiSeal).toEqual(resealed);
      expect(result.uiSeal).toEqual(result.uiCompile);
      expect(ownerPieces(result)).toEqual({
        resealed: resealed.length,
        reused,
        cold: resealed.length,
        changed: 0,
        unkeyed: 0,
      });
      // Composition re-checks the site tokens of only the browser and SSR links whose owner was
      // recompiled or whose roster rows changed; every other link's check is reused.
      expect(tokenChecks(result)).toEqual(tokens);
    },
  );

  // Composition reads the island's closure from parsed code. A retained chunk or declaration
  // keeps what was read from it, and unchanged projected bytes keep their passed import check.
  it("parses only the code an edit recompiled", { timeout: 300_000 }, async () => {
    const server = await edit(piecesLocalEdit);
    expect(closureParses(server)).toEqual({
      parsed: 0,
      reused: 2,
      projectionChecked: 0,
      projectionReused: 1,
    });
    const island = await edit([
      {
        operation: "replace",
        path: "app/island.tsx",
        text: piecesIsland.replace("count() + 1", "count() + 2"),
      },
    ]);
    expect(closureParses(island)).toEqual({
      parsed: 2,
      reused: 0,
      projectionChecked: 1,
      projectionReused: 0,
    });
  });

  // A configuration change takes the complete path: every owner is new, so every piece reseals
  // cold. (An installed import the predecessor's client does not serve also takes it; the
  // fixture's ecosystem serves every package this harness installs, and Solid core is always
  // served, so the removal case below and project-owner-provider cover that rule.)
  it.each([
    [
      "a direct configuration change",
      [
        {
          operation: "replace",
          path: "app/page.tsx",
          text: "export function Page(){ return <p>page 2</p>; }\n",
        },
      ],
      contextFor(true, "esm", { authoredSourceMaps: true }),
    ],
  ] as const)(
    "%s reseals every owner",
    { timeout: 300_000 },
    async (_label, changes, derivationContext) => {
      const result = await edit(changes, derivationContext);
      expect(result.complete).toBe(true);
      expect(result.uiSeal).toEqual(owners);
      expect(ownerPieces(result)).toEqual({
        resealed: owners.length,
        reused: 0,
        cold: owners.length,
        changed: 0,
        unkeyed: 0,
      });
    },
  );
});

// Retention: a piece is byte-accounted in the project analysis cache, lives no
// longer than its owner, and eviction or a cleared class only causes a cold reseal.
describe("UI plan owner piece retention", () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  /** Collect until the ledger holds `entries` pieces; finalization runs after collection. */
  const settled = async (cache: ProjectAnalysisCacheOwnerV1, entries: number): Promise<number> => {
    for (let attempt = 0; attempt < 50 && cache.status().entries !== entries; attempt += 1) {
      gc();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return cache.status().entries;
  };

  it(
    "reseals every owner cold when the budget evicts its pieces",
    { timeout: 300_000 },
    async () => {
      const cache = createProjectAnalysisCacheOwnerV1(1);
      const edit = await uiHarness(piecesFixture, "prepare", { analysisCache: cache });
      expect(cache.status()).toMatchObject({ entries: 0, retainedBytes: 0 });
      expect(cache.status().evictions).toBeGreaterThanOrEqual(5);
      const result = await edit(piecesLocalEdit);
      expect(ownerPieces(result)).toEqual({
        resealed: 5,
        reused: 0,
        cold: 5,
        changed: 0,
        unkeyed: 0,
      });
    },
  );

  // A is the accepted predecessor, which the harness keeps live; each edit seals a successor B and
  // a cold preparation of B, whose owners are released once the edit returns.
  it(
    "releases a successor's pieces with its owners and drops every piece on a cleared class",
    { timeout: 300_000 },
    async () => {
      const cache = createProjectAnalysisCacheOwnerV1();
      const edit = await uiHarness(piecesFixture, "prepare", { analysisCache: cache });
      expect(cache.status().entries).toBe(5);
      const retained = cache.status().decodedBytes;
      expect(retained).toBeGreaterThan(0);

      const first = ownerPieces(await edit(piecesLocalEdit));
      expect(first).toEqual({ resealed: 2, reused: 3, cold: 2, changed: 0, unkeyed: 0 });
      expect(await settled(cache, 5)).toBe(5);
      expect(cache.status().decodedBytes).toBe(retained);

      // A→B→A: back on A after B's owners are gone, A's pieces are still the ones reused.
      expect(ownerPieces(await edit(piecesLocalEdit))).toEqual(first);
      expect(await settled(cache, 5)).toBe(5);

      // Partial recovery clears the "decoded" class (`resetPartialRecovery`): every piece leaves
      // the ledger and the next seal reseals each owner cold, with output equal to cold.
      cache.clearClass("decoded");
      expect(cache.status()).toMatchObject({ entries: 0, decodedBytes: 0 });
      const cleared = await edit(piecesLocalEdit);
      expect(ownerPieces(cleared)).toEqual({
        resealed: 5,
        reused: 0,
        cold: 5,
        changed: 0,
        unkeyed: 0,
      });
    },
  );
});

// A route body that must hydrate outside a levelled chain coarsens every
// component to client (`client-route`), one hydrated whole-page root. One module's edit then
// changes the pieces of owners it did not recompile; the reverse edit restores the islands.
describe("UI plan owner pieces across hydrated client root coarsening", () => {
  const home = (handler: string) =>
    'import { Counter } from "./counter";\n' +
    `export function Home(){ return <main><h1${handler}>home</h1><Counter /></main>; }\n`;
  const routed = (handler: string) => ({
    "app/main.tsx":
      'import { createRouter } from "@solidjs/router";\nimport { Home } from "./home";\n' +
      'import { About } from "./about";\n' +
      'const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: About }] });\n' +
      "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n",
    "app/home.tsx": home(handler),
    "app/counter.tsx":
      'import { createSignal } from "solid-js";\n' +
      "export function Counter(){ const [count, setCount] = createSignal(0);\n" +
      "  return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }\n",
    "app/about.tsx": "export function About(){ return <main><h1>about</h1></main>; }\n",
  });
  const interactive = ' onClick={() => document.title = "home"}';
  const placements = (plan: UiPlanV1) =>
    Object.fromEntries(
      plan.sites.map((site) => [
        (site.client ?? site.server)!.declarationSlot.split("#")[1],
        [site.placement, site.reasons],
      ]),
    );

  // `uiSeal` is the broad closure: every owner whose placement changed, including `About` and the
  // entry `App` rendering the Router, which no edit recompiled (`changed`). `Counter` is client in
  // both documents and keeps its piece.
  it.each([
    [
      "an interactive route body coarsens islands to a whole-page root",
      routed(""),
      { path: "app/home.tsx", text: home(interactive) },
      true,
    ],
    [
      "a server route body restores the islands",
      routed(interactive),
      { path: "app/home.tsx", text: home("") },
      false,
    ],
  ] as const)("%s", { timeout: 300_000 }, async (_label, files, change, whole) => {
    const resealed = ["app/about.tsx", "app/home.tsx", "app/main.tsx"];
    const result = await (await uiHarness(files, "prepare"))([{ operation: "replace", ...change }]);
    expect(result.complete).toBe(false);
    if (whole) {
      expect(result.plan.entry.client?.declarationSlot).toBe("app/main.tsx#App");
      expect(result.plan.slots).toEqual([]);
      expect(placements(result.plan).About).toEqual(["client", ["client-route"]]);
      expect(placements(result.plan).App).toEqual(["client", ["client-route"]]);
    } else {
      expect(result.plan.entry.client).toBeNull();
      expect(result.plan.slots).toHaveLength(1);
      expect(placements(result.plan)).toMatchObject({
        Home: ["server", []],
        About: ["server", []],
        App: ["server", []],
      });
    }
    expect(placements(result.plan).Counter?.[0]).toBe("client");
    expect(result.uiSeal).toEqual(resealed);
    expect(ownerPieces(result)).toEqual({
      resealed: resealed.length,
      reused: 1,
      cold: resealed.length - 1,
      changed: 1,
      unkeyed: 0,
    });
  });
});

// A unit's effects analysis reads the collection roster only by name, so a roster edit prepares
// the units that looked those names up, not every server unit. Each successor equals cold
// (`uiHarness`).
describe("interpreted server units across collection roster edits", () => {
  const collection = (name: string, constant: string, fields: string, title: string) =>
    'import { collection } from "karst/db";\n' +
    `export const ${constant} = collection("${name}", { ${fields} }, { title: "${title}" });\n`;
  const notes = (fields: string) => collection("notes", "Notes", fields, "title");
  const tasks = collection("tasks", "Tasks", 'name: { required: true, type: "text" }', "name");
  const reader = (name: string, collectionName: string) =>
    'import { find } from "karst/db";\n' +
    `export async function ${name}() { "use server"; return find({ collection: "${collectionName}" }); }\n`;
  const main = (calls: readonly (readonly [string, string])[]) =>
    calls.map(([name, path]) => `import { ${name} } from "./${path}";\n`).join("") +
    `export default function App(){ return <button onClick={() => { ${calls
      .map(([name]) => `void ${name}();`)
      .join(" ")} }}>go</button>; }\n`;
  const authored = {
    "app/main.tsx": main([
      ["listNotes", "notes-ops"],
      ["ping", "other-ops"],
    ]),
    "app/notes.ts": notes('title: { required: true, type: "text" }'),
    "app/notes-ops.ts": reader("listNotes", "notes"),
    "app/other-ops.ts": 'export async function ping() { "use server"; return 1; }\n',
  };
  const interpreted = { derivationContext: contextFor(false, "interpreter") };
  let edit: Awaited<ReturnType<typeof uiHarness>>;
  beforeAll(async () => {
    edit = await uiHarness(authored, "prepare", interpreted);
  }, 300_000);
  const serverReport = (result: Awaited<ReturnType<typeof edit>>) =>
    result.reports?.find(([projection]) => projection === "server");

  it("an added collection prepares only its own module", { timeout: 300_000 }, async () => {
    const result = await edit([{ operation: "create", path: "app/tasks.ts", text: tasks }]);
    expect(serverReport(result)).toEqual([
      "server",
      { kind: "warm", closure: "local" },
      ["app/tasks.ts"],
    ]);
  });

  it(
    "a changed collection prepares its module and the units that read it",
    { timeout: 300_000 },
    async () => {
      const result = await edit([
        {
          operation: "replace",
          path: "app/notes.ts",
          text: notes('title: { required: true, type: "text" }, body: { type: "text" }'),
        },
      ]);
      expect(serverReport(result)?.[2]).toEqual(["app/notes-ops.ts", "app/notes.ts"]);
    },
  );

  it("a removed collection re-analyzes the unit that read it", { timeout: 300_000 }, async () => {
    const result = await edit([{ operation: "remove", path: "app/notes.ts" }]);
    // Its one caller is client code, which has no server unit to read the new summary.
    expect(serverReport(result)?.[2]).toEqual(["app/notes-ops.ts"]);
    // The cold oracle shares the analysis cache, so only this count shows that `notes-ops`'s
    // cached analysis, which read `notes`, was not reused once `notes` read nothing.
    expect(result.work["service.linked-effects.unit-analyses"]).toBe(1);
  });

  it(
    "a unit that looked a collection up before it existed is prepared when it is added",
    { timeout: 300_000 },
    async () => {
      const early = await uiHarness(
        {
          ...authored,
          "app/main.tsx": main([
            ["listNotes", "notes-ops"],
            ["ping", "other-ops"],
            ["listTasks", "tasks-ops"],
          ]),
          "app/tasks-ops.ts": reader("listTasks", "tasks"),
        },
        "prepare",
        interpreted,
      );
      const result = await early([{ operation: "create", path: "app/tasks.ts", text: tasks }]);
      const prepared = serverReport(result)?.[2];
      expect(prepared).toContain("app/tasks-ops.ts");
      expect(prepared).not.toContain("app/other-ops.ts");
    },
  );
});

// A module derivation roots only its own closures; a callable another module's closure reaches
// is rejoined with that caller whenever its module is re-derived, whether or not the caller's
// call changes. Each successor is compared with cold preparation inside `uiHarness`.
describe("warm owners after an edit of a cross-module callee", () => {
  const util = "export function fmt(n: number) { return String(n); }\n";
  const app = (call: string) =>
    'import { createSignal } from "solid-js";\nimport { fmt } from "./util";\n' +
    'export default function App(){ const [v, setV] = createSignal("a"); ' +
    `return <button onClick={() => setV(${call})}>{v()}</button>; }\n`;
  // The edits all start from one accepted revision, so they share one harness.
  let edit: Awaited<ReturnType<typeof uiHarness>>;
  beforeAll(async () => {
    edit = await uiHarness({ "app/main.tsx": app("fmt(1)"), "app/util.ts": util }, "prepare");
  }, 300_000);
  const calleeEdits: readonly (readonly [string, string])[] = [
    ["its body", util.replace("return String(n);", 'return "#" + String(n);')],
    ["a same-length span", util.replace("String(n)", "String(2)")],
    ["a prepended line", `export const PREFIX = "#";\n${util}`],
    [
      "an added inner callee",
      "function inner(n: number) { return String(n); }\nexport function fmt(n: number) { return inner(n); }\n",
    ],
  ];
  for (const [name, after] of calleeEdits) {
    it(`prepares warm owners after editing only ${name}`, { timeout: 300_000 }, async () => {
      const result = await edit([{ operation: "replace", path: "app/util.ts", text: after }]);
      expect(result.impact.changedPaths).toEqual(["app/util.ts"]);
    });
  }

  it(
    "prepares warm owners after editing only an arrow const callee",
    { timeout: 300_000 },
    async () => {
      const arrow = "export const fmt = (n: number) => String(n);\n";
      const edited = await uiHarness(
        { "app/main.tsx": app("fmt(1)"), "app/util.ts": arrow },
        "prepare",
      );
      const result = await edited([
        {
          operation: "replace",
          path: "app/util.ts",
          text: arrow.replace("String", '"#" + String'),
        },
      ]);
      expect(result.impact.changedPaths).toEqual(["app/util.ts"]);
    },
  );

  it(
    "prepares warm owners after a server-rendered caller's callee edit",
    { timeout: 300_000 },
    async () => {
      const serverEdit = await uiHarness(
        {
          "app/main.tsx":
            'import { fmt } from "./util";\nexport default function App(){ return <main><p>{fmt(1)}</p></main>; }\n',
          "app/util.ts": util,
        },
        "prepare",
      );
      await serverEdit([
        {
          operation: "replace",
          path: "app/util.ts",
          text: util.replace("String(n)", '"#" + String(n)'),
        },
      ]);
    },
  );

  it(
    "prepares warm owners after editing the caller alone and caller and callee together",
    {
      timeout: 300_000,
    },
    async () => {
      await edit([{ operation: "replace", path: "app/main.tsx", text: app("fmt(2)") }]);
      await edit([
        { operation: "replace", path: "app/main.tsx", text: app("fmt(3)") },
        {
          operation: "replace",
          path: "app/util.ts",
          text: util.replace("String(n)", '"#" + String(n)'),
        },
      ]);
    },
  );
});

// A reader's closure gains a row in a module it reached no callable of when the module's value
// becomes one, with the reader's source unchanged. The successor's ledger equals a cold derivation
// of the same bytes.
describe("warm owners after a value another module reads becomes callable", () => {
  const main =
    'import { label, api, flag } from "./data";\n' +
    "export default function App(){ return <p title={label} id={api.save} class={flag}>x</p>; }\n";
  const data = (label: string, save: string, flag: string) =>
    `export const label = ${label};\nexport const api = { save: ${save} };\nexport const flag = ${flag};\n`;
  const opening = data('"data label"', "1", 'true ? "a" : "b"');
  const ledger = (facts: ColdFactSnapshot, path: string) => [
    ...facts.derived.files.find((file) => file.path === path)!.module.admittedClosures.keys(),
  ];
  let edit: Awaited<ReturnType<typeof uiHarness>>;
  beforeAll(async () => {
    edit = await uiHarness({ "app/main.tsx": main, "app/data.ts": opening }, "prepare");
  }, 300_000);
  const edits: readonly (readonly [string, string])[] = [
    ["a const into an arrow", data('() => "x"', "1", 'true ? "a" : "b"')],
    [
      "a const into a function declaration",
      `export function label() { return "x"; }\nexport const api = { save: 1 };\nexport const flag = true ? "a" : "b";\n`,
    ],
    ["an object member into an arrow", data('"data label"', '() => "x"', 'true ? "a" : "b"')],
    ["an expression into an arrow", data('"data label"', "1", '() => "x"')],
  ];
  for (const [name, after] of edits) {
    it(`admits ${name}, its ledger equal to cold`, { timeout: 300_000 }, async () => {
      const result = await edit([{ operation: "replace", path: "app/data.ts", text: after }]);
      const cold = await material(
        sourceOf({ "app/main.tsx": main, "app/data.ts": after }),
        context,
      );
      for (const path of ["app/data.ts", "app/main.tsx"]) {
        expect(ledger(result.facts, path).sort()).toEqual(ledger(cold.facts, path).sort());
      }
    });
  }

  const save = (body: string) => `export async function save() { ${body}return "x"; }\n`;
  it(
    "admits a server function that becomes a client one, its ledger equal to cold",
    { timeout: 300_000 },
    async () => {
      const reader =
        'import { save } from "./data";\nexport default function App(){ return <button onClick={() => save()}>x</button>; }\n';
      const harness = await uiHarness(
        { "app/main.tsx": reader, "app/data.ts": save('"use server"; ') },
        "prepare",
      );
      const result = await harness([{ operation: "replace", path: "app/data.ts", text: save("") }]);
      const cold = await material(
        sourceOf({ "app/main.tsx": reader, "app/data.ts": save("") }),
        context,
      );
      for (const path of ["app/data.ts", "app/main.tsx"]) {
        expect(ledger(result.facts, path).sort()).toEqual(ledger(cold.facts, path).sort());
      }
    },
  );
});

// Server analysis keeps each module's contribution (declaration-index part, callable input,
// server-function closures and rows) and re-derives only the contributions of affected modules
// and of modules whose complete keys changed; server emission keeps each module's emission and
// re-emits only affected server modules. `uiHarness` and `chainHarness` check each successor's
// artifact authority id (the hash of its bytes) equals cold preparation.
describe("server analysis and artifact re-emission from retained module contributions", () => {
  const util = 'export function fmt(label: string) { return "[" + label + "]"; }\n';
  const readA =
    'import { fmt } from "./util";\n' +
    'import { GET } from "@solidjs/web/server-functions";\n' +
    'export const readA = GET(async (label: string): Promise<string> => { "use server"; return fmt(label); });\n';
  const readB = (suffix: string) =>
    `export async function readB(label: string): Promise<string> { "use server"; return label + "${suffix}"; }\n`;
  const page = (reads: readonly (readonly [name: string, module: string])[]) =>
    'import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\n' +
    reads.map(([name, module]) => `import { ${name} } from "./${module}";\n`).join("") +
    'export const qa = query(readA, "qa");\n' +
    `export function Page(){ const value = createMemo(() => qa("x") + ${reads.map(([name]) => `${name}("x")`).join(" + ")}); ` +
    "return <p>{value()}</p>; }\n";
  const authored = {
    ...files(
      page([
        ["readA", "a"],
        ["readB", "b"],
      ]),
    ),
    "app/a.ts": readA,
    "app/b.ts": readB("!"),
    "app/util.ts": util,
  };
  const changes: readonly (readonly [string, readonly Change[]])[] = [
    ["a local edit", [{ operation: "replace", path: "app/b.ts", text: readB("?") }]],
    [
      "an added module",
      [
        { operation: "create", path: "app/c.ts", text: readB("?").replace("readB", "readC") },
        {
          operation: "replace",
          path: "app/page.tsx",
          text: page([
            ["readA", "a"],
            ["readB", "b"],
            ["readC", "c"],
          ]),
        },
      ],
    ],
    [
      "a removed module",
      [
        { operation: "remove", path: "app/b.ts" },
        { operation: "replace", path: "app/page.tsx", text: page([["readA", "a"]]) },
      ],
    ],
    [
      "a moved module",
      [
        { operation: "remove", path: "app/b.ts" },
        { operation: "create", path: "app/b2.ts", text: readB("!") },
        {
          operation: "replace",
          path: "app/page.tsx",
          text: page([
            ["readA", "a"],
            ["readB", "b2"],
          ]),
        },
      ],
    ],
    [
      "a dependency edit",
      [{ operation: "replace", path: "app/util.ts", text: util.replace('"]"', '"]!"') }],
    ],
  ];
  // Each case starts from the contributions the accepted opening's complete preparation retained.
  // Analysis re-derives modules whose complete input keys change; an affected importer such as
  // `app/main.tsx` is reused when its own inputs stayed equal. An unaffected module changes, as
  // `app/a.ts`, whose closure reads `app/util.ts`, is after the dependency edit; a new module has
  // no retained contribution and is counted cold. Emission re-emits only affected server modules
  // whose own source, references or read re-exports changed (`app/page.tsx` declares a query, so
  // it is a server module; an edit to `app/b.ts` alone leaves its emission), re-encodes the
  // affected set and encodes, admits and hashes the whole artifact once. Route metadata of the route modules
  // (`app/a.ts`, `app/b.ts`, `app/page.tsx` and added ones) is re-derived for the affected set and
  // for `app/a.ts` after the dependency edit, whose import closure reaches `app/util.ts`.
  // [change, re-analyzed, reused/re-derived/cold analysis modules, re-emitted,
  // reused/re-emitted/cold emission modules, reused/re-derived/cold route metadata modules]
  it.each([
    [...changes[0]!, ["app/b.ts", "app/page.tsx"], [4, 2, 0], ["app/b.ts"], [3, 1, 0], [1, 2, 0]],
    [
      ...changes[1]!,
      ["app/c.ts", "app/main.tsx", "app/page.tsx"],
      [4, 2, 1],
      ["app/c.ts", "app/page.tsx"],
      [3, 1, 1],
      [2, 1, 1],
    ],
    [
      ...changes[2]!,
      ["app/main.tsx", "app/page.tsx"],
      [3, 2, 0],
      ["app/page.tsx"],
      [2, 1, 0],
      [1, 1, 0],
    ],
    [
      ...changes[3]!,
      ["app/b2.ts", "app/main.tsx", "app/page.tsx"],
      [3, 2, 1],
      ["app/b2.ts", "app/page.tsx"],
      [2, 1, 1],
      [1, 1, 1],
    ],
    [
      ...changes[4]!,
      ["app/a.ts", "app/page.tsx", "app/util.ts"],
      [3, 3, 0],
      ["app/a.ts", "app/util.ts"],
      [2, 2, 0],
      [1, 2, 0],
    ],
  ] as const)(
    "%s re-derives and re-emits only affected server modules",
    { timeout: 300_000 },
    async (
      _name,
      change,
      analyzed,
      [analysisReused, analysisRederived, analysisCold],
      emitted,
      [reused, rederived, cold],
      [routesReused, routesRederived, routesCold],
    ) => {
      const result = await (await uiHarness(authored, "prepare"))(change);
      expect(result.complete).toBe(false);
      expect(result.serverAnalysis).toEqual(analyzed);
      expect(result.serverAnalysisModules).toEqual({
        reused: analysisReused,
        rederived: analysisRederived,
        cold: analysisCold,
      });
      expect(result.serverEmit).toEqual(emitted);
      expect(emitted.every((path) => result.affectedPaths.includes(path))).toBe(true);
      expect(result.serverEmitModules).toEqual({ reused, rederived, cold });
      expect(result.serverPieceModules).toEqual({ reused, rederived, cold });
      expect(result.routeMetadataModules).toEqual({
        reused: routesReused,
        rederived: routesRederived,
        cold: routesCold,
      });
      expect(wholeArtifactWork(result.work)).toEqual({ encodes: 1, admissions: 1, hashes: 1 });
      // The multi-route ESM build: every server-route module contributes only its route metadata.
      expect(result.work["service.server-artifact-route-builds"]).toBeGreaterThan(1);
    },
  );

  // The configuration is part of the derivation context, the frames' context: the complete pass
  // checks every key and none holds.
  it("a configuration change emits every server module again", { timeout: 300_000 }, async () => {
    const result = await (
      await uiHarness(authored, "prepare")
    )(changes[0]![1], contextFor(true, "esm", { authoredSourceMaps: true }));
    expect(result.complete).toBe(true);
    expect(result.serverEmitModules).toEqual({ reused: 0, rederived: 4, cold: 0 });
    expect(result.serverPieceModules).toEqual({ reused: 0, rederived: 4, cold: 0 });
    expect(result.routeMetadataModules).toEqual({ reused: 0, rederived: 0, cold: 3 });
    expect(wholeArtifactWork(result.work)).toEqual({ encodes: 1, admissions: 1, hashes: 1 });
  });

  it(
    "a server body edit keeps every other callable's reference ids, query versions and row bytes",
    {
      timeout: 300_000,
    },
    async () => {
      const edit = await uiHarness(authored, "prepare");
      const result = await edit(changes[0]![1]);
      const data = (artifact: PreparedOwners["server"]["artifact"]) =>
        decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!);
      const [before, after] = [data(edit.before.server.artifact), data(result.server.artifact)];
      const readAReferences = (operations: typeof before) =>
        operations.serverReferences.filter((row) => row.modulePath === "app/a.ts");
      expect(readAReferences(before)).toHaveLength(2);
      expect(readAReferences(after)).toEqual(readAReferences(before));
      expect(after.queries).toEqual(before.queries);
      const row = (artifact: PreparedOwners["server"]["artifact"], name: string) =>
        artifact.serverOperations!.find(
          (candidate) => (candidate.contract as { readonly meaning: string }).meaning === name,
        )!;
      expect(canonicalAcceptedServerArtifactPieceJson(row(result.server.artifact, "readA"))).toBe(
        canonicalAcceptedServerArtifactPieceJson(row(edit.before.server.artifact, "readA")),
      );
      expect(row(result.server.artifact, "readB").operationVersion).not.toBe(
        row(edit.before.server.artifact, "readB").operationVersion,
      );

      // Delivery takes the claim owner's bytes and id as they are: no copy, no second hash.
      const produced = producedDeliveryArtifactV2(result.server);
      expect(produced.bytes).toBe(result.server.artifactBytes);
      expect(produced.id).toBe(result.server.artifactAuthorityId);
      expect(ownDeliveryArtifactV2(produced)).toBe(produced);
      expect(() => producedDeliveryArtifactV2({ ...result.server })).toThrow(
        /authentic server claim owner/,
      );
    },
  );

  // A row's encoding piece is reused only while the row is the identical object. Off mode
  // recomputes every root's reference reach on each derivation, yet keeps a closure, and so its row
  // and piece, while its reach and root module are unchanged: an edit re-encodes the rows it
  // changed, as with analysis on.
  it.each([
    ["on", {}],
    ["off", { effectsAnalysis: false as const }],
  ] as const)(
    "with effects analysis %s, a page or helper edit keeps the rows whose reach it left unchanged",
    { timeout: 300_000 },
    async (_mode, configuration) => {
      const edit = await uiHarness(authored, "prepare", {
        derivationContext: contextFor(true, "esm", configuration),
      });
      type Artifact = PreparedOwners["server"]["artifact"];
      const row = (artifact: Artifact, name: string) =>
        artifact.serverOperations!.find(
          (candidate) => (candidate.contract as { readonly meaning: string }).meaning === name,
        )!;
      const before = edit.before.server.artifact;

      const pageEdit = await edit([
        {
          operation: "replace",
          path: "app/other.tsx",
          text: "export function Other(){ return <p>changed</p>; }\n",
        },
      ]);
      expect(pageEdit.complete).toBe(false);
      expect(row(pageEdit.server.artifact, "readA")).toBe(row(before, "readA"));
      expect(row(pageEdit.server.artifact, "readB")).toBe(row(before, "readB"));
      expect(pageEdit.serverPieceModules).toEqual({ reused: 4, rederived: 0, cold: 0 });

      // `fmt` is reached by `readA` alone.
      const helperEdit = await edit([
        { operation: "replace", path: "app/util.ts", text: util.replace('"]"', '"]!"') },
      ]);
      expect(helperEdit.complete).toBe(false);
      expect(row(helperEdit.server.artifact, "readB")).toBe(row(before, "readB"));
      expect(row(helperEdit.server.artifact, "readA").operationVersion).not.toBe(
        row(before, "readA").operationVersion,
      );
      expect(helperEdit.serverPieceModules).toEqual({ reused: 2, rederived: 2, cold: 0 });
    },
  );

  // A page module with a top-level server function, the helper it calls and a component holding an
  // inline server site. A component-only edit reuses the page's server emission: the server
  // modules, operation rows and server execution image (`sei1`, whose equality lets the host keep
  // its Worker) stay the same. Editing the server function, its helper or the inline site re-emits.
  it(
    "a component-only edit reuses the server module; a server function, helper or inline site edit re-emits it",
    {
      timeout: 300_000,
    },
    async () => {
      const page = (
        edit: { label?: string; helper?: string; body?: string; inline?: string } = {},
      ) =>
        'import { createSignal } from "solid-js";\n' +
        `function tag(n: number) { return ${edit.helper ?? '"#" + n'}; }\n` +
        `export async function save(n: number): Promise<string> { "use server"; ${edit.body ?? "return tag(n);"} }\n` +
        "export function Page(){ const [n, setN] = createSignal(0); return <button onClick={async () => { " +
        `await save(n()); await (async (id: number) => { "use server"; ${edit.inline ?? "return id;"} })(n()); setN(n() + 1); ` +
        `}}>${edit.label ?? "before"} {n()}</button>; }\n`;
      const edit = await uiHarness(files(page()), "prepare");
      const replacePage = (text: string): readonly Change[] => [
        { operation: "replace", path: "app/page.tsx", text },
      ];
      type Artifact = PreparedOwners["server"]["artifact"];
      const executionImageId = async (artifact: Artifact) => {
        const image = await computeReleaseImage(artifact);
        return deriveServerExecutionManifest(
          artifact,
          image.layout,
          image.manifest,
          decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!),
          `sha256:${"a".repeat(64)}`,
        ).imageId;
      };
      const rows = (artifact: Artifact) =>
        new Map(
          (artifact.serverOperations ?? []).map((row) => [
            (row.contract as { readonly meaning: string }).meaning,
            canonicalAcceptedServerArtifactPieceJson(row),
          ]),
        );
      const before = edit.before.server.artifact;
      const pageModule = Object.keys(before.serverModules!).find((path) => path.includes("page"))!;
      expect(before.serverModules![pageModule]).toContain("_$server_");
      expect([...rows(before).keys()].sort()).toEqual(["Page#0", "save"]);

      const component = await edit(replacePage(page({ label: "after" })));
      expect(component.complete).toBe(false);
      expect(component.affectedPaths).toContain("app/page.tsx");
      expect(component.serverEmit).toEqual([]);
      expect(component.serverEmitModules).toEqual({ reused: 1, rederived: 0, cold: 0 });
      expect(component.server.artifact.serverModules).toEqual(before.serverModules);
      expect(rows(component.server.artifact)).toEqual(rows(before));
      // The routes module changed where no route reads: each row is the same object.
      component.server.artifact.serverOperations!.forEach((row, index) =>
        expect(row).toBe(before.serverOperations![index]),
      );
      expect(
        decodeNativeSolidDataOperations(component.server.artifact.nativeSolidDataOperations!),
      ).toEqual(decodeNativeSolidDataOperations(before.nativeSolidDataOperations!));
      expect(await executionImageId(component.server.artifact)).toBe(
        await executionImageId(before),
      );

      // A row names no carrier: a carrier edit leaves every row the same object, and its bytes.
      // The server execution image is unchanged too, so the host keeps its Worker.
      const main = files(page())["app/main.tsx"];
      const carrier = await edit([
        {
          operation: "replace",
          path: "app/main.tsx",
          text: main.replace("<main>", '<main id="app">'),
        },
      ]);
      expect(carrier.serverEmit).toEqual([]);
      expect(carrier.server.artifact.serverModules).toEqual(before.serverModules);
      expect(carrier.server.artifact.v).not.toBe(before.v);
      expect(rows(carrier.server.artifact)).toEqual(rows(before));
      carrier.server.artifact.serverOperations!.forEach((row, index) =>
        expect(row).toBe(before.serverOperations![index]),
      );
      expect(await executionImageId(carrier.server.artifact)).toBe(await executionImageId(before));

      for (const [changed, text] of [
        ["save", page({ body: 'return tag(n) + "!";' })],
        ["save", page({ helper: '"no. " + n' })],
        ["Page#0", page({ inline: "return id + 1;" })],
      ] as const) {
        const server = await edit(replacePage(text));
        expect(server.serverEmit).toEqual(["app/page.tsx"]);
        expect(server.serverEmitModules).toEqual({ reused: 0, rederived: 1, cold: 0 });
        expect(server.server.artifact.serverModules![pageModule]).not.toBe(
          before.serverModules![pageModule],
        );
        expect(rows(server.server.artifact).get(changed)).not.toBe(rows(before).get(changed));
        expect(await executionImageId(server.server.artifact)).not.toBe(
          await executionImageId(before),
        );
      }
    },
  );

  // A server emission materializes only its own module's collections, which key it. A component
  // edit in the module declaring a collection leaves them, so every emission is reused; a
  // collection edit re-emits that module alone.
  it(
    "a component edit beside a collection reuses every server emission; a collection edit re-emits its module",
    {
      timeout: 300_000,
    },
    async () => {
      const page = (edit: { label?: string; fields?: string } = {}) =>
        'import { createMemo } from "solid-js";\nimport { collection } from "karst/db";\nimport { readB } from "./b";\n' +
        `export const Task = collection("task", { ${edit.fields ?? 'title: { type: "text" }'} });\n` +
        'export async function count(): Promise<number> { "use server"; return 1; }\n' +
        'export function Page(){ const value = createMemo(async () => (await readB("x")) + (await count())); ' +
        `return <p>${edit.label ?? "before"} {value()}</p>; }\n`;
      const edit = await uiHarness({ ...files(page()), "app/b.ts": readB("!") }, "prepare");
      const before = edit.before.server.artifact;
      const replacePage = (text: string): readonly Change[] => [
        { operation: "replace", path: "app/page.tsx", text },
      ];

      const component = await edit(replacePage(page({ label: "after" })));
      expect(component.serverEmit).toEqual([]);
      expect(component.serverEmitModules).toEqual({ reused: 2, rederived: 0, cold: 0 });
      expect(component.server.artifact.serverModules).toEqual(before.serverModules);

      const collection = await edit(
        replacePage(page({ fields: 'title: { type: "text" }, done: { type: "boolean" }' })),
      );
      expect(collection.serverEmit).toEqual(["app/page.tsx"]);
      expect(collection.serverEmitModules).toEqual({ reused: 1, rederived: 1, cold: 0 });
      expect(collection.server.artifact.serverModules).not.toEqual(before.serverModules);
    },
  );

  // The same page under the split default (client interpreted, server ESM; SSR off): the
  // interpreted client links to the page's server function and inline site, which the ESM image
  // runs. A component-only edit changes the client NF record and reuses the page's server emission;
  // the interpreted server projection has no units, so no linked unit or effect is prepared.
  it(
    "under the split default a component-only edit reuses the server module; a server function edit re-emits it",
    {
      timeout: 300_000,
    },
    async () => {
      const page = (edit: { label?: string; body?: string } = {}) =>
        'import { createSignal } from "solid-js";\n' +
        'function tag(n: number) { return "#" + n; }\n' +
        `export async function save(n: number): Promise<string> { "use server"; ${edit.body ?? "return tag(n);"} }\n` +
        "export function Page(){ const [n, setN] = createSignal(0); return <button onClick={async () => { " +
        'await save(n()); await (async (id: number) => { "use server"; return id; })(n()); setN(n() + 1); ' +
        `}}>${edit.label ?? "before"} {n()}</button>; }\n`;
      const edit = await uiHarness(files(page()), "prepare", {
        derivationContext: contextFor(false, { client: "interpreter", server: "esm" }),
      });
      const replacePage = (text: string): readonly Change[] => [
        { operation: "replace", path: "app/page.tsx", text },
      ];
      type Artifact = PreparedOwners["server"]["artifact"];
      const executionImageId = async (artifact: Artifact) => {
        const image = await computeReleaseImage(artifact);
        return deriveServerExecutionManifest(
          artifact,
          image.layout,
          image.manifest,
          decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!),
          `sha256:${"a".repeat(64)}`,
        ).imageId;
      };
      const rows = (artifact: Artifact) =>
        new Map(
          (artifact.serverOperations ?? []).map((row) => [
            (row.contract as { readonly meaning: string }).meaning,
            canonicalAcceptedServerArtifactPieceJson(row),
          ]),
        );
      const before = edit.before.server.artifact;
      // No server NF record: the ESM image serves both server functions.
      expect(before.serverRecordId).toBeUndefined();
      const pageModule = Object.keys(before.serverModules!).find((path) => path.includes("page"))!;
      expect(before.serverModules![pageModule]).toContain("_$server_");
      expect([...rows(before).keys()].sort()).toEqual(["Page#0", "save"]);
      const prepared = clientRevisionApplicationClientV1(edit.before.client)!;
      expect(prepared.units.has("app/page.tsx")).toBe(true);

      const component = await edit(replacePage(page({ label: "after" })));
      expect(component.complete).toBe(false);
      expect(component.affectedPaths).toContain("app/page.tsx");
      expect(component.serverEmit).toEqual([]);
      expect(component.serverEmitModules).toEqual({ reused: 1, rederived: 0, cold: 0 });
      expect(component.server.artifact.serverModules).toEqual(before.serverModules);
      expect(rows(component.server.artifact)).toEqual(rows(before));
      expect(
        decodeNativeSolidDataOperations(component.server.artifact.nativeSolidDataOperations!),
      ).toEqual(decodeNativeSolidDataOperations(before.nativeSolidDataOperations!));
      expect(await executionImageId(component.server.artifact)).toBe(
        await executionImageId(before),
      );
      // Only the client projection prepares a unit; the server projection is empty, so no linked
      // server unit or unit effect is derived.
      expect(component.reports).toEqual([
        ["client", { kind: "warm", closure: "local" }, ["app/page.tsx"]],
        ["server", { kind: "none" }, []],
      ]);
      expect(component.work["service.linked-effects.unit-analyses"]).toBeUndefined();
      // The client NF record changes: the page's unit is prepared again.
      const next = clientRevisionApplicationClientV1(component.client)!;
      expect(next.id).not.toBe(prepared.id);
      expect(next.units.get("app/page.tsx")!.id).not.toBe(prepared.units.get("app/page.tsx")!.id);
      expect(component.client.artifactAuthorityId).not.toBe(edit.before.client.artifactAuthorityId);

      const server = await edit(replacePage(page({ body: 'return tag(n) + "!";' })));
      expect(server.serverEmit).toEqual(["app/page.tsx"]);
      expect(server.serverEmitModules).toEqual({ reused: 0, rederived: 1, cold: 0 });
      expect(server.server.artifact.serverModules![pageModule]).not.toBe(
        before.serverModules![pageModule],
      );
      expect(rows(server.server.artifact).get("save")).not.toBe(rows(before).get("save"));
      expect(await executionImageId(server.server.artifact)).not.toBe(
        await executionImageId(before),
      );
    },
  );

  // One accepted chain, each step equal to cold (`chainHarness`). A cancelled and a thrown attempt
  // are not accepted, but their exact keyed analyses remain reusable. The retry uses those inputs
  // without deriving them again; an edit and its revert re-derive only modules whose keys change.
  it(
    "chained edits, interrupted attempts, a revert and an evicted edit each equal cold",
    { timeout: 300_000 },
    async () => {
      const step = await chainHarness(authored);
      const editB = (text: string): readonly Change[] => [
        { operation: "replace", path: "app/b.ts", text },
      ];
      const editA = (text: string): readonly Change[] => [
        { operation: "replace", path: "app/a.ts", text },
      ];
      await step(editB(readB("?")), "cancel");
      for (const [at, text] of [readB("?"), readB("!"), readB("?")].entries()) {
        const result = await step(editB(text));
        expect(result.serverAnalysis).toEqual(at === 0 ? [] : ["app/b.ts", "app/page.tsx"]);
        expect(result.serverAnalysisModules).toEqual(
          at === 0 ? { reused: 6, rederived: 0, cold: 0 } : { reused: 4, rederived: 2, cold: 0 },
        );
        expect(result.serverEmit).toEqual(["app/b.ts"]);
        expect(result.serverEmitModules).toEqual({ reused: 3, rederived: 1, cold: 0 });
        expect(result.routeMetadataModules).toEqual({ reused: 1, rederived: 2, cold: 0 });
      }
      const readA2 = readA.replace("fmt(label)", "fmt(label + label)");
      await step(editA(readA2), "throw");
      const second = await step(editA(readA2));
      expect(second.serverAnalysis).toEqual([]);
      expect(second.serverAnalysisModules).toEqual({ reused: 6, rederived: 0, cold: 0 });
      expect(second.serverEmit).toEqual(["app/a.ts"]);
      expect(second.routeMetadataModules).toEqual({ reused: 1, rederived: 2, cold: 0 });
      // A one-byte budget evicts every retained contribution, emission and piece, and each new one as
      // it is retained: edits derive and emit every module cold, as after a restart, and still equal
      // cold. Once the budget is restored, an edit after a cold one reuses again.
      for (const retention of step.retentions)
        retention.useCache(createProjectAnalysisCacheOwnerV1(1));
      const evicted = await step(editB(readB("!")));
      expect(evicted.serverAnalysisModules).toEqual({ reused: 0, rederived: 0, cold: 6 });
      expect(evicted.serverEmitModules).toEqual({ reused: 0, rederived: 0, cold: 4 });
      expect(evicted.routeMetadataModules).toEqual({ reused: 0, rederived: 0, cold: 3 });
      for (const retention of step.retentions)
        retention.useCache(createProjectAnalysisCacheOwnerV1());
      expect((await step(editA(readA))).serverAnalysisModules).toEqual({
        reused: 0,
        rederived: 0,
        cold: 6,
      });
      expect((await step(editB(readB("?")))).serverAnalysisModules).toEqual({
        reused: 4,
        rederived: 2,
        cold: 0,
      });
    },
  );
});

/** The accepted material of a prepared successor, as a commit would record it. */
function acceptedSuccessor(
  attempt: Awaited<ReturnType<typeof prepareChanges>>,
  derivationContext = context,
): ColdAcceptedMaterial {
  if (attempt.prepared.correspondence.kind !== "successor")
    throw new TypeError("expected a prepared successor");
  const facts = attempt.prepared.facts;
  const correspondence = attempt.prepared.correspondence.value;
  const head = correspondence.toHead;
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: facts.source.manifest.manifestId,
    projectAssetManifestId: facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
  });
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    acceptedRevisionId,
    head,
    admissionConfiguration: attempt.prepared.admissionConfiguration,
    sourceManifestId: facts.source.manifest.manifestId,
    projectAssetManifestId: facts.assets.manifest.manifestId,
    derivedManifestId: facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: derivationContext.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", `${SESSION}-${head.seq}`),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", `${SESSION}-${head.seq}`),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: {
      rosterId: correspondence.nextRosterId,
      correspondenceId: correspondence.correspondenceId,
      lineageWitnessIds: [],
    },
  });
  return Object.freeze({
    accepted,
    source: facts.source.source,
    assets: facts.assets.complete,
    normalized: facts.normalized,
    correspondence,
  }) as ColdAcceptedMaterial;
}

/**
 * Accepted edits in sequence: each step prepares its changes from the current accepted revision,
 * prepares the successor owners incrementally from the current owners, compares them with cold
 * preparation on a separate provider, and accepts the step. An interrupted step cancels (aborts
 * when the addressed server analysis starts) or throws (from the first re-derived module report)
 * and is not accepted.
 */
async function chainHarness(files: Readonly<Record<string, string>>) {
  const initial = await material(sourceOf(files));
  const materials = [initial.accepted];
  let current = initial.accepted;
  const sameHead = (left: ColdAcceptedMaterial, head: ColdAcceptedMaterial["accepted"]["head"]) =>
    left.accepted.head.sessionId === head.sessionId &&
    left.accepted.head.walEpoch === head.walEpoch &&
    left.accepted.head.seq === head.seq &&
    left.accepted.head.projectId === head.projectId;
  const endpoint = (value: ColdAcceptedMaterial) =>
    Object.freeze({
      head: value.accepted.head,
      sourceManifestId: value.accepted.sourceManifestId,
      projectAssetManifestId: value.accepted.projectAssetManifestId,
      normalizedProjectRevisionId: value.accepted.normalizedProjectRevisionId,
      acceptedRevisionId: value.accepted.acceptedRevisionId,
    });
  const preparer = createColdProjectRevisionPreparer({
    readCatalogRecords: () => new Map(),
    accepted: () => current.accepted,
    loadAccepted: async (selector) => {
      const head =
        selector.kind === "accepted-revision" ? selector.accepted.head : selector.endpoint.head;
      const found = materials.find((row) => sameHead(row, head));
      return found === undefined ? { kind: "missing" } : { kind: "loaded", material: found };
    },
    loadAcceptedTransitionAuthority: async (selected) => {
      const found = materials.find((row) => sameHead(row, selected.head));
      if (found === undefined) return { kind: "missing" };
      const predecessor =
        found.correspondence === undefined
          ? undefined
          : materials.find((row) => sameHead(row, found.correspondence!.fromHead));
      return {
        kind: "loaded",
        authority: {
          accepted: found.accepted,
          transition:
            predecessor === undefined
              ? sourceCompleteAcceptedTransitionV3({
                  revision: 3,
                  kind: "opening",
                  from: null,
                  to: endpoint(found),
                })
              : sourceCompleteAcceptedTransitionV3({
                  revision: 3,
                  kind: "successor",
                  from: endpoint(predecessor),
                  to: endpoint(found),
                  correspondenceId: found.correspondence!.correspondenceId,
                }),
        },
      };
    },
  });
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
  const owners = await ownerProvider(heads);
  const coldOwners = await ownerProvider(heads);
  let beforeFacts: typeof initial.facts = initial.facts;
  let before = await emitted(owners, owners.prepare(beforeFacts, new AbortController().signal));

  return Object.assign(
    async (changes: readonly Change[], interrupt?: "cancel" | "throw") => {
      const attempt = await prepareChanges({ accepted: current }, preparer, changes);
      const prospective = attempt.prepared.facts;
      heads.set(
        prospective.normalized.revision.normalizedProjectRevisionId,
        attempt.prepared.authoredSites!.nextRoster.head,
      );
      const entry = currentClientEntrySelectionV1(
        beforeFacts,
        prospective,
        prospective.impact.affectedPaths,
        before.client,
        () => {},
      );
      const events: ProjectOwnerWorkEventV1[] = [];
      const controller = new AbortController();
      const observe = (event: ProjectOwnerWorkEventV1) => {
        events.push(event);
        if (interrupt === "cancel" && event.kind === "producer-compile") controller.abort();
        if (interrupt === "throw" && event.kind === "producer-server-analysis")
          throw new Error("interrupted");
      };
      const pending = owners.prepareAffected!(
        {
          beforeFacts,
          before,
          prospective,
          affectedPaths: entry.affectedPaths,
          currentEntryChanged: entry.changed,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            prospective,
            entry.affectedPaths,
            entry.entry,
            () => {},
          ),
          observe,
        },
        controller.signal,
      );
      if (interrupt !== undefined) {
        expect(
          await pending.then(
            (result) => result.kind,
            () => "threw",
          ),
        ).toBe(interrupt === "cancel" ? "cancelled" : "threw");
        preparer.releasePrepared(attempt.prepared);
        return {
          before: undefined,
          successor: undefined,
          compiled: [] as string[],
          serverAnalysis: [] as string[],
          serverAnalysisModules: { reused: 0, rederived: 0, cold: 0 },
          serverEmit: [] as string[],
          serverEmitModules: {},
        };
      }
      const {
        value: successor,
        counts,
        work,
      } = await serverAnalysisCounts(() => emitted(owners, pending, (event) => events.push(event)));
      const cold = await emitted(
        coldOwners,
        coldOwners.prepare(prospective, new AbortController().signal),
      );
      expect(successor.server.artifactAuthorityId).toBe(cold.server.artifactAuthorityId);
      expect(successor.client.artifactAuthorityId).toBe(cold.client.artifactAuthorityId);
      expect(successor.client.manifest.authorityId).toBe(cold.client.manifest.authorityId);
      current = acceptedSuccessor(attempt);
      materials.push(current);
      preparer.retainAccepted(attempt.prepared, current.accepted);
      beforeFacts = prospective;
      const predecessor = before;
      before = successor;
      return {
        before: predecessor,
        successor,
        compiled: events
          .filter((event) => event.kind === "producer-compile")
          .map((event) => event.path!)
          .sort(),
        serverAnalysis: events
          .filter((event) => event.kind === "producer-server-analysis")
          .map((event) => event.path!)
          .sort(),
        serverAnalysisModules: counts,
        serverEmit: events
          .filter((event) => event.kind === "producer-server-emit")
          .map((event) => event.path!)
          .sort(),
        serverEmitModules: emissionCounts(work),
        routeMetadataModules: routeMetadataCounts(work),
      };
    },
    { retentions: serverAnalysisRetentionsOfV1(owners) },
  );
}

// A route-less owner that declares or reads a native query compiles from its
// own query-reference rows, never from the whole Router tree: only the edited
// module and its importers recompile, and every successor equals cold
// preparation (`uiHarness`).
describe.each([false, true])("query edits stay addressed (route preload: %s)", (preload) => {
  const ops = (signature: string, body: string) =>
    'import { GET } from "@solidjs/web/server-functions";\n' +
    `export const load = GET(async (${signature} => { "use server"; ${body} });\n`;
  const opsBase = ops("key: string): Promise<string>", 'return key + "!";');
  const data = (declaration: string, extra = "") =>
    'import { query } from "@solidjs/router";\n' +
    'import { withLiveRefresh } from "karst/reactive-data";\nimport { load } from "./ops";\n' +
    `export const q = ${declaration};\n${extra}`;
  const dataBase = data('query(load, "q")');
  const reader = (name: string, label: string, read = 'createAsync(() => q("x"))') =>
    'import { createAsync } from "@solidjs/router";\nimport { createMemo } from "solid-js";\n' +
    `import { q } from "./data";\nexport function ${name}(){ const v = ${read}; return <p>${label} {v()}</p>; }\n`;
  const main =
    'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
    'import { Page2 } from "./page2";\nimport { Other } from "./other";\n' +
    (preload ? 'import { q } from "./data";\n' : "") +
    "function Home(){ return <main>app <Other /></main>; }\n" +
    'const Router = createRouter({ routes: [{ path: "/", component: Home },\n' +
    `  { path: "/p", ${preload ? 'preload: () => q("x"), ' : ""}component: Page },\n` +
    '  { path: "/p2", component: Page2 }] });\n' +
    "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n";
  const fixture = {
    "app/ops.ts": opsBase,
    "app/data.ts": dataBase,
    "app/page.tsx": reader("Page", "one"),
    "app/page2.tsx": reader("Page2", "two"),
    "app/other.tsx": "export function Other(){ return <p>other</p>; }\n",
    "app/main.tsx": main,
  };
  // `compiled` lists every `producer-compile` event: the addressed server graph
  // compiles once (its first path, `app/data.ts`), then each recompiled client
  // owner. `app/ops.ts` is server-only and has no client owner.
  const server = "app/data.ts";
  const readers = ["app/main.tsx", "app/page.tsx", "app/page2.tsx"];
  let edit: Awaited<ReturnType<typeof uiHarness>>;
  beforeAll(async () => {
    edit = await uiHarness(fixture, "prepare");
  }, 300_000);

  // Every edit of the query module recompiles it and its readers; two such edits stand for the rest.
  const cases = [
    [
      "the Router key",
      [["app/data.ts", data('query(load, "q2")')]],
      [server, "app/data.ts", ...readers],
    ],
    [
      "a withLiveRefresh wrapper",
      [["app/data.ts", data('withLiveRefresh(query(load, "q"), { pollIntervalMs: 1000 })')]],
      [server, "app/data.ts", ...readers],
    ],
    // `q` stops being a query; its readers now call the server function directly.
    // The direct calls re-scope `load`'s transport, so `app/ops.ts` recompiles too.
    [
      "a removed query",
      [["app/data.ts", data("load")]],
      [server, "app/data.ts", "app/main.tsx", "app/ops.ts", "app/page.tsx", "app/page2.tsx"],
    ],
    [
      "the source function body",
      [["app/ops.ts", ops("key: string): Promise<string>", 'return key + "?";')]],
      [server, "app/data.ts", ...readers],
    ],
    [
      "the source argument and result types",
      [["app/ops.ts", ops("key: string | number): Promise<number>", "return 1;")]],
      [server, "app/data.ts", ...readers],
    ],
    [
      "a reader's text",
      [["app/page.tsx", reader("Page", "uno")]],
      [server, "app/main.tsx", "app/page.tsx"],
    ],
    [
      "a reader's invocation",
      [["app/page.tsx", reader("Page", "one", 'createMemo(() => q("x"))')]],
      [server, "app/main.tsx", "app/page.tsx"],
    ],
  ] as const;
  // A route preload reads the query from the route table; its cases are the edits that change the
  // query's identity or its kind under that preload.
  const preloadCases = new Set(["the Router key", "a removed query"]);
  it.each(preload ? cases.filter(([label]) => preloadCases.has(label)) : cases)(
    "%s",
    { timeout: 300_000 },
    async (_label, changes, compiled) => {
      const result = await edit(
        changes.map(([path, text]) => ({ operation: "replace" as const, path, text })),
      );
      expect(result.complete).toBe(false);
      expect(result.compiled).toEqual(compiled);
    },
  );
});

// A route preload settles the reads of its route's component (their active-key
// delivery). That component is reached from the route owner, not as an
// importer of the edited module, so a preload edit must still recompile every
// reader whose delivery rows changed (`uiHarness` checks each successor
// equals cold preparation). The route table lives in the entry module; one
// case moves it to its own module.
describe("route preload edits recompile changed readers", () => {
  const ops =
    'import { GET } from "@solidjs/web/server-functions";\n' +
    'export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n' +
    'export const count = GET(async (n: number): Promise<number> => { "use server"; return n + 1; });\n';
  const data =
    'import { query } from "@solidjs/router";\nimport { load, count } from "./ops";\n' +
    'export const q = query(load, "q");\nexport const q2 = query(count, "q2");\n' +
    'export const qi = query(async (k: string): Promise<string> => { "use server"; return k + "?"; }, "qi");\n';
  const reader = (name: string, reads: string) =>
    'import { createAsync } from "@solidjs/router";\nimport { q, q2, qi } from "./data";\n' +
    `export function ${name}(){ ${reads} return <p>${name}</p>; }\n`;
  const table = (tablePath: string, a: string, b: string) =>
    'import { createRouter } from "@solidjs/router";\n' +
    'import { PageA } from "./page-a";\nimport { PageB } from "./page-b";\nimport { q, q2, qi } from "./data";\n' +
    (tablePath === "app/main.tsx"
      ? "function Home(){ return <main>app</main>; }\n"
      : 'import { Home } from "./home";\nexport ') +
    'const Router = createRouter({ routes: [{ path: "/", component: Home },\n' +
    `  { path: "/a", ${a}component: PageA },\n  { path: "/b", ${b}component: PageB }] });\n` +
    (tablePath === "app/main.tsx" ? entry : "");
  const preloadQ = 'preload: () => q("x"), ';
  const fixture = (tablePath: string): Record<string, string> => ({
    "app/ops.ts": ops,
    "app/data.ts": data,
    "app/page-a.tsx": reader(
      "PageA",
      'const a = createAsync(() => q("x")); const i = createAsync(() => qi("y"));',
    ),
    "app/page-b.tsx": reader(
      "PageB",
      'const a = createAsync(() => q("x")); const b = createAsync(() => q2(1));',
    ),
    ...(tablePath === "app/main.tsx" ? {} : outsideEntry(tablePath)),
    [tablePath]: table(tablePath, preloadQ, ""),
  });
  const tablePath = "app/main.tsx";
  let edit: Awaited<ReturnType<typeof uiHarness>>;
  beforeAll(async () => {
    edit = await uiHarness(fixture(tablePath), "prepare");
  }, 300_000);

  // `compiled` lists every `producer-compile` event: the addressed server graph
  // (`app/data.ts`), then each client owner. A changed preload call set also
  // schedules the query module itself.
  const server = "app/data.ts";
  it.each([
    ["a removed preload", table(tablePath, "", ""), ["app/data.ts", "app/page-a.tsx"]],
    [
      "an added preload",
      table(tablePath, preloadQ, "preload: () => q2(1), "),
      ["app/data.ts", "app/page-b.tsx"],
    ],
    [
      "a preload moved between routes",
      table(tablePath, "", preloadQ),
      ["app/page-a.tsx", "app/page-b.tsx"],
    ],
    [
      "an inline-source query preload",
      table(tablePath, preloadQ, 'preload: () => qi("y"), '),
      ["app/data.ts", "app/page-b.tsx"],
    ],
  ] as const)("%s", { timeout: 300_000 }, async (_label, text, owners) => {
    const result = await edit([{ operation: "replace", path: tablePath, text }]);
    expect(result.complete).toBe(false);
    expect(result.compiled).toEqual([server, ...owners, tablePath].sort());
  });

  it(
    "a removed preload in a route table outside the entry module",
    { timeout: 300_000 },
    async () => {
      const routesPath = "app/routes.tsx";
      const result = await (
        await uiHarness(fixture(routesPath), "prepare")
      )([{ operation: "replace", path: routesPath, text: table(routesPath, "", "") }]);
      expect(result.complete).toBe(false);
      // The entry imports the table module, so it recompiles as that module's importer.
      expect(result.compiled).toEqual(
        [server, "app/data.ts", "app/main.tsx", "app/page-a.tsx", routesPath].sort(),
      );
    },
  );
});

// Query delivery owners are the diff of the predecessor server artifact's retained native
// operations against the server attempt's. That is exact only if native operations change solely
// when the server attempt runs: a client-only edit skips it and carries both the server artifact
// and the client's native projection. Any module the route table reaches makes the table an
// affected importer, which runs the server attempt, so the client-only edit is of a module nothing
// imports. The chain below runs server edit, client-only edit, server edit; each successor equals
// cold preparation (`chainHarness`). A predecessor server artifact left from the first revision
// would add `app/page-b.tsx` to the last edit's owners.
describe("query delivery owners across a client-only successor", () => {
  const ops =
    'import { GET } from "@solidjs/web/server-functions";\n' +
    'export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n' +
    'export const count = GET(async (n: number): Promise<number> => { "use server"; return n + 1; });\n';
  const data =
    'import { query } from "@solidjs/router";\nimport { load, count } from "./ops";\n' +
    'export const q = query(load, "q");\nexport const q2 = query(count, "q2");\n';
  const reader = (name: string, reads: string) =>
    'import { createAsync } from "@solidjs/router";\nimport { q, q2 } from "./data";\n' +
    `export function ${name}(){ ${reads} return <p>${name}</p>; }\n`;
  const table = (a: string, b: string) =>
    'import { createRouter } from "@solidjs/router";\n' +
    'import { PageA } from "./page-a";\nimport { PageB } from "./page-b";\nimport { q, q2 } from "./data";\n' +
    "function Home(){ return <main>app</main>; }\n" +
    'const Router = createRouter({ routes: [{ path: "/", component: Home },\n' +
    `  { path: "/a", ${a}component: PageA },\n  { path: "/b", ${b}component: PageB }] });\n` +
    "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n";
  const other = (label: string) => `export function Other(){ return <p>${label}</p>; }\n`;
  const preloadA = 'preload: () => q("x"), ';
  const preloadB = "preload: () => q2(1), ";

  it("diffs against the last server attempt", { timeout: 600_000 }, async () => {
    const step = await chainHarness({
      "app/ops.ts": ops,
      "app/data.ts": data,
      "app/page-a.tsx": reader("PageA", 'const a = createAsync(() => q("x"));'),
      "app/page-b.tsx": reader(
        "PageB",
        'const a = createAsync(() => q("x")); const b = createAsync(() => q2(1));',
      ),
      "app/other.tsx": other("other"),
      "app/main.tsx": table(preloadA, ""),
    });
    // `compiled` lists every `producer-compile` event: the addressed server graph (its first
    // path, `app/data.ts`), then each client owner. A changed preload call set also schedules the
    // query module itself.
    const server = "app/data.ts";
    const noServerAttempt = { reused: 0, rederived: 0, cold: 0 };
    const native = (owners: PreparedOwners) =>
      serverOperationRetainedNativeSolidDataOperationsV1(owners.server);

    // Server edit: a preload added on `/b` changes only PageB's delivery.
    const added = await step([
      { operation: "replace", path: "app/main.tsx", text: table(preloadA, preloadB) },
    ]);
    expect(added.serverAnalysisModules).not.toEqual(noServerAttempt);
    expect(added.compiled).toEqual([server, "app/data.ts", "app/main.tsx", "app/page-b.tsx"]);
    expect(native(added.successor!)).not.toBe(native(added.before!));

    // Client-only edit: no server attempt; the server artifact's native operations and the
    // client's native projection are carried unchanged.
    const markup = await step([
      { operation: "replace", path: "app/other.tsx", text: other("other 2") },
    ]);
    expect(markup.serverAnalysisModules).toEqual(noServerAttempt);
    expect(markup.compiled).toEqual(["app/other.tsx"]);
    expect(native(markup.successor!)).toBe(native(markup.before!));
    expect(markup.successor!.client.nativeSolidDataProjection).toBe(
      markup.before!.client.nativeSolidDataProjection,
    );

    // Server edit: removing `/a`'s preload changes only PageA's delivery against the carried
    // predecessor (PageB's preload is unchanged since the first edit).
    const removed = await step([
      { operation: "replace", path: "app/main.tsx", text: table("", preloadB) },
    ]);
    expect(removed.serverAnalysisModules).not.toEqual(noServerAttempt);
    expect(removed.compiled).toEqual([server, "app/data.ts", "app/main.tsx", "app/page-a.tsx"]);
  });
});

// A route id binds its parent, path, container slot and array position. A
// route-structure edit therefore changes the owner route ids and active leaves
// of the reads of components the edited table only references. Each reader
// whose delivery changed recompiles; a reader whose route is untouched does
// not (`uiHarness` checks each successor equals cold preparation). The route
// table lives in the entry module; one case moves it to its own module.
describe("route structure edits recompile changed readers", () => {
  const ops =
    'import { GET } from "@solidjs/web/server-functions";\n' +
    'export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n' +
    'export const count = GET(async (n: number): Promise<number> => { "use server"; return n + 1; });\n';
  const data =
    'import { query } from "@solidjs/router";\nimport { load, count } from "./ops";\n' +
    'export const q = query(load, "q");\nexport const q2 = query(count, "q2");\n';
  const reader = (name: string, read: string) =>
    `import { createAsync } from "@solidjs/router";\nimport { ${read.slice(0, read.indexOf("("))} } from "../data";\n` +
    `export function ${name}(props: { children?: unknown }){ const v = createAsync(() => ${read}); ` +
    `return <section><p>${name} {v()}</p>{props.children}</section>; }\n`;
  // Components live under `app/pages/`, so the addressed server graph's first
  // path stays `app/data.ts`.
  const names = ["Stable", "PageA", "PageB", "Parent", "Child", "Leaf"] as const;
  const moduleOf = (name: string) =>
    `pages/${name.replace(/(?<=.)([A-Z])/gu, "-$1").toLowerCase()}`;
  const fileOf = (name: string) => `app/${moduleOf(name)}.tsx`;
  const routes = {
    stable: '{ path: "/s", component: Stable }',
    a: '{ path: "/a", component: PageA }',
    a2: '{ path: "/a2", component: PageA }',
    b: '{ path: "/b", component: PageB }',
    child: '{ path: "/c", component: Child }',
    leaf: '{ path: "/d", component: Leaf }',
  };
  const parent = (children: readonly string[]) =>
    `{ path: "/p", component: Parent, children: [${children.join(", ")}] }`;
  const tablePath = "app/main.tsx";
  const tableIn = (
    tablePath: string,
    rows: readonly string[],
    imported: readonly string[] = names,
  ) =>
    'import { createRouter } from "@solidjs/router";\n' +
    imported.map((name) => `import { ${name} } from "./${moduleOf(name)}";\n`).join("") +
    (tablePath === "app/main.tsx"
      ? "function Home(){ return <main>app</main>; }\n"
      : 'import { Home } from "./home";\nexport ') +
    `const Router = createRouter({ routes: [{ path: "/", component: Home },\n  ${rows.join(",\n  ")}] });\n` +
    (tablePath === "app/main.tsx" ? entry : "");
  const table = (rows: readonly string[], imported: readonly string[] = names) =>
    tableIn(tablePath, rows, imported);
  const fixture = (tablePath: string): Record<string, string> => ({
    "app/ops.ts": ops,
    "app/data.ts": data,
    [fileOf("Stable")]: reader("Stable", "q2(1)"),
    [fileOf("PageA")]: reader("PageA", 'q("a")'),
    [fileOf("PageB")]: reader("PageB", "q2(2)"),
    [fileOf("Parent")]: reader("Parent", 'q("p")'),
    [fileOf("Child")]: reader("Child", "q2(3)"),
    [fileOf("Leaf")]: "export function Leaf(){ return <p>leaf</p>; }\n",
    ...(tablePath === "app/main.tsx" ? {} : outsideEntry(tablePath)),
    [tablePath]: tableIn(tablePath, [
      routes.stable,
      parent([routes.child, routes.leaf]),
      routes.a,
      routes.b,
      routes.a2,
    ]),
  });
  let edit: Awaited<ReturnType<typeof uiHarness>>;
  beforeAll(async () => {
    edit = await uiHarness(fixture(tablePath), "prepare");
  }, 300_000);

  // `compiled` lists every `producer-compile` event: the addressed server graph
  // (`app/data.ts`), the edited table, then each reader whose delivery changed.
  // `Stable` keeps its route id and leaves in every case and never recompiles.
  const server = "app/data.ts";
  const nested = parent([routes.child, routes.leaf]);
  it.each([
    [
      "a route moved to another path",
      [routes.stable, nested, routes.a.replace('"/a"', '"/a-moved"'), routes.b, routes.a2],
      ["PageA"],
    ],
    [
      "a removed route of a reader rendered elsewhere",
      [routes.stable, nested, routes.a, routes.b],
      ["PageA"],
    ],
    [
      "an added route rendering an existing reader",
      [routes.stable, nested, routes.a, routes.b, routes.a2, '{ path: "/b2", component: PageB }'],
      ["PageB"],
    ],
    [
      "an added nested child under a reading parent",
      [
        routes.stable,
        parent([routes.child, routes.leaf, '{ path: "/e", component: Leaf }']),
        routes.a,
        routes.b,
        routes.a2,
      ],
      ["Parent"],
    ],
    [
      "a removed nested child under a reading parent",
      [routes.stable, parent([routes.child]), routes.a, routes.b, routes.a2],
      ["Parent"],
    ],
    [
      "components swapped between routes",
      [
        routes.stable,
        nested,
        routes.a.replace("PageA", "PageB"),
        routes.b.replace("PageB", "PageA"),
        routes.a2,
      ],
      ["PageA", "PageB"],
    ],
    [
      "reordered routes",
      [routes.stable, nested, routes.b, routes.a, routes.a2],
      ["PageA", "PageB"],
    ],
  ] as const)("%s", { timeout: 300_000 }, async (_label, rows, readers) => {
    const result = await edit([{ operation: "replace", path: tablePath, text: table(rows) }]);
    expect(result.complete).toBe(false);
    expect(result.compiled).toEqual([server, tablePath, ...readers.map(fileOf)].sort());
  });

  it(
    "components swapped between routes in a route table outside the entry module",
    { timeout: 300_000 },
    async () => {
      const routesPath = "app/routes.tsx";
      const result = await (
        await uiHarness(fixture(routesPath), "prepare")
      )([
        {
          operation: "replace",
          path: routesPath,
          text: tableIn(routesPath, [
            routes.stable,
            nested,
            routes.a.replace("PageA", "PageB"),
            routes.b.replace("PageB", "PageA"),
            routes.a2,
          ]),
        },
      ]);
      expect(result.complete).toBe(false);
      // The entry imports the table module, so it recompiles as that module's importer.
      expect(result.compiled).toEqual(
        [server, "app/main.tsx", routesPath, fileOf("PageA"), fileOf("PageB")].sort(),
      );
    },
  );

  // Removing the reader module retires an `@solidjs/router` import the other modules keep: the
  // library roster holds (`installedRosterChangeV1`), so the edit stays by change.
  it("a removed route deleted with its reader module", { timeout: 300_000 }, async () => {
    const result = await edit([
      {
        operation: "replace",
        path: tablePath,
        text: table(
          [routes.stable, nested, routes.a, routes.a2],
          names.filter((name) => name !== "PageB"),
        ),
      },
      { operation: "remove", path: fileOf("PageB") },
    ]);
    expect(result.complete).toBe(false);
  });

  // A reader no route renders has no render owner: its read becomes
  // ordinary-revalidation, so its delivery changes and it recompiles;
  // the harness checks the warm successor against the cold oracle.
  it.each([
    // Removing `/b` moves `/a2` up a position, which changes PageA's route ids too.
    ["a top-level route", [routes.stable, nested, routes.a, routes.a2], ["PageA", "PageB"]],
    [
      "a nested child route",
      [routes.stable, parent([routes.leaf]), routes.a, routes.b, routes.a2],
      ["Child", "Parent"],
    ],
  ] as const)(
    "a removed %s orphaning its reader makes its read ordinary-revalidation",
    { timeout: 300_000 },
    async (_label, rows, readers) => {
      const result = await edit([{ operation: "replace", path: tablePath, text: table(rows) }]);
      expect(result.complete).toBe(false);
      expect(result.compiled).toEqual([server, tablePath, ...readers.map(fileOf)].sort());
    },
  );
});

// An inline-source query (`"use server"` inside the `query(...)` source) mints
// its query-transport reference from its own module. An owner whose
// verification project excludes that module compiles without it.
describe("an inline-source query beside addressed query owners", () => {
  const ops = (suffix: string) =>
    'import { GET } from "@solidjs/web/server-functions";\n' +
    `export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "${suffix}"; });\n` +
    'export async function save(id: string): Promise<boolean> { "use server"; return id.length > 0; }\n';
  const mixed = (key: string) =>
    'import { action, query } from "@solidjs/router";\nimport { load, save } from "./ops";\n' +
    `export const q = query(load, "${key}");\nexport const act = action(save, "act");\n`;
  const inl = (key: string) =>
    'import { query } from "@solidjs/router";\n' +
    `export const qi = query(async (k: string): Promise<string> => { "use server"; return k + "?"; }, "${key}");\n`;
  const page = (label: string) =>
    'import { createAsync } from "@solidjs/router";\nimport { q } from "./mixed";\n' +
    `export function Page(){ const v = createAsync(() => q("x")); return <p>${label} {v()}</p>; }\n`;
  const fixture = {
    "app/ops.ts": ops("!"),
    "app/mixed.ts": mixed("q"),
    "app/inl.ts": inl("qi"),
    "app/page.tsx": page("one"),
    "app/page-i.tsx":
      'import { createAsync } from "@solidjs/router";\nimport { qi } from "./inl";\n' +
      'export function PageI(){ const v = createAsync(() => qi("y")); return <p>{v()}</p>; }\n',
    "app/main.tsx":
      'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
      'import { PageI } from "./page-i";\nfunction Home(){ return <main>app</main>; }\n' +
      'const Router = createRouter({ routes: [{ path: "/", component: Home },\n' +
      '  { path: "/p", component: Page },\n  { path: "/i", component: PageI }] });\n' +
      "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n",
  };
  let edit: Awaited<ReturnType<typeof uiHarness>>;
  beforeAll(async () => {
    edit = await uiHarness(fixture, "prepare");
  }, 300_000);

  // `compiled` lists every `producer-compile` event: the addressed server graph
  // (its first path, `app/inl.ts`), then each client owner. `app/ops.ts` has a
  // client owner for the action's transport stub.
  const server = "app/inl.ts";
  it.each([
    [
      "the mixed module's query key",
      "app/mixed.ts",
      mixed("q2"),
      ["app/main.tsx", "app/mixed.ts", "app/page.tsx"],
    ],
    [
      "the source module",
      "app/ops.ts",
      ops("?"),
      ["app/main.tsx", "app/mixed.ts", "app/ops.ts", "app/page.tsx"],
    ],
    ["a reader's text", "app/page.tsx", page("uno"), ["app/main.tsx", "app/page.tsx"]],
    [
      "the inline query's key",
      "app/inl.ts",
      inl("qj"),
      ["app/inl.ts", "app/main.tsx", "app/page-i.tsx"],
    ],
  ] as const)("%s", { timeout: 300_000 }, async (_label, path, text, owners) => {
    const result = await edit([{ operation: "replace", path, text }]);
    expect(result.complete).toBe(false);
    expect(result.compiled).toEqual([server, ...owners].sort());
  });

  // A route-less declaring owner's query-reference rows come from the project
  // census and are admitted against the owner census minted from its
  // verification project, so a disagreement refuses instead of compiling.
  it(
    "refuses a declaring owner whose project census disagrees with its own",
    { timeout: 300_000 },
    async () => {
      const { before, beforeFacts } = edit;
      const [row] = currentOwnerCompilerFactsV1(
        beforeFacts,
        ["app/inl.ts"],
        before.client.entry,
        () => {},
      );
      const client = row!.client!;
      const witness = before.client.nativeSolidDataProjection!;
      const prepare = (queryCensus: typeof witness.census) =>
        prepareClientRevisionClaimPartitionV1({
          before: before.client,
          file: client.ownerProject.files[0]!,
          currentAdmittedServerReferences: before.client.admittedServerReferences!,
          currentCompilerFacts: Object.freeze({
            ...client,
            nativeSolidDataOperations: serverOperationRetainedNativeSolidDataOperationsV1(
              before.server,
            )!,
            nativeAuthority: Object.freeze({
              pins: witness.pins,
              sourceAuthorities: witness.sourceAuthorities,
              serverReferences: witness.serverReferences,
              serverOperations: witness.serverOperations,
              queryCensus,
              actionEmission: witness.actionEmission,
              routing: witness.routing,
              // The harness derives with the default, analysis on.
              effectsAnalysis: true,
            }),
          }),
          generatedOwners: "unchanged",
          entryOwner: "unchanged",
        });
      expect((await prepare(witness.census)).kind).toBe("prepared");
      const disagreeing = Object.freeze({
        ...witness.census,
        queries: witness.census.queries.map((query) =>
          query.modulePath === "app/inl.ts"
            ? Object.freeze({ ...query, routerKey: "other" })
            : query,
        ),
      });
      await expect(prepare(disagreeing)).rejects.toThrow(/query-reference emission disagrees/);
    },
  );
});

/** Counters and span calls by name while `run` executes (the `@karst/crypto/work` sink). */
async function observeWork<T>(
  run: () => Promise<T>,
): Promise<{ readonly value: T; readonly counts: ReadonlyMap<string, number> }> {
  const counts = new Map<string, number>();
  const sink = {
    count: (name: string, amount: number) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: () => {},
    mark: () => {},
  };
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = global.__karstWorkSinkV1;
  global.__karstWorkSinkV1 = sink;
  try {
    return { value: await run(), counts };
  } finally {
    if (previous === undefined) delete global.__karstWorkSinkV1;
    else global.__karstWorkSinkV1 = previous;
  }
}

/** The `gate.complete-owners.<reason>` counters a run recorded. */
const completeCounts = (counts: ReadonlyMap<string, number>) =>
  Object.fromEntries(
    [...counts]
      .filter(([name]) => name.startsWith("gate.complete-owners"))
      .sort(([left], [right]) => left.localeCompare(right)),
  );

// An interpreted project's owners are prepared by the warm successor over the
// preparer's work items, in the affected owner pass. Every successor is compared with a cold
// preparation of the same facts.
describe("interpreted owner-phase successors", () => {
  const interpretedContext = contextFor(false, "interpreter");
  const app =
    'import { createSignal } from "solid-js";\nimport { Badge } from "./badge";\n' +
    "export default function App() { const [count, setCount] = createSignal(0);\n" +
    "  return <button onClick={() => setCount(count() + 1)}>{count()}<Badge /></button>; }\n";
  const badge = (body = "<b>badge</b>") => `export function Badge() { return ${body}; }\n`;
  const route = (extra = "", body = "return 1;") =>
    `"use server";\n${extra}export async function read(): Promise<number> { ${body} }\n`;
  const schema = (fields = 'title: { type: "text" }') =>
    `import { collection } from "karst/db";\nexport const Task = collection("task", { ${fields} });\n`;
  // `app/extra.tsx` is imported by nothing and has no server facts, so an addressed server graph
  // omits it; the interpreted client transport still reads the complete project.
  const fixture = {
    "app/main.tsx": app,
    "app/badge.tsx": badge(),
    "app/route.ts": route(),
    "app/schema.ts": schema(),
    "app/extra.tsx": "export function Extra() { return <i>extra</i>; }\n",
  };

  /** The accepted seq-0 project, recovered as the restart path does; `edit` prepares successors of it. */
  async function interpretedHarness(files: Readonly<Record<string, string>>) {
    const initial = await material(sourceOf(files), interpretedContext);
    const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
    const recovered = await preparer.recover(
      {
        kind: "accepted-revision",
        acceptedRevision: initial.accepted.accepted,
        derivationContext: interpretedContext,
      },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    if (recovered.kind !== "recovered") throw new Error(`interpreted recovery ${recovered.kind}`);
    const head = initial.accepted.accepted.head;
    const heads = new Map([[head.projectId, head]]);
    const builder = await ecosystemBuilder();
    const ownersOf = (helmRoot: boolean) =>
      createProjectOwnerProviderV1({
        projectId: SESSION,
        tenantId: SESSION,
        activationId: id("b3:", "interpreted-owner-phase"),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: "app/main.tsx",
        clientEcosystemBuilder: builder,
        sourceRosterHead: (projectId) => {
          const value = heads.get(projectId);
          if (value === undefined) throw new Error("unknown source head");
          return value;
        },
        clientPorts: {
          publish: async (modules) => ({
            imageId: asReleaseImageId(
              hashCanonicalId("b3:", E.encode(modules.map((row) => row.hash).join("\0"))),
            ),
          }),
        },
        ...(helmRoot ? { helmRoot: true } : {}),
      });
    const owners = ownersOf(false);
    const beforeFacts = recovered.recovered[0].facts;
    const opening = await observeWork(() =>
      emitted(owners, owners.prepareAccepted(beforeFacts, head, new AbortController().signal)),
    );
    const before = opening.value;
    const edit = async (
      changes: readonly Change[],
      how: { readonly workItems?: boolean; readonly helmRoot?: boolean } = {},
    ) => {
      const attempt = await prepareChanges(
        initial,
        preparer,
        changes,
        interpretedContext,
        interpretedContext,
      );
      if (attempt.prepared.authoredSites === undefined) throw new Error("no roster transition");
      const prospective = attempt.prepared.facts;
      heads.set(
        prospective.normalized.revision.normalizedProjectRevisionId,
        attempt.prepared.authoredSites.nextRoster.head,
      );
      const entry = currentClientEntrySelectionV1(
        beforeFacts,
        prospective,
        prospective.impact.affectedPaths,
        before.client,
        () => {},
      );
      const workItems = retainedInvalidationScheduleV1(prospective);
      const by = how.helmRoot === true ? ownersOf(true) : owners;
      const events: ProjectOwnerWorkEventV1[] = [];
      const {
        value: { compiled, successor },
        counts,
      } = await observeWork(async () => {
        const compiled = await by.prepareAffected!(
          {
            beforeFacts,
            before,
            prospective,
            authoredSiteTransition: attempt.prepared.authoredSites,
            affectedPaths: entry.affectedPaths,
            ...(how.workItems === false ? {} : { workItems }),
            currentEntryChanged: entry.changed,
            currentCompilerFacts: currentOwnerCompilerFactsV1(
              prospective,
              entry.affectedPaths,
              entry.entry,
              () => {},
            ),
            observe: (event) => events.push(event),
          },
          new AbortController().signal,
        );
        if (compiled.kind !== "prepared") throw new Error(`interpreted successor ${compiled.kind}`);
        return {
          compiled,
          successor: await emitted(by, Promise.resolve(compiled), (event) => events.push(event)),
        };
      });
      // Read before the cold oracle prepares the same snapshot again.
      const reports = retainedInterpretedReportsV1(prospective)?.map(
        (report) => [report.projection, report.mode, report.prepared] as const,
      );
      const cold = await emitted(by, by.prepare(prospective, new AbortController().signal));
      // Output equals cold: NF records, units, artifacts, effects and the linked claim owner.
      const prepared = clientRevisionApplicationClientV1(successor.client);
      const coldRecord = clientRevisionApplicationClientV1(cold.client);
      expect(prepared?.id).toBe(coldRecord?.id);
      if (prepared !== undefined) {
        expect(new TextDecoder().decode(prepared.recordBytes)).toBe(
          new TextDecoder().decode(coldRecord!.recordBytes),
        );
        expect([...prepared.units].map(([path, unit]) => [path, unit.id])).toEqual(
          [...coldRecord!.units].map(([path, unit]) => [path, unit.id]),
        );
      }
      expect(successor.client.artifactAuthorityId).toBe(cold.client.artifactAuthorityId);
      expect(successor.client.manifest.authorityId).toBe(cold.client.manifest.authorityId);
      expect(successor.server.artifact.serverRecordId).toBe(cold.server.artifact.serverRecordId);
      expect(successor.server.artifactAuthorityId).toBe(cold.server.artifactAuthorityId);
      expect(JSON.stringify(successor.effects)).toBe(JSON.stringify(cold.effects));
      const claimOwner = (owned: PreparedOwners) =>
        owned.nf === null ? null : admittedNfClaimOwnerV1(owned.nf.admitted)?.id;
      expect(claimOwner(successor)).toBe(claimOwner(cold));
      return {
        scope: compiled.prepared.scope,
        completeReason: compiled.prepared.completeReason,
        counts: completeCounts(counts),
        reports,
        workItems,
        affectedPaths: entry.affectedPaths,
        successor,
        cold,
        emittedPaths: [
          ...new Set(
            events.filter((event) => event.kind === "producer-emit").map((event) => event.path!),
          ),
        ].sort(),
        complete: events.some((event) => event.kind === "complete-roster"),
      };
    };
    return { owners, before, beforeFacts, openingCounts: completeCounts(opening.counts), edit };
  }

  let harness: Awaited<ReturnType<typeof interpretedHarness>>;
  beforeAll(async () => {
    harness = await interpretedHarness(fixture);
  }, 300_000);

  it(
    "records the opening and recovery complete passes by reason",
    { timeout: 300_000 },
    async () => {
      expect(harness.openingCounts).toEqual({
        "gate.complete-owners": 1,
        "gate.complete-owners.recovery": 1,
      });
      // A separate snapshot: preparing the harness's predecessor again would replace its retained basis.
      const { facts } = await material(sourceOf(fixture), interpretedContext);
      const { counts } = await observeWork(() =>
        emitted(harness.owners, harness.owners.prepare(facts, new AbortController().signal)),
      );
      expect(completeCounts(counts)).toEqual({
        "gate.complete-owners": 1,
        "gate.complete-owners.opening": 1,
      });
    },
  );

  it(
    "a non-carrier module edit prepares its unit warm; the all-interpreted carrier emits only generated owners",
    { timeout: 300_000 },
    async () => {
      const result = await harness.edit([
        { operation: "replace", path: "app/badge.tsx", text: badge("<b>label</b>") },
      ]);
      expect(result.scope).toBe("affected");
      expect(result.completeReason).toBeUndefined();
      expect(result.counts).toEqual({});
      expect(result.complete).toBe(false);
      // The importer is scheduled as a dependency (a component's body is outside its public
      // contract, so no resolution changes); its input key is unchanged, so only the edited
      // module's client unit is prepared again. The server runs nothing of either module, so
      // neither has a server unit, and the edit skips the server attempt: the session carries the
      // server basis and the served server owner is the predecessor's (the harness checks it
      // equals cold).
      expect(
        result.workItems?.map((item) => [item.owner, item.reasons.map((reason) => reason.kind)]),
      ).toEqual([
        ["app/badge.tsx", ["source-content"]],
        ["app/main.tsx", ["dependency"]],
      ]);
      expect(result.reports).toEqual([
        ["client", { kind: "warm", closure: "local" }, ["app/badge.tsx"]],
      ]);
      expect(result.successor.server).toBe(harness.before.server);
      // The unchanged carrier keeps its partition (its generated owners need no new emission).
      expect(result.emittedPaths).toEqual([]);
      const previous = clientRevisionApplicationClientV1(harness.before.client)!;
      const next = clientRevisionApplicationClientV1(result.successor.client)!;
      expect(next.units.get("app/main.tsx")).toBe(previous.units.get("app/main.tsx"));
      expect(next.units.get("app/badge.tsx")!.id).not.toBe(previous.units.get("app/badge.tsx")!.id);
      const code = clientRevisionCompileUnitsV1(result.successor.client)
        .map((bytes) => new TextDecoder().decode(bytes))
        .join("\n");
      expect(code).not.toContain("function Badge");
    },
  );

  it(
    "a schema change prepares the schema's unit and no unit that read no collection, equal to cold",
    { timeout: 300_000 },
    async () => {
      const result = await harness.edit([
        {
          operation: "replace",
          path: "app/schema.ts",
          text: schema('title: { type: "text" }, done: { type: "boolean" }'),
        },
      ]);
      expect(result.scope).toBe("affected");
      expect(result.counts).toEqual({});
      // `app/route.ts` looks up no collection, so the roster change leaves its unit.
      const server = result.reports?.find(([projection]) => projection === "server");
      expect(server?.[2]).toEqual(["app/schema.ts"]);
      expect(result.successor.server.artifact.entities).toEqual(
        result.cold.server.artifact.entities,
      );
    },
  );

  it("an added server route is addressed, equal to cold", { timeout: 300_000 }, async () => {
    const result = await harness.edit([
      {
        operation: "replace",
        path: "app/route.ts",
        text: route("export async function second(): Promise<number> { return 2; }\n"),
      },
    ]);
    expect(result.scope).toBe("affected");
    expect(result.counts).toEqual({});
    expect(result.reports?.find(([projection]) => projection === "server")?.[2]).toEqual([
      "app/route.ts",
    ]);
    // Interpreted server entries are NF record entries, not ESM routes.
    const entries = (owned: PreparedOwners) =>
      owned.nf?.prepared?.record.entries.map((row) => `${row.modulePath}#${row.exportName}`);
    expect(entries(result.successor)).toEqual(entries(result.cold));
    expect(entries(result.successor)).toEqual(["app/route.ts#read", "app/route.ts#second"]);
    expect(entries(harness.before)).toEqual(["app/route.ts#read"]);
  });

  it("a server capability use is addressed, equal to cold", { timeout: 300_000 }, async () => {
    const result = await harness.edit([
      {
        operation: "replace",
        path: "app/route.ts",
        text: route(
          'import { currentUser } from "karst/auth";\n',
          "return currentUser().id.length;",
        ),
      },
    ]);
    expect(result.scope).toBe("affected");
    expect(result.counts).toEqual({});
    expect(result.reports?.find(([projection]) => projection === "server")?.[2]).toEqual([
      "app/route.ts",
    ]);
  });

  it(
    "a direct caller without work items prepares conservatively, equal to cold",
    { timeout: 300_000 },
    async () => {
      const changes = [
        {
          operation: "replace" as const,
          path: "app/badge.tsx",
          text: 'export function Badge(props: { readonly label?: string }) { return <b>{props.label ?? "badge"}</b>; }\n',
        },
      ];
      const scheduled = await harness.edit(changes);
      const direct = await harness.edit(changes, { workItems: false });
      expect(direct.scope).toBe("affected");
      expect(direct.counts).toEqual({});
      // The schedule decides the importer by its input key; without it, every affected path is
      // named as its own source change and its client unit is prepared again (neither has a
      // server unit).
      expect(direct.affectedPaths).toEqual(["app/badge.tsx", "app/main.tsx"]);
      // Both skip the server attempt: the server's basis is carried, so it has no report.
      expect(scheduled.reports?.map(([, , prepared]) => prepared)).toEqual([["app/badge.tsx"]]);
      expect(direct.reports?.map(([, , prepared]) => prepared)).toEqual([
        ["app/badge.tsx", "app/main.tsx"],
      ]);
      expect(clientRevisionApplicationClientV1(direct.successor.client)!.id).toBe(
        clientRevisionApplicationClientV1(scheduled.successor.client)!.id,
      );
    },
  );

  it(
    "an owner fallback is a complete pass recorded by its reason, equal to cold",
    { timeout: 300_000 },
    async () => {
      const result = await harness.edit(
        [{ operation: "replace", path: "app/badge.tsx", text: badge("<b>root</b>") }],
        { helmRoot: true },
      );
      expect(result.scope).toBe("complete");
      expect(result.completeReason).toBe("helm-root");
      expect(result.counts).toEqual({
        "gate.complete-owners": 1,
        "gate.complete-owners.helm-root": 1,
      });
    },
  );
});

// Emission keeps each partition's compile input, and so its `interpretedClient.prepare`. Written
// inside the partition's preparation, that function shares a scope holding the predecessor client
// owner, so each accepted owner would keep every earlier one reachable.
describe("client owner retention across accepted interpreted successors", () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const interpretedContext = contextFor(false, "interpreter");
  const badge = (text: string) => `export function Badge() { return <b>${text}</b>; }\n`;
  // A badge edit skips the server attempt, so the session carries the server basis and the carrier
  // keeps its partition; a carrier edit takes the attempt and compiles the carrier's partition on
  // every step. Both free the earlier accepted owners.
  const variants = [
    {
      name: "a client-only edit that skips the server attempt",
      path: "app/badge.tsx",
      text: (step: number) => badge(`step ${step}`),
      carrierCompiled: false,
    },
    {
      name: "a carrier edit that takes the server attempt",
      path: "app/main.tsx",
      text: (step: number) =>
        'import { Badge } from "./badge";\n' +
        `export default function App() { return <main><Badge />step ${step}</main>; }\n`,
      carrierCompiled: true,
    },
  ] as const;

  it.each(variants)(
    "frees an earlier accepted client owner while holding the current one: $name",
    { timeout: 300_000 },
    async (variant) => {
      const initial = await material(
        sourceOf({
          "app/main.tsx":
            'import { Badge } from "./badge";\n' +
            "export default function App() { return <main><Badge /></main>; }\n",
          "app/badge.tsx": badge("initial"),
        }),
        interpretedContext,
      );
      let current = initial.accepted;
      const preparer = createColdProjectRevisionPreparer({
        readCatalogRecords: () => new Map(),
        accepted: () => current.accepted,
        loadAccepted: async () => ({ kind: "loaded", material: current }),
      });
      const recovered = await preparer.recover(
        {
          kind: "accepted-revision",
          acceptedRevision: current.accepted,
          derivationContext: interpretedContext,
        },
        "accepted-facts-missing",
        new AbortController().signal,
      );
      if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
      const heads = new Map([[current.accepted.head.projectId, current.accepted.head]]);
      const owners = await ownerProvider(heads);
      let beforeFacts = recovered.recovered[0].facts;
      let before = await emitted(
        owners,
        owners.prepareAccepted(beforeFacts, current.accepted.head, new AbortController().signal),
      );
      const accepted: WeakRef<PreparedOwners["client"]>[] = [];
      for (let step = 0; step < 4; step += 1) {
        const attempt = await prepareChanges(
          { accepted: current },
          preparer,
          [{ operation: "replace", path: variant.path, text: variant.text(step) }],
          interpretedContext,
          interpretedContext,
        );
        const prospective = attempt.prepared.facts;
        heads.set(
          prospective.normalized.revision.normalizedProjectRevisionId,
          attempt.prepared.authoredSites!.nextRoster.head,
        );
        const entry = currentClientEntrySelectionV1(
          beforeFacts,
          prospective,
          prospective.impact.affectedPaths,
          before.client,
          () => {},
        );
        const compiled: (string | undefined)[] = [];
        const observe = (event: ProjectOwnerWorkEventV1) => {
          if (event.kind === "producer-compile") compiled.push(event.path);
        };
        const priorServer = before.server;
        before = await emitted(
          owners,
          owners.prepareAffected!(
            {
              beforeFacts,
              before,
              prospective,
              authoredSiteTransition: attempt.prepared.authoredSites,
              affectedPaths: entry.affectedPaths,
              workItems: retainedInvalidationScheduleV1(prospective),
              currentEntryChanged: entry.changed,
              currentCompilerFacts: currentOwnerCompilerFactsV1(
                prospective,
                entry.affectedPaths,
                entry.entry,
                () => {},
              ),
              observe,
            },
            new AbortController().signal,
          ),
          observe,
        );
        // Every authored declaration is a slot, but the carrier's partition still emits its current
        // generated owner, so it passes the "removed" return and takes `prepare`. A skipped attempt
        // keeps the carrier's partition, and the badge's declarations are all interpreted slots, so
        // it compiles no partition.
        expect(clientRevisionApplicationClientV1(before.client)).toBeDefined();
        if (variant.carrierCompiled) expect(compiled).toContain("app/main.tsx");
        else expect(compiled).toEqual([]);
        // The skipped attempt serves the predecessor's server owner.
        expect(before.server === priorServer).toBe(!variant.carrierCompiled);
        current = acceptedSuccessor(attempt, interpretedContext);
        preparer.retainAccepted(attempt.prepared, current.accepted);
        beforeFacts = prospective;
        accepted.push(new WeakRef(before.client));
      }
      for (let turn = 0; turn < 4; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        gc();
      }
      // Compared here, so a failure does not print a whole client owner.
      expect(accepted[0]!.deref() === undefined).toBe(true);
      expect(accepted.at(-1)!.deref() === before.client).toBe(true);
    },
  );
});

// The rendering reach refusal of a cold SSR client plan holds on the warm path: the caller of the
// interpreted successor refuses before any complete pass, with cold's diagnostic.
describe("SSR rendering reach into interpreted code", () => {
  it(
    "refuses an edit that makes rendering reach an interpreted module, as cold does",
    { timeout: 300_000 },
    async () => {
      const edit = await uiHarness(
        {
          ...files("export function Page(){ return <p>page</p>; }\n"),
          "app/helper.tsx": '"use interpreter";\nexport function label(): string { return "x"; }\n',
        },
        "prepare",
      );
      const changes = [
        {
          operation: "replace" as const,
          path: "app/page.tsx",
          text: 'import { label } from "./helper";\nexport function Page(){ return <p>{label()}</p>; }\n',
        },
      ];
      const refusal = {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        diagnostics: [
          expect.objectContaining({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            reason: "unsupported-projection",
            modulePath: "app/helper.tsx",
            repair: expect.objectContaining({ id: "choose-supported-execution-profile" }),
          }),
        ],
      };
      const warm = await observeWork(() =>
        edit(changes).then(
          () => {
            throw new Error("the warm successor was not refused");
          },
          (error: unknown) => error,
        ),
      );
      expect(warm.value).toMatchObject(refusal);
      expect(completeCounts(warm.counts)).toEqual({});
      await expect(edit.cold(changes)).rejects.toMatchObject(refusal);
    },
  );
});

// Execution selections are retained per module with the
// accepted basis; an affected successor selects only its changed modules again. Interpreted code
// does not route to complete preparation.
describe("retained per-module execution selections", () => {
  const esm = {
    "app/main.tsx":
      'import { label } from "./util";\nexport default function App(){ return <p>{label()}</p>; }\n',
    "app/util.ts": 'export function label() { return "one"; }\n',
  };
  const esmContext = contextFor(false);

  async function selectionHarness(files: Readonly<Record<string, string>>) {
    const initial = await material(sourceOf(files), esmContext);
    const preparer = createColdProjectRevisionPreparer(provider(initial.accepted));
    const recovered = await preparer.recover(
      {
        kind: "accepted-revision",
        acceptedRevision: initial.accepted.accepted,
        derivationContext: esmContext,
      },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
    const head = initial.accepted.accepted.head;
    const heads = new Map([[head.projectId, head]]);
    const owners = await ownerProvider(heads);
    const beforeFacts = initial.facts;
    const before = await emitted(owners, owners.prepare(beforeFacts, new AbortController().signal));
    return Object.assign(
      async (changes: readonly Change[]) => {
        const attempt = await prepareChanges(initial, preparer, changes, esmContext, esmContext);
        const prospective = attempt.prepared.facts;
        heads.set(
          prospective.normalized.revision.normalizedProjectRevisionId,
          attempt.prepared.authoredSites!.nextRoster.head,
        );
        const entry = currentClientEntrySelectionV1(
          beforeFacts,
          prospective,
          prospective.impact.affectedPaths,
          before.client,
          () => {},
        );
        const { value, counts } = await counted(() =>
          owners.prepareAffected!(
            {
              beforeFacts,
              before,
              prospective,
              authoredSiteTransition: attempt.prepared.authoredSites,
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
          ).then((attempt) => {
            if (attempt.kind !== "prepared")
              throw new Error(`affected preparation ${attempt.kind}`);
            return attempt.prepared.scope;
          }),
        );
        preparer.releasePrepared(attempt.prepared);
        return {
          scope: value,
          selected: counts["service.execution-selection.modules"] ?? 0,
          cold: counts["service.execution-selection.cold"] ?? 0,
        };
      },
      { retention: serverAnalysisRetentionsOfV1(owners)[0]! },
    );
  }

  let edit: Awaited<ReturnType<typeof selectionHarness>>;
  beforeAll(async () => {
    edit = await selectionHarness(esm);
  }, 300_000);

  it("an ESM-only edit selects only its changed module", { timeout: 300_000 }, async () => {
    const result = await edit([
      { operation: "replace", path: "app/util.ts", text: esm["app/util.ts"].replace("one", "two") },
    ]);
    expect(result).toEqual({ scope: "affected", selected: 1, cold: 0 });
  });

  it("missing retained selections derive every module again", { timeout: 300_000 }, async () => {
    // A one-byte budget evicts every retained selection as it is retained.
    edit.retention.useCache(createProjectAnalysisCacheOwnerV1(1));
    try {
      const esmEdit = await edit([
        {
          operation: "replace",
          path: "app/util.ts",
          text: esm["app/util.ts"].replace("one", "three"),
        },
      ]);
      expect(esmEdit).toEqual({ scope: "affected", selected: 3, cold: 1 });
    } finally {
      edit.retention.useCache(createProjectAnalysisCacheOwnerV1());
    }
  });
});

/**
 * Server-analysis early cutoff: an edit whose NF differs from the provider's last analysis in
 * `JsxText` text alone reuses that analysis (the text tier); an edit of a module that holds no
 * server code and changes none of its server rows but by position reuses the analysis's kept
 * outputs and derives its position rows again (the row tier). Each step below is one cumulative
 * edit, so the last analysis is the previous step's; a refusing step is not kept. Under Vitest
 * every reuse also derives the analysis (`serverAnalysisCutoffCheck`) and refuses any difference,
 * and the harness compares each successor's artifacts with cold preparation.
 */
describe("server analysis early cutoff across JSX text edits", () => {
  type State = Readonly<{
    title: string;
    note: string;
    cls: string;
    expr: string;
    path: string;
    key: string;
    body: string;
    page: string;
    pageExpr: string;
    notes: string;
    list: string;
    listStatement: boolean;
    island: string;
    islandStatement: boolean;
    handler: "run" | "factory" | "pending";
    pageValue: boolean;
    shellRenders: boolean;
    shellNotes: boolean;
    helper: string;
  }>;
  const handlers = {
    run: '() => void run("x")',
    factory: "() => wrap(run)()",
    pending: 'async () => { setBusy(true); await run("x"); setBusy(false); }',
  } as const;
  const sources = (state: State): Record<string, string> => ({
    "app/ops.ts":
      'import { GET } from "@solidjs/web/server-functions";\nimport { fmt } from "./fmt";\n' +
      `export const load = GET(async (key: string): Promise<string> => { "use server"; return fmt(key) + "${state.body}"; });\n` +
      'export async function save(id: string): Promise<boolean> { "use server"; return id.length > 0; }\n',
    // A helper only server code reaches: a contributor of the server owner.
    "app/fmt.ts": `export function fmt(value: string): string { return value + "${state.helper}"; }\n`,
    "app/actions.ts":
      'import { action } from "@solidjs/router";\nimport { save } from "./ops";\n' +
      'export const add = action(save, "add");\n',
    "app/wrap.ts":
      'export function wrap(f: (id: string) => Promise<boolean>): () => Promise<boolean> { return () => f("y"); }\n',
    // An island calling a Router action: its census rows hold positions.
    "app/island.tsx":
      'import { useAction } from "@solidjs/router";\nimport { createSignal } from "solid-js";\n' +
      'import { add } from "./actions";\nimport { wrap } from "./wrap";\n' +
      `export function Island(){ ${state.islandStatement ? "const pad = 0; " : ""}const run = useAction(add); const [busy, setBusy] = createSignal(false);\n` +
      `  return <button disabled={busy()} onClick={${handlers[state.handler]}}>{"${state.island}"}</button>; }\n`,
    // A component that may start rendering a query reader: a render edge. It reads `List` without
    // rendering it, so the render adds no value binding.
    // `Notes` is read in a type position only until a JSX edit renders it: its binding's mode
    // flips from type to value with that edit.
    "app/shell.tsx":
      'import { List } from "./list";\nexport const listKind = typeof List;\n' +
      'import { Notes } from "./notes";\nexport type NotesKind = typeof Notes;\n' +
      `export function Shell(){ return <div>${state.shellRenders ? "<List />" : "<p>none</p>"}${state.shellNotes ? "<Notes />" : ""}</div>; }\n`,
    "app/data.ts":
      'import { query } from "@solidjs/router";\nimport { load } from "./ops";\n' +
      `export const q = query(load, "${state.key}");\n`,
    // A module carrying an inline server function beside a component.
    "app/notes.tsx":
      'export async function stamp(): Promise<number> { "use server"; return 1; }\n' +
      `export function Notes(){ return <aside><h3>${state.notes}</h3></aside>; }\n`,
    // A route component declaring a query: the compile witness reads the module, and its text
    // edit reuses the analysis, rebinding the witness over the module's new NF.
    "app/page.tsx":
      'import { query } from "@solidjs/router";\nimport { load } from "./ops";\n' +
      'export const pq = query(load, "pq");\n' +
      (state.pageValue ? "export const loader = load;\n" : "") +
      `export function Page(){ return <section><h2>${state.page}</h2><b>{${state.pageExpr}}</b></section>; }\n`,
    // A route component holding query uses: their positions are in the analysis output.
    "app/list.tsx":
      'import { createAsync } from "@solidjs/router";\nimport { q } from "./data";\n' +
      'import { pq } from "./page";\n' +
      `export function List(){ ${state.listStatement ? "const pad = 0; " : ""}const value = createAsync(() => q("x")); const other = createAsync(() => pq("y")); return <ul><li>${state.list}</li><li>{value()}{other()}</li></ul>; }\n`,
    // The Router root and server carrier.
    "app/main.tsx":
      'import { createRouter } from "@solidjs/router";\nimport { Page } from "./page";\n' +
      'import { List } from "./list";\nimport { Notes } from "./notes";\nimport { Island } from "./island";\n' +
      'import { Shell } from "./shell";\n' +
      `function Home(){ return <main><h1 class="${state.cls}">${state.title}</h1><p>${state.note}</p><b>{${state.expr}}</b><Notes /><Island /><Shell /></main>; }\n` +
      `const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "${state.path}", component: Page }, { path: "/list", component: List }] });\n` +
      "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n",
  });
  const initial: State = {
    title: "one",
    note: "note",
    cls: "a",
    expr: '"x"',
    path: "/p",
    key: "q",
    body: "!",
    page: "page",
    pageExpr: '"x"',
    notes: "notes",
    list: "list",
    listStatement: false,
    island: "island",
    islandStatement: false,
    handler: "run",
    pageValue: false,
    shellRenders: false,
    shellNotes: false,
    helper: "",
  };
  // `reuse`: whether the step's server analysis is the previous step's (by either tier); a step
  // with `refusal` refuses warm as cold and is not kept.
  const steps: readonly Readonly<{
    name: string;
    edit: Partial<State>;
    reuse?: true | string;
    refusal?: string;
  }>[] = [
    // The provider's first addressed analysis has no basis.
    { name: "first text edit", edit: { title: "two" }, reuse: "basis" },
    { name: "text in the Router root", edit: { title: "three" }, reuse: true },
    { name: "text in a route component declaring a query", edit: { page: "page 2" }, reuse: true },
    { name: "text beside an inline server function", edit: { notes: "notes 2" }, reuse: true },
    { name: '"use server" as JSX text', edit: { note: '"use server"' }, reuse: true },
    // The Router root is the server carrier and holds the route table: the row tier never takes
    // its edits, and these change more than JSX text.
    { name: "an attribute", edit: { cls: "b" }, reuse: "server-code" },
    { name: "an expression inside JSX", edit: { expr: '"y"' }, reuse: "server-code" },
    {
      name: '"use server" as a string inside JSX',
      edit: { expr: '"use server"' },
      reuse: "server-code",
    },
    // The same edits in a route component declaring a query: under ESM the server emits its query
    // declaration, so the module is a server contributor and the row tier does not take them.
    {
      name: "an expression inside JSX in a route component",
      edit: { pageExpr: '"y"' },
      reuse: "server-code",
    },
    {
      name: '"use server" as a string inside JSX in a route component',
      edit: { pageExpr: '"use server"' },
      reuse: "server-code",
    },
    { name: "a server function body", edit: { body: "?" }, reuse: "server-code" },
    { name: "a route path", edit: { path: "/q" }, reuse: "routes" },
    { name: "a query key", edit: { key: "q2" }, reuse: "server-code" },
    { name: "text in a module with a query use", edit: { list: "list 2" }, reuse: true },
    { name: "text after edits that derived", edit: { title: "four" }, reuse: true },
    {
      name: "text in a module with a useAction, same length",
      edit: { island: "isle 2" },
      reuse: true,
    },
    {
      name: "text in a module with a useAction, length change",
      edit: { island: "island 3" },
      reuse: true,
    },
    // A string inside JSX is no directive: the row tier takes it, equal to cold.
    {
      name: '"use server" as a string inside JSX in an island',
      edit: { island: "use server" },
      reuse: true,
    },
    { name: "an expression inside JSX in an island", edit: { island: "island 5" }, reuse: true },
    { name: "a statement above a useAction", edit: { islandStatement: true }, reuse: "residue" },
    { name: "a statement above a query read", edit: { listStatement: true }, reuse: true },
    {
      name: "an added run transfer",
      edit: { handler: "factory" },
      refusal: "KST_ACTION_TRANSFER_UNSUPPORTED",
    },
    {
      name: "an added pending flag",
      edit: { handler: "pending" },
      refusal: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED",
    },
    // A plain value use of a server function in client code refuses KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE, warm as cold.
    {
      name: "an added server-function value use",
      edit: { pageValue: true },
      refusal: "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE",
    },
    {
      name: "a JSX child that starts rendering a query reader",
      edit: { shellRenders: true },
      reuse: "rows",
    },
    // The render flips the `Notes` binding from type to value: the import statement changes, so
    // the row tier refuses its residue, equal to cold.
    {
      name: "a JSX child that reads an import binding no value position read",
      edit: { shellNotes: true },
      reuse: "residue",
    },
    {
      name: "an edit in a module a server closure reaches",
      edit: { helper: "!" },
      reuse: "server-code",
    },
    { name: "text after rows that derived", edit: { island: "island 4" }, reuse: true },
  ];

  it(
    "reuses the analysis exactly for text-only edits and derives for every other edit",
    { timeout: 300_000 },
    async () => {
      const base = sources(initial);
      const edit = await uiHarness(base, "prepare");
      let state = initial;
      const observed: (readonly [string, boolean | string])[] = [];
      for (const step of steps) {
        const changes = Object.entries(sources({ ...state, ...step.edit }))
          .filter(([path, text]) => base[path] !== text)
          .map(([path, text]) => ({ operation: "replace" as const, path, text }));
        if (step.refusal !== undefined) {
          const warm = await edit(changes).then(
            () => new Error("the warm successor was not refused"),
            (error: unknown) => error,
          );
          expect(warm, step.name).toMatchObject({ code: step.refusal });
          await expect(edit.cold(changes), step.name).rejects.toMatchObject({
            code: step.refusal,
            message: (warm as Error).message,
          });
          observed.push([step.name, step.refusal]);
          continue;
        }
        state = { ...state, ...step.edit };
        const result = await edit(changes);
        // Every step reaches addressed server analysis.
        expect(result.work["gate.affected.server-analysis.calls"], step.name).toBe(1);
        // A miss records the first condition that failed.
        const missed = Object.keys(result.work)
          .filter((name) => name.startsWith("service.server-analysis.cutoff.miss."))
          .map((name) => name.slice("service.server-analysis.cutoff.miss.".length));
        observed.push([
          step.name,
          (result.work["service.server-analysis.cutoff"] ?? 0) > 0 ? true : (missed[0] ?? false),
        ]);
        if (step.edit.note === '"use server"') {
          // The quoted directive is a JSX text leaf, not a string literal or a directive.
          const main = result.facts.derived.files.find((file) => file.path === "app/main.tsx")!;
          const texts: string[] = [];
          const visit = (node: NormNode): void => {
            if (node.kind === "JsxText") texts.push(node.atoms[0]!);
            forEachChild(node, visit);
          };
          visit(main.module.nf);
          expect(texts).toContain('"use server"');
        }
      }
      expect(observed).toEqual(steps.map((step) => [step.name, step.refusal ?? step.reuse]));
    },
  );

  // The interpreted projection's route pass analyzes the ESM helper's exports on the same project
  // after the derivation; the reused basis holds only what the derivation registered.
  it(
    "reuses an interpreted project's analysis after its route pass analyzed an ESM helper",
    { timeout: 300_000 },
    async () => {
      const app = (title: string) =>
        'import { createSignal } from "solid-js";\nimport { echo } from "./ops";\n' +
        'import { esmShared } from "./esm-shared";\n' +
        'export default function App(){ const [reply, setReply] = createSignal("");\n' +
        `  return <main><h1>${title}</h1><p>{esmShared("page")}</p>` +
        "<button onClick={async () => setReply(await echo())}>{reply()}</button></main>; }\n";
      const base = {
        "app/esm-shared.ts":
          '"use esm";\nexport function esmShared(label: string): string { return "esm " + label; }\n',
        "app/ops.ts":
          '"use server";\nimport { esmShared } from "./esm-shared";\n' +
          'export async function echo(): Promise<string> { return esmShared("server"); }\n',
        "app/main.tsx": app("one"),
      };
      const edit = await uiHarness(base, "prepare", {
        derivationContext: contextFor(false, "interpreter"),
      });
      const observed: boolean[] = [];
      for (const title of ["two", "three"]) {
        const result = await edit([
          { operation: "replace", path: "app/main.tsx", text: app(title) },
        ]);
        observed.push((result.work["service.server-analysis.cutoff"] ?? 0) > 0);
      }
      expect(observed).toEqual([false, true]);
    },
  );
});

/**
 * An import binding's mode follows its use; the client library roster and the computed `import()`
 * table follow the import statement's form. Each edit equals cold (the harness compares the
 * artifacts, the ecosystem roster included).
 */
describe("import statements by form, warm as cold", () => {
  const roster = (result: { readonly client: { readonly ecosystem?: unknown } }) =>
    (
      result.client.ecosystem as
        | { readonly identity: { readonly sortedRequestedSpecifiers: readonly string[] } }
        | undefined
    )?.identity.sortedRequestedSpecifiers ?? [];
  const panel = (read: boolean) =>
    'import clsx from "clsx";\nexport type Clsx = typeof clsx;\n' +
    `export function Panel(){ return <p>${read ? "{String(clsx)}" : "panel"}</p>; }\n`;
  const base = {
    "app/main.tsx":
      'import { Panel } from "./panel";\nexport default function App(){ return <main><Panel /></main>; }\n',
    "app/panel.tsx": panel(false),
  };

  it(
    "keeps an unread default import's package in the roster and admits a text edit that reads it",
    { timeout: 300_000 },
    async () => {
      const edit = await uiHarness(base, "prepare");
      expect(roster({ client: edit.before.client })).toContain("clsx");
      const read = await edit([{ operation: "replace", path: "app/panel.tsx", text: panel(true) }]);
      expect(roster(read)).toContain("clsx");
    },
  );

  it(
    "lets a computed import() load a module a type-only import names, with all its exports",
    { timeout: 300_000 },
    async () => {
      const edit = await uiHarness(
        {
          ...base,
          "app/rows.ts":
            'export interface Row { readonly n: number }\nexport const rows = 3;\nexport const label = "r";\n',
          "app/panel.tsx":
            'import type { Row } from "./rows";\nexport const first: Row = { n: 1 };\n' +
            "export function Panel(){ return <p>panel</p>; }\n",
        },
        "prepare",
        // Client rendering serves project namespaces; a server-rendered island has none (below).
        { derivationContext: contextFor(false, "esm") },
      );
      // The harness compares the successor's client artifact, its import table and the module's
      // namespace included, with cold; the production boot test loads such a namespace.
      const loaded = await edit([
        {
          operation: "replace",
          path: "app/panel.tsx",
          text:
            'import type { Row } from "./rows";\nexport const first: Row = { n: 1 };\n' +
            "const load = (name: string) => import(name);\n" +
            'export function Panel(){ return <button onClick={() => load("./rows.ts")}>panel</button>; }\n',
        },
      ]);
      const publication = await materializeClientRevisionPublicationOwnerV1(loaded.client);
      // The type-only statement's target is a table entry under its exact specifier, and its
      // namespace has every export.
      expect(
        publication.authoredImportTables?.flatMap((table) =>
          table.entries.map((entry) => [table.importer, entry.authoredSpecifier]),
        ),
      ).toEqual([["app/panel.tsx", "./rows.ts"]]);
      expect(
        publication.projectNamespaces?.map((namespace) => [
          namespace.path,
          namespace.exports.map((row) => row.authored),
        ]),
      ).toEqual([["app/rows.ts", ["label", "rows"]]]);
    },
  );

  it(
    "follows a const import() specifier into the table and namespaces as its literal, warm as cold",
    { timeout: 300_000 },
    async () => {
      const panel = (target: string) =>
        `const TARGET = "${target}";\nconst load = () => import(TARGET);\n` +
        "export function Panel(){ return <button onClick={load}>panel</button>; }\n";
      const edit = await uiHarness(
        {
          ...base,
          "app/rows.ts": "export const rows = 3;\n",
          "app/other.ts": "export const extra = 1;\n",
        },
        "prepare",
        { derivationContext: contextFor(false, "esm") },
      );
      const tableOf = async (result: Awaited<ReturnType<typeof edit>>) => {
        const publication = await materializeClientRevisionPublicationOwnerV1(result.client);
        return [
          publication.authoredImportTables?.flatMap((table) =>
            table.entries.map((entry) => [table.importer, entry.authoredSpecifier]),
          ),
          publication.projectNamespaces?.map((namespace) => [
            namespace.path,
            namespace.exports.map((row) => row.authored),
          ]),
        ];
      };
      // Each edit's client artifact equals cold's (the harness compares them).
      const rows = await edit([
        { operation: "replace", path: "app/panel.tsx", text: panel("./rows") },
      ]);
      expect(await tableOf(rows)).toEqual([
        [["app/panel.tsx", "./rows"]],
        [["app/rows.ts", ["rows"]]],
      ]);
      const other = await edit([
        { operation: "replace", path: "app/panel.tsx", text: panel("./other") },
      ]);
      expect(await tableOf(other)).toEqual([
        [["app/panel.tsx", "./other"]],
        [["app/other.ts", ["extra"]]],
      ]);
    },
  );

  // A server-rendered island serves no project namespace: a type-only statement's project target
  // stays out of its table, so the island is accepted and a computed import of it refuses
  // (KST_DYNAMIC_IMPORT_NOT_ADMITTED), as before the target could join.
  it(
    "accepts a server-rendered island whose computed import() sits beside a type-only import",
    { timeout: 300_000 },
    async () => {
      const panel = (load: boolean) =>
        'import type { Row } from "./rows";\nexport const first: Row = { n: 1 };\n' +
        (load ? "const load = (name: string) => import(name);\n" : "") +
        `export function Panel(){ return <button onClick={() => ${load ? 'load("./rows.ts")' : "0"}}>panel</button>; }\n`;
      const edit = await uiHarness(
        {
          ...base,
          "app/rows.ts": "export interface Row { readonly n: number }\nexport const rows = 3;\n",
          "app/panel.tsx": panel(false),
        },
        "prepare",
      );
      const result = await edit([
        { operation: "replace", path: "app/panel.tsx", text: panel(true) },
      ]);
      expect(result.client.artifactAuthorityId).not.toBe(edit.before.client.artifactAuthorityId);
    },
  );

  // A target that starts or stops re-exporting a value leaves or joins the importer's table, though
  // only the target changes: warm as cold.
  it.each([
    ["starts", false, true],
    ["stops", true, false],
  ] as const)(
    "re-derives the importer's computed-import table when its target %s re-exporting a value",
    { timeout: 300_000 },
    async (_label, before, after) => {
      const rows = (reExport: boolean) =>
        "export interface Row { readonly n: number }\nexport const rows = 3;\n" +
        (reExport ? 'export { extra } from "./other";\n' : "");
      const edit = await uiHarness(
        {
          ...base,
          "app/other.ts": "export const extra = 1;\n",
          "app/rows.ts": rows(before),
          "app/panel.tsx":
            'import type { Row } from "./rows";\nexport const first: Row = { n: 1 };\n' +
            "const load = (name: string) => import(name);\n" +
            'export function Panel(){ return <button onClick={() => load("./rows.ts")}>panel</button>; }\n',
        },
        "prepare",
        { derivationContext: contextFor(false, "esm") },
      );
      const result = await edit([{ operation: "replace", path: "app/rows.ts", text: rows(after) }]);
      const publication = await materializeClientRevisionPublicationOwnerV1(result.client);
      expect(
        publication.authoredImportTables?.flatMap((table) =>
          table.entries.map((entry) => entry.authoredSpecifier),
        ) ?? [],
      ).toEqual(after ? [] : ["./rows.ts"]);
    },
  );
});

/**
 * Per-module action census parts: a module's part is re-derived when the module or a module its
 * rows read changes (a `const` alias in another module, a root's server-callable target), and
 * reused otherwise. Every step equals cold (the harness compares the artifacts); an edit that
 * introduces a refusal (KST_ACTION_TRANSFER_UNSUPPORTED through an imported factory, KST_ACTION_PENDING_SIGNAL_UNSUPPORTED) refuses warm as cold.
 */
describe("per-module action census parts", () => {
  type State = Readonly<{
    label: string;
    alias: "add" | "add2";
    extra: boolean;
    handler: "run" | "helper" | "factory" | "pending";
  }>;
  const handlers = {
    run: '() => void run("x")',
    helper: "() => fire(run)",
    factory: "() => wrap(run)()",
    pending: 'async () => { setBusy(true); await run("x"); setBusy(false); }',
  } as const;
  const sources = (state: State): Record<string, string> => ({
    "app/ops.ts":
      '"use server";\n' +
      "export async function save(id: string): Promise<boolean> { return id.length > 0; }\n" +
      `export async function save2(id: string${state.extra ? ", extra?: string" : ""}): Promise<boolean> { return id.length > 1; }\n`,
    "app/data.ts":
      'import { action } from "@solidjs/router";\nimport { save, save2 } from "./ops";\n' +
      'export const add = action(save, "add");\nexport const add2 = action(save2, "add2");\n',
    // A `const` alias of an action in another module than the island using it.
    "app/alias.ts": `import { add, add2 } from "./data";\nexport const chosen = ${state.alias};\nexport const other = ${state.alias === "add" ? "add2" : "add"};\n`,
    "app/wrap.ts":
      'export function wrap(f: (id: string) => Promise<boolean>): () => Promise<boolean> { return () => f("y"); }\n',
    "app/island.tsx":
      'import { useAction } from "@solidjs/router";\nimport { createSignal } from "solid-js";\n' +
      'import { chosen } from "./alias";\nimport { wrap } from "./wrap";\n' +
      'function fire(f: (id: string) => Promise<boolean>): void { void f("x"); }\n' +
      "export function Island(){ const run = useAction(chosen); const [busy, setBusy] = createSignal(false);\n" +
      `  return <button disabled={busy()} onClick={${handlers[state.handler]}}>{"${state.label}"}</button>; }\n`,
    "app/main.tsx":
      'import { createRouter } from "@solidjs/router";\nimport { Island } from "./island";\n' +
      'const Router = createRouter({ routes: [{ path: "/", component: Island }] });\n' +
      "export default function App(){ return <Router>{(props) => props.children}</Router>; }\n",
  });
  const initial: State = { label: "one", alias: "add", extra: false, handler: "run" };
  // `rederived`: action census modules re-derived; a refusal step is not kept in the state.
  const steps: readonly Readonly<{
    name: string;
    edit: Partial<State>;
    rederived?: number;
    refusal?: string;
  }>[] = [
    { name: "island text", edit: { label: "two" }, rederived: 1 },
    { name: "island text again", edit: { label: "three" }, rederived: 1 },
    // The island's use resolves through the alias module: both re-derive.
    { name: "a const alias in another module", edit: { alias: "add2" }, rederived: 2 },
    // The root's parameters read the server-callable target; every reader of it re-derives.
    { name: "a root's server-callable target", edit: { extra: true }, rederived: 4 },
    { name: "a helper delegation", edit: { handler: "helper" }, rederived: 1 },
    {
      name: "an imported factory",
      edit: { handler: "factory" },
      refusal: "KST_ACTION_TRANSFER_UNSUPPORTED",
    },
    {
      name: "a pending flag",
      edit: { handler: "pending" },
      refusal: "KST_ACTION_PENDING_SIGNAL_UNSUPPORTED",
    },
    { name: "text after refusals", edit: { label: "four" }, rederived: 1 },
  ];

  it(
    "re-derives a module's part when it or a module it reads changes, equal to cold",
    {
      timeout: 300_000,
    },
    async () => {
      const base = sources(initial);
      const edit = await uiHarness(base, "prepare");
      let state = initial;
      const observed: (readonly [string, number | string])[] = [];
      for (const step of steps) {
        const next = { ...state, ...step.edit };
        const changes = Object.entries(sources(next))
          .filter(([path, text]) => base[path] !== text)
          .map(([path, text]) => ({ operation: "replace" as const, path, text }));
        if (step.refusal !== undefined) {
          const warm = await edit(changes).then(
            () => new Error("the warm successor was not refused"),
            (error: unknown) => error,
          );
          expect(warm, step.name).toMatchObject({ code: step.refusal });
          await expect(edit.cold(changes), step.name).rejects.toMatchObject({
            code: step.refusal,
            message: (warm as Error).message,
          });
          observed.push([step.name, step.refusal]);
          continue;
        }
        state = next;
        const result = await edit(changes);
        observed.push([
          step.name,
          result.work["service.server-analysis.action-census.modules.rederived"] ?? 0,
        ]);
      }
      expect(observed).toEqual(
        steps.map((step) => [step.name, step.refusal ?? step.rederived ?? 0]),
      );
    },
  );
});

// Unchanged importers skip the server attempt on CSR ESM (`69b16c34d`), also in a file-pages
// project whose router module exports `paths` and whose query page reads it. The opening is
// recovered by the preparer, so its facts and the successor's share the retained file-route
// inventory, as a served project's do.
describe("file pages: a helper edit beside a router module exporting paths", () => {
  const router =
    'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
    'import { pageRoutes } from "virtual:file-routes";\n' +
    "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n";
  const helper = (label: string) =>
    `export function format(value: string): string { return "${label} " + value; }\n`;
  const fixture = (paths: boolean): Record<string, string> => ({
    "src/ops.ts":
      'import { GET } from "@solidjs/web/server-functions";\n' +
      'export const load = GET(async (key: string): Promise<string> => { "use server"; return key + "!"; });\n',
    "src/format.ts": helper("one"),
    "src/router.ts": paths ? `${router}export const { paths } = Router;\n` : router,
    "src/app.tsx":
      'import { Router } from "./router";\nexport default function App(){ return <main><Router /></main>; }\n',
    "src/routes/index.tsx":
      'import { query, createAsync } from "@solidjs/router";\nimport { load } from "../ops";\n' +
      `import { format } from "../format";\n${paths ? 'import { paths } from "../router";\n' : ""}` +
      'const q = query(load, "q");\n' +
      `export default function Home(){ const v = createAsync(() => q("k")); return <a href={${paths ? "paths.users(1)" : '"/users/1"'}}>{format(v() ?? "")}</a>; }\n`,
    "src/routes/users/[id].tsx":
      'export const route = { info: { title: "user" } };\nexport default function User(){ return <p>user</p>; }\n',
  });
  it.each([false, true])(
    "the server attempt is skipped and only the helper compiles (paths: %s)",
    { timeout: 300_000 },
    async (paths) => {
      const edit = await uiHarness(fixture(paths), "restart", {
        derivationContext: contextFor(false, "esm", {
          routing: { directory: "src/routes", pages: "files" },
        }),
      });
      const result = await edit([
        { operation: "replace", path: "src/format.ts", text: helper("two") },
      ]);
      expect(result.complete).toBe(false);
      expect(
        (result.work["service.server-analysis.closures.reused"] ?? 0) +
          (result.work["service.server-analysis.closures.analyzed"] ?? 0),
      ).toBe(0);
      expect(result.compiled).toEqual(["src/format.ts"]);
    },
  );
});
