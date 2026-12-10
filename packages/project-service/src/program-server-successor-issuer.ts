/**
 * Program server issuer. The server counterpart of `program-client-successor-issuer.ts`: one saved
 * revision, the exact accepted occurrence it is eligible at and the server source image the host
 * serves for that occurrence become the revision's server NF record, sent as one
 * `nf-successor/6` message per host basis, or coded refusals. It writes nothing;
 * the activation owner decides when to issue and which basis to name.
 *
 * Steps:
 *
 * 1. Load the accepted occurrence (`selector`) from durable history; its module files are the
 *    application source the projection is prepared against.
 * 2. Read the program basis of the revision at that occurrence (`ports.bases.programBasisAt`),
 *    as the client issuer does. A saved module that no longer assembles because an application
 *    export it binds is gone refuses KST_PROGRAM_SERVER_ROSTER_STALE `roster-unresolved`; a basis whose material differs
 *    from the revision's refuses KST_PROGRAM_SERVER_ROSTER_STALE `roster-changed`. Requalification normally suspends such
 *    a revision first; these refusals keep issuance from preparing something else if it has not.
 * 3. The activation record (`programActivationRecordV1`): the basis's server record with the
 *    image's `esm` partition (`external-image`, the source `ReleaseImageId`) written into its
 *    external-target table, every unit reused, memoized per (basis, image).
 * 4. `successor(basis)` writes the record and the units `basis` lacks (every unit when the basis
 *    is null), with `binding.server.program` (revision, activation id and the native query sources)
 *    outside the content-addressed parts. The host installs it without linking, encoding or
 *    hashing; it refuses KST_SERVER_SUCCESSOR_BASIS_MISMATCH when it does not hold `basis`.
 */
import { workCount } from "@karst/crypto/work";

import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type { NfRecordV1, ProgramAcceptedSelector } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";

import {
  issueInterpretedSuccessorV1,
  type InterpretedBasisV1,
} from "./interpreted-successor-issuer.js";
import {
  programActivationRecordV1,
  programMaterialDriftV1,
  type ProgramRosterRowV1,
} from "./program-activation-record.js";
import type { ProgramMaterialV1 } from "./program-assembly.js";
import { programAppDeclaresExportV1, type ProgramBasisPortV1 } from "./program-basis.js";
import type {
  AcceptedProjectRevisionSelectorV2,
  ProgramDiagnostic,
  ProgramRevisionId,
} from "./program-records.js";
import { acceptedLoadDiagnostics } from "./program-service.js";

const PROGRAM_SERVER_ROSTER_UNRESOLVED = "KST_PROGRAM_SERVER_ROSTER_STALE" as const;

/** The server source image the host serves for one accepted occurrence. */
export interface ProgramServerSourceImage {
  readonly releaseImageId: ReleaseImageId;
}

export interface ProgramServerSuccessorIssueInput {
  readonly revision: {
    readonly revisionId: ProgramRevisionId;
    readonly baseRevisionId: ProgramRevisionId | null;
    readonly material: ProgramMaterialV1;
  };
  /** The occurrence the revision is eligible at, which the image was published from. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly image: ProgramServerSourceImage;
}

export interface ProgramServerSuccessorIssuePorts {
  readonly history: Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision">;
  /** The program basis of the revision at the occurrence (the program service). */
  readonly bases: ProgramBasisPortV1;
  /** Fresh lowercase UUID per call; defaults to `crypto.randomUUID`. */
  readonly newActivationId?: () => string;
}

/** A server record a host holds, as the activation owner issued it. */
export type ProgramServerBasisV1 = InterpretedBasisV1 & { readonly record: NfRecordV1 };

export type ProgramServerSuccessorIssueResult =
  | {
      readonly ok: true;
      /** The activation id every message of this issue binds (`binding.server.program.activationId`). */
      readonly activationId: string;
      readonly acceptedSelector: ProgramAcceptedSelector;
      /** The issued server record, for the owner to name as a later basis. */
      readonly record: ProgramServerBasisV1;
      /** Canonical successor message bytes against `basis` (a record the host holds), or every unit. */
      successor(basis: ProgramServerBasisV1 | null): Uint8Array;
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

type ProgramServerRosterReason = "roster-unresolved" | "roster-changed";

function rosterDiagnostic(
  reason: ProgramServerRosterReason,
  image: ReleaseImageId,
  row: ProgramRosterRowV1 | null,
): ProgramDiagnostic {
  const at =
    row === null
      ? ""
      : `: ${row.importingModulePath}#${row.localName} -> ${row.targetModulePath}#${row.exportName}`;
  return Object.freeze({
    code: PROGRAM_SERVER_ROSTER_UNRESOLVED,
    fault: "user" as const,
    message: `Program server roster no longer resolves against the server image (${reason})${at}`,
    repair: Object.freeze({
      id: "readmit-program",
      params: Object.freeze({
        reason,
        releaseImageId: image,
        importingModulePath: row?.importingModulePath ?? null,
        localName: row?.localName ?? null,
        module: row?.targetModulePath ?? null,
        export: row?.exportName ?? null,
      }),
    }),
  });
}

/** Issue one saved revision's program server record against the server image of its occurrence. */
export async function issueProgramServerSuccessor(
  input: ProgramServerSuccessorIssueInput,
  ports: ProgramServerSuccessorIssuePorts,
): Promise<ProgramServerSuccessorIssueResult> {
  const { material } = input.revision;
  const loaded = await ports.history.loadAcceptedRevision(input.selector);
  if (loaded.kind !== "loaded") return { ok: false, diagnostics: acceptedLoadDiagnostics(loaded) };
  if (
    loaded.value.acceptedRevisionId !== input.selector.acceptedRevisionId ||
    loaded.value.acceptedRecordId !== input.selector.acceptedRecordId
  ) {
    throw new Error("durable accepted history returned another selector");
  }

  const at = await ports.bases.programBasisAt({ revision: input.revision, occurrence: loaded });
  if (!at.ok) {
    const app = at.app;
    const unresolved =
      app === undefined
        ? undefined
        : material.externalLinks.find(
            (row) =>
              row.projection === "server" &&
              !programAppDeclaresExportV1(app, row.targetModulePath, row.exportName),
          );
    return {
      ok: false,
      diagnostics:
        unresolved === undefined
          ? at.diagnostics
          : Object.freeze([
              rosterDiagnostic("roster-unresolved", input.image.releaseImageId, unresolved),
              ...at.diagnostics,
            ]),
    };
  }
  const drift = programMaterialDriftV1(material, at.basis.material, "server");
  if (drift !== undefined) {
    return {
      ok: false,
      diagnostics: [rosterDiagnostic("roster-changed", input.image.releaseImageId, drift.row)],
    };
  }
  const issued = await programActivationRecordV1({
    basis: at.basis,
    projection: "server",
    releaseImageId: input.image.releaseImageId,
    revisionId: input.revision.revisionId,
  });
  if (!issued.ok) return { ok: false, diagnostics: issued.diagnostics };

  const acceptedSelector: ProgramAcceptedSelector = Object.freeze({
    acceptedRevisionId: input.selector.acceptedRevisionId,
    acceptedRecordId: input.selector.acceptedRecordId,
  });
  const activationId = ports.newActivationId?.() ?? globalThis.crypto.randomUUID();
  const issuedRecord = issued.activation.issued;
  const record: ProgramServerBasisV1 = Object.freeze({
    id: issuedRecord.id,
    roster: issuedRecord.roster,
    record: issuedRecord.record,
  });
  const binding = Object.freeze({
    kind: "server" as const,
    sourceReleaseImageId: input.image.releaseImageId,
    acceptedSelector,
    program: Object.freeze({
      programRevisionId: input.revision.revisionId,
      activationId,
      querySources: material.nativeQuerySources,
    }),
  });
  const successor = (basis: ProgramServerBasisV1 | null): Uint8Array => {
    const bytes = issueInterpretedSuccessorV1({ target: issuedRecord, basis, binding }).bytes;
    workCount("project-service.program-server-successor.bytes", bytes.length);
    return bytes;
  };
  return { ok: true, activationId, acceptedSelector, record, successor };
}
