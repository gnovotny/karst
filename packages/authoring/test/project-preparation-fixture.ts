/**
 * Shared preparation fixtures: derivation contexts, project sources, owner producers, the style
 * provider, and the installed checker selection authority.
 */
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "@karst/style-engine/catalog-style-contract";
import { afterAll, beforeAll, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import {
  NO_ROUTE_DIRECTORY_V1,
  nativeRouteProjectionV1,
  sourceContentHash,
} from "@karst/nf-transform";
import { admittedNfClaimOwnerV1 } from "@karst/nf-interpreter";
import { coldAdmit, hostCompose } from "../../nf-interpreter/test/record/cold-link";
import { analyzeLinkedModuleFacts, projectRecordEffectsByUnit } from "@karst/nf-effects";
import {
  buildDeclIndex,
  declarationLocalNames,
  importTargetOf,
  isImportStatement,
  moduleStatements,
  type NfExecutionProfile,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { ImportDecl, NamespaceImportDecl } from "@karst/nf-core/nodes";
import {
  admitCanonicalProjectSourceDelta,
  admitCompleteCanonicalProjectSource,
  sourceCompleteAcceptedTransitionV3,
  asReleaseImageId,
  buildCanonicalProjectSource,
  clientModuleUrl,
  ecosystemLibraryIdsHeader,
  libraryLinkExports,
  libraryLinkLine,
  libraryLinkPreloadLine,
  type CanonicalProjectSourceDeltaV1,
  type CompleteCanonicalProjectSourceV1,
  type FinalProjectHeadRefV2,
} from "@karst/atlas";
import ts from "@typescript/typescript6";
import { isReservedCapabilitySpecifier } from "@karst/nf-transform/project";
import {
  createColdStyleProvider,
  type ColdStyleAcceptedLoadAttempt,
  type ColdStyleProvider,
  type ColdStyleProviderOptions,
} from "@karst/style-engine/cold-style-provider";
import {
  createPinnedColdStyleRuntime,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "@karst/style-engine/cold-style-runtime";
import {
  resolveClientEntry,
  type EcosystemBundleBuilder,
} from "@karst/client-compiler/session-compile";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import { ecosystemSpecifiers } from "../../client-compiler/src/compile/ecosystem-specifiers.js";
import { frozenEcosystemModuleFixture } from "../../client-compiler/test/frozen-client-library-fixture.js";

import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import {
  nativeFactsViewOfV1,
  retainedCurrentOwnerFactsV1,
  type ColdFactSnapshot,
} from "../src/project-revision-preparer.js";
import type {
  AcceptedProjectRevisionV3,
  ResolvedDerivationContextV1,
} from "../src/project-revision-values.js";
import type { ColdAcceptedMaterial } from "../src/project-revision-preparer.js";
import {
  clientRevisionClaimOwnerV1,
  clientRevisionRequestedEcosystemSpecifiersV1,
  compileClientRevisionClaimPartitionV1,
  compileRevisionImage,
  transitionClientRevisionClaimOwnerV1,
} from "../src/client-revision.js";
import {
  serverOperationClaimOwnerFromArtifactV1,
  serverOperationPartitionAuthorityV1,
  serverOperationProgramIdV1,
} from "../src/server-operation-artifact.js";
import { projectExecutableProjectionV1 } from "../src/project-executable-projection.js";
import {
  nativeServerCallTargetsV1,
  nativeTargetModulesAtV1,
} from "../src/native-owner-evidence.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences.js";
import { admitNativeSolidDataCompileWitness } from "../src/native-router-query-census.js";
import {
  deriveNativeRouterTreeFromWitness,
  nativeRouterWitnessOwnerKindV1,
} from "../src/native-router-tree.js";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact.js";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish.js";
import { deriveColdSemanticProject, deriveProject } from "../src/project-derive.js";
import { createProjectColdStyleProvider } from "../src/project-cold-style-provider.js";
import {
  type ColdPreparationOwnerAttemptV1,
  type ColdPreparationOwnerCompileAttemptV1,
  type ColdPreparationOwnerProviderV1,
  type ColdPreparationRecoveryAuthorityV1,
  type PreparedOwnerCompilerInputsV1,
} from "../src/project-revision-preparer-join.js";
import { type AcceptedProjectHistoryWorkReport } from "../src/accepted-project-history/history.js";
import { createProjectAuthoring } from "../src/project-authoring.js";
import { createProjectAuthoringSessionFifo } from "../src/project-authoring-session.js";
import type { NativeReconciliationRequest } from "../src/project-authoring-input.js";
import { savedWorkspaceContentIdV2 } from "../src/project-preparation-foundation.js";
import { createT3fColdStyleCorpusProvider } from "../src/project-cold-style-corpus.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { createInstalledCheckerSelectionOwnerV1 } from "../../project-service/src/installed-checker-selection.js";
import { ecosystemGraphIdentity } from "../../project-service/src/project-dependencies.js";
import {
  installTestDependencies,
  installTestReleasePackages,
} from "../../project-service/test/project-dependencies-fixture.js";

export const E = new TextEncoder();

export const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
);
let installedRoot = "";
let installedDependencies: Awaited<ReturnType<typeof installTestDependencies>>;
const checkerOwners: ReturnType<typeof createInstalledCheckerSelectionOwnerV1>[] = [];

/** Registers the installed checker catalog authority that `checkerSelectionOwner` selects from. */
export function useInstalledCheckerFixture(): void {
  beforeAll(async () => {
    installedRoot = mkdtempSync(join(tmpdir(), "karst-cold-gate-checker-"));
    await installTestReleasePackages(installedRoot);
    installedDependencies = await installTestDependencies(installedRoot);
  }, 120_000);

  afterAll(async () => {
    await Promise.all(checkerOwners.splice(0).map((owner) => owner.close()));
    if (installedRoot.length > 0) rmSync(installedRoot, { recursive: true, force: true });
  });
}

export function checkerSelectionOwner() {
  if (installedDependencies === undefined || installedRoot.length === 0) {
    throw new TypeError("installed checker fixture is not initialized");
  }
  const owner = createInstalledCheckerSelectionOwnerV1(
    installedDependencies,
    Object.freeze({ topicNames: Object.freeze([]) }),
    { checker: "tsrs" },
  );
  checkerOwners.push(owner);
  return owner;
}

export function checkerBackendSelector() {
  return checkerSelectionOwner().backendSelector;
}

export function selectedCheckerContext(
  owner: ReturnType<typeof createInstalledCheckerSelectionOwnerV1>,
): ResolvedDerivationContextV1 {
  return owner.select(context()).context;
}

export const EMPTY_T5C_HISTORY_WORK = Object.freeze({
  sourceBlobsRead: 0,
  sourceBlobsHashed: 0,
  sourceBlobsWritten: 0,
  sourceManifestNodesRead: 0,
  sourceManifestNodesWritten: 0,
  assetBlobsRead: 0,
  assetBlobsWritten: 0,
  assetManifestNodesRead: 0,
  assetManifestNodesWritten: 0,
  normalizedTreeNodesRead: 0,
  normalizedTreeNodesWritten: 0,
  nodesRead: 0,
  nodesReused: 0,
  nodesWritten: 0,
  bytesRead: 0,
  bytesWritten: 0,
  styleObjectsRead: 0,
  styleObjectsWritten: 0,
  analysisPagesRead: 0,
  analysisPagesReused: 0,
  analysisPagesWritten: 0,
} satisfies AcceptedProjectHistoryWorkReport);

export function bindFinalAuthoringCoordinator(input: Parameters<typeof createProjectAuthoring>[0]) {
  return createProjectAuthoringSessionFifo().bindProjectAuthoring(createProjectAuthoring(input));
}

export const ACCEPTED_REVISION_ID = hashCanonicalId(
  "apr2_b3:",
  E.encode("architecture-105-t3c-accepted"),
) as `apr2_b3:${string}`;
export const PROFILE: NfExecutionProfile = Object.freeze({
  id: "bounded-nf/server-v1",
  interpreterAbi: "interpreter/1",
  workerEnvironmentAbi: "worker-environment/1",
  externalCallAbi: "linked-call/1",
  projection: "server",
  interpreterAmbientAuthority: "none",
  externalTargetTrust: "permissive-server-module",
  capabilityPolicyId: "policy/default",
  activationResources: Object.freeze({
    fuel: 10_000,
    allocation: 10_000,
    deadlineMs: 1_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  }),
  invocationResources: Object.freeze({
    fuel: 100_000,
    allocation: 100_000,
    deadlineMs: 5_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  }),
});
export function context(seed = 1): ResolvedDerivationContextV1 {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    offset: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        {
          revision: 1,
          name: `${kind}-t3c`,
          version: `v${seed + offset}`,
          bytes: E.encode(`${kind}:${seed + offset}`),
        },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: Object.freeze({
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      candidateDiscoveryMode: "nf" as const,
    }),
    parserCompiler: authority("parser-compiler", 1),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

export function projectSource(value = 1, includeOther = true, includeNegative = false) {
  const files = [
    {
      path: "app/main.tsx",
      kind: "module" as const,
      bytes: E.encode(
        `import { query, action } from "@solidjs/router";\n` +
          `import "./styles.css";\n` +
          _acl("createSignal", "solid-js") +
          _acl("Button", "@kobalte/core/button") +
          _acl("collection", "karst/db") +
          `export const q = query(async (): Promise<number> => { "use server"; return ${value}; }, "q");\n` +
          `export const a = action(async (): Promise<number> => { "use server"; return ${value + 1}; });\n` +
          `export function App(){ Button; const [n, setN] = createSignal(${value}); return <div>{n()}<div /></div>; }\n`,
      ),
    },
    {
      path: "app/styles.css",
      kind: "stylesheet" as const,
      bytes: E.encode(`.value { color: red; }\n`),
    },
    {
      path: "app/linked.ts",
      kind: "module" as const,
      bytes: E.encode(`export function plain(){ return 7; }\n`),
    },
    ...(includeNegative
      ? [
          {
            path: "app/negative.ts",
            kind: "module" as const,
            bytes: E.encode(
              `import { absent } from "./missing";\n` +
                `export function negative(){ return absent; }\n`,
            ),
          },
        ]
      : []),
    ...(includeOther
      ? [
          {
            path: "app/other.ts",
            kind: "module" as const,
            bytes: E.encode(
              _acl("createMemo", "solid-js") +
                _acl("Button", "@kobalte/core/button") +
                _acl("collection", "karst/db") +
                `export function other(){ Button; return createMemo(() => 7); }\n`,
            ),
          },
        ]
      : []),
  ].sort((left, right) => left.path.localeCompare(right.path));
  return Object.freeze({ revision: 1 as const, files: Object.freeze(files) });
}

function _acl(imported: string, specifier: string): string {
  return `import { ${imported} } from "${specifier}";\n`;
}

function t5cCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(t5cCanonicalJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${t5cCanonicalJson(entry)}`)
    .join(",")}}`;
}

export function t5cEcosystemCandidateArtifactBytes(input: {
  readonly installedGraphIdentity: string;
  readonly sortedRequestedSpecifiers: readonly string[];
  readonly baseClientLibraryHash: string;
  readonly ecosystemModuleHash: string;
  readonly ecosystemModuleUrl: string;
  readonly module: { readonly bytes: Uint8Array; readonly map: Uint8Array };
}): Uint8Array {
  return E.encode(
    t5cCanonicalJson({
      domain: "ecosystem-candidate-v1",
      installedGraphIdentity: input.installedGraphIdentity,
      sortedRequestedSpecifiers: input.sortedRequestedSpecifiers,
      baseClientLibraryHash: input.baseClientLibraryHash,
      ecosystemModuleHash: input.ecosystemModuleHash,
      ecosystemModuleUrl: input.ecosystemModuleUrl,
      bytesBase64: Buffer.from(input.module.bytes).toString("base64"),
      mapBase64: Buffer.from(input.module.map).toString("base64"),
    }),
  );
}

async function derivePinnedProject(
  sources: Parameters<typeof deriveProject>[0],
  activationId: string,
) {
  const semantic = await deriveColdSemanticProject(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  return deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: serverOperationProgramIdV1(semantic), activationId },
  });
}

export async function serverOwnerForSource(sources: Parameters<typeof deriveProject>[0]) {
  const project = await derivePinnedProject(
    sources,
    hashCanonicalId("b3:", E.encode("complete-server-producer")),
  );
  if (project.serverOperations === undefined) throw new Error("server roster missing");
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-producer-roster",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      serverOperations: project.serverOperations,
    },
  });
  const owner = serverOperationClaimOwnerFromArtifactV1(artifact);
  if (owner === undefined) throw new Error("authentic server owner missing");
  return owner;
}

/**
 * The session's ecosystem builder. `librarySalt` replaces the base runtime library. `partition`
 * keeps the base library and links a library partition as a session does: a bound link whose
 * specifiers re-export their roots (Router's real bundle). Of another partition only the roots
 * and installed library ids of `partition.specifiers` change; every other root stays.
 * `sharedModule` adds a module the roots do not export (a core chunk they import): its URL names
 * the partition, as the catalog's shared chunks do when the catalog is the partition's core group.
 */
export async function claimEcosystemBuilder(
  librarySalt?: string,
  installedChecker?: ReturnType<typeof createInstalledCheckerSelectionOwnerV1>,
  partition?: Readonly<{ name: string; specifiers: readonly string[]; sharedModule?: boolean }>,
): Promise<EcosystemBundleBuilder> {
  const base = await clientEcosystemBuilderFixture();
  const library =
    librarySalt === undefined
      ? base.library!
      : (() => {
          const bytes = Uint8Array.from(
            Buffer.concat([base.library!.bytes, E.encode(librarySalt)]),
          );
          const hash = hashCanonicalId("b3:", bytes);
          return Object.freeze({
            ...base.library!,
            bytes,
            hash,
            url: base.library!.url.replace(base.library!.hash, hash),
          });
        })();
  const identities = new WeakMap<
    object,
    NonNullable<ReturnType<NonNullable<EcosystemBundleBuilder["candidateFor"]>>>
  >();
  const root = partition === undefined ? undefined : await frozenEcosystemModuleFixture();
  const moved =
    root === undefined
      ? undefined
      : (() => {
          const bytes = Uint8Array.from(
            Buffer.concat([root.bytes, E.encode(`\n// partition ${partition!.name}\n`)]),
          );
          const hash = hashCanonicalId("b3:", bytes);
          return Object.freeze({ bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() });
        })();
  const shared =
    root === undefined || partition?.sharedModule !== true
      ? undefined
      : (() => {
          const bytes = E.encode(`export const sharedCore = ${JSON.stringify(partition.name)};\n`);
          const hash = hashCanonicalId("b3:", bytes);
          return Object.freeze({ bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() });
        })();
  const partitionId = hashCanonicalId("b3:", E.encode(`claim-partition:${partition?.name}`));
  const rootsByLink = new Map<string, readonly NonNullable<typeof root>[]>();
  const fixtureInstalledGraphIdentity = hashCanonicalId(
    "b3:",
    E.encode("architecture-105-installed-graph"),
  );
  const builder = Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      if (options.libraryHash === undefined) throw new TypeError("client library hash is required");
      const module =
        partition !== undefined
          ? (() => {
              const specifiers = ecosystemSpecifiers(options.specifiers);
              const ids = Object.fromEntries(
                specifiers.map((specifier) => [
                  specifier,
                  hashCanonicalId(
                    "b3:",
                    E.encode(
                      JSON.stringify({
                        libraryHash: options.libraryHash,
                        specifier,
                        ...(partition.specifiers.includes(specifier)
                          ? { partition: partition.name }
                          : {}),
                      }),
                    ),
                  ),
                ]),
              );
              const rootOf = (specifier: string) =>
                partition.specifiers.includes(specifier) ? moved! : root!;
              const roots = [...new Set(specifiers.map(rootOf))];
              const preloaded = shared === undefined ? roots : [...roots, shared];
              const bytes = E.encode(
                ecosystemLibraryIdsHeader(ids) +
                  libraryLinkLine({ partition: partitionId }) +
                  libraryLinkPreloadLine(
                    preloaded.map((row) => ({ url: row.url, hash: row.hash })),
                  ) +
                  libraryLinkExports(specifiers.map((specifier) => rootOf(specifier).url)) +
                  (shared === undefined ? "" : `import ${JSON.stringify(shared.url)};\n`) +
                  roots
                    .map(
                      (row, index) =>
                        `import * as namespace${index} from ${JSON.stringify(row.url)};\n`,
                    )
                    .join("") +
                  `export const __karstEcosystemLibraryNamespacesV1 = Object.freeze({${specifiers
                    .map(
                      (specifier) =>
                        `${JSON.stringify(specifier)}:namespace${roots.indexOf(rootOf(specifier))}`,
                    )
                    .join(",")}});\n`,
              );
              const hash = hashCanonicalId("b3:", bytes);
              rootsByLink.set(hash, preloaded);
              return Object.freeze({
                bytes,
                hash,
                url: clientModuleUrl(hash),
                map: new Uint8Array(),
              });
            })()
          : librarySalt === undefined
            ? await base(options)
            : (() => {
                const bytes = E.encode(
                  `export default ${JSON.stringify({
                    libraryHash: options.libraryHash,
                    specifiers: [...options.specifiers].sort(),
                  })};\n`,
                );
                const hash = hashCanonicalId("b3:", bytes);
                return Object.freeze({
                  bytes,
                  hash,
                  url: `/m/${hash.replace(":", "-")}.js`,
                  map: new Uint8Array(),
                });
              })();
      const sortedRequestedSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(options.specifiers);
      // As the session's `libraryLinkCandidate`: the dependency identity and the roster the selection names.
      const installedGraphIdentity =
        installedChecker === undefined
          ? fixtureInstalledGraphIdentity
          : ecosystemGraphIdentity(installedDependencies.identity, sortedRequestedSpecifiers);
      const ecosystemCandidateDigest = hashCanonicalId(
        "b3:",
        t5cEcosystemCandidateArtifactBytes({
          installedGraphIdentity,
          sortedRequestedSpecifiers,
          baseClientLibraryHash: options.libraryHash,
          ecosystemModuleHash: module.hash,
          ecosystemModuleUrl: module.url,
          module,
        }),
      );
      identities.set(
        module,
        Object.freeze({
          revision: 1,
          ecosystemCandidateDigest,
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
      library,
      installedGraphIdentity:
        installedChecker === undefined
          ? fixtureInstalledGraphIdentity
          : ecosystemGraphIdentity(installedDependencies.identity, []),
      candidateFor: (
        _options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => identities.get(module),
      ...(partition === undefined
        ? {}
        : {
            libraryModulesOf: async (link: { readonly hash: string }) =>
              rootsByLink.get(link.hash) ?? [],
          }),
    },
  );
  return builder as EcosystemBundleBuilder;
}

async function linkedExecutionOwnersFor(cold: ColdFactSnapshot, observe?: OwnerObserverV1) {
  const linkedFile = cold.derived.files.find((row) => row.path === "app/linked.ts");
  if (linkedFile === undefined) throw new Error("NF fixture module missing");
  const linkedDeclaration = linkedFile.module.nf.children.find((node) =>
    declarationLocalNames(node).includes("plain"),
  );
  if (linkedDeclaration === undefined) throw new Error("NF fixture declaration missing");
  const admitted = coldAdmit(
    {
      files: [
        {
          path: linkedFile.path,
          module: linkedFile.module.nf,
          imports: linkedFile.imports,
        },
      ],
      exports: [{ name: "plain", modulePath: linkedFile.path }],
    },
    {
      partitionId: "t3j-linked",
      projection: "server",
      ownedModules: [{ modulePath: linkedFile.path, moduleId: linkedFile.module.nf.id }],
      owned: [
        {
          modulePath: linkedFile.path,
          localName: "plain",
          nodeId: linkedDeclaration.id,
          cellKind: "definition",
        },
      ],
      entries: [
        {
          entryId: "plain",
          modulePath: linkedFile.path,
          exportName: "plain",
          callAbi: "linked-call/1",
        },
      ],
      externalPartitions: [],
      partitionDependencyEdges: [],
      environment: [],
    },
  );
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
  const linkedOwner = admittedNfClaimOwnerV1(admitted.record);
  if (linkedOwner === undefined) throw new Error("linked owner missing");
  const qualified = hostCompose(admitted);
  if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
  const effectProjection = projectRecordEffectsByUnit({
    view: linkedOwner.view,
    modules: linkedOwner.view.modules.map((module) => {
      const root = linkedOwner.view.project.files.find((file) => file.path === module.path)!.module;
      return analyzeLinkedModuleFacts(root, {
        modulePath: module.path,
        linkedImports: [],
      });
    }),
    external: [],
  });
  if (!effectProjection.ok) throw new Error(JSON.stringify(effectProjection.diagnostics));
  observe?.({ kind: "producer-emit", path: linkedFile.path });
  return Object.freeze({
    nf: Object.freeze({ admitted: admitted.record, execution: qualified.execution }),
    effects: effectProjection,
  });
}

/** The owner producers' extraction observer, as the preparer passes it. */
type OwnerObserverV1 = NonNullable<Parameters<ColdPreparationOwnerProviderV1["prepare"]>[2]>;

export type OwnerOutputsForTestV1 = Extract<
  ColdPreparationOwnerAttemptV1,
  { kind: "prepared" }
>["owners"];
const SINGLE_PHASE_OWNER_OUTPUTS = new WeakMap<
  PreparedOwnerCompilerInputsV1,
  OwnerOutputsForTestV1
>();

/**
 * Stage a single-phase fake's complete owner outputs behind the two-phase
 * interface: preparation mints the roster the join selects on, emission
 * returns the exact staged outputs.
 */
function stagedOwnerAttemptV1(
  facts: ColdFactSnapshot,
  scope: PreparedOwnerCompilerInputsV1["scope"],
  attempt: ColdPreparationOwnerAttemptV1,
): ColdPreparationOwnerCompileAttemptV1 {
  if (attempt.kind !== "prepared") return attempt;
  const prepared: PreparedOwnerCompilerInputsV1 = Object.freeze({
    facts,
    scope,
    requestedEcosystemSpecifiers: Object.freeze([
      ...(clientRevisionRequestedEcosystemSpecifiersV1(attempt.owners.client) ?? []),
    ]),
    executable: null,
  });
  SINGLE_PHASE_OWNER_OUTPUTS.set(prepared, attempt.owners);
  return Object.freeze({ kind: "prepared" as const, prepared });
}

export function twoPhaseOwnersV1(single: {
  prepare(
    facts: ColdFactSnapshot,
    signal: AbortSignal,
    observe?: OwnerObserverV1,
  ): Promise<ColdPreparationOwnerAttemptV1>;
  prepareAccepted(
    facts: ColdFactSnapshot,
    acceptedHead: FinalProjectHeadRefV2,
    signal: AbortSignal,
    observe?: OwnerObserverV1,
  ): Promise<ColdPreparationOwnerAttemptV1>;
  prepareAffected?(
    request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
    signal: AbortSignal,
  ): Promise<ColdPreparationOwnerAttemptV1>;
  /** Runs at emission, after the join's successful checker verdict and style preparation. */
  onEmit?(facts: ColdFactSnapshot): void;
}): ColdPreparationOwnerProviderV1 {
  const prepareAffected = single.prepareAffected;
  return {
    async prepare(facts, signal, observe) {
      return stagedOwnerAttemptV1(facts, "complete", await single.prepare(facts, signal, observe));
    },
    async prepareAccepted(facts, acceptedHead, signal, observe) {
      return stagedOwnerAttemptV1(
        facts,
        "complete",
        await single.prepareAccepted(facts, acceptedHead, signal, observe),
      );
    },
    ...(prepareAffected === undefined
      ? {}
      : {
          async prepareAffected(request, signal) {
            return stagedOwnerAttemptV1(
              request.prospective,
              "affected",
              await prepareAffected(request, signal),
            );
          },
        }),
    async emit(facts, prepared) {
      const owners = SINGLE_PHASE_OWNER_OUTPUTS.get(prepared);
      if (owners === undefined || prepared.facts !== facts) {
        throw new TypeError("test owner emission requires its own staged preparation");
      }
      single.onEmit?.(facts);
      return Object.freeze({ kind: "prepared" as const, owners });
    },
  };
}

export async function executionOwnersFor(
  cold: ColdFactSnapshot,
  options: {
    readonly ecosystem?: boolean;
    readonly installedChecker?: ReturnType<typeof createInstalledCheckerSelectionOwnerV1>;
    readonly authoredSiteHead?: FinalProjectHeadRefV2;
  } = {},
  observe?: OwnerObserverV1,
): Promise<OwnerOutputsForTestV1> {
  observe?.({ kind: "complete-roster", roster: "source" });
  for (const file of cold.source.source.files) observe?.({ kind: "source-path", path: file.path });
  observe?.({ kind: "complete-roster", roster: "nf" });
  for (const file of cold.derived.files) observe?.({ kind: "nf-owner", path: file.path });
  const linkedOwners = await linkedExecutionOwnersFor(cold, observe);
  const executableSources = cold.source.source.files.flatMap((file) =>
    file.kind === "module"
      ? [{ path: file.path, source: new TextDecoder().decode(file.bytes) }]
      : [],
  );
  const executableProject = await derivePinnedProject(
    executableSources,
    hashCanonicalId("b3:", E.encode("architecture-105-t3j-activation")),
  );
  const clientProject = {
    files: executableProject.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
    autofixCount: executableProject.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
  };
  const clientEcosystemBuilder =
    options.ecosystem === false
      ? await clientEcosystemBuilderFixture()
      : await claimEcosystemBuilder(undefined, options.installedChecker);
  const manifest = await compileRevisionImage({
    project: clientProject,
    ...(options.authoredSiteHead === undefined
      ? {}
      : {
          authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
            executableProject,
            options.authoredSiteHead,
          ),
        }),
    projectId: "architecture-105-t3j",
    admittedServerReferences: executableProject.nativeServerReferences,
    nativeSolidDataProjection: executableProject.nativeSolidDataCompileWitness,
    nativeRouterActions: executableProject.nativeRouterActions,
    clientEcosystemBuilder,
    ...(options.ecosystem === false ? {} : { onEcosystemCandidate() {} }),
    ports: {
      publish: async (modules) => ({
        imageId: asReleaseImageId(
          hashCanonicalId(
            "b3:",
            Uint8Array.from(Buffer.concat(modules.map((module) => module.bytes))),
          ),
        ),
      }),
    },
  });
  const client = clientRevisionClaimOwnerV1(manifest);
  if (client === undefined) throw new Error("client compiler owner missing");
  if (executableProject.serverOperations === undefined) {
    throw new Error("server operation owner did not produce its complete roster");
  }
  const carrier = executableProject.files.find((row) => row.path === "app/main.tsx");
  if (carrier === undefined) throw new Error("server carrier missing");
  const artifact = await buildPartitionedVersionArtifact({
    project: executableProject,
    tenantId: "tenant-t3j",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      serverOperations: executableProject.serverOperations,
    },
  });
  const server = serverOperationClaimOwnerFromArtifactV1(artifact);
  if (server === undefined) throw new Error("server artifact owner missing");
  return Object.freeze({
    client,
    server,
    nf: linkedOwners.nf,
    effects: linkedOwners.effects,
    capabilities: null,
  });
}

async function currentServerOwnerFor(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
) {
  const currentEntries = [
    ...new Set(
      request.currentCompilerFacts.flatMap((facts) => {
        const entry = facts.client?.ownerCompilation.entry;
        return entry === undefined ? [] : [entry];
      }),
    ),
  ];
  if (currentEntries.length > 1)
    throw new Error("current owner facts disagree on the authored entry");
  const currentEntry = currentEntries[0];
  const carrierPath =
    currentEntry === undefined
      ? request.before.server.carrierPath
      : currentEntry.slice(0, currentEntry.lastIndexOf("#"));
  const pendingPaths = new Set([
    carrierPath,
    ...request.before.server.sourcePaths,
    ...request.currentCompilerFacts.flatMap((facts) => facts.nativeTargetPaths),
  ]);
  const view = nativeFactsViewOfV1(request.prospective);
  const ownersByPath = new Map<
    string,
    NonNullable<ReturnType<typeof retainedCurrentOwnerFactsV1>>
  >();
  const queue = [...pendingPaths];
  for (let index = 0; index < queue.length; index += 1) {
    const path = queue[index]!;
    const owner = retainedCurrentOwnerFactsV1(request.prospective, path, (visitedPath) => {
      request.observe(Object.freeze({ kind: "producer-index-read", path: visitedPath }));
    });
    if (
      owner === undefined ||
      owner.source === null ||
      owner.file === null ||
      owner.normalizedFile === null
    )
      continue;
    ownersByPath.set(path, owner);
    const targets = nativeTargetModulesAtV1(view, path, true);
    for (const target of targets) {
      if (pendingPaths.has(target)) continue;
      pendingPaths.add(target);
      queue.push(target);
    }
  }
  const owners = [...ownersByPath.values()].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  const currentExports = new Map(
    owners.flatMap((owner) =>
      [...owner.exportDeclarations.keys()].map((name) => [name, owner.path] as const),
    ),
  );
  const normalizedProject = Object.freeze({
    files: Object.freeze(owners.map((owner) => owner.normalizedFile!)),
    exports: currentExports,
    autofixCount: 0,
    rewrites: Object.freeze([]),
    classDegrades: Object.freeze([]),
  });
  const pendingProject = Object.freeze({
    files: Object.freeze(owners.map((owner) => owner.file!)),
    exports: currentExports,
    autofixCount: 0,
    rewrites: Object.freeze([]),
    id: request.before.server.derivation.project.id,
  });
  const programId = serverOperationProgramIdV1(pendingProject);
  const derivedProject = Object.freeze({ ...pendingProject, id: programId });
  const declarationIndex = buildDeclIndex(
    normalizedProject.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports.map((binding) => ({
        local: binding.local,
        imported: binding.imported,
        specifier: binding.specifier,
      })),
    })),
  );
  const pins = Object.freeze({
    programId,
    activationId: request.before.server.derivation.pins.activationId,
  });
  const executable = await projectExecutableProjectionV1({
    sources: Object.freeze(owners.map((owner) => owner.source!)),
    normalizedProject,
    derivedProject,
    view,
    declarationIndex,
    pins,
    routing: NO_ROUTE_DIRECTORY_V1,
    routes: nativeRouteProjectionV1({
      view,
      paths: normalizedProject.files.map((file) => file.path),
      ...NO_ROUTE_DIRECTORY_V1,
    }),
  });
  const admittedNative = await admitNativeSolidDataCompileWitness(
    executable.nativeSolidDataCompileWitness,
    normalizedProject,
  );
  const nativeRouterTree = deriveNativeRouterTreeFromWitness({
    witness: executable.nativeSolidDataCompileWitness,
    ...(nativeRouterWitnessOwnerKindV1(executable.nativeSolidDataCompileWitness) !==
    "generated-root"
      ? {}
      : currentEntry === undefined
        ? {
            generatedRootEntrySlot: resolveClientEntry(normalizedProject, undefined, undefined)
              .slot,
          }
        : { generatedRootEntrySlot: currentEntry }),
  });
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: executable.nativeServerReferences,
    queryReferences: admittedNative.serverReferences,
    queryCensus: admittedNative.queryCensus,
    routerTree: nativeRouterTree,
    routerActions: executable.nativeRouterActions,
  });
  const project = Object.freeze({ ...derivedProject, ...executable });
  const carrier = project.files.find((file) => file.path === carrierPath);
  if (carrier === undefined) throw new Error("current server carrier missing");
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-t3j",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      serverOperations: executable.serverOperations,
    },
  });
  const owner = serverOperationClaimOwnerFromArtifactV1(artifact);
  if (owner === undefined) throw new Error("current server producer owner missing");
  request.observe(Object.freeze({ kind: "producer-emit", path: carrier.path }));
  return Object.freeze({
    owner,
    executable,
    clientAuthority: Object.freeze({
      generatedVerificationProject: normalizedProject,
      nativeRouterTree,
      nativeSolidDataOperations,
      nativeRouterActions: executable.nativeRouterActions,
      nativeAuthority: Object.freeze({
        pins,
        sourceAuthorities: executable.nativeRouterQueryReferences.sourceAuthorities,
        serverReferences: executable.nativeRouterQueryReferences.serverReferences,
        serverOperations: executable.nativeRouterQueryCallables,
        queryCensus: executable.nativeSolidDataCompileWitness.census,
        actionEmission: executable.nativeSolidDataCompileWitness.actionEmission,
        routing: executable.nativeSolidDataCompileWitness.routing,
        effectsAnalysis: true,
      }),
    }),
  });
}

export async function affectedExecutionOwnersFor(
  request: Parameters<NonNullable<ColdPreparationOwnerProviderV1["prepareAffected"]>>[0],
  options: {
    readonly ecosystem?: boolean;
    /** The successor head; production compiles changed partitions against its roster. */
    readonly authoredSiteHead?: FinalProjectHeadRefV2;
  } = {},
): Promise<ColdPreparationOwnerAttemptV1> {
  const authoredSiteRoster =
    options.authoredSiteHead === undefined
      ? undefined
      : deriveAuthenticatedAuthoredSiteRoster(
          { files: request.prospective.derived.files },
          options.authoredSiteHead,
        );
  const rowsAt = <T extends { readonly path: string }>(
    rows: readonly T[],
    path: string,
  ): readonly T[] => {
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      request.observe(Object.freeze({ kind: "producer-index-read", path: rows[middle]!.path }));
      if (canonicalBytewiseCompare(rows[middle]!.path, path) < 0) low = middle + 1;
      else high = middle;
    }
    let end = low;
    while (rows[end]?.path === path) {
      request.observe(Object.freeze({ kind: "producer-index-read", path }));
      end += 1;
    }
    return Array.from({ length: end - low }, (_, index) => rows[low + index]!);
  };
  const resolutionsAt = (rows: ColdFactSnapshot["resolutions"], path: string) => {
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      request.observe(
        Object.freeze({ kind: "producer-index-read", path: rows[middle]!.sourcePath }),
      );
      if (canonicalBytewiseCompare(rows[middle]!.sourcePath, path) < 0) low = middle + 1;
      else high = middle;
    }
    let end = low;
    while (rows[end]?.sourcePath === path) {
      request.observe(Object.freeze({ kind: "producer-index-read", path }));
      end += 1;
    }
    return Array.from({ length: end - low }, (_, index) => rows[low + index]!);
  };
  const unitAt = (facts: ColdFactSnapshot, path: string) => {
    let low = 0;
    let high = facts.semanticUnits.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      request.observe(
        Object.freeze({ kind: "producer-index-read", path: facts.semanticUnits[middle]!.path }),
      );
      if (canonicalBytewiseCompare(facts.semanticUnits[middle]!.path, path) < 0) low = middle + 1;
      else high = middle;
    }
    return facts.semanticUnits[low]?.path === path ? facts.semanticUnits[low] : undefined;
  };
  if (request.before.nf === null || request.before.effects === null) {
    throw new Error("retained linked owner missing");
  }
  const retainedLinked = admittedNfClaimOwnerV1(request.before.nf.admitted);
  if (retainedLinked === undefined) throw new Error("retained linked owner missing");
  const linkedAffected = request.affectedPaths.some(
    (path) => rowsAt(retainedLinked.view.project.files, path).length > 0,
  );
  const linkedOwners = linkedAffected
    ? await linkedExecutionOwnersFor(request.prospective, request.observe)
    : Object.freeze({ nf: request.before.nf, effects: request.before.effects });
  if (linkedOwners.nf === null || linkedOwners.effects === null) {
    throw new Error("current linked owner missing");
  }
  const prospectiveView = nativeFactsViewOfV1(request.prospective);
  const serverAffected =
    request.affectedPaths.some(
      (path) =>
        path === request.before.server.carrierPath ||
        serverOperationPartitionAuthorityV1(request.before.server, path) !== undefined ||
        prospectiveView.serverFunctions(path).length > 0 ||
        rowsAt(request.prospective.queries, path).length > 0 ||
        rowsAt(request.prospective.routerActions, path).length > 0 ||
        prospectiveView.directives(path).length > 0,
    ) ||
    request.currentCompilerFacts.some(
      (facts) =>
        prospectiveView.serverFunctions(facts.path).length > 0 ||
        nativeServerCallTargetsV1(prospectiveView, facts.path).length > 0,
    );
  const currentServer = serverAffected ? await currentServerOwnerFor(request) : undefined;
  const changedModules = request.affectedPaths.flatMap((path) => {
    const unit = unitAt(request.prospective, path);
    const before = unitAt(request.beforeFacts, path);
    if (unit?.unitKind !== "module" && before?.unitKind !== "module") return [];
    return [
      {
        path,
        moduleId: unit?.normalizedLeaf.kind === "module" ? unit.normalizedLeaf.nfId : null,
      },
    ];
  });
  const compilerFactsByPath = new Map(request.currentCompilerFacts.map((row) => [row.path, row]));
  // The roster follows the statement's form, as production's does: a specifier counts when an
  // import statement other than an `import type` names it, whatever its bindings' settled modes.
  const rosterSpecifiersAt = (facts: ColdFactSnapshot, path: string) => {
    const nf = rowsAt(facts.derived.files, path)[0]?.module.nf;
    const counted = new Set<string>();
    for (const statement of nf === undefined ? [] : moduleStatements(nf)) {
      if (!isImportStatement(statement)) continue;
      if (ImportDecl.is(statement) && ImportDecl.typeOnly(statement)) continue;
      if (NamespaceImportDecl.is(statement) && NamespaceImportDecl.mode(statement) === "type")
        continue;
      const target = importTargetOf(statement);
      if (target?.kind === "package") counted.add(target.target);
    }
    return resolutionsAt(facts.resolutions, path)
      .filter(
        (row) =>
          row.domain === "installed-module" &&
          row.status === "resolved" &&
          !isReservedCapabilitySpecifier(row.specifier) &&
          row.specifier !== "@solidjs/router" &&
          counted.has(row.specifier),
      )
      .map((row) => row.specifier);
  };
  const changedEcosystemSpecifiers = changedModules.some(({ path }) => {
    const beforeSpecifiers = rosterSpecifiersAt(request.beforeFacts, path);
    const currentSpecifiers = rosterSpecifiersAt(request.prospective, path);
    const candidates = [...new Set([...beforeSpecifiers, ...currentSpecifiers])];
    return candidates.some(
      (specifier) => beforeSpecifiers.includes(specifier) !== currentSpecifiers.includes(specifier),
    );
  });
  if (changedEcosystemSpecifiers) {
    throw new Error("current global ecosystem producer owner required");
  }
  const clientChanges = await Promise.all(
    changedModules.map(async (change) => {
      if (change.moduleId === null) return change;
      const file = rowsAt(request.prospective.derived.files, change.path)[0];
      if (file === undefined) throw new Error(`current client module ${change.path} missing`);
      const baseCompilerFacts = compilerFactsByPath.get(change.path)?.client;
      if (baseCompilerFacts === undefined || baseCompilerFacts === null) {
        throw new Error(`current client compiler facts ${change.path} missing`);
      }
      const currentCompilerFacts = Object.freeze({
        ...baseCompilerFacts,
        ...(currentServer === undefined ? {} : currentServer.clientAuthority),
      });
      const evidence = baseCompilerFacts.nativeEvidence;
      const hasCurrentActions = evidence.actions;
      const hasCurrentQueries = evidence.queries;
      const generatedOwners =
        currentServer === undefined ? ("unchanged" as const) : ("current" as const);
      const needsCurrentAdmittedServerReferences =
        generatedOwners === "current" ||
        hasCurrentActions ||
        hasCurrentQueries ||
        evidence.serverFunctions;
      const currentAdmittedServerReferences = needsCurrentAdmittedServerReferences
        ? currentServer?.executable.nativeServerReferences
        : undefined;
      if (needsCurrentAdmittedServerReferences && currentAdmittedServerReferences === undefined) {
        throw new Error("current server-reference producer authority missing");
      }
      const module = await compileClientRevisionClaimPartitionV1({
        before: request.before.client,
        file: currentCompilerFacts.ownerProject.files[0]!,
        ...(authoredSiteRoster === undefined ? {} : { authoredSiteRoster }),
        currentCompilerFacts,
        generatedOwners,
        entryOwner:
          currentServer !== undefined || request.currentEntryChanged ? "current" : "unchanged",
        ...(currentAdmittedServerReferences === undefined
          ? {}
          : { currentAdmittedServerReferences }),
        observe(operation, path) {
          request.observe(
            Object.freeze({
              kind:
                operation === "compile"
                  ? "producer-compile"
                  : operation === "emit"
                    ? "producer-emit"
                    : "producer-index-read",
              path,
            }),
          );
        },
      });
      return Object.freeze({ ...change, module });
    }),
  );
  const client =
    clientChanges.length === 0
      ? request.before.client
      : transitionClientRevisionClaimOwnerV1({
          before: request.before.client,
          current: Object.freeze({
            server:
              currentServer === undefined
                ? Object.freeze({ kind: "unchanged" as const })
                : Object.freeze({
                    kind: "current" as const,
                    value: Object.freeze({
                      serverPins: currentServer.owner.derivation.pins,
                      admittedServerReferences: currentServer.executable.nativeServerReferences,
                    }),
                  }),
            native:
              currentServer === undefined
                ? Object.freeze({ kind: "unchanged" as const })
                : Object.freeze({
                    kind: "current" as const,
                    value: Object.freeze({
                      nativeSolidDataProjection:
                        currentServer.executable.nativeSolidDataCompileWitness,
                      nativeRouterActions: currentServer.executable.nativeRouterActions,
                    }),
                  }),
            ecosystem: Object.freeze({ kind: "unchanged" as const }),
            compiler: Object.freeze({ kind: "unchanged" as const }),
          }),
          changes: clientChanges,
          observe(operation, path) {
            request.observe(Object.freeze({ kind: `producer-index-${operation}`, path }));
          },
        });
  const server = currentServer?.owner ?? request.before.server;
  return {
    kind: "prepared",
    owners: Object.freeze({
      ...request.before,
      capabilities: null,
      client,
      server,
      nf: linkedOwners.nf,
      effects: linkedOwners.effects,
    }),
  };
}

// Transport-backed operations bind server authority to their contributor modules.
// Unwrapped server exports retain the complete source carrier and cannot prove local reuse.
export function t3jProjectSource(value = 1, classes = value === 1 ? "p-4 grid" : "p-4") {
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      Object.freeze({
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: E.encode(
          `import { createSignal } from "solid-js";\n` +
            `import { query, action } from "@solidjs/router";\n` +
            `import "./styles.css";\n` +
            `export const q = query(async (): Promise<number> => { "use server"; return ${value}; }, "q");\n` +
            `export const a = action(async (): Promise<number> => { "use server"; return ${value + 1}; });\n` +
            `export function App(){ const [n, setN] = createSignal(${value}); return <div class="${classes}" onClick={() => setN(n() + 1)}>{n()}</div>; }\n`,
        ),
      }),
      Object.freeze({
        path: "app/styles.css",
        kind: "stylesheet" as const,
        bytes: E.encode(".p-4 { padding: 1rem; }\n"),
      }),
      Object.freeze({
        path: "app/linked.ts",
        kind: "module" as const,
        bytes: E.encode("export function plain(){ return 7; }\n"),
      }),
    ]),
  });
}

export function t3jStyleProvider(
  options: {
    readonly abortAfterPrepare?: AbortController;
    readonly loadAccepted?: ColdStyleProviderOptions["loadAccepted"];
  } = {},
) {
  const native = styleCompileNativeAuthority();
  const runtime = createPinnedColdStyleRuntime({
    native,
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
  });
  const discardFrontier = vi.fn(runtime.discardFrontier);
  const promoteFrontier = vi.fn(runtime.promoteFrontier);
  type AcceptedStyle = NonNullable<Parameters<ColdStyleProvider["prepare"]>[0]["accepted"]>;
  const acceptedStyles = new Map<string, AcceptedStyle>();
  const canonicalEngine = createColdStyleProvider({
    ...runtime,
    ...(options.abortAfterPrepare === undefined
      ? {}
      : {
          async compile(...args: Parameters<ColdStyleProviderOptions["compile"]>) {
            const attempt = await runtime.compile(...args);
            if (attempt.ok) {
              options.abortAfterPrepare?.abort("cancel after style preparation");
            }
            return attempt;
          },
        }),
    discardFrontier,
    promoteFrontier,
    loadAccepted:
      options.loadAccepted ??
      (async (occurrence): Promise<ColdStyleAcceptedLoadAttempt> => {
        if (
          acceptedStyles.get(occurrence.acceptedRevisionId)?.acceptedRecordId ===
            occurrence.acceptedRecordId &&
          acceptedStyles.get(occurrence.acceptedRevisionId)?.acceptedStyleState
            .acceptedStyleStateId === occurrence.acceptedStyleStateId
        ) {
          return {
            kind: "loaded" as const,
            material: acceptedStyles.get(occurrence.acceptedRevisionId)!,
          };
        }
        return {
          kind: "held" as const,
          diagnostics: [
            Object.freeze({
              code: "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
              fault: "system" as const,
              message: "accepted style occurrence unavailable",
              repair: Object.freeze({
                id: "report-system-fault" as const,
                params: Object.freeze({ component: "t3j-test" }),
              }),
            }),
          ],
        };
      }),
  });
  return {
    discardFrontier,
    promoteFrontier,
    setAccepted(value: AcceptedStyle) {
      acceptedStyles.set(value.acceptedRevisionId, value);
    },
    provider: createProjectColdStyleProvider({
      corpus: createT3fColdStyleCorpusProvider({
        catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        candidateDiscovery: "nf",
        provenance: { origin: "session", generationTier: "workspace-author" },
        native,
        admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      }),
      style: canonicalEngine,
    }),
  };
}

export const unusedRecovery: ColdPreparationRecoveryAuthorityV1 = Object.freeze({
  async loadStyle() {
    return { kind: "unselected" as const };
  },
});

function acceptedEndpoint(value: AcceptedProjectRevisionV3) {
  return Object.freeze({
    head: value.head,
    sourceManifestId: value.sourceManifestId,
    projectAssetManifestId: value.projectAssetManifestId,
    normalizedProjectRevisionId: value.normalizedProjectRevisionId,
    acceptedRevisionId: value.acceptedRevisionId,
  });
}

/** An accepted revision with its loaded material, as history's `loadAccepted` returns them. */
export type AcceptedWithMaterialV1 = Readonly<{
  accepted: AcceptedProjectRevisionV3;
  material: ColdAcceptedMaterial;
}>;

export async function t3jNativeRecoveryRequest(
  h1: AcceptedWithMaterialV1,
  h2: AcceptedWithMaterialV1,
  derivationContext: ResolvedDerivationContextV1,
): Promise<NativeReconciliationRequest> {
  if (h2.material.correspondence === undefined) {
    throw new Error("successor correspondence required");
  }
  const sources = await Promise.all(
    h1.material.source.files.map(async (file) => ({
      canonicalPath: file.path,
      contentHash: await sourceContentHash(file.bytes),
      bytes: file.bytes,
      scriptSnapshot: ts.ScriptSnapshot.fromString(new TextDecoder().decode(file.bytes)),
    })),
  );
  const workspace = Object.freeze({
    attachmentId: "t3j-attachment",
    bindingIncarnation: 1,
    generation: 1,
    contentId: savedWorkspaceContentIdV2(
      sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
      [],
    ),
  });
  const transition = sourceCompleteAcceptedTransitionV3({
    revision: 3,
    kind: "successor",
    from: acceptedEndpoint(h1.accepted),
    to: acceptedEndpoint(h2.accepted),
    correspondenceId: h2.material.correspondence.correspondenceId,
  });
  if (transition.kind !== "successor") throw new Error("successor transition required");
  return Object.freeze({
    kind: "native-reconciliation",
    workspaceRevision: Object.freeze({
      revision: 2,
      ref: workspace,
      watchCursors: Object.freeze([]),
      sources: Object.freeze(sources),
      assets: Object.freeze([]),
    }),
    acceptedRevision: h2.accepted,
    candidateKey: Object.freeze({
      head: h2.accepted.head as never,
      workspace,
      derivationFingerprint: "cold",
    }),
    contentAcknowledgement: Object.freeze({
      revision: 2,
      attachmentId: workspace.attachmentId,
      workspace,
      head: h1.accepted.head,
      sources: Object.freeze(
        sources.map(({ canonicalPath, contentHash }) => ({
          canonicalPath,
          contentHash,
          blobRef: `source:${canonicalPath}`,
        })),
      ),
      assets: Object.freeze([]),
      observationProof: Object.freeze({ adapter: "test", cursor: "1" }),
    }),
    acknowledgedSources: Object.freeze(sources),
    acknowledgedAssets: Object.freeze([]),
    acceptedAuthority: Object.freeze({
      revision: 3,
      cursor: Object.freeze({
        revision: 2,
        attachmentId: workspace.attachmentId,
        floor: acceptedEndpoint(h1.accepted),
        tail: acceptedEndpoint(h2.accepted),
        generation: workspace.generation,
      }),
      transitions: Object.freeze([transition]),
    }),
    sourceObservation: Object.freeze({
      kind: "unchanged-since-acknowledgement",
      workspace,
      acknowledgementRevision: workspace,
      proof: Object.freeze({ adapter: "test", cursor: "2" }),
    }),
    derivationContext,
  });
}

export async function exactCanonicalProjectSourceDelta(
  fromSourceManifestId: CanonicalProjectSourceDeltaV1["fromSourceManifestId"],
  before: CompleteCanonicalProjectSourceV1,
  after: CompleteCanonicalProjectSourceV1,
): Promise<CanonicalProjectSourceDeltaV1> {
  const admittedBefore = admitCompleteCanonicalProjectSource(before);
  const acceptedTree = await buildCanonicalProjectSource(admittedBefore);
  if (acceptedTree.manifest.manifestId !== fromSourceManifestId) {
    throw new TypeError("accepted source fixture does not match its source manifest");
  }
  const refs = new Map(
    acceptedTree.nodes.flatMap((node) =>
      node.nodeKind === "leaf" ? [[node.path, node] as const] : [],
    ),
  );
  const admittedAfter = admitCompleteCanonicalProjectSource(after);
  const beforeFiles = new Map(admittedBefore.files.map((file) => [file.path, file]));
  const afterFiles = new Map(admittedAfter.files.map((file) => [file.path, file]));
  const paths = [...new Set([...beforeFiles.keys(), ...afterFiles.keys()])].sort(
    canonicalBytewiseCompare,
  );
  const mutations: CanonicalProjectSourceDeltaV1["mutations"][number][] = [];
  for (const path of paths) {
    const previous = beforeFiles.get(path);
    const next = afterFiles.get(path);
    if (
      previous !== undefined &&
      next !== undefined &&
      previous.kind === next.kind &&
      Buffer.from(previous.bytes).equals(Buffer.from(next.bytes))
    )
      continue;
    const ref = refs.get(path);
    if (previous !== undefined && ref === undefined) {
      throw new TypeError(`accepted source fixture is missing ${JSON.stringify(path)}`);
    }
    mutations.push(
      Object.freeze({
        path,
        before:
          ref === undefined
            ? null
            : Object.freeze({
                kind: ref.kind,
                contentId: ref.contentId,
                byteLength: ref.byteLength,
              }),
        after:
          next === undefined
            ? null
            : Object.freeze({ kind: next.kind, bytes: new Uint8Array(next.bytes) }),
      }),
    );
  }
  return admitCanonicalProjectSourceDelta({
    revision: 1,
    fromSourceManifestId,
    mutations: Object.freeze(mutations),
  });
}
