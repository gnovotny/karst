/**
 * Program client issuer.
 *
 * `issueProgramClientSuccessor` turns one saved program revision and the client
 * image a browser runs into the client NF record of that revision on that
 * image, with a fresh activation id (an in-place update, names the mount's existing one),
 * or coded refusals. `successor` writes it as one
 * `nf-successor/6` message per host basis. It writes nothing and
 * decides nothing about lifecycle: the activation owner chooses when to issue and which head
 * and image to name.
 *
 * Steps:
 *
 * 1. The image is the client artifact the accepted occurrence's delivery names
 *    (KST_PROGRAM_CLIENT_IMAGE_MISSING `image-unavailable` without one). The caller loaded the occurrence once
 *    from durable history and passes it in, so the source the program is bound to is
 *    the source that image was built from, read once.
 * 2. Read the program basis of the revision at that occurrence
 *    (`ports.bases.programBasisAt`): the retained basis, or the saved source
 *    assembled there warm from the program's retained one (the same
 *    assembly requalification runs). A saved module that no
 *    longer assembles because an application export it binds is gone refuses
 *    KST_PROGRAM_CLIENT_ROSTER_STALE `roster-unresolved` naming the saved row; a basis whose material
 *    differs from the revision's (an export's call ABI changed, an environment
 *    or cross-host row changed) refuses KST_PROGRAM_CLIENT_ROSTER_STALE `roster-changed`. Both mean the
 *    saved revision needs readmission or suspension, not a silently different
 *    program.
 * 3. The activation record (`programActivationRecordV1`): the basis's client
 *    record with the image written into its external-target table, every unit
 *    reused, qualified at the issuer against the image (unit facts reused,
 *    composition re-run). Memoized per (revision, image): N browsers on one
 *    image prepare it once.
 * 4. `successor` writes it as one `NfSuccessorV1` per host basis: the
 *    record, the units the mount's running record lacks, `binding.program-client`
 *    (the image's accepted selector, the activation id and the native query
 *    sources stay outside the units) and record-keyed evidence only when the
 *    mount runs the authoring predecessor (the base revision's record on the
 *    same image). The record carries the client entries (every exported client
 *    component, `client:<modulePath>#<name>`); their nodes keep the
 *    `defaultExport` flag, so the mount derives the default entry from the
 *    program.
 */
import { workCount } from "@karst/crypto/work";

import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type { NfRecordV1, ProgramAcceptedSelector } from "@karst/nf-core";
import { asReleaseImageId, type ProgramAuthoredSiteBasisV1 } from "@karst/atlas";

import {
  issueInterpretedSuccessorV1,
  type InterpretedBasisV1,
  type InterpretedTransitionV1,
} from "./interpreted-successor-issuer.js";
import {
  programActivationRecordV1,
  programMaterialDriftV1,
  type ProgramRosterRowV1,
} from "./program-activation-record.js";
import { programStyleCandidatesFromUnitsV1 } from "./program-styles.js";
import { programCodedErrorDiagnosticV1, type ProgramMaterialV1 } from "./program-assembly.js";
import {
  isProgramCodedErrorV1,
  programAppDeclaresExportV1,
  programSourceIdV1,
  type ProgramBasisPortV1,
} from "./program-basis.js";
import type {
  AcceptedProjectRevisionSelectorV2,
  ProgramDiagnostic,
  ProgramRevisionId,
} from "./program-records.js";

export interface ProgramClientSuccessorIssueInput {
  readonly revision: {
    readonly revisionId: ProgramRevisionId;
    readonly baseRevisionId: ProgramRevisionId | null;
    readonly material: ProgramMaterialV1;
  };
  /**
   * The accepted occurrence the browser's client image was delivered from, as history loaded it
   * (`loadAcceptedRevision` of the image's selector); a held load refuses with its diagnostics.
   */
  readonly occurrence: Awaited<ReturnType<NativeAcceptedProjectHistory["loadAcceptedRevision"]>>;
  /**
   * An in-place update names the mount's existing client activation, which the
   * target successor must carry. Absent, a fresh id is minted (`ports.newActivationId`).
   */
  readonly activationId?: string;
  /** The revision is not saved (a stream candidate, a first preview): the record says so. */
  readonly unsaved?: boolean;
}

export interface ProgramClientSuccessorIssuePorts {
  /** The program basis of the revision at the image's occurrence (the program service). */
  readonly bases: ProgramBasisPortV1;
  /** Fresh lowercase UUID per call; defaults to `crypto.randomUUID`. */
  readonly newActivationId?: () => string;
}

/** A record a mount runs, as the activation owner issued it: the revision it carries. */
export interface ProgramClientRecordV1 extends InterpretedBasisV1 {
  readonly record: NfRecordV1;
  readonly clientLibraries?: ProgramMaterialV1["clientLibraries"];
  readonly revisionId: ProgramRevisionId;
  /** The exact source basis of the record's `siteRosterId` (`ProgramActivationRecordV1.sourceBasis`). */
  readonly sourceBasis: ProgramAuthoredSiteBasisV1;
  /**
   * Issued for a revision that is not saved (a stream candidate, a first preview): its output is
   * provisional and its source basis names no saved revision.
   */
  readonly unsaved?: true;
}

interface ProgramClientSuccessorRequestV1 {
  /** The record the mount runs, when the owner knows it; null sends every unit. */
  readonly basis: ProgramClientRecordV1 | null;
  /** A streamed (unsaved) candidate: its stream position; the evidence step is then `candidate`. */
  readonly stream?: {
    readonly streamId: string;
    readonly seq: number;
    readonly partialProjectionId?: string;
  };
}

export type ProgramClientSuccessorIssueResult =
  | {
      readonly ok: true;
      /** The activation id every message of this issue binds (`binding.activationId`). */
      readonly activationId: string;
      readonly acceptedSelector: ProgramAcceptedSelector;
      /** The issued client record, for the owner to name as a later basis. */
      readonly record: ProgramClientRecordV1;
      /** The revision's class candidates, from its units when the saved material has none. */
      readonly styleCandidates: readonly string[];
      /** Canonical successor message bytes for one host basis. */
      successor(request: ProgramClientSuccessorRequestV1): Uint8Array;
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

type ProgramClientRosterReason = "roster-unresolved" | "roster-changed";

/** KST_PROGRAM_CLIENT_IMAGE_MISSING: the occurrence has no delivered client image to issue against. */
function imageUnavailable(selector: AcceptedProjectRevisionSelectorV2): ProgramDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_IMAGE_MISSING",
    fault: "system" as const,
    message: `Program client image not established (image-unavailable): ${selector.acceptedRevisionId}`,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({
        reason: "image-unavailable",
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      }),
    }),
  });
}

function rosterDiagnostic(
  reason: ProgramClientRosterReason,
  row: ProgramRosterRowV1 | null,
): ProgramDiagnostic {
  const at =
    row === null
      ? ""
      : `: ${row.importingModulePath}#${row.localName} -> ${row.targetModulePath}#${row.exportName}`;
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_ROSTER_STALE",
    fault: "user" as const,
    message: `Program client roster no longer resolves against the client image (${reason})${at}`,
    repair: Object.freeze({
      id: "readmit-program",
      params: Object.freeze({
        reason,
        importingModulePath: row?.importingModulePath ?? null,
        localName: row?.localName ?? null,
        module: row?.targetModulePath ?? null,
        export: row?.exportName ?? null,
      }),
    }),
  });
}

/** Issue one saved revision's program client record against one client image. */
export async function issueProgramClientSuccessor(
  input: ProgramClientSuccessorIssueInput,
  ports: ProgramClientSuccessorIssuePorts,
): Promise<ProgramClientSuccessorIssueResult> {
  const { material } = input.revision;
  const loaded = input.occurrence;
  if (loaded.kind !== "loaded") {
    return {
      ok: false,
      diagnostics: Object.freeze(
        loaded.diagnostics.map((row) =>
          Object.freeze({
            code: row.code,
            fault: row.fault,
            message: `${row.code} accepted source occurrence unavailable`,
            repair: Object.freeze({
              id: row.repair.id,
              params: JSON.parse(
                JSON.stringify(row.repair.params ?? {}),
              ) as ProgramDiagnostic["repair"]["params"],
            }),
          }),
        ),
      ),
    };
  }
  const selector: AcceptedProjectRevisionSelectorV2 = loaded.value;
  const delivered = loaded.material.deliveryIntent?.clientArtifactId;
  if (delivered === undefined) return { ok: false, diagnostics: [imageUnavailable(selector)] };
  const releaseImageId = asReleaseImageId(delivered);

  // The program basis at the image's occurrence: a selector move is settled here, never skipped.
  const savedLinks = material.externalLinks.filter((row) => row.projection === "client");
  const at = await ports.bases.programBasisAt({ revision: input.revision, occurrence: loaded });
  if (!at.ok) {
    const app = at.app;
    const unresolved =
      app === undefined
        ? undefined
        : savedLinks.find(
            (row) => !programAppDeclaresExportV1(app, row.targetModulePath, row.exportName),
          );
    return {
      ok: false,
      diagnostics:
        unresolved === undefined
          ? at.diagnostics
          : Object.freeze([rosterDiagnostic("roster-unresolved", unresolved), ...at.diagnostics]),
    };
  }
  const basis = at.basis;
  const drift = programMaterialDriftV1(material, basis.material, "client");
  if (drift !== undefined)
    return { ok: false, diagnostics: [rosterDiagnostic("roster-changed", drift.row)] };
  const issued = await programActivationRecordV1({
    basis,
    projection: "client",
    releaseImageId,
    revisionId: input.revision.revisionId,
  });
  if (!issued.ok) return { ok: false, diagnostics: issued.diagnostics };
  const { activation } = issued;
  // The closure the page loads binds the image's extension, so the page keeps one instance of
  // each module; one admitted against another extension would refuse there (BUGS #1501).
  let clientLibraries = material.clientLibraries;
  if (clientLibraries !== undefined && ports.bases.clientLibrariesAt !== undefined) {
    try {
      clientLibraries = await ports.bases.clientLibrariesAt(clientLibraries, loaded);
    } catch (error) {
      // As assembly reports its closure (`program-assembly.ts`): a coded refusal, or the
      // dependency authority's fault.
      return {
        ok: false,
        diagnostics: [
          isProgramCodedErrorV1(error)
            ? programCodedErrorDiagnosticV1(error)
            : Object.freeze({
                code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED",
                fault: "system" as const,
                message: "Program client libraries lack an admitted closure",
                repair: Object.freeze({
                  id: "report-system-fault",
                  params: Object.freeze({ reason: "dependency-authority-unavailable" }),
                }),
              }),
        ],
      };
    }
  }

  // The authoring transition from the base revision: its catalog correspondence when the catalog
  // evidence names the exact source this record runs (the program's source at the image's occurrence).
  const catalog = material.catalogEvidence;
  const catalogRelation =
    catalog === undefined ||
    catalog.previousRevisionId !== input.revision.baseRevisionId ||
    catalog.relation.nextSourceId !== programSourceIdV1(basis)
      ? null
      : catalog.relation;
  const acceptedSelector: ProgramAcceptedSelector = Object.freeze({
    acceptedRevisionId: selector.acceptedRevisionId,
    acceptedRecordId: selector.acceptedRecordId,
  });
  const activationId =
    input.activationId ?? ports.newActivationId?.() ?? globalThis.crypto.randomUUID();
  const querySources = material.nativeQuerySources;
  const interpreted = activation.issued;
  if (activation.sourceBasis === null)
    throw new TypeError("Program client activation record has no source basis");
  const record: ProgramClientRecordV1 = Object.freeze({
    id: interpreted.id,
    roster: interpreted.roster,
    record: interpreted.record,
    revisionId: input.revision.revisionId,
    sourceBasis: activation.sourceBasis,
    ...(clientLibraries === undefined ? {} : { clientLibraries }),
    ...(input.unsaved === true ? { unsaved: true as const } : {}),
  });
  const successor = (request: ProgramClientSuccessorRequestV1): Uint8Array => {
    const basis = request.basis;
    // The authoring predecessor is the base revision; a mount running it on this image runs its record.
    const transition: InterpretedTransitionV1 | null =
      basis === null ||
      input.revision.baseRevisionId === null ||
      basis.revisionId !== input.revision.baseRevisionId
        ? null
        : Object.freeze({
            predecessor: basis.id,
            step: request.stream === undefined ? ("accepted" as const) : ("candidate" as const),
            breaks: Object.freeze([]),
            ...(catalogRelation === null
              ? {}
              : {
                  catalog: {
                    catalogPairs: catalogRelation.catalogPairs,
                    catalogResets: catalogRelation.catalogResets,
                  },
                }),
          });
    const bytes = issueInterpretedSuccessorV1({
      target: interpreted,
      basis,
      transition,
      binding: Object.freeze({
        kind: "program-client" as const,
        programRevisionId: input.revision.revisionId,
        predecessorProgramRevisionId: input.revision.baseRevisionId,
        clientReleaseImageId: releaseImageId,
        acceptedSelector,
        activationId,
        querySources,
        ...(clientLibraries === undefined ? {} : { clientLibraries: clientLibraries.refs }),
        ...(request.stream === undefined ? {} : { stream: request.stream }),
      }),
    }).bytes;
    workCount("project-service.program-client-successor.bytes", bytes.length);
    return bytes;
  };
  const styleCandidates =
    material.styleCandidates ?? programStyleCandidatesFromUnitsV1(activation.units.values());
  return { ok: true, activationId, acceptedSelector, record, styleCandidates, successor };
}
