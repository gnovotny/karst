/**
 * Host admission of an Attachment Execution Selection.
 *
 * Host-side only. The project-service attachment coordinator calls this inside its one
 * host-owned succession sequence, with the accepted record it runs and the stored program
 * compatibility records. The base, the hook ABI's attachment setting and each entry's qualification
 * are derived from that owned evidence, never from caller-written facts. Host incarnation and the
 * current selection are host facts the coordinator owns. Pages use `installAttachmentSelectionV1`
 * from `@karst/atlas` instead.
 */
import {
  acceptedProjectRevisionV3,
  type AcceptedProjectRevisionV3,
} from "@karst/authoring/project-session";
import { RELAXED_PROFILE_ID } from "@karst/nf-core";
import {
  ATTACHMENT_HOOK_ABI_VERSION,
  attachmentSelectionBaseMismatchV1,
  ownAttachmentExecutionSelectionV1,
  refuseAttachmentSelectionV1 as refuse,
  type AttachmentEntryV1,
  type AttachmentExecutionSelectionV1,
  type AttachmentHookAbiV1,
  type AttachmentInterpreterProfile,
  type AttachmentSelectionBaseV1,
} from "@karst/atlas";

import {
  ownProgramCompatibilityRecord,
  type ProgramCompatibilityRecord,
  type ProjectInstanceId,
} from "./program-records.js";

/**
 * Client host binding table admitted for each interpreter profile. Strict client execution has no
 * admitted program profile (strict-client rendering is deferred). The coordinator derives both
 * profile and table from the admitted revision instead of the entry.
 */
const CLIENT_ATTACHMENT_HOST_PROFILES: Readonly<
  Record<AttachmentInterpreterProfile, string | null>
> = Object.freeze({
  relaxed: RELAXED_PROFILE_ID,
  strict: null,
});

export interface AttachmentSelectionHostFactsV1 {
  readonly projectInstanceId: ProjectInstanceId;
  readonly hostIncarnation: string;
  /** The accepted record this host currently runs, as loaded from accepted history. */
  readonly accepted: AcceptedProjectRevisionV3;
  /** Stored program compatibility records; at least those the candidate's entries name. */
  readonly compatibility: readonly unknown[];
}

/** The selection base of one accepted record: its selector and roster. */
export function attachmentSelectionBaseForAcceptedRevisionV1(
  accepted: AcceptedProjectRevisionV3,
): AttachmentSelectionBaseV1 {
  const record = ownAccepted(accepted);
  return Object.freeze({
    acceptedRevisionId: record.acceptedRevisionId,
    acceptedRecordId: record.acceptedRecordId,
    rosterId: record.authoredSites.rosterId,
  });
}

/** The hook ABI a host compiled for this accepted record; the setting is its admission configuration's. */
export function attachmentHookAbiForAcceptedRevisionV1(
  accepted: AcceptedProjectRevisionV3,
): AttachmentHookAbiV1 {
  return Object.freeze({
    version: ATTACHMENT_HOOK_ABI_VERSION,
    attachmentHooks: ownAccepted(accepted).admissionConfiguration.attachmentHooks === true,
  });
}

function ownAccepted(value: AcceptedProjectRevisionV3): AcceptedProjectRevisionV3 {
  let record: AcceptedProjectRevisionV3;
  try {
    record = acceptedProjectRevisionV3(value);
  } catch {
    return refuse({
      code: "KST_ATTACHMENT_SELECTION_MALFORMED",
      fault: "system",
      params: { reason: "shape", field: "accepted" },
      repairId: "report-system-fault",
    });
  }
  if (record.acceptedRecordId !== value.acceptedRecordId) {
    refuse({
      code: "KST_ATTACHMENT_SELECTION_MALFORMED",
      fault: "system",
      params: { reason: "identity", field: "accepted.acceptedRecordId" },
      repairId: "report-system-fault",
    });
  }
  return record;
}

const MINT = Symbol("admitted-attachment-selection");
let mintAdmitted: (selection: AttachmentExecutionSelectionV1) => AdmittedAttachmentSelectionV1;

/**
 * A selection the host admitted as its current one. Constructed solely by
 * `admitAttachmentExecutionSelectionV1`; it cannot be fabricated from decoded ids.
 */
export class AdmittedAttachmentSelectionV1 {
  readonly #selection: AttachmentExecutionSelectionV1;

  private constructor(selection: AttachmentExecutionSelectionV1, mint: symbol) {
    if (mint !== MINT)
      throw new TypeError("an admitted attachment selection is minted only by admission");
    this.#selection = selection;
    Object.freeze(this);
  }

  get selection(): AttachmentExecutionSelectionV1 {
    return this.#selection;
  }

  static {
    mintAdmitted = (selection) => new AdmittedAttachmentSelectionV1(selection, MINT);
  }

  /** True only for values minted by admission (a private-field brand check). */
  static is(value: unknown): value is AdmittedAttachmentSelectionV1 {
    return typeof value === "object" && value !== null && #selection in value;
  }
}

/**
 * Admit `candidate` as the exact successor of `current` (null for this host incarnation's opening
 * selection: epoch 0, no predecessor). Checks, in order: project, host incarnation, base, hook ABI
 * (version and the attachment setting), each entry's profile pairing and qualified program
 * compatibility, then predecessor and epoch. Each mismatch refuses with its own code. The
 * coordinator never admits entries with the setting off: it suspends them at the opening and every
 * request refuses KST_ATTACHMENT_REFUSED_HOOKS_OFF `hooks-off`.
 */
export function admitAttachmentExecutionSelectionV1(
  candidate: AttachmentExecutionSelectionV1,
  host: AttachmentSelectionHostFactsV1,
  current: AdmittedAttachmentSelectionV1 | null,
): AdmittedAttachmentSelectionV1 {
  const selection = ownAttachmentExecutionSelectionV1(candidate);
  if (current !== null && !AdmittedAttachmentSelectionV1.is(current)) {
    refuse({
      code: "KST_ATTACHMENT_SELECTION_MALFORMED",
      fault: "system",
      params: { reason: "shape", field: "current" },
      repairId: "report-system-fault",
    });
  }
  const { scope, composition } = selection;
  if (scope.projectInstanceId !== host.projectInstanceId) {
    refuse({
      code: "KST_ATTACHMENT_SELECTION_STALE",
      fault: "system",
      repairId: "refresh-attachment-selection",
      params: {
        reason: "foreign-project",
        expected: host.projectInstanceId,
        actual: scope.projectInstanceId,
      },
    });
  }
  if (scope.hostIncarnation !== host.hostIncarnation) {
    refuse({
      code: "KST_ATTACHMENT_SELECTION_HOST_MISMATCH",
      fault: "system",
      repairId: "report-system-fault",
      params: {
        reason: "host-incarnation",
        expected: host.hostIncarnation,
        actual: scope.hostIncarnation,
      },
    });
  }
  const mismatch = attachmentSelectionBaseMismatchV1(
    attachmentSelectionBaseForAcceptedRevisionV1(host.accepted),
    composition.base,
  );
  if (mismatch !== null) {
    refuse({
      code: "KST_ATTACHMENT_SELECTION_STALE",
      fault: "system",
      repairId: "refresh-attachment-selection",
      params: mismatch,
    });
  }
  const abi = attachmentHookAbiForAcceptedRevisionV1(host.accepted);
  if (
    composition.hookAbi.version !== abi.version ||
    composition.hookAbi.attachmentHooks !== abi.attachmentHooks
  ) {
    refuse({
      code: "KST_ATTACHMENT_SELECTION_HOST_MISMATCH",
      fault: "system",
      repairId: "report-system-fault",
      params: { reason: "hook-abi", expected: abiText(abi), actual: abiText(composition.hookAbi) },
    });
  }
  const records = ownCompatibilityRecords(host.compatibility);
  for (const entry of composition.entries) {
    const profile = CLIENT_ATTACHMENT_HOST_PROFILES[entry.profile.interpreter];
    if (entry.profile.hostProfileId !== profile) {
      refuse({
        code: "KST_ATTACHMENT_SELECTION_HOST_MISMATCH",
        fault: "system",
        repairId: "report-system-fault",
        params: {
          reason: "profile",
          expected: profile ?? "none",
          actual: `${entry.profile.interpreter}:${entry.profile.hostProfileId}`,
        },
      });
    }
    qualify(entry, records.get(entry.compatibilityId), host.projectInstanceId, composition.base);
  }
  const expectedPredecessor = current?.selection.selectionId ?? null;
  if (scope.predecessorId !== expectedPredecessor) {
    refuse({
      code: "KST_ATTACHMENT_SELECTION_PREDECESSOR_MISMATCH",
      fault: "system",
      repairId: "refresh-attachment-selection",
      params: {
        reason: "predecessor",
        expected: expectedPredecessor ?? "none",
        actual: scope.predecessorId ?? "none",
      },
    });
  }
  const expectedEpoch = current === null ? 0 : current.selection.scope.epoch + 1;
  if (scope.epoch !== expectedEpoch) {
    refuse({
      code: "KST_ATTACHMENT_SELECTION_PREDECESSOR_MISMATCH",
      fault: "system",
      repairId: "refresh-attachment-selection",
      params: { reason: "epoch", expected: String(expectedEpoch), actual: String(scope.epoch) },
    });
  }
  return mintAdmitted(selection);
}

/** Owned records keyed by their verified id; a record whose content does not derive its id is skipped as absent. */
function ownCompatibilityRecords(
  values: readonly unknown[],
): ReadonlyMap<string, ProgramCompatibilityRecord | "invalid"> {
  const out = new Map<string, ProgramCompatibilityRecord | "invalid">();
  for (const value of values) {
    try {
      const record = ownProgramCompatibilityRecord(value);
      out.set(record.compatibilityId, record);
    } catch {
      const claimed =
        typeof value === "object" && value !== null
          ? Object.getOwnPropertyDescriptor(value, "compatibilityId")
          : undefined;
      if (claimed !== undefined && "value" in claimed && typeof claimed.value === "string")
        out.set(claimed.value, "invalid");
    }
  }
  return out;
}

function qualify(
  entry: AttachmentEntryV1,
  record: ProgramCompatibilityRecord | "invalid" | undefined,
  projectInstanceId: ProjectInstanceId,
  base: AttachmentSelectionBaseV1,
): void {
  const fail = (
    reason: "missing" | "identity" | "project" | "program" | "selector" | "suspended",
  ): never =>
    refuse({
      code: "KST_ATTACHED_PROGRAM_UNQUALIFIED",
      fault: "system",
      repairId: "requalify-attached-program",
      params: { reason, programId: entry.programId, compatibilityId: entry.compatibilityId },
    });
  if (record === undefined) return fail("missing");
  if (record === "invalid") return fail("identity");
  if (record.projectId !== projectInstanceId) fail("project");
  if (record.programId !== entry.programId || record.revisionId !== entry.revisionId)
    fail("program");
  if (
    record.selector.acceptedRevisionId !== base.acceptedRevisionId ||
    record.selector.acceptedRecordId !== base.acceptedRecordId
  )
    fail("selector");
  if (record.verdict !== "qualified") fail("suspended");
}

function abiText(abi: AttachmentHookAbiV1): string {
  return `v${abi.version}:${abi.attachmentHooks ? "on" : "off"}`;
}
