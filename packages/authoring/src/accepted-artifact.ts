/**
 * Sole builder for the served image admitted by live acceptance or rebuilt
 * from an accepted project.
 *
 * Callers supply the exact acceptance inputs, whether they come from the
 * pre-commit candidate or durable accepted state. This module owns carrier
 * lookup, the carrier's lexical entity/import environment, the complete
 * project-derived operation/query/reference rows, and the product's bounded
 * NF execution profile.
 */
import type { AssetEntry, VersionArtifact } from "@karst/app-host/publication";
import type { AdmittedNativeSolidDataOperationsArtifact } from "@karst/atlas";
import type { AdmissionConfigurationV1 } from "@karst/nf-core";

import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "./publish";
import type { DerivedProject } from "./project-derive";
import type { BareImportRule } from "./server-module-packages";

export interface BuildAcceptedProjectArtifactInput {
  readonly project: DerivedProject;
  readonly tenantId: string;
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly coordinate:
    | Readonly<{
        readonly kind: "publication";
        readonly versionId: string;
        readonly carrierPath: string;
      }>
    /** Commissioned NF-id accepted artifacts that were never publication-coordinate images. */
    | Readonly<{ readonly kind: "module"; readonly carrierPath: string }>;
  readonly assets?: readonly AssetEntry[];
  readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
  /** The project's bare package import rule; absent admits only release packages. */
  readonly bareImports?: BareImportRule;
}

export type AcceptedArtifactCorrespondenceReason =
  | "activation-build-inputs-artifact-pins-missing"
  | "publication-carrier-path-unreadable"
  | "publication-carrier-path-ambiguous"
  | "publication-carrier-path-missing";

export type AcceptedArtifactCorrespondenceError = Error & {
  readonly code: "KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED";
  readonly fault: "system";
  readonly reason: AcceptedArtifactCorrespondenceReason;
  readonly repair: Readonly<{
    readonly id: "report-system-fault";
    readonly params: Readonly<{
      readonly component: "correspondence-certificate";
      readonly path?: string;
    }>;
  }>;
};

/** Registered KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED carrier-correspondence diagnostic shared by rebuild callers. */
export function acceptedArtifactCorrespondenceError(
  reason: AcceptedArtifactCorrespondenceReason,
  carrierPath?: string,
): AcceptedArtifactCorrespondenceError {
  return Object.assign(
    new Error(
      `KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED: accepted artifact correspondence failed — ${reason}`,
    ),
    {
      code: "KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED" as const,
      fault: "system" as const,
      reason,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          component: "correspondence-certificate" as const,
          ...(carrierPath === undefined ? {} : { path: carrierPath }),
        }),
      }),
    },
  ) as AcceptedArtifactCorrespondenceError;
}

export async function buildAcceptedProjectArtifact(
  input: BuildAcceptedProjectArtifactInput,
): Promise<VersionArtifact> {
  const carrierPath = input.coordinate.carrierPath;
  const carriers = input.project.files.filter((file) => file.path === carrierPath);
  if (carriers.length === 0) {
    throw acceptedArtifactCorrespondenceError("publication-carrier-path-unreadable", carrierPath);
  }
  if (carriers.length !== 1) {
    throw acceptedArtifactCorrespondenceError("publication-carrier-path-ambiguous", carrierPath);
  }
  const carrier = carriers[0]!;
  return buildPartitionedVersionArtifact({
    project: input.project,
    tenantId: input.tenantId,
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: input.admissionConfiguration,
    base: {
      ...(input.coordinate.kind === "publication"
        ? {
            publication: {
              versionId: input.coordinate.versionId,
              carrierPath,
            },
          }
        : {}),
      modulePath: carrierPath,
      imports: carrier.imports,
      ...(input.assets === undefined ? {} : { assets: input.assets }),
      ...(input.bareImports === undefined ? {} : { bareImports: input.bareImports }),
      ...(input.nativeSolidDataOperations === undefined
        ? {}
        : { nativeSolidDataOperations: input.nativeSolidDataOperations }),
      ...(input.project.serverOperations === undefined
        ? {}
        : { serverOperations: input.project.serverOperations }),
    },
  });
}
