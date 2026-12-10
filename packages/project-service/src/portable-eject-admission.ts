import { hashCanonicalId } from "@karst/crypto";
import {
  acceptedProjectRevisionIdV2,
  asReleaseImageId,
  type CompleteCanonicalProjectSourceV1,
} from "@karst/atlas";
import {
  canonicalCompleteProjectAssetsV1,
  BOUNDED_SERVER_NF_PROFILE,
  createProjectAdmissionGate,
  createProjectAdmissionPolicyV1,
  createProjectColdStyleProvider,
  createProjectOwnerProviderV1,
  createProjectRevisionPreparer,
  createT3fColdStyleCorpusProvider,
  type AdmissionAssessmentV2,
  type CompleteCanonicalProjectAssetsV1,
  type GateAssessmentAttempt,
  type ProspectiveAcceptedOccurrenceProjectionV2,
} from "@karst/authoring/project-session";
import { createColdStyleProvider } from "@karst/style-engine/cold-style-provider";
import { createPinnedColdStyleRuntime } from "@karst/style-engine/cold-style-runtime";
import type { AdmissionConfigurationV1 } from "@karst/nf-core";
import type { DtsServingProjection } from "@karst/nf-transform";
import type { InstalledKarstRuntimeAuthority } from "./installed-runtime-authority.js";
import {
  createProjectSessionAuthorities,
  projectBaseDerivationContextV1,
  type ProjectAuthoringSettingsV1,
} from "./session-authorities.js";
import { createInstalledCheckerSelectionOwnerV1 } from "./installed-checker-selection.js";
import { bareImportRuleOf } from "./project-dependencies.js";
import { type KarstAdmissionConfirmations, type KarstTypeChecker } from "./definition.js";
import { readTreeCatalogRecordsV1 } from "./tree-catalog-records.js";

export interface PortableEjectAdmissionInputV1 {
  readonly projectRoot: string;
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly assets: CompleteCanonicalProjectAssetsV1;
  readonly installedRuntimeAuthority: InstalledKarstRuntimeAuthority;
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly servingProjection: DtsServingProjection;
  /**
   * The ejected project's `admission.confirmations`. Required: this entry point
   * carries no parsed configuration, and defaulting it here would judge the
   * export under a policy the project does not have.
   */
  readonly admissionConfirmations: KarstAdmissionConfirmations;
  /**
   * The ejected project's resolved `admission.typeChecker`. Required for the same
   * reason as `admissionConfirmations`.
   */
  readonly typeChecker: KarstTypeChecker;
  /** The ejected project's configured entry module. Required for the same reason. */
  readonly entryModule: string;
  /** The ejected project's effective auto-repair and auto-reprint settings. Absent is both off. */
  readonly authoring?: ProjectAuthoringSettingsV1;
}

export type PortableEjectAdmissionResultV1 =
  | {
      readonly kind: "admitted";
      readonly prepared: Readonly<{
        readonly preparedId: `prep3_b3:${string}`;
        readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
        readonly sourceManifestId: `sm1_b3:${string}`;
        readonly projectAssetManifestId: `pam1_b3:${string}`;
      }>;
      readonly assessment: AdmissionAssessmentV2;
    }
  | {
      readonly kind: "refused" | "held" | "cancelled";
      readonly stage: "preparation" | "gate" | "settlement";
      readonly diagnostics: readonly unknown[];
      readonly assessment?: AdmissionAssessmentV2;
    };

function assessmentDiagnostics(attempt: GateAssessmentAttempt): readonly unknown[] {
  if (attempt.kind === "refused") return attempt.assessment.diagnostics;
  if (attempt.kind === "held") return attempt.diagnostics;
  return [];
}

/**
 * Run one fresh final opening preparation and gate assessment without committing
 * history, delivery, or workspace state.
 */
export async function assessPortableEjectAdmissionV1(
  input: PortableEjectAdmissionInputV1,
  signal: AbortSignal = new AbortController().signal,
): Promise<PortableEjectAdmissionResultV1> {
  const authorities = await createProjectSessionAuthorities(
    input.projectRoot,
    input.installedRuntimeAuthority,
    input.servingProjection,
  );
  const selection = createInstalledCheckerSelectionOwnerV1(
    authorities.projectDependencies,
    input.servingProjection,
    { checker: input.typeChecker },
  );
  try {
    const baseContext = projectBaseDerivationContextV1(
      authorities,
      input.admissionConfiguration.candidateDiscoveryMode,
      input.authoring,
      input.admissionConfiguration,
    );
    const openingSelection = selection.select(baseContext);
    // An ejected tree has no history: its markers resolve against its records file.
    const records = await readTreeCatalogRecordsV1(input.projectRoot);
    const facts = Object.freeze({
      accepted: () => null,
      loadAccepted: async () => Object.freeze({ kind: "missing" as const }),
      readCatalogRecords: (digests: readonly string[]) =>
        new Map(
          digests.flatMap((digest) => {
            const record = records.get(digest);
            return record === undefined ? [] : [[digest, record] as const];
          }),
        ),
    });
    const recovery = Object.freeze({
      loadStyle: async () =>
        Object.freeze({
          kind: "held" as const,
          diagnostics: [
            Object.freeze({
              code: "KST_PROJECT_HOST_OPERATION_FAILED",
              fault: "system" as const,
              message: "portable opening cannot load accepted style material",
              repair: Object.freeze({
                id: "report-system-fault",
                params: Object.freeze({
                  component: "portable-eject-admission",
                }),
              }),
            }),
          ] as const,
        }),
    });
    const styleRuntime = createPinnedColdStyleRuntime({
      native: authorities.finalStyle.native,
      admitted: authorities.finalStyle.admitted,
      catalogContract: authorities.finalStyle.catalogContract,
      cssTransformProvider: authorities.finalStyle.cssTransformProvider,
      classScannerProvider: authorities.finalStyle.classScannerProvider,
    });
    const style = createProjectColdStyleProvider({
      corpus: createT3fColdStyleCorpusProvider({
        candidateDiscovery: input.admissionConfiguration.candidateDiscoveryMode,
        provenance: Object.freeze({
          origin: "session" as const,
          generationTier: "workspace-author" as const,
        }),
        native: authorities.finalStyle.native,
        admitted: authorities.finalStyle.admitted,
        catalogContract: authorities.finalStyle.catalogContract,
        preferredModule: input.entryModule,
      }),
      style: createColdStyleProvider({
        ...styleRuntime,
        loadAccepted: async () =>
          Object.freeze({
            kind: "held" as const,
            diagnostics: [
              Object.freeze({
                code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                fault: "system" as const,
                message: "portable opening has no accepted style state",
                repair: Object.freeze({
                  id: "report-system-fault",
                  params: Object.freeze({
                    component: "portable-eject-admission",
                  }),
                }),
              }),
            ] as const,
          }),
      }),
    });
    const clientPorts = Object.freeze({
      publish: async (modules: readonly { readonly hash: string }[]) =>
        Object.freeze({
          imageId: asReleaseImageId(
            hashCanonicalId(
              "b3:",
              new TextEncoder().encode(modules.map((module) => module.hash).join("\0")),
            ),
          ),
        }),
    });
    const preparation = createProjectRevisionPreparer({
      facts,
      installedChecker: selection.backendSelector,
      recovery,
      owners: createProjectOwnerProviderV1({
        projectId: input.projectRoot,
        tenantId: authorities.tenantId,
        activationId: hashCanonicalId(
          "b3:",
          new TextEncoder().encode(`portable-eject-admission-v1\0${input.projectRoot}`),
        ),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        ...(authorities.finalDerivation.serverModuleContextMode === undefined
          ? {}
          : {
              contextMode: authorities.finalDerivation.serverModuleContextMode,
            }),
        bareImports: bareImportRuleOf(authorities.projectDependencies),
        preferredModule: input.entryModule,
        clientPorts,
        sourceRosterHead: (normalizedProjectRevisionId) =>
          Object.freeze({
            sessionId: "portable-eject-admission",
            walEpoch: "portable-eject-admission-v1",
            seq: 0,
            projectId: normalizedProjectRevisionId,
          }),
        clientEcosystemBuilder: authorities.clientEcosystemBuilderFor(),
      }),
      solidCatalog: authorities.solidCatalog,
      style,
      autoRepair: input.authoring?.autoRepair === true,
    });
    const assets = canonicalCompleteProjectAssetsV1(
      input.assets,
      input.source.files.map((file) => file.path),
    );
    const preparedAttempt = await preparation.preparer.prepare(
      Object.freeze({
        kind: "project-opening" as const,
        source: input.source,
        assets,
        derivationContext: openingSelection.context,
      }),
      signal,
    );
    if (preparedAttempt.outcome.kind !== "prepared") {
      return Object.freeze({
        kind:
          preparedAttempt.outcome.kind === "refused"
            ? "refused"
            : preparedAttempt.outcome.kind === "cancelled"
              ? "cancelled"
              : "held",
        stage: "preparation" as const,
        diagnostics:
          "diagnostics" in preparedAttempt.outcome
            ? preparedAttempt.outcome.diagnostics
            : Object.freeze([]),
      });
    }
    const prepared = preparedAttempt.outcome.revision;
    let assessed: GateAssessmentAttempt | undefined;
    let occurrence: ProspectiveAcceptedOccurrenceProjectionV2 | undefined;
    let gateFailure: unknown;
    try {
      const handoff = preparation.preparedHandoff(prepared);
      if (handoff === undefined)
        throw new TypeError("portable preparation omitted its authentic handoff");
      const head = Object.freeze({
        sessionId: "portable-eject-admission",
        walEpoch: "portable-eject-admission-v1",
        seq: 0,
        projectId: prepared.normalizedProject.normalizedProjectRevisionId,
      });
      const occurrenceBase = Object.freeze({
        head,
        sourceManifestId: handoff.facts.source.manifest.manifestId,
        projectAssetManifestId: handoff.facts.assets.manifest.manifestId,
        normalizedProjectRevisionId: prepared.normalizedProject.normalizedProjectRevisionId,
      });
      occurrence = Object.freeze({
        revision: 2,
        kind: "opening",
        requestId: prepared.occurrenceRequest.requestId,
        from: null,
        ...occurrenceBase,
        headProjectId: occurrenceBase.normalizedProjectRevisionId,
        acceptedRevisionId: acceptedProjectRevisionIdV2(occurrenceBase),
      });
      const policy = createProjectAdmissionPolicyV1({
        confirmations: input.admissionConfirmations,
      });
      assessed = await createProjectAdmissionGate({ preparation, policy }).assess(
        prepared,
        occurrence,
        Object.freeze({ kind: "opening" }),
        Object.freeze({
          revision: 1,
          gateRuleEpoch: policy.gateRuleEpoch,
          policyContextId: policy.policyContextId,
        }),
        signal,
      );
    } catch (error) {
      gateFailure = error;
    }
    const settled = await preparation.settlement.settle(
      prepared,
      Object.freeze({
        kind: "not-committed",
        preparedRevisionId: prepared.preparedId,
      }),
    );
    if (settled.kind === "held") {
      return Object.freeze({
        kind: "held",
        stage: "settlement",
        diagnostics: settled.diagnostics,
        ...(assessed !== undefined && "assessment" in assessed
          ? { assessment: assessed.assessment }
          : {}),
      });
    }
    if (gateFailure !== undefined || assessed === undefined || occurrence === undefined) {
      return Object.freeze({
        kind: "held",
        stage: "gate",
        diagnostics: Object.freeze([
          gateFailure ?? new TypeError("portable gate produced no assessment"),
        ]),
      });
    }
    if (assessed.kind !== "allow") {
      return Object.freeze({
        kind:
          assessed.kind === "refused"
            ? "refused"
            : assessed.kind === "cancelled"
              ? "cancelled"
              : "held",
        stage: "gate",
        diagnostics: assessmentDiagnostics(assessed),
        ...("assessment" in assessed ? { assessment: assessed.assessment } : {}),
      });
    }
    return Object.freeze({
      kind: "admitted",
      prepared: Object.freeze({
        preparedId: prepared.preparedId,
        normalizedProjectRevisionId: prepared.normalizedProject.normalizedProjectRevisionId,
        sourceManifestId: occurrence.sourceManifestId,
        projectAssetManifestId: occurrence.projectAssetManifestId,
      }),
      assessment: assessed.assessment,
    });
  } finally {
    try {
      await selection.close();
    } finally {
      await authorities.close?.();
    }
  }
}
