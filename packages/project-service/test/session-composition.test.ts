import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { admitProjectStartupConfigurationV1 } from "../src/startup-admission.js";
import { projectStartupUpgradeHeld } from "../src/diagnostics.js";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ecosystemCandidateIdentityOf,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { BrowserStorageQuotaError } from "@karst/os";
import type { AcceptedProjectRevisionV3, BoundProjectChange } from "@karst/authoring";
import {
  createFileAcceptedProjectHistory,
  projectInstalledCheckerAuthorityComponentV1,
  SolidCatalogSurface,
  type ProjectInstalledCheckerBackendFactoryV1,
  type ProjectSnapshotV3,
} from "@karst/authoring/project-session";
import * as projectSession from "@karst/authoring/project-session";
import { hashCanonicalId } from "@karst/crypto";
import { emitProjectDialectDts, sourceContentHash } from "@karst/nf-transform";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerVerdictBackendV1,
  type VerdictDiagnostic,
} from "@karst/ts-checker";
import { asReleaseImageId, projectSourceContentId } from "@karst/atlas";
import { acceptedServerArtifactPiecesOf } from "@karst/app-host/publication";
import { EMPTY_COLD_STYLE_ADMITTED_MANIFEST } from "@karst/style-engine/cold-style-runtime";

import { clientEcosystemBuilderFixture } from "../../authoring/test/fixtures.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../../authoring/src/publish.js";
import { decodeFinalAcceptedHistoryWalEntryV3 } from "../../authoring/src/accepted-project-history/codec.js";
import { decodeAcceptedHistoryObject } from "../../authoring/src/accepted-project-history/objects.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  expandProjectDeliveryIntentRootV4,
} from "../../authoring/src/project-revision-codecs.js";
import { SqliteAcceptedHistoryStore } from "../../authoring/src/accepted-project-history/sqlite-store.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../../authoring/src/project-revision-codecs.js";
import type { ResolvedDerivationContextV1 } from "../../authoring/src/project-revision-values.js";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { createFsEcosystemMaterialStore } from "../src/ecosystem-material.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  acquireProjectMutationLease,
  nodeProjectRootFileSystem,
  openProjectAcceptedHistoryReadOnly,
  validateProjectRoot,
  type ProjectMutationLease,
  type ValidatedProjectRoot,
} from "../src/index.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import type { FinalAuthoringDeliveryPortV1 } from "../src/project-authoring-invocation.js";
import type {
  DeliveryArtifactV2,
  FinalProjectPublicationBuilderV2,
} from "../src/project-authoring-host.js";
import {
  createProjectAuthoringReadinessGateV1,
  ProjectAuthoringNotReadyError,
  type ProjectAuthoringHostV2,
} from "../src/project-authoring-host.js";
import { startNodeProjectService } from "../src/node-project-service.js";
import {
  createProjectSessionStateOpening,
  openProjectServiceHistory,
  type FinalProjectSessionAuthoritySet,
  type FreshFinalProjectSessionOpening,
  type ProjectSessionCompositionDependencies,
  type ReadyProjectSessionState,
} from "../src/session-composition.js";
import { captureProjectWorkspace, openProjectSourceStores } from "../src/bootstrap.js";
import { DEFAULT_KARST_ENTRY_MODULE } from "../src/definition.js";
import type { ProjectDependencies } from "../src/project-dependencies.js";
import {
  installedColdStyleAdmittedAuthority,
  installedStyleCompileAuthority,
} from "../src/installed-style-authority.js";
import { readStarter, starterOpeningText } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS, STARTER_FIXTURES } from "./checkout-starters.js";
import { projectOpeningContent, type ProjectOpening } from "../src/source-mode.js";
import { projectWorkspacePrecondition } from "../src/runtime.js";
import {
  bindProjectSessionAuthorityReadinessV1,
  projectSessionReadinessV1,
  type ProjectSessionAuthorityReadinessAttemptV1,
} from "../src/project-readiness.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testCheckerInputs,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "./project-dependencies-fixture.js";
import { projectIpcPaths } from "../src/project-ipc-paths.js";
import {
  historySourcedOpeningPath,
  historySourcedProject,
  removeHistorySourcedRoots,
  writeHistorySourcedOpening,
} from "./history-sourced-fixtures.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const roots: string[] = [];
const checkerBackends = new Set<InstalledCheckerVerdictBackendV1>();
let checkerRoot = "";
let checkerFactory: ProjectInstalledCheckerBackendFactoryV1;
let installed: ProjectDependencies;
const servingProjection = createProjectCatalogServing().servingProjection;

// SLOW_TESTS: real admission and durable restart cases share installed checker inputs.
// Each case needs its own accepted history and recovery lifecycle; restart cases copy a
// one-revision history built once per project shape (acceptedProject).
beforeAll(async () => {
  checkerRoot = await mkdtemp(join(tmpdir(), "karst-final-session-checker-"));
  await installTestReleasePackages(checkerRoot);
  installed = await installTestDependencies(checkerRoot);
  // The empty starter's file pages type `virtual:file-routes`.
  const acquired = installedTypeCheckerAuthority(
    ...testCheckerInputs(installed, true),
    installedCheckerProjectDialectV1(emitProjectDialectDts(servingProjection)),
    "tsrs",
  );
  checkerFactory = Object.freeze({
    authorityId: acquired.authorityId,
    servingProjection,
    acquisitionWork: acquired.work,
    async create() {
      const attempt = await createInstalledCheckerVerdictBackendV1(acquired.authority);
      if (attempt.kind === "ready") checkerBackends.add(attempt.backend);
      return attempt;
    },
  });
}, 60_000);

afterEach(async () => {
  await Promise.all([...checkerBackends].map((backend) => backend.close()));
  checkerBackends.clear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  await removeHistorySourcedRoots();
});

afterAll(async () => {
  await Promise.all(
    templateRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
  if (checkerRoot.length > 0) {
    await rm(checkerRoot, { recursive: true, force: true });
  }
});

async function project(nativeFilesystem = true, owned = roots): Promise<ValidatedProjectRoot> {
  const root = await mkdtemp(join(tmpdir(), "karst-final-session-"));
  owned.push(root);
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({
      data: { database: { kind: "pglite" } },
      // Match context()'s admitted ESM fixture independently of the product default.
      execution: { defaultExecutor: "esm" },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem },
      // A history-sourced project opens the empty starter, under its routing.
      ...(nativeFilesystem ? {} : { routing: EMPTY_STARTER_ROUTING }),
    })}\n`,
  );
  const selected = await validateProjectRoot(root, nodeProjectRootFileSystem);
  if (!nativeFilesystem) await writeHistorySourcedOpening(selected, "empty");
  return selected;
}

/** The empty starter's routing: a history-sourced fixture project and its context declare it. */
const EMPTY_STARTER_ROUTING = readStarter("empty", CHECKOUT_STARTERS).routing!;

/**
 * The fixture derivation context. A history-sourced project passes its routing, so the accepted
 * admission configuration equals the one its configuration requests.
 */
function context(routing?: typeof EMPTY_STARTER_ROUTING): ResolvedDerivationContextV1 {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    ordinal: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        Object.freeze({
          revision: 1,
          name: `${kind}-final-session`,
          version: `v${ordinal}`,
          bytes: encoder.encode(`${kind}:${ordinal}`),
        }),
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: derivationAuthorityV1({
      revision: 1,
      kind: "parser-compiler",
      components: Object.freeze([
        Object.freeze({
          revision: 1,
          name: "parser-compiler-final-session",
          version: "v1",
          bytes: encoder.encode("parser-compiler:1"),
        }),
        projectInstalledCheckerAuthorityComponentV1(checkerFactory.authorityId),
      ]),
    }),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 3),
    correspondenceImpact: authority("correspondence-impact", 4),
    claimExtraction: authority("claim-extraction", 5),
    authorityInputDerivation: authority("authority-input-derivation", 6),
    preparationAlgorithm: authority("preparation-algorithm", 7),
    ...(routing === undefined
      ? {}
      : { admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing } }),
  });
}

function projectSource(value: number) {
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: encoder.encode(
          'import { createSignal } from "solid-js";\n' +
            "export default function App(){ const [n, setN] = createSignal(1); " +
            "return <main>{n()}</main>; }\n",
        ),
      }),
      Object.freeze({
        path: "app/value.tsx",
        kind: "module" as const,
        bytes: encoder.encode(`export function Value(){ return <span>${value}</span>; }\n`),
      }),
    ]),
  });
}

async function persistedEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const root = await mkdtemp(join(tmpdir(), "karst-final-session-ecosystem-"));
  roots.push(root);
  const store = createFsEcosystemMaterialStore(root);
  const base = await clientEcosystemBuilderFixture();
  const installedGraphIdentity = `b3:${"1".repeat(32)}` as const;
  const candidates = new Map<string, EcosystemCandidateIdentityV1>();
  const key = (options: Parameters<EcosystemBundleBuilder>[0], moduleHash: string) =>
    JSON.stringify([options.libraryHash, moduleHash, [...options.specifiers].sort()]);
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      const module = await base(options);
      const material = await store.putCandidate({
        installedGraphIdentity,
        sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
        baseClientLibraryHash: options.libraryHash as `b3:${string}`,
        module,
      });
      candidates.set(key(options, module.hash), ecosystemCandidateIdentityOf(material));
      return module;
    },
    {
      library: base.library,
      installedGraphIdentity,
      candidateFor: (
        options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(key(options, module.hash)),
    },
  );
}

function artifact(label: string): DeliveryArtifactV2 {
  const bytes = encoder.encode(label);
  return Object.freeze({ id: hashCanonicalId("b3:", bytes), bytes });
}

/** The accepted entry of the current row of `database`, its named objects read from the store. */
function currentEntry(database: DatabaseSync) {
  const read = (objectId: string) => {
    const row = database
      .prepare(
        `SELECT bytes FROM canonical_objects
         WHERE namespace = 'accepted-history-object' AND object_id = ?`,
      )
      .get(objectId) as { readonly bytes: Uint8Array } | undefined;
    if (row === undefined) throw new Error(`history holds no object ${objectId}`);
    return decodeAcceptedHistoryObject(objectId, new Uint8Array(row.bytes));
  };
  const selected = database
    .prepare(
      `SELECT entry_bytes FROM accepted_entries
       WHERE sequence = (SELECT current_sequence FROM store_meta WHERE singleton = 1)`,
    )
    .get() as { readonly entry_bytes: Uint8Array } | undefined;
  if (selected === undefined) throw new Error("current accepted row is absent");
  return {
    entry: decodeFinalAcceptedHistoryWalEntryV3(new Uint8Array(selected.entry_bytes), read),
    read,
  };
}

function sqliteHistoryState(databasePath: string) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = (table: string) => database.prepare(`SELECT * FROM ${table}`).all();
    return Object.freeze({
      schema: database
        .prepare(
          `SELECT type, name, tbl_name, sql
           FROM sqlite_schema
          WHERE name NOT LIKE 'sqlite_%'
          ORDER BY type, name`,
        )
        .all(),
      storeMeta: rows("store_meta"),
      acceptedEntries: rows("accepted_entries"),
      canonicalObjects: rows("canonical_objects"),
      deliveryAcknowledgements: rows("delivery_acknowledgements"),
      analysisSnapshots: rows("analysis_snapshots"),
      logicalArchives: rows("logical_archives"),
    });
  } finally {
    database.close();
  }
}

function dependencies(
  ecosystemBuilder: Promise<EcosystemBundleBuilder>,
  selectedContext: ResolvedDerivationContextV1,
  source = projectSource(1),
  observe: {
    readonly deliveryHeads?: number[];
    readonly runtimeBindings?: number[];
    readonly holdDelivery?: () => boolean;
    readonly historyMode?: "offline" | "serving";
    readonly servingDelivery?: boolean;
    readonly recoveryAfterServing?: boolean;
    readonly beforeDerivationContext?: (signal?: AbortSignal) => Promise<void>;
    readonly recoveryDerivationContext?: FinalProjectSessionAuthoritySet["invocation"]["derivationContext"];
    readonly beforeDelivery?: () => Promise<void>;
    /** Publication re-verification of a delivery whose caller ordered work after its source step. */
    readonly afterSourceSettled?: () => Promise<void>;
    readonly recoverAccepted?: ProjectSessionCompositionDependencies["recoverAccepted"];
    readonly recoveryReady?: () => void;
    readonly gatedHost?: (host: ProjectAuthoringHostV2) => void;
    readonly authoringReady?: (
      signal?: AbortSignal,
    ) => Promise<ProjectSessionAuthorityReadinessAttemptV1>;
    readonly admitStartupConfiguration?: (
      runtime: import("../src/session-composition.js").FinalProjectAuthoringRuntime,
      history: import("@karst/authoring/project-session").NativeAcceptedProjectHistory,
      signal: AbortSignal,
    ) => Promise<
      AcceptedProjectRevisionV3 | import("../src/session-composition.js").StartupUpgradeHeldV1
    >;
    readonly close?: () => void;
    readonly checkerFactory?: ProjectInstalledCheckerBackendFactoryV1;
    readonly agentComposition?: ProjectSessionCompositionDependencies["agentComposition"];
  } = {},
): ProjectSessionCompositionDependencies {
  const authoritySet = async (): Promise<FinalProjectSessionAuthoritySet> => {
    const solidCatalog = SolidCatalogSurface.open();
    let authoringGate: ReturnType<typeof createProjectAuthoringReadinessGateV1> | undefined;
    let acceptedHistory:
      | Parameters<FinalProjectSessionAuthoritySet["bindRuntime"]>[0]["acceptedHistory"]
      | undefined;
    const delivery: FinalAuthoringDeliveryPortV1 = Object.freeze({
      async deliver(
        accepted: AcceptedProjectRevisionV3,
        _signal: AbortSignal,
        observeWork: (work: Readonly<Record<string, number>>) => void,
        sourceSettled?: () => void,
      ) {
        observe.deliveryHeads?.push(accepted.head.seq);
        observeWork({ attemptsStarted: 1, attemptsCompleted: 1 });
        if (observe.holdDelivery?.() === true) {
          return Object.freeze({
            sourceSynchronization: Object.freeze({
              kind: "held" as const,
              acceptedHead: accepted.head,
              diagnostics: Object.freeze([
                Object.freeze({
                  code: "KST_AUTHORING_COORDINATION_FAILED",
                  fault: "system",
                  message: "test delivery is held",
                  repair: Object.freeze({
                    id: "report-system-fault",
                    params: Object.freeze({
                      component: "session-composition-test-delivery",
                      reason: "injected-hold",
                    }),
                  }),
                }),
              ] as const),
            }),
            application: Object.freeze({ kind: "none" as const }),
            servedPromotion: Object.freeze({ kind: "none" as const }),
          });
        }
        await observe.beforeDelivery?.();
        // The production adapter calls it only when re-verifying an already served revision.
        if (sourceSettled !== undefined && acceptedHistory?.deliveryStatus().kind === "complete") {
          sourceSettled();
          await observe.afterSourceSettled?.();
        }
        if (
          accepted.deliveryIntentId !== undefined &&
          (acceptedHistory === undefined ||
            !(await acceptedHistory.completeDelivery({
              acceptedRevisionId: accepted.acceptedRevisionId,
              acceptedRecordId: accepted.acceptedRecordId,
              deliveryIntentId: accepted.deliveryIntentId,
            })))
        ) {
          throw new TypeError("test delivery did not complete its exact accepted occurrence");
        }
        if (observe.historyMode === "serving" && accepted.deliveryIntentId === undefined) {
          throw new TypeError("test serving delivery has no exact intent");
        }
        return Object.freeze({
          sourceSynchronization:
            acceptedHistory?.nativeFilesystem === false
              ? Object.freeze({ kind: "not-applicable" as const })
              : Object.freeze({
                  kind: "synchronized" as const,
                  acceptedHead: accepted.head,
                }),
          application: observe.servingDelivery
            ? Object.freeze({ kind: "active" as const, acceptedHead: accepted.head })
            : Object.freeze({ kind: "inactive" as const }),
          servedPromotion: observe.servingDelivery
            ? Object.freeze({ kind: "served" as const, acceptedHead: accepted.head })
            : Object.freeze({ kind: "none" as const }),
        });
      },
    });
    const authorities = Object.freeze<FinalProjectSessionAuthoritySet>({
      host: Object.freeze({
        authorities: Object.freeze({
          tenantId: "final-session-test",
          clientEcosystemBuilder: await ecosystemBuilder,
          solidCatalog,
          createCheckerBackend: observe.checkerFactory ?? checkerFactory,
        }),
        producers: Object.freeze({
          projectId: "final-session-test",
          activationId: hashCanonicalId("b3:", encoder.encode("final-session-activation")),
          linkedProfile: BOUNDED_SERVER_NF_PROFILE,
          preferredModule: "app/main.tsx",
          clientPorts: Object.freeze({
            publish: async (modules: readonly { readonly hash: string }[]) =>
              Object.freeze({
                imageId: asReleaseImageId(
                  hashCanonicalId(
                    "b3:",
                    encoder.encode(modules.map((module) => module.hash).join("\0")),
                  ),
                ),
              }),
          }),
        }),
        style: Object.freeze({
          candidateDiscovery: "nf" as const,
          provenance: Object.freeze({
            origin: "session" as const,
            generationTier: "workspace-author" as const,
          }),
          native: styleCompileNativeAuthority(),
          admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
          catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
        }),
        policy: Object.freeze({
          revision: 1 as const,
          gateRuleEpoch: "final-session-policy/1",
          policyContextId: hashCanonicalId("b3:", encoder.encode("final-session-policy")),
          evaluate: () => Object.freeze({ outcome: "allow" as const }),
        }),
        delivery: Object.freeze({
          publication: Object.freeze({
            async build(input: Parameters<FinalProjectPublicationBuilderV2["build"]>[0]) {
              const browserShellRuntime = artifact("final-session-browser-shell");
              const servingContract = artifact("final-session-serving-contract");
              const serverPieces = acceptedServerArtifactPiecesOf(input.serverArtifact.bytes);
              return Object.freeze({
                intent: Object.freeze({
                  revision: 4 as const,
                  head: input.occurrence.head,
                  sourceManifestId: input.occurrence.sourceManifestId,
                  projectAssetManifestId: input.occurrence.projectAssetManifestId,
                  normalizedProjectRevisionId: input.occurrence.normalizedProjectRevisionId,
                  sourceTarget: input.sourceTarget,
                  content: Object.freeze({
                    kind: "install-required" as const,
                    expectedWorkspaceRevision: input.expectedWorkspaceRevision,
                  }),
                  clientArtifactId: input.clientPublication.compilerExecutionId,
                  serverArtifactId: input.serverArtifact.id,
                  serverPieceIds: Object.freeze(serverPieces.map((piece) => piece.id).sort()),
                  ...(input.prepared.ecosystem === undefined
                    ? {}
                    : { ecosystem: input.prepared.ecosystem }),
                  ...(input.style === null
                    ? {}
                    : {
                        style: Object.freeze({
                          acceptedStyleStateId: input.style.binding.acceptedStyleStateId,
                          styleArtifactId: input.style.binding.artifactId,
                        }),
                      }),
                  browserShellRuntimeId: browserShellRuntime.id,
                  servingContractId: servingContract.id,
                }),
                artifacts: Object.freeze([
                  input.serverArtifact,
                  ...serverPieces,
                  ...input.ecosystemArtifacts,
                  browserShellRuntime,
                  servingContract,
                ]),
              });
            },
          }),
          workspacePrecondition: () => Object.freeze({ kind: "absent" as const }),
        }),
      }),
      invocation: Object.freeze({
        derivationContext: async (_snapshot: ProjectSnapshotV3, signal?: AbortSignal) => {
          await observe.beforeDerivationContext?.(signal);
          return selectedContext;
        },
        ...(observe.recoveryDerivationContext === undefined
          ? {}
          : {
              recoveryDerivationContext: observe.recoveryDerivationContext,
            }),
        ...(observe.admitStartupConfiguration === undefined
          ? {}
          : {
              admitStartupConfiguration: (
                runtime: import("../src/session-composition.js").FinalProjectAuthoringRuntime,
                signal: AbortSignal,
              ) => {
                if (acceptedHistory === undefined)
                  throw new Error("startup admission history is not bound");
                return observe.admitStartupConfiguration!(runtime, acceptedHistory, signal);
              },
            }),
        delivery,
      }),
      async bindRuntime({
        host,
        acceptedHistory: selectedHistory,
      }: Parameters<FinalProjectSessionAuthoritySet["bindRuntime"]>[0]) {
        acceptedHistory = selectedHistory;
        if (observe.recoveryReady !== undefined) {
          authoringGate = createProjectAuthoringReadinessGateV1(host, selectedHistory);
          observe.gatedHost?.(authoringGate.host);
        }
        observe.runtimeBindings?.push(host.acceptedSnapshot()?.head.seq ?? -1);
      },
      close: async () => observe.close?.(),
    });
    if (observe.authoringReady !== undefined || observe.recoveryReady !== undefined) {
      bindProjectSessionAuthorityReadinessV1(authorities, {
        ...(observe.recoveryReady === undefined
          ? {}
          : {
              recoveryReady: () => {
                authoringGate!.activate();
                observe.recoveryReady!();
              },
            }),
        authoringReady: async (signal) => {
          const result = await (observe.authoringReady?.(signal) ?? READY_AUTHORITY);
          if (result.kind === "ready") authoringGate?.activate();
          return result;
        },
      });
    }
    return authorities;
  };
  const selectedDependencies: ProjectSessionCompositionDependencies = {
    admissionRuntime: "native",
    ...(observe.agentComposition === undefined
      ? {}
      : { agentComposition: observe.agentComposition }),
    createFreshOpening: ({ historyIdentity }) => ({
      async open() {
        return Object.freeze({
          identity:
            historyIdentity ??
            Object.freeze({
              revision: 1 as const,
              sessionId: "final-session-test",
              walEpoch: "final-session-epoch",
            }),
          historyMode: observe.historyMode ?? "serving",
          opening: Object.freeze({
            kind: "project-opening" as const,
            source,
            assets: Object.freeze({ revision: 1 as const, assets: [] }),
            derivationContext: selectedContext,
          }),
          authorities: await authoritySet(),
        });
      },
      rollback: async () => undefined,
    }),
    createRecoveryAuthoritiesOpening: () => ({
      open: authoritySet,
      rollback: async () => undefined,
    }),
    ...(observe.recoverAccepted === undefined ? {} : { recoverAccepted: observe.recoverAccepted }),
    ...(observe.recoveryAfterServing === undefined
      ? {}
      : { recoveryAfterServing: observe.recoveryAfterServing }),
  };
  return Object.freeze(selectedDependencies);
}

async function acquireState(
  selectedProject: ValidatedProjectRoot,
  selectedDependencies: ProjectSessionCompositionDependencies,
): Promise<{
  readonly state: ReadyProjectSessionState;
  readonly lease: ProjectMutationLease;
}> {
  const lease = await acquireProjectMutationLease(selectedProject);
  let state;
  try {
    state = await createProjectSessionStateOpening(selectedDependencies)(
      selectedProject,
      lease,
    ).open();
  } catch (error) {
    await lease.close();
    throw error;
  }
  if (state.kind !== "ready") throw new Error("expected ready state");
  return { state, lease };
}

interface AcceptedProjectTemplate {
  readonly root: string;
  readonly snapshot: ProjectSnapshotV3;
  readonly accepted: AcceptedProjectRevisionV3;
}
const templateRoots: string[] = [];
const acceptedTemplates = new Map<string, Promise<AcceptedProjectTemplate>>();

/**
 * A fresh copy of a project root whose history holds only its accepted opening (head 0), with
 * that opening's delivery complete or pending. Each shape opens one real session per file; the
 * restart cases that start from it do not assert the opening itself.
 */
async function acceptedProject(
  options: {
    readonly nativeFilesystem?: boolean;
    readonly pendingDelivery?: boolean;
  } = {},
): Promise<AcceptedProjectTemplate & { readonly project: ValidatedProjectRoot }> {
  const { nativeFilesystem = true, pendingDelivery = false } = options;
  const key = JSON.stringify([nativeFilesystem, pendingDelivery]);
  let template = acceptedTemplates.get(key);
  if (template === undefined) {
    template = (async () => {
      const selected = await project(nativeFilesystem, templateRoots);
      const opened = await acquireState(
        selected,
        dependencies(
          persistedEcosystemBuilder(),
          context(nativeFilesystem ? undefined : EMPTY_STARTER_ROUTING),
          projectSource(1),
          {
            servingDelivery: true,
            holdDelivery: () => pendingDelivery,
          },
        ),
      );
      try {
        expect(opened.state.acceptedHistory.nativeFilesystem).toBe(nativeFilesystem);
        expect(opened.state.acceptedHistory.deliveryStatus().kind).toBe(
          pendingDelivery ? "pending" : "complete",
        );
        return Object.freeze({
          root: selected.root,
          snapshot: opened.state.acceptedSnapshot(),
          accepted: opened.state.acceptedHistory.accepted()!,
        });
      } finally {
        await opened.state.close();
        await opened.lease.close();
      }
    })();
    acceptedTemplates.set(key, template);
  }
  const selected = await template;
  const root = await mkdtemp(join(tmpdir(), "karst-final-session-"));
  roots.push(root);
  await cp(selected.root, root, { recursive: true });
  return { ...selected, project: await validateProjectRoot(root, nodeProjectRootFileSystem) };
}

function waitForAbort(signal?: AbortSignal): Promise<never> {
  if (signal === undefined) return new Promise<never>(() => undefined);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

const READY_AUTHORITY = Object.freeze<ProjectSessionAuthorityReadinessAttemptV1>({
  kind: "ready",
  diagnostics: Object.freeze([]),
  work: Object.freeze({}),
});

async function acceptValue(
  state: ReadyProjectSessionState,
  value: number,
): Promise<ProjectSnapshotV3> {
  const result = await submitValue(state, value);
  if (result.kind !== "accepted") throw new Error(JSON.stringify(result));
  return state.acceptedSnapshot();
}

async function submitValue(state: ReadyProjectSessionState, value: number) {
  const snapshot = state.acceptedSnapshot();
  const loaded = await state.acceptedHistory.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const prior = loaded.material.source.files.find((file) => file.path === "app/value.tsx");
  const next = projectSource(value).files.find((file) => file.path === "app/value.tsx");
  if (prior === undefined || next === undefined) {
    throw new Error("value source is unavailable");
  }
  const change: BoundProjectChange = Object.freeze({
    kind: "source-change" as const,
    version: 1 as const,
    basis: snapshot,
    changes: Object.freeze([
      Object.freeze({
        operation: "replace-source-unit" as const,
        path: prior.path,
        expectedContentHash: await sourceContentHash(prior.bytes),
        source: Uint8Array.from(next.bytes),
      }),
    ] as const),
  });
  return state.useAuthoring(({ engine }) =>
    engine.run({
      toolName: "objects.apply",
      transport: "mcp",
      invocationId: hashCanonicalId("ati1_b3:", encoder.encode(`final-session-value:${value}`)),
      requestBytes: encoder.encode(`set value to ${value}`),
      plan: async () => ({ kind: "changes", changes: change.changes }),
    }),
  );
}

/** Selects `authoring.warmUp` in an accepted project's configuration file. */
async function withWarmUp(
  selected: ValidatedProjectRoot,
  warmUp: "background" | "first-use",
): Promise<ValidatedProjectRoot> {
  const path = join(selected.root, "karst.config.json");
  const raw = JSON.parse(await readFile(path, "utf8")) as { authoring?: object };
  await writeFile(path, JSON.stringify({ ...raw, authoring: { ...raw.authoring, warmUp } }));
  return validateProjectRoot(selected.root, nodeProjectRootFileSystem);
}

/** The real checker, counting starts and editor file publications; `hold` delays each open's check. */
function observedChecker(
  hold?: (signal: AbortSignal | undefined) => Promise<void>,
  firstCreate?: Awaited<ReturnType<ProjectInstalledCheckerBackendFactoryV1["create"]>>,
) {
  const counts = { creates: 0, typings: 0 };
  const factory: ProjectInstalledCheckerBackendFactoryV1 = Object.freeze({
    authorityId: checkerFactory.authorityId,
    servingProjection: checkerFactory.servingProjection,
    acquisitionWork: checkerFactory.acquisitionWork,
    candidateTypingsPublisher: Object.freeze({
      outputPath: "karst-env.d.ts",
      publish: async () => {
        counts.typings += 1;
        return Object.freeze({ kind: "published" as const, outputPath: "karst-env.d.ts" });
      },
    }),
    async create() {
      counts.creates += 1;
      if (counts.creates === 1 && firstCreate !== undefined) return firstCreate;
      const created = await checkerFactory.create();
      if (created.kind !== "ready" || hold === undefined) return created;
      const backend = created.backend;
      return Object.freeze({
        ...created,
        backend: Object.freeze({
          authorityId: backend.authorityId,
          open: async (
            input: Parameters<typeof backend.open>[0],
            signal?: Parameters<typeof backend.open>[1],
          ) => {
            await hold(signal);
            return backend.open(input, signal);
          },
          adopt: async (
            input: Parameters<typeof backend.adopt>[0],
            signal?: Parameters<typeof backend.adopt>[1],
          ) => {
            await hold(signal);
            return backend.adopt(input, signal);
          },
          prepare: backend.prepare.bind(backend),
          settle: backend.settle.bind(backend),
          close: backend.close.bind(backend),
          get closed() {
            return backend.closed;
          },
        }),
      });
    },
  });
  return { counts, factory };
}

/** A restart that serves at once, so it reaches authoring-ready. */
async function restartWarm(
  selected: ValidatedProjectRoot,
  factory: ProjectInstalledCheckerBackendFactoryV1,
  observe: Parameters<typeof dependencies>[3] = {},
) {
  const restarted = await acquireState(
    selected,
    dependencies(persistedEcosystemBuilder(), context(), projectSource(1), {
      ...observe,
      servingDelivery: true,
      checkerFactory: factory,
    }),
  );
  const access = projectSessionReadinessV1(restarted.state);
  return { ...restarted, access };
}

async function warmSettled(access: ReturnType<typeof projectSessionReadinessV1>) {
  await vi.waitFor(() => expect(access.readiness.observe().warmReady).not.toBeNull(), {
    timeout: 120_000,
    interval: 10,
  });
  return access.readiness.observe();
}

describe("warm work", () => {
  it("background opens the checker before any edit, and the edit starts none", async () => {
    const { project: selected } = await acceptedProject();
    const { counts, factory } = observedChecker();
    const marks: { name: string; fields?: object }[] = [];
    const work = globalThis as { __karstWorkSinkV1?: unknown };
    work.__karstWorkSinkV1 = {
      count: () => undefined,
      span: () => undefined,
      mark: (name: string, fields?: object) => marks.push({ name, fields }),
    };
    let promptReads = 0;
    const restarted = await restartWarm(selected, factory, {
      agentComposition: {
        get composedPrompt() {
          promptReads += 1;
          return {};
        },
      } as never,
    });
    try {
      await restarted.access.establishServing(async () => undefined);
      const settled = await warmSettled(restarted.access);
      expect(settled.milestones["authoring-ready"].state).toBe("ready");
      expect(settled.warmReady?.items).toEqual([
        { item: "accepted-checker", outcome: "opened", diagnostics: [] },
        { item: "server-analysis-parts", outcome: "completed", diagnostics: [] },
        { item: "babel", outcome: "completed", diagnostics: [] },
        { item: "mcp-server-module", outcome: "completed", diagnostics: [] },
        { item: "template-records", outcome: "completed", diagnostics: [] },
        { item: "agent-prompt", outcome: "completed", diagnostics: [] },
        { item: "program-style-compiler", outcome: "none", diagnostics: [] },
      ]);
      expect(promptReads).toBe(1);
      expect(settled.work.checkerStartups).toBe(1);
      expect(counts).toEqual({ creates: 1, typings: 1 });
      expect(settled.warmReady?.completedAtMs).toBeGreaterThanOrEqual(
        settled.milestones["authoring-ready"].completedAtMs!,
      );

      expect((await submitValue(restarted.state, 2)).kind).toBe("accepted");
      expect(counts.creates).toBe(1);
      expect(restarted.access.readiness.observe().warmReady).toBe(settled.warmReady);
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
      delete work.__karstWorkSinkV1;
    }
    expect(marks.filter((mark) => mark.name === "milestone.warm-ready")).toEqual([
      {
        name: "milestone.warm-ready",
        fields: {
          "accepted-checker": "opened",
          "server-analysis-parts": "completed",
          babel: "completed",
          "mcp-server-module": "completed",
          "template-records": "completed",
          "agent-prompt": "completed",
          "program-style-compiler": "none",
        },
      },
    ]);
  }, 180_000);

  it("first-use starts no checker and writes no editor file until the first edit", async () => {
    const { project: template } = await acceptedProject();
    const selected = await withWarmUp(template, "first-use");
    const { counts, factory } = observedChecker();
    const restarted = await restartWarm(selected, factory);
    try {
      await restarted.access.establishServing(async () => undefined);
      const settled = await warmSettled(restarted.access);
      expect(settled.warmReady?.items).toEqual([
        { item: "accepted-checker", outcome: "deferred", diagnostics: [] },
        { item: "server-analysis-parts", outcome: "deferred", diagnostics: [] },
        { item: "babel", outcome: "deferred", diagnostics: [] },
        { item: "mcp-server-module", outcome: "deferred", diagnostics: [] },
        { item: "template-records", outcome: "deferred", diagnostics: [] },
        { item: "agent-prompt", outcome: "deferred", diagnostics: [] },
        { item: "program-style-compiler", outcome: "deferred", diagnostics: [] },
      ]);
      expect(settled.work.checkerStartups).toBe(0);
      expect(counts).toEqual({ creates: 0, typings: 0 });

      expect((await submitValue(restarted.state, 2)).kind).toBe("accepted");
      expect(counts.creates).toBe(1);
      expect(counts.typings).toBeGreaterThan(0);
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);

  it("a fresh opening starts its warm list when its owner reports the start", async () => {
    const selected = await project();
    const { counts, factory } = observedChecker();
    const opened = await restartWarm(selected, factory);
    try {
      const access = projectSessionReadinessV1(opened.state);
      await access.establishServing(async () => undefined);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(access.readiness.observe().warmReady).toBeNull();
      access.startWarmWork();
      access.startWarmWork();
      const settled = await warmSettled(access);
      expect(settled.warmReady?.items).toMatchObject([
        { item: "accepted-checker", outcome: "none" },
        { item: "server-analysis-parts", outcome: "none" },
        { item: "babel", outcome: "completed" },
        { item: "mcp-server-module", outcome: "completed" },
        { item: "template-records", outcome: "completed" },
        { item: "agent-prompt", outcome: "none" },
        { item: "program-style-compiler", outcome: "none" },
      ]);
      expect(counts.creates).toBe(1);
    } finally {
      await opened.state.close();
      await opened.lease.close();
    }
  }, 180_000);

  it("a held authoring-ready starts no warm work and publishes no warm-ready", async () => {
    const { project: selected } = await acceptedProject();
    const { counts, factory } = observedChecker();
    const restarted = await restartWarm(selected, factory, {
      authoringReady: async () =>
        Object.freeze({
          kind: "held" as const,
          diagnostics: Object.freeze([
            Object.freeze({
              code: "KST_AUTHORING_COORDINATION_FAILED",
              fault: "system",
              message: "held",
            }),
          ]),
          work: Object.freeze({}),
        }),
    });
    try {
      await restarted.access.establishServing(async () => undefined);
      await expect(restarted.access.readiness.authoringReady).rejects.toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(restarted.access.readiness.observe().warmReady).toBeNull();
      expect(counts.creates).toBe(0);
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
    expect(restarted.access.readiness.observe().warmReady).toBeNull();
  }, 180_000);

  it("close aborts an open in flight, awaits it and publishes warm-ready", async () => {
    const { project: selected } = await acceptedProject();
    let checking!: () => void;
    const check = new Promise<void>((resolve) => {
      checking = resolve;
    });
    const { factory } = observedChecker(
      (signal) =>
        new Promise((_, reject) => {
          checking();
          signal?.addEventListener("abort", () => reject(signal.reason as Error));
        }),
    );
    const restarted = await restartWarm(selected, factory);
    await restarted.access.establishServing(async () => undefined);
    await check;
    expect(restarted.access.readiness.observe().warmReady).toBeNull();
    await restarted.state.close();
    await restarted.lease.close();
    const observed = restarted.access.readiness.observe();
    expect(observed.milestones["authoring-ready"].state).toBe("ready");
    expect(observed.warmReady?.items.map((row) => [row.item, row.outcome])).toEqual([
      ["accepted-checker", "cancelled"],
      ["server-analysis-parts", "cancelled"],
      ["babel", "cancelled"],
      ["mcp-server-module", "cancelled"],
      ["template-records", "cancelled"],
      ["agent-prompt", "cancelled"],
      ["program-style-compiler", "cancelled"],
    ]);
  }, 180_000);

  it("close waits out an exclusive section the open is queued behind, and cannot hang", async () => {
    const { project: selected } = await acceptedProject();
    const { counts, factory } = observedChecker();
    let releaseStart!: () => void;
    const started = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    let releaseExclusive!: () => void;
    const exclusiveReleased = new Promise<void>((resolve) => {
      releaseExclusive = resolve;
    });
    let exclusive: Promise<void> | undefined;
    let runtime: ReturnType<ReturnType<typeof projectSessionReadinessV1>["runtimeForComposition"]>;
    const restarted = await restartWarm(selected, factory, {
      beforeDerivationContext: () => started,
      authoringReady: async () => {
        await new Promise<void>((entered) => {
          exclusive = runtime.exclusive(async () => {
            entered();
            await exclusiveReleased;
          });
        });
        return READY_AUTHORITY;
      },
    });
    runtime = restarted.access.runtimeForComposition();
    releaseStart();
    await restarted.access.establishServing(async () => undefined);
    await restarted.access.readiness.authoringReady;

    let closed = false;
    const close = restarted.state.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closed).toBe(false);
    expect(restarted.access.readiness.observe().warmReady).toBeNull();

    releaseExclusive();
    await exclusive;
    await close;
    await restarted.lease.close();
    expect(counts.creates).toBe(0);
    expect(restarted.access.readiness.observe().warmReady?.items[0]).toMatchObject({
      item: "accepted-checker",
      outcome: "cancelled",
    });
  }, 180_000);

  it("a failed open leaves the session running, and the edit opens the checker", async () => {
    const { project: selected } = await acceptedProject();
    const { counts, factory } = observedChecker(
      undefined,
      Object.freeze({
        kind: "held" as const,
        diagnostics: [
          Object.freeze({
            code: "KST_TYPE_CHECKER_FAILED",
            fault: "system",
            message: "no checker",
            tsCode: 0,
            repair: Object.freeze({ id: "fix-verdict-lane-config", params: { tsCode: 0 } }),
          } satisfies VerdictDiagnostic),
        ],
      }) as never,
    );
    const restarted = await restartWarm(selected, factory);
    try {
      await restarted.access.establishServing(async () => undefined);
      const settled = await warmSettled(restarted.access);
      expect(settled.warmReady?.items[0]).toMatchObject({
        item: "accepted-checker",
        outcome: "held",
        diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", fault: "system", message: "no checker" }],
      });
      expect((await submitValue(restarted.state, 2)).kind).toBe("accepted");
      expect(counts.creates).toBe(2);
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);
});

describe("final project session composition", () => {
  it.each([
    ["complete-empty", "ports"],
    ["complete-missing", "ports"],
    ["pending", "ports"],
    ["pending", "settlement"],
  ] as const)(
    "serves exact history before compiler recovery after %s delivery with %s release",
    async (deliveryState, releaseAt) => {
      const { project: selectedProject, snapshot: accepted } = await acceptedProject({
        nativeFilesystem: false,
        pendingDelivery: deliveryState === "pending",
      });
      const selectedContext = context(EMPTY_STARTER_ROUTING);
      let recoveryStarts = 0;
      let contextSelections = 0;
      let recoveredContext: ResolvedDerivationContextV1 | undefined;
      let gatedHost: ProjectAuthoringHostV2 | undefined;
      const onServingStart = vi.fn();
      let portsWired!: () => void;
      const wired = new Promise<void>((resolve) => {
        portsWired = resolve;
      });
      const turns = () => new Promise<void>((resolve) => setTimeout(resolve, 50));
      let releaseDelivery!: () => void;
      const deliveryReleased = new Promise<void>((resolve) => {
        releaseDelivery = resolve;
      });
      let deliveryEntered = false;
      let releaseRecovery!: () => void;
      const recoveryReleased = new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      });
      const recoveryReady = vi.fn();
      const authoringReady = vi.fn(async () => READY_AUTHORITY);
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        selectedContext,
        projectSource(1),
        {
          servingDelivery: true,
          recoveryAfterServing: true,
          recoveryReady,
          authoringReady,
          gatedHost: (host) => {
            gatedHost = host;
          },
          recoveryDerivationContext: () => {
            contextSelections += 1;
            return selectedContext;
          },
          beforeDelivery: async () => {
            deliveryEntered = true;
            await deliveryReleased;
          },
          recoverAccepted: async (host, request, signal) => {
            recoveryStarts += 1;
            recoveredContext = request.derivationContext;
            await Promise.race([recoveryReleased, waitForAbort(signal)]);
            return host.recovery.recoverAccepted(request, signal);
          },
        },
      );
      const restarted = await acquireState(selectedProject, selectedDependencies);
      const access = projectSessionReadinessV1(restarted.state);
      let reopenAttempts = 0;
      const serving = access.establishServing(
        async () => {
          reopenAttempts += 1;
          if (deliveryState === "complete-missing" && reopenAttempts === 1)
            throw new Error("retained publication is missing");
        },
        releaseAt === "ports" ? { onServingStart, portsWired: wired } : undefined,
      );
      try {
        // A broken ordering must reach finally, not strand the lease until the test timeout.
        await expect.poll(() => deliveryEntered, { timeout: 5_000 }).toBe(true);
        expect(contextSelections).toBe(1);
        expect(recoveryStarts).toBe(0);
        expect(reopenAttempts).toBe(deliveryState === "pending" ? 0 : 1);
        await turns();
        expect(recoveryStarts).toBe(0);
        releaseDelivery();
        await serving;
        // These operations launch nothing, and recovery still waits for the ports. It takes no
        // launch gate callback: this session's serving does not await recovery.
        if (releaseAt === "ports") {
          await turns();
          expect(recoveryStarts).toBe(0);
          portsWired();
        }
        await expect.poll(() => recoveryStarts).toBe(1);
        expect(onServingStart).not.toHaveBeenCalled();
        expect(recoveredContext).toBe(selectedContext);
        await access.readiness.servingReady;
        expect(restarted.state.acceptedSnapshot()).toEqual(accepted);
        expect(access.readiness.observe().milestones["authoring-ready"].state).toBe("pending");
        expect(recoveryReady).not.toHaveBeenCalled();
        expect(authoringReady).not.toHaveBeenCalled();
        expect(gatedHost!.acceptedSnapshot()).toEqual(accepted);
        expect(() => gatedHost!.inspection(accepted)).toThrow(ProjectAuthoringNotReadyError);
        let editRan = false;
        let restoreRan = false;
        const edit = restarted.state.useAuthoring(async () => {
          editRan = true;
        });
        const restore = access.afterAuthoring(async () => {
          restoreRan = true;
        });
        await Promise.resolve();
        expect(editRan).toBe(false);
        expect(restoreRan).toBe(false);
        releaseRecovery();
        await Promise.all([edit, restore]);
        expect(contextSelections).toBe(1);
        expect(recoveryStarts).toBe(1);
        expect(recoveryReady).toHaveBeenCalledTimes(1);
        expect(authoringReady).toHaveBeenCalledTimes(1);
        await expect(gatedHost!.inspection(accepted)).resolves.toMatchObject({ kind: "available" });
        expect(editRan).toBe(true);
        expect(restoreRan).toBe(true);
      } finally {
        releaseDelivery();
        releaseRecovery();
        try {
          await serving;
        } finally {
          try {
            await restarted.state.close();
          } finally {
            await restarted.lease.close();
          }
        }
      }
    },
    180_000,
  );

  it.each(["refused", "different"] as const)(
    "holds %s history context before any serving operation",
    async (failure) => {
      const { project: selectedProject } = await acceptedProject({
        nativeFilesystem: false,
      });
      const selectedContext = context(EMPTY_STARTER_ROUTING);
      const { id: _id, ...inputs } = selectedContext;
      const differentContext = resolvedDerivationContextV1({
        ...inputs,
        admissionConfiguration: {
          ...selectedContext.admissionConfiguration,
          interpreterProfile: "strict",
        },
      });
      const deliveryHeads: number[] = [];
      const recoveryReady = vi.fn();
      let recoveryStarts = 0;
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        selectedContext,
        projectSource(1),
        {
          servingDelivery: true,
          recoveryAfterServing: true,
          deliveryHeads,
          recoveryReady,
          recoveryDerivationContext: () => {
            if (failure === "refused") throw new Error("installed context acquisition refused");
            return differentContext;
          },
          recoverAccepted: async (host, request, signal) => {
            recoveryStarts += 1;
            return host.recovery.recoverAccepted(request, signal);
          },
        },
      );
      const restarted = await acquireState(selectedProject, selectedDependencies);
      const access = projectSessionReadinessV1(restarted.state);
      const operation = vi.fn(async () => undefined);
      try {
        await access.establishServing(operation);
        await expect(access.readiness.servingReady).rejects.toThrow(
          failure === "refused"
            ? "installed context acquisition refused"
            : "recovery derivation context differs from accepted history",
        );
        await expect(access.readiness.authoringReady).rejects.toThrow();
        expect(operation).not.toHaveBeenCalled();
        expect(deliveryHeads).toEqual([]);
        expect(recoveryStarts).toBe(0);
        expect(recoveryReady).not.toHaveBeenCalled();
      } finally {
        await restarted.state.close();
        await restarted.lease.close();
      }
    },
    180_000,
  );

  it("reports recovered history before acquiring recovery authorities; a failed report fails the opening", async () => {
    const selectedProject = await project(false);
    const base = dependencies(
      persistedEcosystemBuilder(),
      context(EMPTY_STARTER_ROUTING),
      projectSource(1),
    );
    const order: string[] = [];
    const observed: ProjectSessionCompositionDependencies = Object.freeze({
      ...base,
      onHistoryRecovered: async (history: projectSession.NativeAcceptedProjectHistory) => {
        order.push(`recovered:${history.accepted() === null ? "empty" : "accepted"}`);
      },
      createRecoveryAuthoritiesOpening: (
        input: Parameters<
          ProjectSessionCompositionDependencies["createRecoveryAuthoritiesOpening"]
        >[0],
      ) => {
        const opening = base.createRecoveryAuthoritiesOpening(input);
        return {
          open: () => {
            order.push("authorities");
            return opening.open();
          },
          rollback: () => opening.rollback(),
        };
      },
    });
    const first = await acquireState(selectedProject, observed);
    await first.state.close();
    await first.lease.close();
    // A fresh opening recovers no history, so nothing is reported.
    expect(order).toEqual([]);

    const restarted = await acquireState(selectedProject, observed);
    await restarted.state.close();
    await restarted.lease.close();
    expect(order).toEqual(["recovered:accepted", "authorities"]);

    const failure = new Error("control publication failed");
    await expect(
      acquireState(selectedProject, {
        ...observed,
        onHistoryRecovered: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(order).toEqual(["recovered:accepted", "authorities"]);
    // The refused opening closed its history, so the next one recovers it.
    const again = await acquireState(selectedProject, observed);
    await again.state.close();
    await again.lease.close();
    expect(order.slice(2)).toEqual(["recovered:accepted", "authorities"]);
  }, 180_000);

  it.each([
    ["deferred pending history", false],
    ["in-flight native", true],
  ] as const)(
    "closes %s recovery with coded cancellation without launching its compiler",
    async (_mode, nativeFilesystem) => {
      const { project: selectedProject } = await acceptedProject({
        nativeFilesystem,
        pendingDelivery: true,
      });
      let recoveryStarts = 0;
      let recoveryOutcome: string | undefined;
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        context(nativeFilesystem ? undefined : EMPTY_STARTER_ROUTING),
        projectSource(1),
        {
          servingDelivery: true,
          recoveryAfterServing: true,
          holdDelivery: () => true,
          recoveryReady: () => undefined,
          recoverAccepted: async (host, request, signal) => {
            recoveryStarts += 1;
            const recovered = await host.recovery.recoverAccepted(request, signal);
            recoveryOutcome = recovered.outcome.kind;
            return recovered;
          },
        },
      );
      const restarted = await acquireState(selectedProject, selectedDependencies);
      const access = projectSessionReadinessV1(restarted.state);
      let editRan = false;
      const edit = restarted.state.useAuthoring(async () => {
        editRan = true;
      });
      const rejectedEdit = expect(edit).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
      });
      try {
        await restarted.state.close();
        await rejectedEdit;
        await expect(access.readiness.authoringReady).rejects.toMatchObject({
          code: "KST_PROJECT_HOST_OPERATION_FAILED",
        });
        expect(recoveryStarts).toBe(nativeFilesystem ? 1 : 0);
        expect(recoveryOutcome).toBe(nativeFilesystem ? "cancelled" : undefined);
        expect(editRan).toBe(false);
        expect(access.readiness.observe().milestones["authoring-ready"]).toMatchObject({
          state: "held",
          diagnostics: [
            {
              code: "KST_PROJECT_HOST_OPERATION_FAILED",
              repair: { id: "report-system-fault", params: { reason: "session-state-failed" } },
            },
          ],
        });
        expect(access.readiness.observe().work.checkerStartups).toBe(0);
      } finally {
        await restarted.lease.close();
      }
    },
    180_000,
  );

  // A recovery outcome with no rows of its own (`stale`, `cancelled`) holds authoring with a coded
  // session-state failure that names it, not a bare object.
  it("holds authoring with a coded failure naming a stale final recovery", async () => {
    const { project: selectedProject } = await acceptedProject({ nativeFilesystem: true });
    const restarted = await acquireState(
      selectedProject,
      dependencies(persistedEcosystemBuilder(), context(), projectSource(1), {
        servingDelivery: true,
        recoveryAfterServing: true,
        recoverAccepted: async (host, request, signal) => {
          const recovered = await host.recovery.recoverAccepted(request, signal);
          return Object.freeze({
            ...recovered,
            outcome: Object.freeze({
              kind: "stale" as const,
              repair: Object.freeze({ id: "refresh-project-snapshot", params: {} }),
            }),
          }) as unknown as typeof recovered;
        },
      }),
    );
    try {
      const access = projectSessionReadinessV1(restarted.state);
      await access.establishServing(async () => undefined);
      await expect(access.readiness.authoringReady).rejects.toBeDefined();
      const held = access.readiness.observe().milestones["authoring-ready"];
      expect(held.state).toBe("held");
      expect(held.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_PROJECT_HOST_OPERATION_FAILED",
          fault: "system",
          message: expect.stringContaining("stale"),
        }),
      ]);
      expect(JSON.stringify(held.diagnostics)).not.toContain("[object Object]");
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);

  it.each(["ports", "settlement"] as const)(
    "releases deferred history recovery after a serving hold at %s so authoring can repair",
    async (releaseAt) => {
      const { project: selectedProject } = await acceptedProject({
        nativeFilesystem: false,
        pendingDelivery: true,
      });
      let holdDelivery = true;
      let recoveryStarts = 0;
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        context(EMPTY_STARTER_ROUTING),
        projectSource(1),
        {
          servingDelivery: true,
          recoveryAfterServing: true,
          holdDelivery: () => holdDelivery,
          recoveryReady: () => undefined,
          recoverAccepted: async (host, request, signal) => {
            recoveryStarts += 1;
            return host.recovery.recoverAccepted(request, signal);
          },
        },
      );
      const restarted = await acquireState(selectedProject, selectedDependencies);
      const access = projectSessionReadinessV1(restarted.state);
      let portsWired!: () => void;
      const wired = new Promise<void>((resolve) => {
        portsWired = resolve;
      });
      try {
        expect(recoveryStarts).toBe(0);
        await access.establishServing(
          async () => undefined,
          releaseAt === "ports"
            ? { onServingStart: () => undefined, portsWired: wired }
            : undefined,
        );
        await expect(access.readiness.servingReady).rejects.toMatchObject({
          code: "KST_PROJECT_HOST_OPERATION_FAILED",
        });
        if (releaseAt === "ports") {
          await new Promise<void>((resolve) => setTimeout(resolve, 50));
          expect(recoveryStarts).toBe(0);
          portsWired();
        }
        await access.readiness.authoringReady;
        expect(recoveryStarts).toBe(1);
        holdDelivery = false;
        const saved = await submitValue(restarted.state, 2);
        expect(saved.kind, JSON.stringify(saved).slice(0, 1500)).toBe("accepted");
        expect(restarted.state.acceptedHistory.deliveryStatus().kind).toBe("complete");
      } finally {
        await restarted.state.close();
        await restarted.lease.close();
      }
    },
    180_000,
  );

  it("closes a history session whose ports never settle, cancelling its held recovery", async () => {
    const { project: selectedProject } = await acceptedProject({
      nativeFilesystem: false,
    });
    let recoveryStarts = 0;
    const restarted = await acquireState(
      selectedProject,
      dependencies(persistedEcosystemBuilder(), context(EMPTY_STARTER_ROUTING), projectSource(1), {
        servingDelivery: true,
        recoveryAfterServing: true,
        recoveryReady: () => undefined,
        recoverAccepted: async (host, request, signal) => {
          recoveryStarts += 1;
          return host.recovery.recoverAccepted(request, signal);
        },
      }),
    );
    const access = projectSessionReadinessV1(restarted.state);
    try {
      await access.establishServing(async () => undefined, {
        onServingStart: () => undefined,
        portsWired: new Promise<void>(() => undefined),
      });
      await access.readiness.servingReady;
      await restarted.state.close();
      await expect(access.readiness.authoringReady).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
      });
      expect(recoveryStarts).toBe(0);
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);

  it("keeps native serving dependent on recovered authoring facts", async () => {
    const { project: selectedProject } = await acceptedProject();
    let recoveryStarts = 0;
    let releaseRecovery!: () => void;
    const recoveryReleased = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    const deliveryHeads: number[] = [];
    const recoveryReady = vi.fn();
    const selectedDependencies = dependencies(
      persistedEcosystemBuilder(),
      context(),
      projectSource(1),
      {
        servingDelivery: true,
        recoveryAfterServing: true,
        deliveryHeads,
        recoveryReady,
        recoverAccepted: async (host, request, signal) => {
          recoveryStarts += 1;
          await Promise.race([recoveryReleased, waitForAbort(signal)]);
          return host.recovery.recoverAccepted(request, signal);
        },
      },
    );
    const restarted = await acquireState(selectedProject, selectedDependencies);
    const access = projectSessionReadinessV1(restarted.state);
    const serving = access.establishServing(async () => undefined);
    try {
      await expect.poll(() => recoveryStarts).toBe(1);
      expect(access.readiness.observe().milestones["serving-ready"].state).toBe("pending");
      expect(deliveryHeads).toEqual([]);
      expect(recoveryReady).not.toHaveBeenCalled();
      releaseRecovery();
      await serving;
      await access.readiness.authoringReady;
      expect(recoveryReady).toHaveBeenCalledTimes(1);
      expect(deliveryHeads).toEqual([0]);
    } finally {
      releaseRecovery();
      await serving;
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);

  it("admits restart authoring after recovery and source synchronization, before served publication re-verification", async () => {
    const { project: selectedProject } = await acceptedProject();
    const order: string[] = [];
    let releaseVerification!: () => void;
    const verificationReleased = new Promise<void>((resolve) => {
      releaseVerification = resolve;
    });
    const selectedDependencies = dependencies(
      persistedEcosystemBuilder(),
      context(),
      projectSource(1),
      {
        servingDelivery: true,
        recoveryAfterServing: true,
        recoveryReady: () => {
          order.push("recovered");
        },
        authoringReady: async () => {
          order.push("authoring");
          return READY_AUTHORITY;
        },
        beforeDelivery: async () => {
          order.push("source");
        },
        afterSourceSettled: async () => {
          await verificationReleased;
          order.push("verified");
        },
      },
    );
    const restarted = await acquireState(selectedProject, selectedDependencies);
    const access = projectSessionReadinessV1(restarted.state);
    const serving = access.establishServing(async () => undefined);
    try {
      await access.readiness.authoringReady;
      // The edit's true dependencies settled first; the served publication is still re-verifying.
      expect(order).toEqual(["recovered", "source", "authoring"]);
      expect(access.readiness.observe().milestones["serving-ready"].state).toBe("pending");
      const edited = await restarted.state.useAuthoring(({ host }) => host.acceptedSnapshot());
      expect(edited).toEqual(restarted.state.acceptedSnapshot());
      expect(order).not.toContain("verified");
      releaseVerification();
      await serving;
      await access.readiness.servingReady;
      expect(order).toEqual(["recovered", "source", "authoring", "verified"]);
    } finally {
      releaseVerification();
      await serving;
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);

  it.each([true, false])(
    "admits changed configuration with unchanged source before serving and recovers the successor once (native=%s)",
    async (nativeFilesystem) => {
      const { project: selectedProject, accepted: original } = await acceptedProject({
        nativeFilesystem,
      });
      const originalContext = context(nativeFilesystem ? undefined : EMPTY_STARTER_ROUTING);
      const { id: _id, ...inputs } = originalContext;
      const nextContext = resolvedDerivationContextV1({
        ...inputs,
        admissionConfiguration: {
          ...originalContext.admissionConfiguration,
          interpreterProfile: "strict",
        },
      });
      const deliveryHeads: number[] = [];
      let admissions = 0;
      // The start recovers the original head; the preparer keeps the admitted successor's facts,
      // so neither the admission nor the first save recovers again.
      const counted = new Map<string, number>();
      const work = globalThis as { __karstWorkSinkV1?: unknown };
      work.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === "gate.complete-owners.recovery" || name.startsWith("gate.restore-facts."))
            counted.set(name, (counted.get(name) ?? 0) + amount);
        },
        span: () => undefined,
        mark: () => undefined,
      };
      const restarted = await acquireState(
        selectedProject,
        dependencies(persistedEcosystemBuilder(), originalContext, projectSource(1), {
          deliveryHeads,
          servingDelivery: true,
          recoveryReady: () => undefined,
          admitStartupConfiguration: (runtime, history, signal) => {
            admissions += 1;
            return admitProjectStartupConfigurationV1({
              history,
              host: runtime.host,
              configuration: nextContext.admissionConfiguration,
              context: async () => nextContext,
              signal,
            });
          },
        }),
      );
      try {
        let reopenedHead: number | undefined;
        // Serving awaits this recovery and admission, so unsettled ports cannot hold them back.
        await projectSessionReadinessV1(restarted.state).establishServing(
          async () => {
            reopenedHead = restarted.state.acceptedHistory.accepted()?.head.seq;
          },
          {
            onServingStart: (hostGateOpened) => hostGateOpened(),
            portsWired: new Promise<void>(() => undefined),
          },
        );
        await projectSessionReadinessV1(restarted.state).readiness.servingReady;
        const selected = restarted.state.acceptedHistory.accepted()!;
        expect(admissions).toBe(1);
        expect(selected.head.seq).toBe(original.head.seq + 1);
        expect(selected.sourceManifestId).toBe(original.sourceManifestId);
        expect(selected.projectAssetManifestId).toBe(original.projectAssetManifestId);
        expect(selected.admissionConfiguration).toEqual(nextContext.admissionConfiguration);
        expect(reopenedHead).toBe(1);
        expect(deliveryHeads).toEqual([1]);
        const historical = await restarted.state.acceptedHistory.loadAcceptedRevision(original);
        expect(historical.kind === "loaded" && historical.value.admissionConfiguration).toEqual(
          original.admissionConfiguration,
        );
        // The first save under the admitted configuration prepares from the kept facts.
        await projectSessionReadinessV1(restarted.state).readiness.authoringReady;
        const firstSave = await restarted.state.useAuthoring(async ({ host }) => {
          const snapshot = host.acceptedSnapshot()!;
          const value = (version: number) =>
            projectSource(version).files.find((file) => file.path === "app/value.tsx")!.bytes;
          const assessed = await host.authoring.assess(
            {
              kind: "project-source",
              derivationContext: nextContext,
              change: projectSession.canonicalProjectChange({
                kind: "source-change",
                version: 1,
                basis: snapshot,
                changes: [
                  {
                    operation: "replace-source-unit",
                    path: "app/value.tsx",
                    expectedContentHash: await sourceContentHash(value(1)),
                    source: Uint8Array.from(value(2)),
                  },
                ],
              }),
            },
            new AbortController().signal,
          );
          if (assessed.kind === "ready" || assessed.kind === "confirmation-required")
            await projectSession.abandonProjectAuthoringAttemptV1(
              host.authoring,
              assessed.candidate,
            );
          return assessed.kind;
        });
        expect(firstSave).toBe("ready");
        expect(Object.fromEntries(counted)).toEqual({ "gate.complete-owners.recovery": 1 });
        delete work.__karstWorkSinkV1;
        await restarted.state.close();
        await restarted.lease.close();
        const second = await acquireState(
          selectedProject,
          dependencies(persistedEcosystemBuilder(), nextContext),
        );
        try {
          expect(second.state.acceptedHistory.accepted()).toEqual(selected);
          expect(
            await admitProjectStartupConfigurationV1({
              history: second.state.acceptedHistory,
              host: projectSessionReadinessV1(second.state).runtimeForComposition().host,
              configuration: nextContext.admissionConfiguration,
              context: async () => {
                throw new Error("unchanged restart derived a successor");
              },
              signal: new AbortController().signal,
            }),
          ).toEqual(selected);
        } finally {
          await second.state.close();
          await second.lease.close();
        }
      } finally {
        delete work.__karstWorkSinkV1;
        await restarted.state.close();
        await restarted.lease.close();
      }
    },
    180_000,
  );

  // A held folder start: its configuration's upgrade refused, and the next passing save is the
  // repair candidate. Here the start's admission parks with the hold; the test plays the folder.
  const heldStart = async () => {
    const { project: selectedProject, accepted: original } = await acceptedProject({
      nativeFilesystem: true,
    });
    const originalContext = context();
    const { id: _id, ...inputs } = originalContext;
    const nextContext = resolvedDerivationContextV1({
      ...inputs,
      admissionConfiguration: {
        ...originalContext.admissionConfiguration,
        interpreterProfile: "strict",
      },
    });
    const holdRow = (message: string) =>
      Object.freeze({
        code: "KST_TEST_WORKSPACE_INVALID",
        fault: "user",
        message,
        repair: { id: "repair-source", params: { path: "app/main.tsx" } },
      });
    const hold = (message: string) =>
      projectStartupUpgradeHeld("admission-configuration", [holdRow(message)], undefined);
    const deliveryHeads: number[] = [];
    const repair = {
      refused: undefined as ((hold: unknown) => void) | undefined,
      admit: undefined as (() => void) | undefined,
      fail: undefined as ((error: unknown) => void) | undefined,
      signal: undefined as AbortSignal | undefined,
      /** `authoring-ready`'s state at each `ended` call. */
      ended: [] as string[],
      /** What held serving at each `ended` call; undefined where serving lifted. */
      failures: [] as unknown[],
      readiness: undefined as (() => string) | undefined,
    };
    const restarted = await acquireState(
      selectedProject,
      dependencies(persistedEcosystemBuilder(), originalContext, projectSource(1), {
        deliveryHeads,
        servingDelivery: true,
        recoveryReady: () => undefined,
        admitStartupConfiguration: async (runtime, history, signal) => ({
          kind: "upgrade-held" as const,
          hold: hold("the start's capture"),
          ended: (failure?: unknown) => {
            repair.ended.push(repair.readiness?.() ?? "unbound");
            repair.failures.push(failure);
          },
          repaired: (repairSignal: AbortSignal, refused: (hold: unknown) => void) =>
            new Promise<AcceptedProjectRevisionV3>((resolve, reject) => {
              repair.refused = refused;
              repair.signal = repairSignal;
              repairSignal.addEventListener("abort", () => reject(repairSignal.reason));
              repair.fail = reject;
              repair.admit = () =>
                void admitProjectStartupConfigurationV1({
                  history,
                  host: runtime.host,
                  configuration: nextContext.admissionConfiguration,
                  context: async () => nextContext,
                  signal,
                }).then(resolve, reject);
            }),
        }),
      }),
    );
    repair.readiness = () =>
      projectSessionReadinessV1(restarted.state).readiness.observe().milestones["authoring-ready"]
        .state;
    return { restarted, original, deliveryHeads, repair, hold };
  };

  it("parks a repairable hold's authoring sequence; the first serving attempt settles held", async () => {
    const { restarted, original, deliveryHeads, repair, hold } = await heldStart();
    try {
      const access = projectSessionReadinessV1(restarted.state);
      const reopen = vi.fn(async () => undefined);
      // The open completes: serving settles on the published hold, before reopening anything.
      await access.establishServing(reopen);
      expect(reopen).not.toHaveBeenCalled();
      expect(deliveryHeads).toEqual([]);
      const rows = (message: string) => [
        expect.objectContaining({ code: "KST_STARTUP_UPGRADE_HELD" }),
        expect.objectContaining({ code: "KST_TEST_WORKSPACE_INVALID", message }),
      ];
      const milestones = () => access.readiness.observe().milestones;
      expect(milestones()["serving-ready"]).toMatchObject({ state: "held" });
      expect(milestones()["serving-ready"].diagnostics).toEqual(rows("the start's capture"));
      expect(milestones()["authoring-ready"]).toMatchObject({ state: "held" });
      expect(milestones()["authoring-ready"].diagnostics).toEqual(rows("the start's capture"));
      // Every authoring request answers with the hold.
      await expect(
        restarted.state.useAuthoring(async ({ host }) => host.acceptedSnapshot()),
      ).rejects.toMatchObject({ code: "KST_STARTUP_UPGRADE_HELD" });
      // Except one whose `repairing` predicate holds when its turn comes: a repair candidate.
      await expect(
        access.afterAuthoring(
          () => "repair",
          () => true,
        ),
      ).resolves.toBe("repair");
      await expect(
        access.afterAuthoring(
          () => "other",
          () => false,
        ),
      ).rejects.toMatchObject({
        code: "KST_STARTUP_UPGRADE_HELD",
      });
      expect(repair.ended).toEqual([]);
      // A still-refused candidate replaces both milestones' rows.
      await vi.waitFor(() => expect(repair.refused).toBeDefined());
      repair.refused!(hold("a still-refused save"));
      expect(milestones()["serving-ready"].diagnostics).toEqual(rows("a still-refused save"));
      expect(milestones()["authoring-ready"].diagnostics).toEqual(rows("a still-refused save"));
      await expect(access.readiness.authoringReady).rejects.toMatchObject({
        diagnostics: rows("a still-refused save"),
      });
      expect(restarted.state.acceptedHistory.accepted()).toEqual(original);
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
    // Close ends the parked sequence, and tells the hold, so a waiting save answers.
    expect(repair.signal?.aborted).toBe(true);
    expect(repair.ended).toEqual(["held"]);
  }, 180_000);

  it("holds both milestones with the failure that ends a repair loop without a repair", async () => {
    const { restarted, repair } = await heldStart();
    try {
      const access = projectSessionReadinessV1(restarted.state);
      await access.establishServing(async () => undefined);
      await vi.waitFor(() => expect(repair.fail).toBeDefined());
      // The head moved under the loop: the hold's "first save that passes" no longer holds.
      const failure = Object.freeze({
        code: "KST_TEST_HEAD_MOVED",
        fault: "system",
        message: "the accepted head moved under a held start's repair",
      });
      repair.fail!(failure);
      const milestones = () => access.readiness.observe().milestones;
      await vi.waitFor(() =>
        expect(milestones()["authoring-ready"].diagnostics).toEqual([
          expect.objectContaining({ code: "KST_TEST_HEAD_MOVED" }),
        ]),
      );
      expect(milestones()["serving-ready"]).toMatchObject({ state: "held" });
      expect(milestones()["serving-ready"].diagnostics).toEqual([
        expect.objectContaining({ code: "KST_TEST_HEAD_MOVED" }),
      ]);
      // The failed sequence tells the hold, so a waiting save answers.
      await vi.waitFor(() => expect(repair.ended).toEqual(["held"]));
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);

  it("resumes an accepted repair's recovery, then serves it once more and lifts both milestones", async () => {
    const { restarted, original, deliveryHeads, repair } = await heldStart();
    try {
      const access = projectSessionReadinessV1(restarted.state);
      const reopened: (number | undefined)[] = [];
      await access.establishServing(async () => {
        reopened.push(restarted.state.acceptedHistory.accepted()?.head.seq);
      });
      await vi.waitFor(() => expect(repair.admit).toBeDefined());
      const milestones = () => access.readiness.observe().milestones;
      const heldAt = milestones()["serving-ready"].completedAtMs!;
      repair.admit!();
      await vi.waitFor(() => expect(milestones()["authoring-ready"].state).toBe("ready"), {
        timeout: 60_000,
      });
      await access.readiness.servingReady;
      await access.readiness.authoringReady;
      // The repair commits the upgrade; serving runs once more, for it, before the binding
      // opens, as a passing start's delivery does.
      expect(restarted.state.acceptedHistory.accepted()?.head.seq).toBe(original.head.seq + 1);
      expect(reopened).toEqual([original.head.seq + 1]);
      expect(deliveryHeads).toEqual([original.head.seq + 1]);
      const { "serving-ready": serving, "authoring-ready": authoring } = milestones();
      expect(serving).toMatchObject({ state: "ready", diagnostics: [] });
      expect(authoring).toMatchObject({ state: "ready", diagnostics: [] });
      expect(serving.completedAtMs).toBeGreaterThan(heldAt);
      expect(serving.completedAtMs).toBeLessThanOrEqual(authoring.completedAtMs!);
      expect(
        await restarted.state.useAuthoring(async ({ host }) => host.acceptedSnapshot()?.head.seq),
      ).toBe(original.head.seq + 1);
      // The hold hears of the lift once `authoring-ready` lifted.
      expect(repair.ended[0]).toBe("ready");
      expect(repair.failures[0]).toBeUndefined();
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);

  // A dependency change that handed the hold its revision answers once the start ended; it learns
  // from `ended` whether the repair served.
  it("tells the hold what holds serving when the repaired head fails to serve", async () => {
    const { restarted, repair } = await heldStart();
    try {
      const access = projectSessionReadinessV1(restarted.state);
      let repaired = false;
      await access.establishServing(async () => {
        if (repaired) throw new Error("the repaired head failed to reopen");
      });
      await vi.waitFor(() => expect(repair.admit).toBeDefined());
      repaired = true;
      repair.admit!();
      await vi.waitFor(() => expect(repair.ended.length).toBeGreaterThan(0), { timeout: 60_000 });
      expect(access.readiness.observe().milestones["serving-ready"].state).toBe("held");
      expect(String((repair.failures[0] as Error | undefined)?.message)).toContain(
        "failed to reopen",
      );
    } finally {
      await restarted.state.close();
      await restarted.lease.close();
    }
  }, 180_000);

  // The runtime returns a hold for a refusal the person repairs (either source mode); anything the
  // start's admission throws is a fault with no user repair, held as itself.
  it.each([true, false])(
    "lists a Karst fault in a startup configuration as a system fault alone (native=%s)",
    async (nativeFilesystem) => {
      const { project: selectedProject, accepted: original } = await acceptedProject({
        nativeFilesystem,
      });
      const fault = Object.freeze({
        code: "KST_TEST_KARST_FAULT",
        fault: "system",
        message: "the preparer's roster did not match",
      });
      const restarted = await acquireState(
        selectedProject,
        dependencies(
          persistedEcosystemBuilder(),
          nativeFilesystem ? context() : context(EMPTY_STARTER_ROUTING),
          projectSource(1),
          {
            deliveryHeads: [],
            recoveryReady: () => undefined,
            admitStartupConfiguration: async () => {
              throw fault;
            },
          },
        ),
      );
      try {
        const access = projectSessionReadinessV1(restarted.state);
        await access.establishServing(async () => undefined);
        const milestones = () => access.readiness.observe().milestones;
        await vi.waitFor(() => expect(milestones()["authoring-ready"].state).toBe("held"));
        // No user-fault row beneath: nothing the person can repair.
        expect(milestones()["serving-ready"]).toMatchObject({ state: "held" });
        expect(milestones()["serving-ready"].diagnostics).toEqual([
          expect.objectContaining({ code: "KST_TEST_KARST_FAULT", fault: "system" }),
        ]);
        expect(milestones()["authoring-ready"].diagnostics).toEqual([
          expect.objectContaining({ code: "KST_TEST_KARST_FAULT", fault: "system" }),
        ]);
        // The head keeps the configuration that accepted it.
        expect(restarted.state.acceptedHistory.accepted()).toEqual(original);
      } finally {
        await restarted.state.close();
        await restarted.lease.close();
      }
    },
    180_000,
  );

  it("pins a fresh opening to its captured workspace across a bind-time recapture", () => {
    const t0 = Object.freeze({
      attachmentId: "project-source",
      bindingIncarnation: 1,
      generation: 0,
      contentId: hashCanonicalId("b3:", encoder.encode("workspace-t0")),
    });
    const t1 = Object.freeze({
      attachmentId: "project-source",
      bindingIncarnation: 1,
      generation: 1,
      contentId: hashCanonicalId("b3:", encoder.encode("workspace-t1")),
    });
    expect(
      projectWorkspacePrecondition({
        openingWorkspace: t0,
        accepted: false,
        currentWorkspace: t1,
      }),
    ).toEqual({ kind: "observed", workspace: t0 });
    expect(
      projectWorkspacePrecondition({
        openingWorkspace: t0,
        accepted: true,
        currentWorkspace: t1,
      }),
    ).toEqual({ kind: "observed", workspace: t1 });
    expect(() => projectWorkspacePrecondition({ accepted: true })).toThrow(
      "final project workspace precondition is unavailable",
    );
  });

  it(
    "opens, advances, and restarts one final authoring host without reconstructing a predecessor Session",
    { timeout: 180_000 },
    async () => {
      const selectedProject = await project();
      const selectedContext = context();
      const deliveryHeads: number[] = [];
      const runtimeBindings: number[] = [];
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        selectedContext,
        projectSource(1),
        { deliveryHeads, runtimeBindings },
      );
      const first = await acquireState(selectedProject, selectedDependencies);
      expect(first.state.acceptedSnapshot()).toMatchObject({
        revision: 3,
        head: {
          sessionId: "final-session-test",
          walEpoch: "final-session-epoch",
          seq: 0,
        },
        derivationContextId: selectedContext.id,
      });
      expect(first.state.opening).toMatchObject({
        accepted: { head: { seq: 0 } },
        delivery: { sourceSynchronization: { kind: "synchronized" } },
        diagnostics: [],
      });

      const successor = await acceptValue(first.state, 2);
      expect(successor.head.seq).toBe(1);
      await first.state.close();
      await first.lease.close();

      let freshCalls = 0;
      const recoveredDependencies: ProjectSessionCompositionDependencies = {
        ...selectedDependencies,
        createFreshOpening: () => {
          freshCalls += 1;
          throw new Error("restart attempted a second opening");
        },
      };
      const restarted = await acquireState(selectedProject, recoveredDependencies);
      expect(restarted.state.acceptedSnapshot()).toEqual(successor);
      expect(restarted.state.opening).toBeNull();
      expect(freshCalls).toBe(0);

      const postRestart = await acceptValue(restarted.state, 3);
      expect(postRestart.head.seq).toBe(2);
      const loaded = await restarted.state.acceptedHistory.loadAcceptedRevision(
        postRestart.accepted,
      );
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      expect(
        decoder.decode(
          loaded.material.source.files.find((file) => file.path === "app/value.tsx")!.bytes,
        ),
      ).toContain("<span>3</span>");
      // Restart reuses the exact completed delivery; it does not rebuild or
      // redeliver the already-served accepted occurrence.
      await expect.poll(() => deliveryHeads, { timeout: 5_000, interval: 10 }).toEqual([0, 1, 2]);
      expect(runtimeBindings).toEqual([-1, 1]);
      await restarted.state.close();
      await restarted.lease.close();
    },
  );

  it(
    "reports real file-history acceptance then delivery to late progress subscribers, fresh and restarted",
    { timeout: 180_000 },
    async () => {
      const selectedProject = await project();
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        context(),
        projectSource(1),
      );
      const observed = (state: ReadyProjectSessionState) => {
        const events: string[] = [];
        const unsubscribe = state.observeAcceptedProgress((event) => {
          events.push(`${event.kind}:${event.accepted.head.seq}`);
        });
        return { events, unsubscribe };
      };

      const first = await acquireState(selectedProject, selectedDependencies);
      // Subscribed after the session (and its history) exist, as the runtime does.
      const fresh = observed(first.state);
      try {
        const successor = await acceptValue(first.state, 2);
        await expect
          .poll(() => fresh.events.includes("delivered:1"), { timeout: 30_000 })
          .toBe(true);
        // Each occurrence reports acceptance after its commit, then its delivery completion.
        expect(fresh.events.filter((event) => event.endsWith(":1"))).toEqual([
          "acceptance:1",
          "delivered:1",
        ]);
        expect(first.state.acceptedHistory.accepted()).toMatchObject(successor.accepted);
        fresh.unsubscribe();
        const seen = [...fresh.events];
        await acceptValue(first.state, 3);
        expect(fresh.events).toEqual(seen);
      } finally {
        fresh.unsubscribe();
        try {
          await first.state.close();
        } finally {
          await first.lease.close();
        }
      }

      // A recovered session's history reports through the same fan-out.
      const restarted = await acquireState(selectedProject, selectedDependencies);
      const recovered = observed(restarted.state);
      try {
        await acceptValue(restarted.state, 4);
        await expect
          .poll(() => recovered.events.includes("delivered:3"), { timeout: 30_000 })
          .toBe(true);
        expect(recovered.events.filter((event) => event.endsWith(":3"))).toEqual([
          "acceptance:3",
          "delivered:3",
        ]);
      } finally {
        recovered.unsubscribe();
        try {
          await restarted.state.close();
        } finally {
          await restarted.lease.close();
        }
      }
    },
  );

  it(
    "serves a restart before deferred authoring and reports the immediate first edit",
    { timeout: 180_000 },
    async () => {
      const { project: selectedProject } = await acceptedProject();
      const selectedContext = context();
      let releaseRecovery!: () => void;
      const recoveryReleased = new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      });
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        selectedContext,
        projectSource(1),
        {
          historyMode: "serving",
          servingDelivery: true,
          beforeDerivationContext: async () => {
            await recoveryReleased;
          },
        },
      );
      const restarted = await acquireState(selectedProject, selectedDependencies);
      const readiness = projectSessionReadinessV1(restarted.state);
      expect(readiness.readiness.observe()).toMatchObject({
        milestones: {
          "accepted-ready": { state: "ready" },
          "serving-ready": { state: "pending" },
          "authoring-ready": { state: "pending" },
        },
        work: {
          acceptedCurrentRows: 1,
          authoringAttempts: 1,
          authoringCompletions: 0,
          checkerStartups: 0,
          analysisPagesRead: 0,
          analysisPagesWritten: 0,
          analysisPagesReused: 0,
          firstEditSubmissions: 0,
          firstEditCompletions: 0,
        },
      });

      let runtimeActivated = 0;
      await readiness.establishServing(async () => {
        runtimeActivated += 1;
      });
      expect(runtimeActivated).toBe(1);
      expect(readiness.readiness.observe()).toMatchObject({
        milestones: {
          "serving-ready": { state: "ready" },
          "authoring-ready": { state: "pending" },
        },
        work: { servingAttempts: 1, servingCompletions: 1 },
      });

      let editRan = 0;
      const edit = restarted.state.useAuthoring(async () => {
        editRan += 1;
        return "completed" as const;
      });
      await Promise.resolve();
      expect(readiness.readiness.observe()).toMatchObject({
        work: { firstEditSubmissions: 1, firstEditCompletions: 0 },
      });
      expect(editRan).toBe(0);

      releaseRecovery();
      await expect(edit).resolves.toBe("completed");
      const observed = readiness.readiness.observe();
      expect(observed).toMatchObject({
        milestones: { "authoring-ready": { state: "ready" } },
        work: {
          authoringAttempts: 1,
          authoringCompletions: 1,
          // Recovery opens no checker; the first edit or warm-up does.
          checkerStartups: 0,
          analysisPagesWritten: 0,
          firstEditSubmissions: 1,
          firstEditCompletions: 1,
        },
      });
      expect(observed.work.analysisPagesRead).toBeGreaterThan(0);
      expect(observed.milestones["accepted-ready"].completedAtMs).toBeLessThanOrEqual(
        observed.milestones["serving-ready"].completedAtMs!,
      );
      expect(observed.milestones["serving-ready"].completedAtMs).toBeLessThanOrEqual(
        observed.firstEditSubmittedAtMs!,
      );
      expect(observed.firstEditSubmittedAtMs).toBeLessThanOrEqual(observed.firstEditCompletedAtMs!);
      expect(observed.firstEditCompletedAtMs).toBeGreaterThanOrEqual(
        observed.milestones["authoring-ready"].completedAtMs!,
      );

      await restarted.state.close();
      await restarted.lease.close();
    },
  );

  it(
    "starts a folder-sourced restart's recovery at the launch gate or when the retained attempt settles, whatever the ports",
    { timeout: 180_000 },
    async () => {
      const { project: selectedProject } = await acceptedProject();
      let recoveryStarts = 0;
      let recoveryHeld: Promise<void> | undefined;
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        context(),
        projectSource(1),
        {
          historyMode: "serving",
          servingDelivery: true,
          recoveryAfterServing: true,
          beforeDerivationContext: async () => {
            recoveryStarts += 1;
          },
          recoverAccepted: async (host, request, signal) => {
            if (recoveryHeld !== undefined)
              await Promise.race([recoveryHeld, waitForAbort(signal)]);
            return host.recovery.recoverAccepted(request, signal);
          },
        },
      );
      const turns = () => new Promise<void>((resolve) => setTimeout(resolve, 50));

      const restarted = await acquireState(selectedProject, selectedDependencies);
      const readiness = projectSessionReadinessV1(restarted.state);
      await turns();
      expect(recoveryStarts).toBe(0);
      let childBooting!: () => void;
      let childReady!: () => void;
      // Serving awaits this recovery, so ports that settle only after serving must not hold it.
      const portsWired = new Promise<void>(() => undefined);
      const serving = readiness.establishServing(
        () =>
          new Promise<void>((resolve) => {
            childReady = resolve;
          }),
        {
          onServingStart: (hostGateOpened) => {
            childBooting = hostGateOpened;
          },
          portsWired,
        },
      );
      await turns();
      expect(recoveryStarts).toBe(0);
      let releaseRecovery!: () => void;
      recoveryHeld = new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      });
      childBooting();
      await turns();
      expect(recoveryStarts).toBe(1);
      childReady();
      // An authoring request during recovery waits for authoring-ready.
      let editRan = false;
      const edit = restarted.state.useAuthoring(async () => {
        editRan = true;
      });
      await turns();
      expect(editRan).toBe(false);
      expect(readiness.readiness.observe().milestones["authoring-ready"].state).toBe("pending");
      releaseRecovery();
      recoveryHeld = undefined;
      await edit;
      expect(editRan).toBe(true);
      await serving;
      await readiness.readiness.authoringReady;
      expect(readiness.readiness.observe().milestones).toMatchObject({
        "serving-ready": { state: "ready" },
        "authoring-ready": { state: "ready" },
      });
      await restarted.state.close();
      await restarted.lease.close();

      recoveryStarts = 0;
      const lost = await acquireState(selectedProject, selectedDependencies);
      const lostReadiness = projectSessionReadinessV1(lost.state);
      let loseRetainedPromotion!: (error: Error) => void;
      let reopenAttempts = 0;
      // The ordinary restart after a lost promotion runs the operation again to serve the rebuilt
      // publication.
      const reserving = lostReadiness.establishServing(
        () => {
          reopenAttempts += 1;
          return reopenAttempts > 1
            ? Promise.resolve()
            : new Promise<void>((_resolve, reject) => {
                loseRetainedPromotion = reject;
              });
        },
        { onServingStart: () => undefined, portsWired },
      );
      await turns();
      expect(recoveryStarts).toBe(0);
      loseRetainedPromotion(new Error("retained promotion is lost"));
      await reserving;
      await lostReadiness.readiness.authoringReady;
      expect(recoveryStarts).toBe(1);
      await lost.state.close();
      await lost.lease.close();

      recoveryStarts = 0;
      const unserved = await acquireState(selectedProject, selectedDependencies);
      const close = unserved.state.close();
      try {
        await expect(
          Promise.race([
            close.then(() => "closed" as const),
            new Promise<"timed-out">((resolve) => {
              setTimeout(() => resolve("timed-out"), 2_000);
            }),
          ]),
        ).resolves.toBe("closed");
        expect(recoveryStarts).toBe(0);
      } finally {
        await close.catch(() => undefined);
        await unserved.lease.close();
      }
    },
  );

  it(
    "retains a recovered source-only delivery diagnostic in serving readiness",
    { timeout: 180_000 },
    async () => {
      const { project: selectedProject } = await acceptedProject({ pendingDelivery: true });
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        context(),
        projectSource(1),
        {
          holdDelivery: () => true,
          historyMode: "serving",
          servingDelivery: true,
        },
      );
      const restarted = await acquireState(selectedProject, selectedDependencies);
      const readiness = projectSessionReadinessV1(restarted.state);
      await readiness.establishServing(async () => undefined);
      expect(readiness.readiness.observe().milestones["serving-ready"]).toMatchObject({
        state: "held",
        diagnostics: [
          {
            code: "KST_AUTHORING_COORDINATION_FAILED",
            message: "test delivery is held",
            repair: {
              id: "report-system-fault",
              params: {
                component: "session-composition-test-delivery",
                reason: "injected-hold",
              },
            },
          },
        ],
      });
      await restarted.state.close();
      await restarted.lease.close();
    },
  );

  it("retains terminal recovery work and its coded authoring hold", async () => {
    const { project: selectedProject } = await acceptedProject();
    const selectedContext = context();
    const diagnostic = Object.freeze({
      code: "KST_AUTHORING_COORDINATION_FAILED",
      fault: "system" as const,
      message: "injected accepted analysis recovery hold",
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({ reason: "analysis-recovery-held" }),
      }),
    });
    const selectedDependencies = dependencies(
      persistedEcosystemBuilder(),
      selectedContext,
      projectSource(1),
      {
        beforeDerivationContext: async () => {
          throw diagnostic;
        },
      },
    );
    const restarted = await acquireState(selectedProject, selectedDependencies);
    const readiness = projectSessionReadinessV1(restarted.state).readiness;
    await expect(readiness.authoringReady).rejects.toBe(diagnostic);
    const observed = readiness.observe();
    expect(observed.milestones["authoring-ready"]).toMatchObject({
      state: "held",
      diagnostics: [diagnostic],
    });
    expect(Object.isFrozen(observed.milestones["authoring-ready"].diagnostics)).toBe(true);
    expect(observed.work).toMatchObject({
      authoringAttempts: 1,
      authoringCompletions: 0,
      checkerStartups: 0,
      analysisPagesRead: 0,
      analysisPagesWritten: 0,
      analysisPagesReused: 0,
    });
    await restarted.state.close();
    await restarted.lease.close();
  });

  it("aborts pending recovered authoring before closing resources exactly once", async () => {
    const { project: selectedProject } = await acceptedProject();
    const selectedContext = context();
    let recoverySignal: AbortSignal | undefined;
    let enterRecovery!: () => void;
    const recoveryEntered = new Promise<void>((resolve) => {
      enterRecovery = resolve;
    });
    let releaseRecovery!: () => void;
    const recoveryReleased = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    let authorityCloses = 0;
    const selectedDependencies = dependencies(
      persistedEcosystemBuilder(),
      selectedContext,
      projectSource(1),
      {
        beforeDerivationContext: async (signal) => {
          recoverySignal = signal;
          enterRecovery();
          await recoveryReleased;
        },
        close: () => {
          authorityCloses += 1;
        },
      },
    );
    const restarted = await acquireState(selectedProject, selectedDependencies);
    await recoveryEntered;
    const readiness = projectSessionReadinessV1(restarted.state).readiness;
    const dispose = vi
      .spyOn(projectSession, "disposeProjectAuthoringAttemptsV1")
      .mockResolvedValue(Object.freeze([]));
    const historyClose = vi.spyOn(restarted.state.acceptedHistory, "close");
    let editRan = false;
    const edit = restarted.state.useAuthoring(async () => {
      editRan = true;
    });
    let close: Promise<void> | undefined;
    try {
      close = restarted.state.close();
      const outcome = await Promise.race([
        close.then(() => "closed" as const),
        new Promise<"timed-out">((resolve) => {
          setTimeout(() => resolve("timed-out"), 2_000);
        }),
      ]);
      expect(outcome).toBe("closed");
      expect(recoverySignal?.aborted).toBe(true);
      await expect(edit).rejects.toMatchObject({ code: "KST_PROJECT_HOST_OPERATION_FAILED" });
      expect(editRan).toBe(false);
      await expect(readiness.authoringReady).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
      });
      expect(readiness.observe().milestones["authoring-ready"]).toMatchObject({
        state: "held",
        diagnostics: [{ code: "KST_PROJECT_HOST_OPERATION_FAILED" }],
      });
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(authorityCloses).toBe(1);
      expect(historyClose).toHaveBeenCalledTimes(1);
      await expect(restarted.state.close()).resolves.toBeUndefined();
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(authorityCloses).toBe(1);
      expect(historyClose).toHaveBeenCalledTimes(1);
    } finally {
      releaseRecovery();
      await close?.catch(() => undefined);
      historyClose.mockRestore();
      dispose.mockRestore();
      await restarted.lease.close();
    }
  }, 180_000);

  it("cooperatively aborts a blocked accepted recovery before releasing owners", async () => {
    const { project: selectedProject } = await acceptedProject();
    const deliveryHeads: number[] = [];
    let enterRecovery!: () => void;
    const recoveryEntered = new Promise<void>((resolve) => {
      enterRecovery = resolve;
    });
    let lateRecovery = 0;
    let authorityCloses = 0;
    const selectedDependencies = dependencies(
      persistedEcosystemBuilder(),
      context(),
      projectSource(1),
      {
        deliveryHeads,
        recoverAccepted: async (_host, _request, signal) => {
          enterRecovery();
          await waitForAbort(signal);
          lateRecovery += 1;
          throw new Error("blocked recovery continued after cancellation");
        },
        close: () => {
          authorityCloses += 1;
        },
      },
    );
    const restarted = await acquireState(selectedProject, selectedDependencies);
    await recoveryEntered;
    const readiness = projectSessionReadinessV1(restarted.state).readiness;
    const dispose = vi
      .spyOn(projectSession, "disposeProjectAuthoringAttemptsV1")
      .mockResolvedValue(Object.freeze([]));
    const historyClose = vi.spyOn(restarted.state.acceptedHistory, "close");
    let editRan = false;
    const edit = restarted.state.useAuthoring(async () => {
      editRan = true;
    });
    const close = restarted.state.close();
    try {
      await expect(
        Promise.race([
          close.then(() => "closed" as const),
          new Promise<"timed-out">((resolve) => {
            setTimeout(() => resolve("timed-out"), 2_000);
          }),
        ]),
      ).resolves.toBe("closed");
      await expect(edit).rejects.toMatchObject({ code: "KST_PROJECT_HOST_OPERATION_FAILED" });
      await expect(readiness.authoringReady).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
      });
      expect(readiness.observe().milestones["authoring-ready"]).toMatchObject({
        state: "held",
        diagnostics: [{ code: "KST_PROJECT_HOST_OPERATION_FAILED" }],
      });
      expect(editRan).toBe(false);
      expect(lateRecovery).toBe(0);
      expect(deliveryHeads).toEqual([]);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(authorityCloses).toBe(1);
      expect(historyClose).toHaveBeenCalledTimes(1);
      await expect(restarted.state.close()).resolves.toBeUndefined();
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(authorityCloses).toBe(1);
      expect(historyClose).toHaveBeenCalledTimes(1);
    } finally {
      await close.catch(() => undefined);
      historyClose.mockRestore();
      dispose.mockRestore();
      await restarted.lease.close();
    }
  }, 180_000);

  it("cooperatively aborts blocked authority readiness before releasing owners", async () => {
    const { project: selectedProject } = await acceptedProject();
    const deliveryHeads: number[] = [];
    let enterReadiness!: () => void;
    const readinessEntered = new Promise<void>((resolve) => {
      enterReadiness = resolve;
    });
    let releaseReadiness!: () => void;
    const readinessReleased = new Promise<void>((resolve) => {
      releaseReadiness = resolve;
    });
    let lateReadiness = 0;
    let authorityCloses = 0;
    const selectedDependencies = dependencies(
      persistedEcosystemBuilder(),
      context(),
      projectSource(1),
      {
        deliveryHeads,
        authoringReady: async (signal) => {
          enterReadiness();
          await Promise.race([waitForAbort(signal), readinessReleased]);
          lateReadiness += 1;
          return READY_AUTHORITY;
        },
        close: () => {
          authorityCloses += 1;
        },
      },
    );
    const restarted = await acquireState(selectedProject, selectedDependencies);
    await readinessEntered;
    const readiness = projectSessionReadinessV1(restarted.state).readiness;
    const dispose = vi
      .spyOn(projectSession, "disposeProjectAuthoringAttemptsV1")
      .mockResolvedValue(Object.freeze([]));
    const historyClose = vi.spyOn(restarted.state.acceptedHistory, "close");
    let editRan = false;
    const edit = restarted.state.useAuthoring(async () => {
      editRan = true;
    });
    let close: Promise<void> | undefined;
    try {
      close = restarted.state.close();
      await expect(
        Promise.race([
          close.then(() => "closed" as const),
          new Promise<"timed-out">((resolve) => {
            setTimeout(() => resolve("timed-out"), 2_000);
          }),
        ]),
      ).resolves.toBe("closed");
      await expect(edit).rejects.toMatchObject({ code: "KST_PROJECT_HOST_OPERATION_FAILED" });
      await expect(readiness.authoringReady).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
      });
      expect(readiness.observe().milestones["authoring-ready"]).toMatchObject({
        state: "held",
        diagnostics: [{ code: "KST_PROJECT_HOST_OPERATION_FAILED" }],
      });
      expect(editRan).toBe(false);
      expect(lateReadiness).toBe(0);
      expect(deliveryHeads).toEqual([]);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(authorityCloses).toBe(1);
      expect(historyClose).toHaveBeenCalledTimes(1);
      await expect(restarted.state.close()).resolves.toBeUndefined();
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(authorityCloses).toBe(1);
      expect(historyClose).toHaveBeenCalledTimes(1);
    } finally {
      releaseReadiness();
      await close?.catch(() => undefined);
      historyClose.mockRestore();
      dispose.mockRestore();
      await restarted.lease.close();
    }
  }, 180_000);

  it("rejects close after a held engine disposal and still closes authorities", async () => {
    const diagnostic = Object.freeze({
      code: "KST_AUTHORING_COORDINATION_FAILED",
      fault: "system" as const,
      message: "injected attempt disposal hold",
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({}) }),
    });
    const release = Object.freeze({
      kind: "held" as const,
      diagnostics: Object.freeze([diagnostic]),
      work: Object.freeze({}),
    });
    const dispose = vi
      .spyOn(projectSession, "disposeProjectAuthoringAttemptsV1")
      .mockResolvedValue(Object.freeze([release]) as never);
    let authorityCloses = 0;
    const selectedProject = await project();
    const acquired = await acquireState(
      selectedProject,
      dependencies(persistedEcosystemBuilder(), context(), projectSource(1), {
        close: () => {
          authorityCloses += 1;
        },
      }),
    );
    try {
      const close = acquired.state.close();
      const failure = await close.catch((error: unknown) => error);
      expect(failure).toMatchObject({
        cause: {
          name: "FinalAuthoringAttemptDisposalError",
          releases: [release],
          diagnostics: [diagnostic],
        },
      });
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(authorityCloses).toBe(1);
      const retriedFailure = await acquired.state.close().catch((error: unknown) => error);
      expect(retriedFailure).not.toBe(failure);
      expect(retriedFailure).toMatchObject({
        cause: (failure as { readonly cause: unknown }).cause,
      });
      await expect(acquired.state.useAuthoring(async () => undefined)).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
      });
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(authorityCloses).toBe(1);
    } finally {
      dispose.mockRestore();
      await acquired.lease.close();
    }
  });

  it.each(["-journal", "-wal", "-shm"] as const)(
    "refuses an orphan browser %s before fresh admission and releases its writer",
    async (suffix) => {
      const selectedProject = await project(false);
      const historyRoot = join(selectedProject.karstDirectory, "state", "accepted-history");
      // The guest filesystem has no history directory; only the OPFS logical pool retains data.
      const path = join(historyRoot, "history.sqlite");
      const bytes = Uint8Array.of(7, 11, 13);
      const files = new Map([[`${path}${suffix}`, bytes]]);
      const open = vi.fn(() => {
        throw new Error("orphan pool must not open SQLite");
      });
      const releaseWriter = vi.fn(async () => undefined);
      const createFreshOpening = vi.fn(() => {
        throw new Error("orphan pool must not admit a starter");
      });
      const createRecoveryAuthoritiesOpening = vi.fn(() => {
        throw new Error("orphan pool must not acquire authorities");
      });
      const lease = await acquireProjectMutationLease(selectedProject);
      try {
        const opening = createProjectSessionStateOpening({
          admissionRuntime: "native",
          browserHistoryDatabase: async () => ({
            kind: "opfs-sahpool" as const,
            hasFiles: () => files.size !== 0,
            hasFile: (file: string) => files.has(file),
            readFileHead: (file: string, length: number) => {
              const bytes = files.get(file)!;
              return bytes.byteLength < length ? undefined : bytes.slice(0, length);
            },
            open,
            releaseWriter,
          }),
          createFreshOpening,
          createRecoveryAuthoritiesOpening,
        })(selectedProject, lease);
        await expect(opening.open()).rejects.toMatchObject({
          code: "KST_HISTORY_LOCATION_NOT_EMPTY",
          message:
            `KST_HISTORY_LOCATION_NOT_EMPTY: project history at ${historyRoot} holds SQLite ` +
            "journal files but no history.sqlite. Reset starts a fresh project.",
          repair: {
            id: "select-empty-project-history",
            params: {
              requiredSchema: "source-complete-incremental-basis+authored-sites/6",
              action: "select-absent-or-empty-location",
            },
          },
        });
        expect(createFreshOpening).not.toHaveBeenCalled();
        expect(createRecoveryAuthoritiesOpening).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
        expect(releaseWriter).toHaveBeenCalledTimes(1);
        expect([...files]).toEqual([[`${path}${suffix}`, bytes]]);
        expect(
          await readFile(join(selectedProject.karstDirectory, "opening.json"), "utf8"),
        ).toContain('"starter":"empty"');
      } finally {
        await lease.close();
      }
    },
  );

  it("refuses unexpected nonempty history before decoding or mutation", async () => {
    const selectedProject = await project();
    const historyRoot = join(selectedProject.karstDirectory, "state", "accepted-history");
    await mkdir(historyRoot, { recursive: true });
    const sentinel = join(historyRoot, "CURRENT");
    await writeFile(sentinel, "untouched predecessor CURRENT bytes");
    const sibling = join(historyRoot, "predecessor.bin");
    await writeFile(sibling, "untouched predecessor payload");
    const lease = await acquireProjectMutationLease(selectedProject);
    let freshCalls = 0;
    const opening = createProjectSessionStateOpening({
      admissionRuntime: "native",
      createFreshOpening: () => {
        freshCalls += 1;
        throw new Error("unexpected fresh acquisition");
      },
      createRecoveryAuthoritiesOpening: () => {
        throw new Error("unexpected recovery acquisition");
      },
    })(selectedProject, lease);

    const failure = await opening.open().catch((error: unknown) => error);
    expect(isProjectDiagnosticError(failure)).toBe(true);
    expect(failure).toMatchObject({
      code: "KST_HISTORY_LOCATION_NOT_EMPTY",
      message:
        `KST_HISTORY_LOCATION_NOT_EMPTY: project history at ${historyRoot} holds files but no ` +
        "history.sqlite. Reset starts a fresh project.",
      repair: {
        id: "select-empty-project-history",
        params: {
          requiredSchema: "source-complete-incremental-basis+authored-sites/6",
          action: "select-absent-or-empty-location",
        },
      },
    });
    expect(freshCalls).toBe(0);
    expect(await readFile(sentinel, "utf8")).toBe("untouched predecessor CURRENT bytes");
    expect(await readFile(sibling, "utf8")).toBe("untouched predecessor payload");
    await lease.close();
  });

  it("names a history database whose SQLite header is invalid, without changing it", async () => {
    const selectedProject = await project();
    const historyRoot = join(selectedProject.karstDirectory, "state", "accepted-history");
    await mkdir(historyRoot, { recursive: true });
    const databasePath = join(historyRoot, "history.sqlite");
    await writeFile(databasePath, "not a SQLite database");
    const lease = await acquireProjectMutationLease(selectedProject);
    try {
      const opening = createProjectSessionStateOpening({
        admissionRuntime: "native",
        createFreshOpening: () => {
          throw new Error("unexpected fresh acquisition");
        },
        createRecoveryAuthoritiesOpening: () => {
          throw new Error("unexpected recovery acquisition");
        },
      })(selectedProject, lease);
      await expect(opening.open()).rejects.toMatchObject({
        code: "KST_HISTORY_LOCATION_NOT_EMPTY",
        message:
          `KST_HISTORY_LOCATION_NOT_EMPTY: project history at ${historyRoot} holds a ` +
          "history.sqlite whose SQLite header is invalid. Reset starts a fresh project.",
        repair: {
          params: {
            requiredSchema: "source-complete-incremental-basis+authored-sites/6",
            action: "select-absent-or-empty-location",
          },
        },
      });
      expect(await readFile(databasePath, "utf8")).toBe("not a SQLite database");
    } finally {
      await lease.close();
    }
  });

  it.each([
    [
      "schema",
      (database: DatabaseSync) =>
        database.exec("CREATE TABLE unexpected_history_member(value TEXT)"),
    ],
    [
      "metadata",
      (database: DatabaseSync) => database.exec("UPDATE store_meta SET storage_epoch='corrupt/1'"),
    ],
    [
      "current selector",
      (database: DatabaseSync) =>
        database.exec(
          "PRAGMA foreign_keys=OFF; UPDATE store_meta SET current_sequence=99 WHERE singleton=1",
        ),
    ],
  ] as const)(
    "holds selected SQLite %s corruption instead of requesting an empty location",
    async (_kind, corrupt) => {
      const selectedProject = await project();
      const historyRoot = join(selectedProject.karstDirectory, "state", "accepted-history");
      await createFileAcceptedProjectHistory(historyRoot, {
        sessionId: "corrupt-session",
        walEpoch: "corrupt-epoch",
        mode: "offline",
      }).history.close();
      const databasePath = join(historyRoot, "history.sqlite");
      const database = new DatabaseSync(databasePath);
      try {
        corrupt(database);
      } finally {
        database.close();
      }
      const before = sqliteHistoryState(databasePath);
      const lease = await acquireProjectMutationLease(selectedProject);
      let authorityAcquisitions = 0;
      try {
        const opening = createProjectSessionStateOpening({
          admissionRuntime: "native",
          createFreshOpening: () => {
            authorityAcquisitions += 1;
            throw new Error("corrupt selected history attempted fresh acquisition");
          },
          createRecoveryAuthoritiesOpening: () => {
            authorityAcquisitions += 1;
            throw new Error("corrupt selected history attempted recovery acquisition");
          },
        })(selectedProject, lease);
        const failure = await opening.open().catch((error: unknown) => error);
        expect(isProjectDiagnosticError(failure)).toBe(true);
        expect(failure).toMatchObject({
          code: "KST_PROJECT_HOST_OPERATION_FAILED",
          repair: {
            id: "report-system-fault",
            params: { component: "project-foundation", reason: "session-state-failed" },
          },
        });
        expect((failure as { readonly code: string }).code).not.toBe(
          "KST_HISTORY_LOCATION_NOT_EMPTY",
        );
        expect(authorityAcquisitions).toBe(0);
        expect(sqliteHistoryState(databasePath)).toEqual(before);
      } finally {
        await lease.close();
      }
    },
  );

  it.each([
    [
      // User version 13 is the previous format, whose row rules had no `remove-value`.
      "the previous SQLite user_version",
      (database: DatabaseSync) => database.exec("PRAGMA user_version=13"),
      (historyRoot: string) => ({
        code: "KST_HISTORY_LOCATION_NOT_EMPTY",
        message:
          `KST_HISTORY_LOCATION_NOT_EMPTY: project history at ${historyRoot} is format 13; this ` +
          "release reads format 14. Only a release that reads format 13 opens it; back it up, then " +
          "Reset starts a fresh project.",
        repair: {
          id: "select-empty-project-history",
          params: {
            requiredSchema: "source-complete-incremental-basis+authored-sites/6",
            action: "select-absent-or-empty-location",
            reason: "user-version",
            found: 13,
            expected: 14,
          },
        },
      }),
    ],
    [
      "an unknown schema-selection revision",
      (database: DatabaseSync) => {
        const row = database
          .prepare("SELECT accepted_schema_bytes FROM store_meta WHERE singleton=1")
          .get() as { accepted_schema_bytes: Uint8Array };
        const bytes = Uint8Array.from(row.accepted_schema_bytes);
        const domain = new TextEncoder().encode("accepted-history-schema-selection-v6");
        const offset = bytes.findIndex((_, index) =>
          domain.every((byte, inner) => bytes[index + inner] === byte),
        );
        if (offset < 0) throw new Error("schema-selection domain not found");
        bytes[offset + domain.length - 1] = "7".charCodeAt(0);
        database
          .prepare("UPDATE store_meta SET accepted_schema_bytes=? WHERE singleton=1")
          .run(bytes);
      },
      () => ({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        repair: { id: "report-system-fault", params: { reason: "session-state-failed" } },
      }),
    ],
    [
      "an older history schema",
      (database: DatabaseSync) => {
        const row = database
          .prepare("SELECT accepted_schema_bytes FROM store_meta WHERE singleton=1")
          .get() as { accepted_schema_bytes: Uint8Array };
        const bytes = Uint8Array.from(row.accepted_schema_bytes);
        const domain = new TextEncoder().encode("accepted-history-schema-selection-v6");
        const offset = bytes.findIndex((_, index) =>
          domain.every((byte, inner) => bytes[index + inner] === byte),
        );
        // The history tag follows the domain and its codec revision; 5 is the retired schema.
        const tag = offset + domain.length + 1;
        if (offset < 0 || bytes[tag] !== 6) throw new Error("schema-selection history not found");
        bytes[tag] = 5;
        database
          .prepare("UPDATE store_meta SET accepted_schema_bytes=? WHERE singleton=1")
          .run(bytes);
      },
      () => ({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        repair: { id: "report-system-fault", params: { reason: "session-state-failed" } },
      }),
    ],
  ] as const)(
    "refuses history written with %s through its ordinary open failure without changing it",
    async (_kind, rewrite, expected) => {
      const selectedProject = await project();
      const historyRoot = join(selectedProject.karstDirectory, "state", "accepted-history");
      // Closed before the rewrite, so the rewrite's own close checkpoints it into the main file.
      await createFileAcceptedProjectHistory(historyRoot, {
        sessionId: "incompatible-session",
        walEpoch: "incompatible-epoch",
        mode: "offline",
      }).history.close();
      const databasePath = join(historyRoot, "history.sqlite");
      const database = new DatabaseSync(databasePath);
      try {
        rewrite(database);
      } finally {
        database.close();
      }
      const before = await readFile(databasePath);
      const lease = await acquireProjectMutationLease(selectedProject);
      let authorityAcquisitions = 0;
      try {
        const opening = createProjectSessionStateOpening({
          admissionRuntime: "native",
          createFreshOpening: () => {
            authorityAcquisitions += 1;
            throw new Error("incompatible history attempted fresh acquisition");
          },
          createRecoveryAuthoritiesOpening: () => {
            authorityAcquisitions += 1;
            throw new Error("incompatible history attempted recovery acquisition");
          },
        })(selectedProject, lease);
        const failure = await opening.open().catch((error: unknown) => error);
        expect(isProjectDiagnosticError(failure)).toBe(true);
        expect(failure).toMatchObject(expected(historyRoot));
        expect(authorityAcquisitions).toBe(0);
        expect(await readFile(databasePath)).toEqual(before);
      } finally {
        await lease.close();
      }
    },
  );

  it(
    "rolls back a precommit store fault through the session, keeps the opening file and then opens the same empty history",
    { timeout: 120_000 },
    async () => {
      // History-sourced: the opening file must survive the rolled-back commit.
      const selectedProject = await project(false);
      const selectedContext = context(EMPTY_STARTER_ROUTING);
      const selectedDependencies = dependencies(persistedEcosystemBuilder(), selectedContext);
      let injected = 0;
      const create = vi
        .spyOn(SqliteAcceptedHistoryStore, "create")
        .mockImplementation((root, identity) =>
          SqliteAcceptedHistoryStore.createForTest(root, identity, (point) => {
            if (point === "before-commit" && injected++ === 0) {
              throw new Error("injected session precommit rollback");
            }
          }),
        );
      try {
        await expect(acquireState(selectedProject, selectedDependencies)).rejects.toMatchObject({
          code: "KST_PROJECT_HOST_OPERATION_FAILED",
        });
      } finally {
        create.mockRestore();
      }
      expect(injected).toBe(1);
      expect(existsSync(historySourcedOpeningPath(selectedProject))).toBe(true);
      const retained = await openProjectAcceptedHistoryReadOnly(selectedProject);
      expect(retained.currentSelector()).toBeNull();
      await retained.close();

      const retried = await acquireState(selectedProject, selectedDependencies);
      expect(retried.state.acceptedSnapshot().head.seq).toBe(0);
      expect(existsSync(historySourcedOpeningPath(selectedProject))).toBe(false);
      await retried.state.close();
      await retried.lease.close();
    },
  );

  it(
    "refuses an opening whose accepted-history write the browser quota refuses with KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
    { timeout: 120_000 },
    async () => {
      const selectedProject = await project();
      const selectedContext = context();
      const selectedDependencies = dependencies(persistedEcosystemBuilder(), selectedContext);
      let injected = 0;
      const create = vi
        .spyOn(SqliteAcceptedHistoryStore, "create")
        .mockImplementation((root, identity) =>
          SqliteAcceptedHistoryStore.createForTest(root, identity, (point) => {
            if (point === "before-commit" && injected++ === 0) throw new BrowserStorageQuotaError();
          }),
        );
      try {
        const failure = await acquireState(selectedProject, selectedDependencies).catch(
          (error: unknown) => error,
        );
        // The supervisor reads this code from the service process's final stderr line.
        expect(isProjectDiagnosticError(failure)).toBe(true);
        expect(failure).toMatchObject({
          code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
          fault: "user",
          repair: { id: "free-browser-storage", params: { component: "accepted-history" } },
        });
      } finally {
        create.mockRestore();
      }
      expect(injected).toBe(1);
      const retained = await openProjectAcceptedHistoryReadOnly(selectedProject);
      expect(retained.currentSelector()).toBeNull();
      await retained.close();
    },
  );

  it(
    "resolves an after-COMMIT store fault and restarts from the exact durable opening",
    { timeout: 120_000 },
    async () => {
      const selectedProject = await project();
      const selectedDependencies = dependencies(persistedEcosystemBuilder(), context());
      let injected = 0;
      const create = vi
        .spyOn(SqliteAcceptedHistoryStore, "create")
        .mockImplementation((root, identity) =>
          SqliteAcceptedHistoryStore.createForTest(root, identity, (point) => {
            if (point === "after-commit" && injected++ === 0) {
              throw new Error("injected session lost commit response");
            }
          }),
        );
      let first: Awaited<ReturnType<typeof acquireState>>;
      try {
        first = await acquireState(selectedProject, selectedDependencies);
      } finally {
        create.mockRestore();
      }
      expect(injected).toBe(1);
      const accepted = first.state.acceptedSnapshot();
      expect(accepted.head.seq).toBe(0);
      await first.state.close();
      await first.lease.close();

      const restarted = await acquireState(selectedProject, {
        ...selectedDependencies,
        createFreshOpening: () => {
          throw new Error("durable after-COMMIT opening was lost");
        },
      });
      expect(restarted.state.acceptedSnapshot()).toEqual(accepted);
      await restarted.state.close();
      await restarted.lease.close();
    },
  );

  it(
    "opens production recovery past a missing current object and holds its first load",
    { timeout: 120_000 },
    async () => {
      const { project: selectedProject } = await acceptedProject();
      const selectedDependencies = dependencies(persistedEcosystemBuilder(), context());

      const database = new DatabaseSync(
        join(selectedProject.karstDirectory, "state", "accepted-history", "history.sqlite"),
      );
      try {
        // The record object stays (the row names it); the retention tree under it goes.
        const { entry, read } = currentEntry(database);
        const required = read(entry.recordObjectId).roots[0];
        if (required === undefined) throw new Error("current record object has no roots");
        database
          .prepare(
            `DELETE FROM canonical_objects
             WHERE namespace = 'accepted-history-object' AND object_id = ?`,
          )
          .run(required);
      } finally {
        database.close();
      }

      // Recovery selects the current row without reading its closure,
      // so the session opens; the first load of the head material holds the missing object.
      const reopened = await acquireState(selectedProject, selectedDependencies);
      try {
        if (reopened.state.kind !== "ready") throw new Error("expected a ready session");
        expect(
          await reopened.state.acceptedHistory.loadAcceptedRevision(
            reopened.state.acceptedSnapshot().accepted,
          ),
        ).toMatchObject({ kind: "held", diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }] });
      } finally {
        await reopened.state.close();
        await reopened.lease.close();
      }
    },
  );

  it(
    "supersedes an exact pending delivery without acknowledging its predecessor",
    { timeout: 120_000 },
    async () => {
      const selectedProject = await project();
      const selectedContext = context();
      let holdDelivery = true;
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        selectedContext,
        projectSource(1),
        {
          holdDelivery: () => holdDelivery,
          historyMode: "serving",
        },
      );
      let opened = await acquireState(selectedProject, selectedDependencies);
      if (opened.state.opening === null) {
        throw new Error("expected a fresh opening outcome");
      }
      const initial = opened.state.opening.accepted;
      expect(opened.state.opening).toMatchObject({
        accepted: { acceptedRecordId: initial.acceptedRecordId },
        delivery: { sourceSynchronization: { kind: "held" } },
        diagnostics: [
          {
            code: "KST_AUTHORING_COORDINATION_FAILED",
            message: "test delivery is held",
            repair: {
              id: "report-system-fault",
              params: {
                component: "session-composition-test-delivery",
                reason: "injected-hold",
              },
            },
          },
        ],
      });
      expect(opened.state.acceptedHistory.deliveryStatus()).toMatchObject({
        kind: "pending",
        accepted: { acceptedRecordId: initial.acceptedRecordId },
      });
      await opened.state.close();
      await opened.lease.close();

      opened = await acquireState(selectedProject, selectedDependencies);
      expect(opened.state.opening).toBeNull();
      expect(opened.state.acceptedHistory.deliveryStatus()).toMatchObject({
        kind: "pending",
        accepted: { acceptedRecordId: initial.acceptedRecordId },
      });

      expect((await submitValue(opened.state, 2)).kind).toBe("accepted");
      const successor = opened.state.acceptedSnapshot();
      expect(successor.head.seq).toBe(initial.head.seq + 1);
      expect(opened.state.acceptedHistory.deliveryStatus()).toMatchObject({
        kind: "pending",
        accepted: { acceptedRecordId: successor.accepted.acceptedRecordId },
      });

      expect(
        await opened.state.acceptedHistory.completeDelivery({
          acceptedRevisionId: initial.acceptedRevisionId,
          acceptedRecordId: initial.acceptedRecordId,
          deliveryIntentId: hashCanonicalId(
            "pdi4_b3:",
            encoder.encode("stale-final-session-delivery-intent"),
          ),
        }),
      ).toBe(false);
      expect(opened.state.acceptedHistory.deliveryStatus().kind).toBe("pending");

      if (initial.deliveryIntentId === undefined) {
        throw new Error("opening accepted record has no delivery intent");
      }
      expect(
        await opened.state.acceptedHistory.completeDelivery({
          acceptedRevisionId: initial.acceptedRevisionId,
          acceptedRecordId: initial.acceptedRecordId,
          deliveryIntentId: initial.deliveryIntentId,
        }),
      ).toBe(false);
      expect(opened.state.acceptedHistory.deliveryStatus()).toMatchObject({
        kind: "pending",
        accepted: { acceptedRecordId: successor.accepted.acceptedRecordId },
      });
      holdDelivery = false;
      expect((await submitValue(opened.state, 3)).kind).toBe("accepted");
      expect(opened.state.acceptedSnapshot().head.seq).toBe(initial.head.seq + 2);
      expect(opened.state.acceptedHistory.deliveryStatus()).toMatchObject({
        kind: "complete",
        accepted: { acceptedRecordId: opened.state.acceptedSnapshot().accepted.acceptedRecordId },
      });

      await opened.state.close();
      await opened.lease.close();
    },
  );

  it(
    "allows one newer occurrence after an exact permanent delivery refusal",
    { timeout: 120_000 },
    async () => {
      const selectedProject = await project();
      const selectedContext = context();
      const selectedDependencies = dependencies(
        persistedEcosystemBuilder(),
        selectedContext,
        projectSource(1),
        { holdDelivery: () => true, historyMode: "serving" },
      );
      const opened = await acquireState(selectedProject, selectedDependencies);
      try {
        if (opened.state.opening === null) {
          throw new Error("expected a fresh opening outcome");
        }
        const refused = opened.state.opening.accepted;
        if (refused.deliveryIntentId === undefined) {
          throw new Error("opening accepted record has no delivery intent");
        }

        expect(
          await opened.state.acceptedHistory.permitPermanentDeliverySupersession({
            acceptedRevisionId: refused.acceptedRevisionId,
            acceptedRecordId: refused.acceptedRecordId,
            deliveryIntentId: hashCanonicalId(
              "pdi4_b3:",
              encoder.encode("wrong-permanent-refusal-intent"),
            ),
          }),
        ).toBe(false);
        expect(
          await opened.state.acceptedHistory.permitPermanentDeliverySupersession({
            acceptedRevisionId: refused.acceptedRevisionId,
            acceptedRecordId: refused.acceptedRecordId,
            deliveryIntentId: refused.deliveryIntentId,
          }),
        ).toBe(true);
        expect((await submitValue(opened.state, 2)).kind).toBe("accepted");
        const successor = opened.state.acceptedSnapshot();
        expect(successor.head.seq).toBe(refused.head.seq + 1);
        expect(opened.state.acceptedHistory.deliveryStatus()).toMatchObject({
          kind: "pending",
          accepted: { acceptedRecordId: successor.accepted.acceptedRecordId },
        });
        expect(
          await opened.state.acceptedHistory.permitPermanentDeliverySupersession({
            acceptedRevisionId: refused.acceptedRevisionId,
            acceptedRecordId: refused.acceptedRecordId,
            deliveryIntentId: refused.deliveryIntentId,
          }),
        ).toBe(false);
      } finally {
        await opened.state.close();
        await opened.lease.close();
      }
    },
  );

  it("retains user diagnostics and closes authorities when opening source refuses", async () => {
    const selectedProject = await project();
    let closes = 0;
    const source = projectSource(1);
    const invalid = {
      ...source,
      files: source.files.map((file) =>
        file.path === "app/main.tsx"
          ? { ...file, bytes: encoder.encode("export default function App( { return <main>;") }
          : file,
      ),
    };
    const selectedDependencies = dependencies(persistedEcosystemBuilder(), context(), invalid, {
      close: () => {
        closes += 1;
      },
    });
    const lease = await acquireProjectMutationLease(selectedProject);
    try {
      const opening = createProjectSessionStateOpening(selectedDependencies)(
        selectedProject,
        lease,
      );
      const failure = await opening.open().catch((error: unknown) => error);
      expect(isProjectDiagnosticError(failure)).toBe(true);
      expect(failure).toMatchObject({
        code: "KST_PROJECT_BOOTSTRAP_REFUSED",
        fault: "user",
        repair: { id: "fix-project-bootstrap", params: { reason: "gate-refused" } },
      });
      expect((failure as Error).cause).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_PARSE_ERROR",
            fault: "user",
            repair: {
              id: "fix-parse-error",
              params: {
                candidateFile: "app/main.tsx",
                candidateLine: 1,
                candidateColumn: 39,
                candidateStart: 38,
                candidateEnd: 39,
              },
            },
          },
        ],
      });
      const originalMessage = (
        failure as Error & {
          readonly cause: {
            readonly diagnostics: readonly { readonly message: string }[];
          };
        }
      ).cause.diagnostics[0]?.message;
      expect(originalMessage).toBeTruthy();
      expect(failure).toHaveProperty("message", expect.stringContaining(originalMessage));
      expect(closes).toBe(1);
      await lease.close();
      const retained = await openProjectAcceptedHistoryReadOnly(selectedProject);
      expect(retained.currentSelector()).toBeNull();
      await retained.close();
    } finally {
      await lease.close();
    }
  });

  it("closes transferred authorities after a post-acquisition refusal", async () => {
    const selectedProject = await project();
    const historyRoot = join(selectedProject.karstDirectory, "state", "accepted-history");
    createFileAcceptedProjectHistory(historyRoot, {
      sessionId: "retained-session",
      walEpoch: "retained-epoch",
      mode: "offline",
    });
    let closeCalls = 0;
    let rollbackCalls = 0;
    const base = dependencies(persistedEcosystemBuilder(), context(), projectSource(1), {
      close: () => {
        closeCalls += 1;
      },
    });
    const createFreshOpening = base.createFreshOpening!;
    const selectedDependencies: ProjectSessionCompositionDependencies = {
      ...base,
      createFreshOpening: (input) => {
        const acquired = createFreshOpening(input);
        return {
          async open() {
            const fresh = await acquired.open();
            return Object.freeze({
              ...fresh,
              identity: Object.freeze({
                revision: 1 as const,
                sessionId: "different-session",
                walEpoch: "different-epoch",
              }),
            });
          },
          async rollback() {
            rollbackCalls += 1;
            await acquired.rollback();
          },
        };
      },
    };
    const lease = await acquireProjectMutationLease(selectedProject);
    const opening = createProjectSessionStateOpening(selectedDependencies)(selectedProject, lease);

    await expect(opening.open()).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
    });
    expect(closeCalls).toBe(1);
    expect(rollbackCalls).toBe(0);
    await lease.close();
  });
});

// The start opens the service's history before its dependency install and the session opening
// takes it: one SQLite open, one recovery and one full head load per restart.
describe("one history open per restart", () => {
  it("the start's head load and the session opening share one open, one recovery and one load", async () => {
    const { project: selectedProject, accepted } = await acceptedProject();
    const opens = vi.spyOn(SqliteAcceptedHistoryStore, "open");
    const readOnlyOpens = vi.spyOn(SqliteAcceptedHistoryStore, "openReadOnly");
    // `recover` selects the head from this read and nothing else reads it on this path.
    const recoveries = vi.spyOn(SqliteAcceptedHistoryStore.prototype, "readCurrentSnapshot");
    // A full load retains its material under this key; a later load of it touches the entry.
    const headKey = `accepted-material\0${accepted.acceptedRevisionId}\0${accepted.acceptedRecordId}`;
    const retains = vi.spyOn(SqliteAcceptedHistoryStore.prototype, "retainVerifiedDecodedView");
    const touches = vi.spyOn(SqliteAcceptedHistoryStore.prototype, "touchVerifiedDecodedView");
    // A load whose material is retained reads no row.
    const rowReads = vi.spyOn(SqliteAcceptedHistoryStore.prototype, "readEntryBySelector");
    const lease = await acquireProjectMutationLease(selectedProject);
    try {
      const history = await openProjectServiceHistory(selectedProject);
      const files = (await history.loadHeadDependencyFiles())?.files;
      expect(files).toEqual([]);
      const state = await createProjectSessionStateOpening({
        ...dependencies(persistedEcosystemBuilder(), context(), projectSource(1)),
        openedHistory: history,
      })(selectedProject, lease).open();
      try {
        if (state.kind !== "ready") throw new Error("expected ready state");
        expect(state.acceptedHistory.accepted()?.acceptedRecordId).toBe(accepted.acceptedRecordId);
        expect(opens).toHaveBeenCalledTimes(1);
        expect(readOnlyOpens).not.toHaveBeenCalled();
        expect(recoveries).toHaveBeenCalledTimes(1);
        // The session owns the history now: the start's handle neither loads nor closes it.
        await expect(history.loadHeadDependencyFiles()).rejects.toThrow(TypeError);
        await history.close();
        const loaded = await state.acceptedHistory.loadAcceptedRevision(accepted);
        if (loaded.kind !== "loaded") throw new Error("expected the head to load");
        // The session's load is the start's material, not a second read of the closure.
        expect(loaded.material.source.dependencies).toBe(files);
        expect(retains.mock.calls.filter(([view]) => view.key === headKey)).toHaveLength(1);
        expect(touches.mock.calls.filter(([key]) => key === headKey).length).toBeGreaterThan(0);
        expect(
          rowReads.mock.calls.filter(
            ([selector]) => selector.acceptedRecordId === accepted.acceptedRecordId,
          ),
        ).toHaveLength(1);
      } finally {
        await state.close();
      }
    } finally {
      opens.mockRestore();
      readOnlyOpens.mockRestore();
      recoveries.mockRestore();
      retains.mockRestore();
      touches.mockRestore();
      rowReads.mockRestore();
      await lease.close();
    }
  }, 180_000);

  it("the created history stores the start's derivation; the start's head files carry their content ids", async () => {
    const selectedProject = await project();
    const manifest = Object.freeze({
      path: "package.json",
      kind: "dependency" as const,
      bytes: encoder.encode('{"name":"app","dependencies":{}}\n'),
    });
    const source = Object.freeze({ ...projectSource(1), dependencies: Object.freeze([manifest]) });
    const base = dependencies(persistedEcosystemBuilder(), context(), source);
    // The start had no history to store its dependency derivation; the created history holds it.
    const derivation = encoder.encode('{"derived":true}');
    const opened = await acquireState(selectedProject, {
      ...base,
      createFreshOpening: (input) => {
        const acquired = base.createFreshOpening!(input);
        return {
          ...acquired,
          open: async () =>
            Object.freeze({
              ...(await acquired.open()),
              dependencyDerivation: Object.freeze({ identity: "b3:start", bytes: derivation }),
            }),
        };
      },
    });
    expect(opened.state.acceptedHistory.readDependencyDerivation("b3:start")).toEqual({
      kind: "loaded",
      bytes: derivation,
    });
    await opened.state.close();
    await opened.lease.close();
    const lease = await acquireProjectMutationLease(selectedProject);
    try {
      const history = await openProjectServiceHistory(selectedProject);
      try {
        const head = await history.loadHeadDependencyFiles();
        expect(head?.files).toEqual([manifest]);
        expect(head?.contentIds).toEqual(
          new Map([["package.json", await projectSourceContentId(manifest.bytes)]]),
        );
      } finally {
        await history.close();
      }
    } finally {
      await lease.close();
    }
  }, 180_000);

  it("a start refused after its history open closes the history and releases the lease", async () => {
    const { project: selectedProject } = await acceptedProject();
    const opens = vi.spyOn(SqliteAcceptedHistoryStore, "open");
    const closes = vi.spyOn(SqliteAcceptedHistoryStore.prototype, "close");
    try {
      // The project has no dependency files, so the start's install refuses after the history
      // opened and its head loaded, before the service opens.
      await expect(
        startNodeProjectService(
          selectedProject,
          {},
          {
            clientTransform: "in-process",
            observeDependencyChanges: { runManager: async () => undefined },
          },
        ),
      ).rejects.toMatchObject({ code: "KST_DEPENDENCY_NOT_INSTALLED" });
      expect(opens).toHaveBeenCalledTimes(1);
      const opened = opens.mock.results[0]!.value as SqliteAcceptedHistoryStore;
      expect(closes.mock.contexts).toContain(opened);
    } finally {
      opens.mockRestore();
      closes.mockRestore();
    }
    // The lease is free, and the closed history opens again.
    const lease = await acquireProjectMutationLease(selectedProject);
    try {
      const history = await openProjectServiceHistory(selectedProject);
      await history.close();
    } finally {
      await lease.close();
    }
  }, 180_000);

  it("a start whose history close fails keeps the lease and reports both failures (KST_PROJECT_HOST_OPERATION_FAILED)", async () => {
    const { project: selectedProject } = await acceptedProject();
    const closeStore = SqliteAcceptedHistoryStore.prototype.close;
    const closeFailure = new Error("injected history close failure");
    const closes = vi
      .spyOn(SqliteAcceptedHistoryStore.prototype, "close")
      .mockImplementationOnce(() => {
        throw closeFailure;
      });
    let refused: unknown;
    let unclosed: SqliteAcceptedHistoryStore | undefined;
    try {
      // The install refuses (KST_DEPENDENCY_NOT_INSTALLED) before the service owns the lease; the close then fails.
      await startNodeProjectService(
        selectedProject,
        {},
        {
          clientTransform: "in-process",
          observeDependencyChanges: { runManager: async () => undefined },
        },
      ).catch((error: unknown) => {
        refused = error;
      });
      unclosed = closes.mock.contexts[0] as SqliteAcceptedHistoryStore;
    } finally {
      closes.mockRestore();
    }
    expect(refused).toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      repair: { params: { reason: "session-state-failed" } },
    });
    expect((refused as Error).message).toContain("mutation lease retained");
    expect(((refused as Error).cause as AggregateError).errors).toEqual([
      expect.objectContaining({ code: "KST_DEPENDENCY_NOT_INSTALLED" }),
      closeFailure,
    ]);
    // The history is not proven closed, so the start kept the lease.
    await expect(acquireProjectMutationLease(selectedProject)).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    // Close the store the failed close left open. The kept lease lasts until this worker exits;
    // its claims directories are made writable again so the project folder can be removed.
    closeStore.call(unclosed);
    const claims = join(selectedProject.karstDirectory, "claims");
    await chmod(claims, 0o700);
    for (const entry of await readdir(claims))
      if (entry.startsWith(".")) await chmod(join(claims, entry), 0o700).catch(() => undefined);
  }, 180_000);

  it.each([
    {
      name: "a runtime refused before its session opens",
      // The runtime's first directory step refuses, after the service took the lease.
      prepare: async (selected: ValidatedProjectRoot) => {
        await rm(join(selected.karstDirectory, "tmp"), { recursive: true, force: true });
        await writeFile(join(selected.karstDirectory, "tmp"), "not a directory");
        return selected;
      },
      refusal: "project tmp directory is not an exact directory",
    },
    {
      name: "a root revalidation refused before the service's opening exists",
      prepare: async (selected: ValidatedProjectRoot) => ({
        ...selected,
        controlSocketPath: join(selected.socketsDirectory, "other.sock"),
      }),
      refusal: "supplied validated project root does not match exact revalidation",
    },
  ])(
    "$name closes the history before the lease release",
    async ({ prepare, refusal }) => {
      const { project: selectedProject } = await acceptedProject();
      const started = await prepare(selectedProject);
      const projectDependencies = await installTestDependencies(selectedProject.root);
      const leasePath = projectIpcPaths(selectedProject).mutationSocketPath;
      const closeStore = SqliteAcceptedHistoryStore.prototype.close;
      const opens = vi.spyOn(SqliteAcceptedHistoryStore, "open");
      const leaseHeldAtClose: boolean[] = [];
      const closes = vi
        .spyOn(SqliteAcceptedHistoryStore.prototype, "close")
        .mockImplementation(function (this: SqliteAcceptedHistoryStore) {
          leaseHeldAtClose.push(existsSync(leasePath));
          return closeStore.call(this);
        });
      try {
        await expect(
          startNodeProjectService(
            started,
            {},
            {
              clientTransform: "in-process",
              projectDependencies,
              ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
            },
          ),
        ).rejects.toThrow(refusal);
        expect(opens).toHaveBeenCalledTimes(1);
        expect(closes.mock.contexts).toContain(opens.mock.results[0]!.value);
        expect(leaseHeldAtClose).toEqual([true]);
      } finally {
        opens.mockRestore();
        closes.mockRestore();
      }
      expect(existsSync(leasePath)).toBe(false);
    },
    180_000,
  );

  it("a head missing an artifact refuses the start with KST_HISTORY_INTEGRITY_FAILED naming it, before the install", async () => {
    const { project: selectedProject } = await acceptedProject();
    const database = new DatabaseSync(
      join(selectedProject.karstDirectory, "state", "accepted-history", "history.sqlite"),
    );
    let required: Set<string>;
    try {
      const { entry } = currentEntry(database);
      if (entry.deliveryIntent === undefined) throw new Error("the head has no delivery intent");
      // The WAL names the intent's root object; its id lists are retained chunk objects.
      const chunks = new Map<string, Uint8Array>();
      for (const row of database
        .prepare(
          `SELECT object_id, bytes FROM canonical_objects
           WHERE namespace = 'accepted-history-object' AND codec = 'accepted-history-object/1'`,
        )
        .all() as { object_id: string; bytes: Uint8Array }[]) {
        const object = decodeAcceptedHistoryObject(row.object_id, new Uint8Array(row.bytes));
        if (object.kind === "delivery-intent-chunk")
          chunks.set(hashCanonicalId("b3:", object.bytes), object.bytes);
      }
      const intent = expandProjectDeliveryIntentRootV4(entry.deliveryIntent, (id) =>
        chunks.get(id),
      );
      required = new Set(
        [
          intent.serverArtifactId,
          intent.browserShellRuntimeId,
          intent.servingContractId,
          ...(intent.debugArtifactIds ?? []),
          ...(intent.serverPieceIds ?? []),
          ...(intent.libraryModuleIds ?? []),
          ...(intent.publicationPieceIds ?? []),
          intent.ecosystem?.ecosystemCandidateDigest,
          intent.ecosystem?.baseClientLibraryHash,
          intent.ecosystem?.ecosystemModuleHash,
        ].filter((id): id is string => typeof id === "string"),
      );
      expect(
        database.prepare(`DELETE FROM canonical_objects WHERE namespace = 'artifact-piece'`).run()
          .changes,
      ).toBeGreaterThan(0);
    } finally {
      database.close();
    }
    const runManager = vi.fn(async () => undefined);
    let refused: unknown;
    try {
      await startNodeProjectService(
        selectedProject,
        {},
        { clientTransform: "in-process", observeDependencyChanges: { runManager } },
      );
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      code: "KST_HISTORY_INTEGRITY_FAILED",
      repair: { params: { reason: "missing-closure", artifactId: expect.any(String) } },
    });
    expect(required).toContain(
      (refused as { repair: { params: { artifactId: string } } }).repair.params.artifactId,
    );
    expect(runManager).not.toHaveBeenCalled();
  }, 180_000);
});

// Real history-sourced fresh openings: the starter is prepared, gated and
// committed exactly as in folder mode, on this file's checker authority with a stub delivery.
// Refusal and source-mode cases stay in history-sourced-opening.test.ts; the strict precommit
// rollback that keeps the opening file is the session precommit case above.
describe("history-sourced fresh opening", () => {
  async function authoritySet(): Promise<FinalProjectSessionAuthoritySet> {
    const solidCatalog = SolidCatalogSurface.open();
    let acceptedHistory:
      | Parameters<FinalProjectSessionAuthoritySet["bindRuntime"]>[0]["acceptedHistory"]
      | undefined;
    const delivery: FinalAuthoringDeliveryPortV1 = Object.freeze({
      async deliver(accepted: AcceptedProjectRevisionV3) {
        if (
          accepted.deliveryIntentId !== undefined &&
          (acceptedHistory === undefined ||
            !(await acceptedHistory.completeDelivery({
              acceptedRevisionId: accepted.acceptedRevisionId,
              acceptedRecordId: accepted.acceptedRecordId,
              deliveryIntentId: accepted.deliveryIntentId,
            })))
        ) {
          throw new TypeError("test delivery did not complete its exact accepted occurrence");
        }
        return Object.freeze({
          sourceSynchronization: Object.freeze({
            kind: "synchronized" as const,
            acceptedHead: accepted.head,
          }),
          application: Object.freeze({ kind: "inactive" as const }),
          servedPromotion: Object.freeze({ kind: "none" as const }),
        });
      },
    });
    return Object.freeze<FinalProjectSessionAuthoritySet>({
      host: Object.freeze({
        authorities: Object.freeze({
          tenantId: "history-sourced-test",
          clientEcosystemBuilder: await persistedEcosystemBuilder(),
          solidCatalog,
          createCheckerBackend: checkerFactory,
        }),
        producers: Object.freeze({
          projectId: "history-sourced-test",
          activationId: hashCanonicalId("b3:", encoder.encode("history-sourced-activation")),
          linkedProfile: BOUNDED_SERVER_NF_PROFILE,
          preferredModule: DEFAULT_KARST_ENTRY_MODULE,
          clientPorts: Object.freeze({
            publish: async (modules: readonly { readonly hash: string }[]) =>
              Object.freeze({
                imageId: asReleaseImageId(
                  hashCanonicalId(
                    "b3:",
                    encoder.encode(modules.map((module) => module.hash).join("\0")),
                  ),
                ),
              }),
          }),
        }),
        style: Object.freeze({
          candidateDiscovery: "nf" as const,
          provenance: Object.freeze({
            origin: "session" as const,
            generationTier: "workspace-author" as const,
          }),
          // The starter imports Tailwind and tw-animate-css, which only the
          // installed authority admits.
          native: installedStyleCompileAuthority(installed),
          admitted: installedColdStyleAdmittedAuthority(installed).manifest,
          catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
        }),
        policy: Object.freeze({
          revision: 1 as const,
          gateRuleEpoch: "history-sourced-policy/1",
          policyContextId: hashCanonicalId("b3:", encoder.encode("history-sourced-policy")),
          evaluate: () => Object.freeze({ outcome: "allow" as const }),
        }),
        delivery: Object.freeze({
          publication: Object.freeze({
            async build(input: Parameters<FinalProjectPublicationBuilderV2["build"]>[0]) {
              const browserShellRuntime = artifact("history-sourced-browser-shell");
              const servingContract = artifact("history-sourced-serving-contract");
              const serverPieces = acceptedServerArtifactPiecesOf(input.serverArtifact.bytes);
              return Object.freeze({
                intent: Object.freeze({
                  revision: 4 as const,
                  head: input.occurrence.head,
                  sourceManifestId: input.occurrence.sourceManifestId,
                  projectAssetManifestId: input.occurrence.projectAssetManifestId,
                  normalizedProjectRevisionId: input.occurrence.normalizedProjectRevisionId,
                  sourceTarget: input.sourceTarget,
                  content: Object.freeze({
                    kind: "install-required" as const,
                    expectedWorkspaceRevision: input.expectedWorkspaceRevision,
                  }),
                  clientArtifactId: input.clientPublication.compilerExecutionId,
                  serverArtifactId: input.serverArtifact.id,
                  serverPieceIds: Object.freeze(serverPieces.map((piece) => piece.id).sort()),
                  ...(input.prepared.ecosystem === undefined
                    ? {}
                    : { ecosystem: input.prepared.ecosystem }),
                  ...(input.style === null
                    ? {}
                    : {
                        style: Object.freeze({
                          acceptedStyleStateId: input.style.binding.acceptedStyleStateId,
                          styleArtifactId: input.style.binding.artifactId,
                        }),
                      }),
                  browserShellRuntimeId: browserShellRuntime.id,
                  servingContractId: servingContract.id,
                }),
                artifacts: Object.freeze([
                  input.serverArtifact,
                  ...serverPieces,
                  ...input.ecosystemArtifacts,
                  browserShellRuntime,
                  servingContract,
                ]),
              });
            },
          }),
          workspacePrecondition: () => Object.freeze({ kind: "absent" as const }),
        }),
      }),
      invocation: Object.freeze({
        derivationContext: async () => selectedContext,
        delivery,
      }),
      async bindRuntime({ acceptedHistory: selected }) {
        acceptedHistory = selected;
      },
      close: async () => undefined,
    });
  }

  let selectedContext: ResolvedDerivationContextV1;
  beforeAll(() => {
    // `historySourcedProject` configures the empty starter's routing; the context carries it too.
    selectedContext = context(EMPTY_STARTER_ROUTING);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  type OpeningContent = Pick<FreshFinalProjectSessionOpening["opening"], "source" | "assets">;

  /** A history-sourced opening, as the runtime builds it from its opening file. */
  const fromStarter = (opening: ProjectOpening | undefined): Promise<OpeningContent> => {
    if (opening === undefined) throw new Error("history-sourced opening received no opening file");
    return Promise.resolve(projectOpeningContent(opening));
  };

  /** A folder-sourced opening, as the runtime captures it. */
  const fromFolder = (selected: ValidatedProjectRoot) => async (): Promise<OpeningContent> => {
    const stores = await openProjectSourceStores(selected);
    try {
      const captured = await captureProjectWorkspace(selected, stores);
      return { source: captured.source, assets: captured.assets };
    } finally {
      await stores.close();
    }
  };

  function freshDependencies(
    content: (opening: ProjectOpening | undefined) => Promise<OpeningContent>,
    starters: (string | undefined)[] = [],
  ): ProjectSessionCompositionDependencies {
    return Object.freeze<ProjectSessionCompositionDependencies>({
      admissionRuntime: "native",
      createFreshOpening: ({ historyIdentity, opening: openingFile }) => ({
        async open() {
          starters.push(openingFile?.starter);
          const opening = await content(openingFile);
          return Object.freeze({
            identity:
              historyIdentity ??
              Object.freeze({
                revision: 1 as const,
                sessionId: "history-sourced-session",
                walEpoch: "history-sourced-epoch",
              }),
            historyMode: "serving" as const,
            opening: Object.freeze({
              kind: "project-opening" as const,
              source: opening.source,
              assets: opening.assets,
              derivationContext: selectedContext,
            }),
            authorities: await authoritySet(),
          });
        },
        rollback: async () => undefined,
      }),
      createRecoveryAuthoritiesOpening: () => ({
        open: authoritySet,
        rollback: async () => undefined,
      }),
    });
  }

  async function close(opened: {
    readonly state: ReadyProjectSessionState;
    readonly lease: ProjectMutationLease;
  }) {
    await opened.state.close();
    await opened.lease.close();
  }

  function starterText(starter: string, path: string): string {
    const file = readStarter(starter, CHECKOUT_STARTERS).files.find((entry) => entry.path === path);
    if (file === undefined) throw new Error(`starter ${starter} has no ${path}`);
    return file.content;
  }

  // Only `empty`, the minimal starter: `ui-demo` imports catalog components that this fixture's stub catalog lacks.
  it(
    "opens the empty starter without src/ or public/ and matches its folder-sourced opening",
    { timeout: 120_000 },
    async () => {
      const starter = "empty";
      const historySourced = await historySourcedProject(false);
      await writeHistorySourcedOpening(historySourced, starter);
      const starters: (string | undefined)[] = [];
      const opened = await acquireState(historySourced, freshDependencies(fromStarter, starters));
      const fromHistory = opened.state.acceptedHistory.accepted();
      if (fromHistory === null) throw new Error("history-sourced opening accepted nothing");
      expect(starters).toEqual([starter]);
      expect(fromHistory.head.seq).toBe(0);
      expect(existsSync(join(historySourced.root, "src"))).toBe(false);
      expect(existsSync(join(historySourced.root, "public"))).toBe(false);
      expect(existsSync(historySourcedOpeningPath(historySourced))).toBe(false);
      const loaded = await opened.state.acceptedHistory.loadAcceptedRevision(fromHistory);
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      expect(
        loaded.material.source.files.map((file) => [file.path, decoder.decode(file.bytes)]),
      ).toEqual(
        readStarter(starter, CHECKOUT_STARTERS).files.map((file) => [file.path, file.content]),
      );
      await close(opened);

      // The same starter as `karst create` lays it out in a folder.
      const folderSourced = await historySourcedProject(true);
      await mkdir(join(folderSourced.root, "src"), { recursive: true });
      await mkdir(join(folderSourced.root, "public"), { recursive: true });
      const laidOut = readStarter(starter, CHECKOUT_STARTERS);
      for (const file of laidOut.files) {
        await mkdir(dirname(join(folderSourced.root, file.path)), { recursive: true });
        await writeFile(join(folderSourced.root, file.path), starterText(starter, file.path));
      }
      for (const asset of laidOut.assets) {
        await mkdir(dirname(join(folderSourced.root, asset.path)), { recursive: true });
        await writeFile(join(folderSourced.root, asset.path), asset.bytes);
      }
      await writeFile(join(folderSourced.root, "public/.gitkeep"), "");
      const folder = await acquireState(
        folderSourced,
        freshDependencies(fromFolder(folderSourced)),
      );
      const fromFolderHead = folder.state.acceptedHistory.accepted();
      await close(folder);
      if (fromFolderHead === null) throw new Error("folder-sourced opening accepted nothing");
      const identities = (accepted: AcceptedProjectRevisionV3) => ({
        acceptedRevisionId: accepted.acceptedRevisionId,
        projectId: accepted.head.projectId,
        sourceManifestId: accepted.sourceManifestId,
        projectAssetManifestId: accepted.projectAssetManifestId,
        derivedManifestId: accepted.derivedManifestId,
        normalizedProjectRevisionId: accepted.normalizedProjectRevisionId,
        derivationAuthority: accepted.derivationAuthority,
        styleRoot: accepted.styleRoot,
      });
      expect(identities(fromHistory)).toEqual(identities(fromFolderHead));
    },
  );

  // The empty starter's sources (this fixture's context carries its routing) with the fixture
  // starter's PNG, so only the asset differs from the case above.
  it(
    "opens a starter's public/ asset from its opening, as a folder capture of the same starter does",
    { timeout: 120_000 },
    async () => {
      const assets = readStarter("asset-starter", STARTER_FIXTURES).assets;
      const starter = { ...readStarter("empty", CHECKOUT_STARTERS), assets };
      const historySourced = await historySourcedProject(false);
      await mkdir(historySourced.karstDirectory, { recursive: true });
      await writeFile(historySourcedOpeningPath(historySourced), starterOpeningText(starter));
      const opened = await acquireState(historySourced, freshDependencies(fromStarter));
      const fromHistory = opened.state.acceptedHistory.accepted();
      if (fromHistory === null) throw new Error("history-sourced opening accepted nothing");
      const loaded = await opened.state.acceptedHistory.loadAcceptedRevision(fromHistory);
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      expect(
        loaded.material.assets.assets.map((asset) => [asset.path, new Uint8Array(asset.bytes)]),
      ).toEqual([["public/logo.png", assets[0]!.bytes]]);
      expect(existsSync(join(historySourced.root, "public"))).toBe(false);
      await close(opened);

      const folderSourced = await historySourcedProject(true);
      for (const file of [
        ...starter.files.map((entry) => ({ path: entry.path, bytes: entry.content })),
        ...assets,
      ]) {
        await mkdir(dirname(join(folderSourced.root, file.path)), { recursive: true });
        await writeFile(join(folderSourced.root, file.path), file.bytes);
      }
      const folder = await acquireState(
        folderSourced,
        freshDependencies(fromFolder(folderSourced)),
      );
      const fromFolderHead = folder.state.acceptedHistory.accepted();
      await close(folder);
      expect(fromFolderHead?.projectAssetManifestId).toBe(fromHistory.projectAssetManifestId);
      expect(fromFolderHead?.acceptedRevisionId).toBe(fromHistory.acceptedRevisionId);
    },
  );

  it(
    "removes the opening file once the opening commits, and ignores it once history exists",
    { timeout: 120_000 },
    async () => {
      const selected = await historySourcedProject(false);
      await writeHistorySourcedOpening(selected, "empty");
      const opened = await acquireState(selected, freshDependencies(fromStarter));
      const accepted = opened.state.acceptedHistory.accepted();
      expect(accepted).not.toBeNull();
      expect(existsSync(historySourcedOpeningPath(selected))).toBe(false);
      await close(opened);

      // A marker that reappears (the karstbox image rewrites it) is ignored once history exists.
      await writeHistorySourcedOpening(selected, "empty");
      const restarted = await acquireState(selected, {
        ...freshDependencies(fromStarter),
        createFreshOpening: () => {
          throw new Error("non-empty history attempted a fresh opening");
        },
      });
      expect(restarted.state.acceptedHistory.accepted()).toEqual(accepted);
      expect(restarted.state.opening).toBeNull();
      expect(existsSync(historySourcedOpeningPath(selected))).toBe(true);
      await close(restarted);
    },
  );

  it("keeps the opening file when the opening's COMMIT fails", { timeout: 120_000 }, async () => {
    const selected = await historySourcedProject(false);
    await writeHistorySourcedOpening(selected, "empty");
    let injected = 0;
    const create = vi
      .spyOn(SqliteAcceptedHistoryStore, "create")
      .mockImplementation((root, identity) =>
        SqliteAcceptedHistoryStore.createForTest(root, identity, (point) => {
          if (point === "before-commit" && injected++ === 0) {
            throw new Error("injected opening COMMIT failure");
          }
        }),
      );
    try {
      await expect(acquireState(selected, freshDependencies(fromStarter))).rejects.toThrow();
    } finally {
      create.mockRestore();
    }
    expect(injected).toBe(1);
    expect(existsSync(historySourcedOpeningPath(selected))).toBe(true);

    const starters: (string | undefined)[] = [];
    const retried = await acquireState(selected, freshDependencies(fromStarter, starters));
    expect(starters).toEqual(["empty"]);
    expect(retried.state.acceptedSnapshot().head.seq).toBe(0);
    expect(existsSync(historySourcedOpeningPath(selected))).toBe(false);
    await close(retried);
  });
});
