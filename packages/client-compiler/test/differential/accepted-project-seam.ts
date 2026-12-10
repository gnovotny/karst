import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import {
  BOUNDED_SERVER_NF_PROFILE,
  createFileAcceptedProjectHistory,
  createProjectAuthoringSessionFifo,
  derivationAuthorityV1,
  projectInstalledCheckerAuthorityComponentV1,
  resolvedDerivationContextV1,
  SolidCatalogSurface,
  type ProjectInstalledCheckerBackendFactoryV1,
  type ResolvedDerivationContextV1,
} from "../../../authoring/src/project-session.js";
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { emitProjectDialectDts, sourceContentHash } from "@karst/nf-transform";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerVerdictBackendV1,
} from "../../../ts-checker/src/index.js";
import { EMPTY_COLD_STYLE_ADMITTED_MANIFEST } from "../../../style-engine/src/cold-style-runtime.js";
import {
  admitNativeServerIdentitiesV1,
  asReleaseImageId,
  decodeCertifiedSourceTargetV1,
  decodeCurrentClientApplicationPlanV1,
  encodeCertifiedSourceTargetV1,
  encodeCurrentClientApplicationPlanV1,
  decodeNativeSolidDataOperations,
  nativeServerIdentitiesV1,
  runtimeSignalPlanV1,
  type NativeServerIdentitiesV1,
  type RuntimeSignalPlanV1,
} from "../../../atlas/src/index.js";
import { styleCompileNativeAuthority } from "../../../style-engine/test/native-fixture.js";
import {
  acceptedServerArtifactPiecesOf,
  decodeAcceptedServerArtifact,
} from "../../../app-host/src/publication.js";
import {
  createProjectAuthoringHostV2,
  type FinalProjectPublicationBuilderV2,
} from "../../../project-service/src/project-authoring-host.js";
import { installedTypeCheckerAuthority } from "../../../project-service/src/installed-checker-authority.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../../project-service/src/session-catalog-values.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testCheckerInputs,
} from "../../../project-service/test/project-dependencies-fixture.js";

const E = new TextEncoder();
const PROJECT_ID = "solid-differential-todo";
const SERVING_PROJECTION = Object.freeze({ topicNames: Object.freeze([]) });

function context(factory: ProjectInstalledCheckerBackendFactoryV1): ResolvedDerivationContextV1 {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    offset: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        Object.freeze({
          revision: 1,
          name: `${kind}-solid-differential`,
          version: `v${offset}`,
          bytes: E.encode(`${kind}:${offset}`),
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
          revision: 1 as const,
          name: "parser-compiler-solid-differential",
          version: "v1",
          bytes: E.encode("parser-compiler:1"),
        }),
        projectInstalledCheckerAuthorityComponentV1(factory.authorityId),
      ]),
    }),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

function artifact(label: string) {
  const bytes = E.encode(label);
  return Object.freeze({ id: hashCanonicalId("b3:", bytes), bytes });
}

export interface AcceptedClientRevisionEvidence {
  readonly compilerExecutionId: `b3:${string}`;
  readonly projectId: string;
  readonly sourceTarget: Parameters<FinalProjectPublicationBuilderV2["build"]>[0]["sourceTarget"];
  readonly applicationPlan: Parameters<
    FinalProjectPublicationBuilderV2["build"]
  >[0]["applicationPlan"];
  readonly signalPlan: RuntimeSignalPlanV1;
  /** The release's server identity table, derived from its server artifact as publication does. */
  readonly serverIdentities?: NativeServerIdentitiesV1;
  readonly client: Readonly<{
    readonly cold: Readonly<{
      readonly hash: string;
      readonly bytes: Uint8Array;
    }>;
  }>;
}

interface AcceptedEvidenceCache {
  readonly path: string;
  readonly writeProducer: string;
  readonly readProducer?: string;
}

function sourceSequenceId(sources: Readonly<Record<string, string>>): string {
  return hashCanonicalId("b3:", E.encode(JSON.stringify(Object.entries(sources))));
}

async function readAcceptedEvidenceCache(
  cache: AcceptedEvidenceCache,
  sources: Readonly<Record<string, string>>,
): Promise<Readonly<Record<string, AcceptedClientRevisionEvidence>> | undefined> {
  if (cache.readProducer === undefined) return undefined;
  let value: {
    revision?: unknown;
    producer?: unknown;
    sourceSequenceId?: unknown;
    revisions?: Record<
      string,
      {
        compilerExecutionId?: unknown;
        projectId?: unknown;
        sourceTargetBase64?: unknown;
        applicationPlanBase64?: unknown;
        signalPlan?: unknown;
        serverIdentities?: unknown;
        clientColdHash?: unknown;
        clientColdBase64?: unknown;
      }
    >;
  };
  try {
    value = JSON.parse(await readFile(cache.path, "utf8"));
  } catch {
    return undefined;
  }
  if (
    value.revision !== 5 ||
    value.producer !== cache.readProducer ||
    value.sourceSequenceId !== sourceSequenceId(sources) ||
    value.revisions === undefined
  )
    return undefined;
  const evidence: Record<string, AcceptedClientRevisionEvidence> = {};
  for (const version of Object.keys(sources)) {
    const row = value.revisions[version];
    if (
      row === undefined ||
      typeof row.projectId !== "string" ||
      !isCanonicalId("b3:", row.compilerExecutionId) ||
      typeof row.sourceTargetBase64 !== "string" ||
      typeof row.applicationPlanBase64 !== "string" ||
      row.signalPlan === undefined ||
      typeof row.clientColdHash !== "string" ||
      typeof row.clientColdBase64 !== "string"
    )
      return undefined;
    const sourceTargetBytes = Uint8Array.from(Buffer.from(row.sourceTargetBase64, "base64"));
    const applicationPlanBytes = Uint8Array.from(Buffer.from(row.applicationPlanBase64, "base64"));
    const clientColdBytes = Uint8Array.from(Buffer.from(row.clientColdBase64, "base64"));
    const sourceTarget = decodeCertifiedSourceTargetV1(sourceTargetBytes);
    const applicationPlan = decodeCurrentClientApplicationPlanV1(applicationPlanBytes);
    const signalPlan = runtimeSignalPlanV1(row.signalPlan as RuntimeSignalPlanV1);
    if (
      sourceTarget.head.projectId !== row.projectId ||
      hashCanonicalId("b3:", clientColdBytes) !== row.clientColdHash ||
      signalPlan.imageId !== asReleaseImageId(row.compilerExecutionId) ||
      signalPlan.predecessorImageId !== applicationPlan.predecessorImageId ||
      !Buffer.from(encodeCertifiedSourceTargetV1(signalPlan.sourceTarget)).equals(
        Buffer.from(sourceTargetBytes),
      ) ||
      !Buffer.from(encodeCertifiedSourceTargetV1(applicationPlan.sourceTarget)).equals(
        Buffer.from(sourceTargetBytes),
      )
    )
      return undefined;
    evidence[version] = Object.freeze({
      compilerExecutionId: row.compilerExecutionId,
      projectId: row.projectId,
      sourceTarget,
      applicationPlan,
      signalPlan,
      ...(row.serverIdentities === undefined
        ? {}
        : { serverIdentities: admitNativeServerIdentitiesV1(row.serverIdentities) }),
      client: Object.freeze({
        cold: Object.freeze({
          hash: row.clientColdHash,
          bytes: clientColdBytes,
        }),
      }),
    });
  }
  if (Object.keys(value.revisions).length !== Object.keys(sources).length) return undefined;
  return Object.freeze(evidence);
}

async function writeAcceptedEvidenceCache(
  cache: AcceptedEvidenceCache,
  sources: Readonly<Record<string, string>>,
  evidence: Readonly<Record<string, AcceptedClientRevisionEvidence>>,
): Promise<void> {
  const bytes = E.encode(
    `${JSON.stringify({
      revision: 5,
      producer: cache.writeProducer,
      sourceSequenceId: sourceSequenceId(sources),
      revisions: Object.fromEntries(
        Object.entries(evidence).map(([version, row]) => [
          version,
          {
            compilerExecutionId: row.compilerExecutionId,
            projectId: row.projectId,
            sourceTargetBase64: Buffer.from(
              encodeCertifiedSourceTargetV1(row.sourceTarget),
            ).toString("base64"),
            applicationPlanBase64: Buffer.from(
              encodeCurrentClientApplicationPlanV1(row.applicationPlan),
            ).toString("base64"),
            signalPlan: row.signalPlan,
            serverIdentities: row.serverIdentities,
            clientColdHash: row.client.cold.hash,
            clientColdBase64: Buffer.from(row.client.cold.bytes).toString("base64"),
          },
        ]),
      ),
    })}\n`,
  );
  await mkdir(dirname(cache.path), { recursive: true });
  const temporary = `${cache.path}.${process.pid}.tmp`;
  await writeFile(temporary, bytes);
  await rename(temporary, cache.path);
}

/**
 * Accept the differential's real source sequence and expose only the exact
 * accepted target/application/signal facts produced by the production authoring host.
 */
async function acceptDifferentialClientRevisionsOnce(
  input: Readonly<{
    sources: Readonly<Record<string, string>>;
    clientEcosystemBuilder: EcosystemBundleBuilder;
    cache?: AcceptedEvidenceCache;
  }>,
): Promise<Readonly<Record<string, AcceptedClientRevisionEvidence>>> {
  if (input.cache !== undefined) {
    const retained = await readAcceptedEvidenceCache(input.cache, input.sources);
    if (retained !== undefined) return retained;
  }
  const root = await mkdtemp(join(tmpdir(), "karst-solid-differential-acceptance-"));
  const historyRoot = join(root, "history");
  const checkerRoot = join(root, "tsrs");
  const backends = new Set<InstalledCheckerVerdictBackendV1>();
  let history: ReturnType<typeof createFileAcceptedProjectHistory>["history"] | undefined;
  try {
    await installTestReleasePackages(checkerRoot);
    const acquired = installedTypeCheckerAuthority(
      ...testCheckerInputs(await installTestDependencies(checkerRoot)),
      installedCheckerProjectDialectV1(emitProjectDialectDts(SERVING_PROJECTION)),
      "tsrs",
    );
    const factory: ProjectInstalledCheckerBackendFactoryV1 = Object.freeze({
      authorityId: acquired.authorityId,
      servingProjection: SERVING_PROJECTION,
      acquisitionWork: acquired.work,
      async create() {
        const created = await createInstalledCheckerVerdictBackendV1(acquired.authority);
        if (created.kind === "ready") backends.add(created.backend);
        return created;
      },
    });

    history = createFileAcceptedProjectHistory(historyRoot, {
      sessionId: "solid-differential",
      walEpoch: "solid-differential-epoch",
      mode: "serving",
    }).history;
    const captured: AcceptedClientRevisionEvidence[] = [];
    const publication: FinalProjectPublicationBuilderV2 = Object.freeze({
      async build(value: Parameters<FinalProjectPublicationBuilderV2["build"]>[0]) {
        const cold = value.clientPublication.cold;
        if (cold === undefined)
          throw new Error("the differential requires a whole-root client module");
        const native = decodeAcceptedServerArtifact(
          value.serverArtifact.bytes,
        ).nativeSolidDataOperations;
        captured.push(
          Object.freeze({
            compilerExecutionId: value.clientPublication.compilerExecutionId,
            projectId: value.sourceTarget.head.projectId,
            sourceTarget: value.sourceTarget,
            applicationPlan: value.applicationPlan,
            signalPlan: value.signalPlan,
            ...(native === undefined
              ? {}
              : {
                  serverIdentities: nativeServerIdentitiesV1(
                    decodeNativeSolidDataOperations(native),
                  ),
                }),
            client: Object.freeze({
              cold: Object.freeze({
                hash: cold.hash,
                bytes: Uint8Array.from(cold.bytes),
              }),
            }),
          }),
        );
        const browser = artifact(`solid-differential-browser:${captured.length}`);
        const serving = artifact(`solid-differential-serving:${captured.length}`);
        const serverPieces = acceptedServerArtifactPiecesOf(value.serverArtifact.bytes);
        return Object.freeze({
          intent: Object.freeze({
            revision: 4 as const,
            head: value.occurrence.head,
            sourceManifestId: value.occurrence.sourceManifestId,
            projectAssetManifestId: value.occurrence.projectAssetManifestId,
            normalizedProjectRevisionId: value.occurrence.normalizedProjectRevisionId,
            sourceTarget: value.sourceTarget,
            content: Object.freeze({
              kind: "install-required" as const,
              expectedWorkspaceRevision: value.expectedWorkspaceRevision,
            }),
            clientArtifactId: value.clientPublication.compilerExecutionId,
            serverArtifactId: value.serverArtifact.id,
            serverPieceIds: Object.freeze(serverPieces.map((piece) => piece.id).sort()),
            ...(value.prepared.ecosystem === undefined
              ? {}
              : { ecosystem: value.prepared.ecosystem }),
            ...(value.style === null
              ? {}
              : {
                  style: Object.freeze({
                    acceptedStyleStateId: value.style.binding.acceptedStyleStateId,
                    styleArtifactId: value.style.binding.artifactId,
                  }),
                }),
            browserShellRuntimeId: browser.id,
            servingContractId: serving.id,
          }),
          artifacts: Object.freeze([
            value.serverArtifact,
            ...serverPieces,
            ...value.ecosystemArtifacts,
            browser,
            serving,
          ]),
        });
      },
    });
    const catalog = SolidCatalogSurface.open();
    const host = createProjectAuthoringHostV2({
      session: createProjectAuthoringSessionFifo(),
      history,
      authorities: Object.freeze({
        tenantId: PROJECT_ID,
        clientEcosystemBuilder: Object.assign(
          async (options: Parameters<EcosystemBundleBuilder>[0]) => {
            try {
              return await input.clientEcosystemBuilder(options);
            } catch (error) {
              throw new Error(
                `differential ecosystem ${JSON.stringify(options.specifiers)}: ${
                  error instanceof Error ? error.message : String(error)
                }`,
                { cause: error },
              );
            }
          },
          input.clientEcosystemBuilder,
        ),
        solidCatalog: catalog,
        createCheckerBackend: factory,
      }),
      producers: Object.freeze({
        projectId: PROJECT_ID,
        activationId: hashCanonicalId("b3:", E.encode(`${PROJECT_ID}:activation`)),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: "app/main.tsx",
        clientPorts: Object.freeze({
          publish: async (modules: readonly { readonly hash: string }[]) =>
            Object.freeze({
              imageId: asReleaseImageId(modules[0]!.hash),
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
        gateRuleEpoch: "solid-differential-policy/1",
        policyContextId: hashCanonicalId("b3:", E.encode("solid-differential-policy")),
        evaluate: () => Object.freeze({ outcome: "allow" as const }),
      }),
      delivery: Object.freeze({
        workspacePrecondition: () => Object.freeze({ kind: "absent" as const }),
        publication,
      }),
    });

    const versions = Object.entries(input.sources);
    let previousSource: string | undefined;
    for (const [version, source] of versions) {
      const snapshot = host.acceptedSnapshot();
      const request =
        snapshot === null
          ? Object.freeze({
              kind: "project-opening" as const,
              source: Object.freeze({
                revision: 1 as const,
                files: Object.freeze([
                  Object.freeze({
                    path: "app/main.tsx",
                    kind: "module" as const,
                    bytes: E.encode(source),
                  }),
                ]),
              }),
              assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
              derivationContext: context(factory),
            })
          : Object.freeze({
              kind: "project-source" as const,
              change: Object.freeze({
                kind: "source-change" as const,
                version: 1 as const,
                basis: snapshot,
                changes: Object.freeze([
                  Object.freeze({
                    operation: "replace-source-unit" as const,
                    path: "app/main.tsx",
                    expectedContentHash: await sourceContentHash(E.encode(previousSource!)),
                    source: E.encode(source),
                  }),
                ]) as readonly [
                  Readonly<{
                    operation: "replace-source-unit";
                    path: "app/main.tsx";
                    expectedContentHash: `b3:${string}`;
                    source: Uint8Array;
                  }>,
                ],
              }),
              derivationContext: context(factory),
            });
      const assessed = await host.authoring.assess(request, new AbortController().signal);
      if (assessed.kind !== "ready") {
        throw new Error(
          `differential ${version} acceptance was not ready: ${JSON.stringify(assessed)}`,
        );
      }
      const accepted = await host.authoring.commit(
        assessed.candidate,
        undefined,
        new AbortController().signal,
        "agent",
      );
      if (accepted.kind !== "accepted") {
        throw new Error(`differential ${version} was not accepted: ${JSON.stringify(accepted)}`);
      }
      previousSource = source;
    }
    if (captured.length !== versions.length) {
      throw new Error(
        `accepted differential captured ${captured.length}/${versions.length} revisions`,
      );
    }
    const result = Object.freeze(
      Object.fromEntries(versions.map(([version], index) => [version, captured[index]!])),
    );
    if (input.cache !== undefined) {
      await writeAcceptedEvidenceCache(input.cache, input.sources, result);
    }
    return result;
  } finally {
    await Promise.all([...backends].map((backend) => backend.close()));
    await history?.close();
    await rm(root, { recursive: true, force: true });
  }
}

let acceptedRevisions:
  | Promise<Readonly<Record<string, AcceptedClientRevisionEvidence>>>
  | undefined;

/** Reuse the immutable production acceptance evidence across builds in one gate process. */
export function acceptDifferentialClientRevisions(
  input: Readonly<{
    sources: Readonly<Record<string, string>>;
    clientEcosystemBuilder: EcosystemBundleBuilder;
    cache?: AcceptedEvidenceCache;
  }>,
): Promise<Readonly<Record<string, AcceptedClientRevisionEvidence>>> {
  acceptedRevisions ??= acceptDifferentialClientRevisionsOnce(input).catch((error: unknown) => {
    acceptedRevisions = undefined;
    throw error;
  });
  return acceptedRevisions;
}

export const DIFFERENTIAL_ACCEPTED_PROJECT_ID = PROJECT_ID;
