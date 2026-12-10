/**
 * Forward qualification of recorded attachment contracts.
 *
 * A contract is derived exactly once, at the base its declaration was authored against (the
 * program save; `deriveAttachmentContractAtV1`). Every later base is reached by requalifying the
 * last qualified contract forward through verified correspondence
 * (`requalifyAttachmentContractV1`): anchors and binding rows rebase through site pairing, kinds and
 * binder positions are compared against the recorded ones, and the new base's compiled support
 * decides placement. A program source save derives the dependencies again from its new entries at
 * the save base, carrying only the anchors forward.
 */
import type { AcceptedProjectRevisionV3 } from "@karst/authoring/project-session";
import {
  deriveAttachmentContractV1,
  requalifyAttachmentEntryV1,
  type AttachmentContractRefusalV1,
  type AttachmentCorrespondenceV1,
  type AttachmentDeclaredOperationV1,
  type AttachmentQualifiedContractV1,
  type AttachmentRequalificationReasonV1,
} from "@karst/client-compiler/attachment-contract";
import type { AttachmentSupportV1 } from "@karst/client-compiler/attachment-support";
import { authoredSiteRefKey, type AuthoredSiteRef } from "@karst/atlas";

import type { JsonValue } from "./atomic-store.js";
import type {
  AttachmentDisconnectedReasonV1,
  AttachmentRebaseResultV1,
} from "./attachment-correspondence.js";
import { ownProgramDiagnostic, type ProgramDiagnostic } from "./program-records.js";

/** What forward qualification reads: attachment support per base and site pairing between bases. */
export interface AttachmentQualificationPortsV1 {
  /** The base's attachment support, or undefined when this process holds none. */
  support(accepted: AcceptedProjectRevisionV3): AttachmentSupportV1 | undefined;
  /** Site pairing from `from` to `to` for exactly `refs` (`createAttachmentSiteRebaserV1`). */
  rebase(request: {
    readonly from: AcceptedProjectRevisionV3;
    readonly to: AcceptedProjectRevisionV3;
    readonly refs: readonly AuthoredSiteRef[];
  }): Promise<AttachmentRebaseResultV1>;
}

type AttachmentUnavailableReasonV1 = "basis-unavailable" | "support-unavailable";

export type AttachmentForwardResultV1 =
  | { readonly kind: "requalified"; readonly contract: AttachmentQualifiedContractV1 }
  | { readonly kind: "suspended"; readonly reasons: readonly AttachmentRequalificationReasonV1[] }
  /** The bases are not connected by walkable history; re-declaring at the target repairs it. */
  | { readonly kind: "disconnected"; readonly reason: AttachmentDisconnectedReasonV1 }
  | { readonly kind: "unavailable"; readonly reason: AttachmentUnavailableReasonV1 };

const MAX_REASONS = 32;

function jsonParams(value: unknown): { readonly [key: string]: JsonValue } {
  return JSON.parse(JSON.stringify(value)) as { readonly [key: string]: JsonValue };
}

function sameBase(left: AcceptedProjectRevisionV3, right: AcceptedProjectRevisionV3): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

/** Attachment support, with a throwing port read as none. */
export function attachmentSupportOf(
  ports: Pick<AttachmentQualificationPortsV1, "support">,
  accepted: AcceptedProjectRevisionV3,
): AttachmentSupportV1 | undefined {
  try {
    return ports.support(accepted);
  } catch {
    return undefined;
  }
}

/**
 * Requalify `contract`, qualified at `from`, at `to`. The same base answers the contract
 * unchanged. A missing table or correspondence (including a throwing port) is `unavailable`;
 * requalification itself may throw only on a compiler or caller fault.
 */
export async function requalifyAttachmentContractV1(
  ports: AttachmentQualificationPortsV1,
  input: {
    readonly programId: string;
    readonly contract: AttachmentQualifiedContractV1;
    readonly from: AcceptedProjectRevisionV3;
    readonly to: AcceptedProjectRevisionV3;
  },
): Promise<AttachmentForwardResultV1> {
  if (sameBase(input.from, input.to))
    return Object.freeze({ kind: "requalified", contract: input.contract });
  const support = attachmentSupportOf(ports, input.to);
  if (support === undefined)
    return Object.freeze({ kind: "unavailable", reason: "support-unavailable" });
  const refs = input.contract.operations.flatMap((op) => [
    op.anchor,
    ...op.dependencies.map((row) => row.binding.site),
  ]);
  let rebased: AttachmentRebaseResultV1;
  try {
    rebased = await ports.rebase({ from: input.from, to: input.to, refs });
  } catch {
    rebased = { kind: "unavailable" };
  }
  if (rebased.kind === "unavailable")
    return Object.freeze({ kind: "unavailable", reason: "basis-unavailable" });
  if (rebased.kind === "disconnected")
    return Object.freeze({ kind: "disconnected", reason: rebased.reason });
  const correspondence: AttachmentCorrespondenceV1 = rebased.correspondence;
  const result = requalifyAttachmentEntryV1({
    programId: input.programId,
    operations: input.contract.operations,
    support,
    correspondence,
    previousBindings: input.contract.bindings,
  });
  if (result.kind === "suspended")
    return Object.freeze({ kind: "suspended", reasons: result.diagnostic.params.reasons });
  return Object.freeze({
    kind: "requalified",
    contract: Object.freeze({
      host: result.host,
      operations: result.operations,
      bindings: result.bindings,
    }),
  });
}

/**
 * Carry a recorded contract to `to` without attachment support (hooks off at `to`): every anchor and
 * binding site moves through verified correspondence alone; kinds, uses and binder positions stay
 * as recorded. Nothing runs from the carried contract: the coordinator requalifies it at the next
 * base with support before it attaches. A site without exactly one pairing suspends.
 */
export async function carryAttachmentContractV1(
  ports: Pick<AttachmentQualificationPortsV1, "rebase">,
  input: {
    readonly contract: AttachmentQualifiedContractV1;
    readonly from: AcceptedProjectRevisionV3;
    readonly to: AcceptedProjectRevisionV3;
  },
): Promise<AttachmentForwardResultV1> {
  if (sameBase(input.from, input.to))
    return Object.freeze({ kind: "requalified", contract: input.contract });
  const refs = [
    input.contract.host,
    ...input.contract.operations.map((op) => op.anchor),
    ...input.contract.bindings.map((row) => row.site),
  ];
  let rebased: AttachmentRebaseResultV1;
  try {
    rebased = await ports.rebase({ from: input.from, to: input.to, refs });
  } catch {
    rebased = { kind: "unavailable" };
  }
  if (rebased.kind === "unavailable")
    return Object.freeze({ kind: "unavailable", reason: "basis-unavailable" });
  if (rebased.kind === "disconnected")
    return Object.freeze({ kind: "disconnected", reason: rebased.reason });
  const paired = new Map<string, Map<string, AuthoredSiteRef>>();
  const removed = new Set<string>();
  for (const row of rebased.correspondence.authoredSites) {
    if (row.kind === "add") continue;
    const key = authoredSiteRefKey(row.previous);
    if (row.kind === "remove") {
      removed.add(key);
      continue;
    }
    const rows = paired.get(key) ?? new Map<string, AuthoredSiteRef>();
    rows.set(authoredSiteRefKey(row.next), row.next);
    paired.set(key, rows);
  }
  const reasons: AttachmentRequalificationReasonV1[] = [];
  const move = (
    ref: AuthoredSiteRef,
    fail: (reason: "no-correspondence" | "ambiguous" | "removed") => void,
  ): AuthoredSiteRef => {
    const key = authoredSiteRefKey(ref);
    const next = [...(paired.get(key)?.values() ?? [])];
    if (next.length + (removed.has(key) ? 1 : 0) > 1) fail("ambiguous");
    else if (removed.has(key)) fail("removed");
    else if (next.length === 0) fail("no-correspondence");
    return next[0] ?? ref;
  };
  const site = (ref: AuthoredSiteRef, name: string, operationId: string) =>
    move(ref, (reason) =>
      reasons.push({
        subject: "binding",
        operationId,
        binding: { site: ref, name },
        reason,
      } as AttachmentRequalificationReasonV1),
    );
  const operations = input.contract.operations.map((op) =>
    Object.freeze({
      ...op,
      anchor: move(op.anchor, (reason) =>
        reasons.push({
          subject: "anchor",
          operationId: op.operationId,
          anchor: op.anchor,
          reason,
        } as AttachmentRequalificationReasonV1),
      ),
      dependencies: Object.freeze(
        op.dependencies.map((row) =>
          Object.freeze({
            ...row,
            binding: Object.freeze({
              ...row.binding,
              site: site(row.binding.site, row.binding.name, op.operationId),
            }),
          }),
        ),
      ),
    }),
  );
  // The host moves like an anchor: a host without exactly one pairing suspends the program,
  // reported once at the host's ref (under the first operation, which every operation shares).
  const host = move(input.contract.host, (reason) =>
    reasons.push({
      subject: "anchor",
      operationId: input.contract.operations[0]!.operationId,
      anchor: input.contract.host,
      reason,
    } as AttachmentRequalificationReasonV1),
  );
  if (reasons.length > 0)
    return Object.freeze({ kind: "suspended", reasons: Object.freeze(reasons) });
  const bindings = input.contract.bindings.map((row) =>
    Object.freeze({ ...row, site: move(row.site, () => undefined) }),
  );
  return Object.freeze({
    kind: "requalified",
    contract: Object.freeze({
      host,
      operations: Object.freeze(operations),
      bindings: Object.freeze(bindings),
    }),
  });
}

/** Derive the contract of `operations` at the base whose attachment support is `support`. */
export function deriveAttachmentContractAtV1(input: {
  readonly modules: readonly { readonly path: string; readonly source: string }[];
  readonly operations: readonly AttachmentDeclaredOperationV1[];
  readonly support: AttachmentSupportV1;
}):
  | { readonly kind: "derived"; readonly contract: AttachmentQualifiedContractV1 }
  | { readonly kind: "refused"; readonly refusals: readonly AttachmentContractRefusalV1[] } {
  const derived = deriveAttachmentContractV1({
    modules: input.modules,
    operations: input.operations,
    support: input.support,
  });
  if (derived.kind === "refused") return derived;
  return Object.freeze({
    kind: "derived",
    contract: Object.freeze({
      host: derived.host,
      operations: derived.operations,
      bindings: derived.bindings,
    }),
  });
}

/** KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST for one program, every reason kept up to the bound. */
export function requalificationDiagnosticV1(
  programId: string,
  reasons: readonly AttachmentRequalificationReasonV1[],
): ProgramDiagnostic {
  return ownProgramDiagnostic({
    code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST",
    fault: "user",
    message: `KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST attached program ${programId} suspended by requalification (${reasons.length} reason${reasons.length === 1 ? "" : "s"})`,
    repair: {
      id: "repair-attached-program",
      params: jsonParams({ programId, reasons: reasons.slice(0, MAX_REASONS) }),
    },
  });
}

/** The coded contract refusals (KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED–KST_ATTACHED_PROGRAM_SPANS_HOSTS) as program diagnostics. */
export function contractRefusalDiagnosticsV1(
  refusals: readonly AttachmentContractRefusalV1[],
): readonly ProgramDiagnostic[] {
  return Object.freeze(
    refusals.slice(0, MAX_REASONS).map((row) =>
      ownProgramDiagnostic({
        code: row.code,
        fault: row.fault,
        message: `${row.code} attachment contract refused`,
        repair: { id: row.repairId, params: jsonParams(row.params) },
      }),
    ),
  );
}

/** KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE: requalification could not be computed (system fault, system repair). */
export function requalificationFaultDiagnosticV1(
  reason: string,
  programId: string | null,
  detail?: string,
): ProgramDiagnostic {
  return ownProgramDiagnostic({
    code: "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE",
    fault: "system",
    message: `KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE attachment requalification unavailable (${reason})${detail === undefined ? "" : `: ${detail.slice(0, 512)}`}`,
    repair: { id: "report-system-fault", params: { reason, programId } },
  });
}

/**
 * An attachment request or declaration refused; nothing changed. KST_ATTACHMENT_REFUSED_HOOKS_OFF hooks off, KST_ATTACHMENT_REQUEST_STALE a
 * stale selection or revision, KST_ATTACHMENT_OPERATIONS_INVALID operations to re-declare, KST_ATTACHMENT_REQUEST_REFUSED every other reason.
 */
export function attachmentRequestRefusalV1(
  reason: string,
  programId: string | null,
  extra: { readonly [key: string]: JsonValue } = {},
  detail?: string,
): ProgramDiagnostic {
  const [code, repairId] =
    reason === "hooks-off"
      ? (["KST_ATTACHMENT_REFUSED_HOOKS_OFF", "enable-attachment-hooks"] as const)
      : reason === "stale-selection" || reason === "stale-revision"
        ? (["KST_ATTACHMENT_REQUEST_STALE", "refresh-attachment-selection"] as const)
        : reason === "malformed-operations" ||
            reason === "stale-roster" ||
            reason === "inherited-operations-stale" ||
            reason === "basis-disconnected"
          ? (["KST_ATTACHMENT_OPERATIONS_INVALID", "declare-attachment-operations"] as const)
          : (["KST_ATTACHMENT_REQUEST_REFUSED", "repair-attached-program"] as const);
  return ownProgramDiagnostic({
    code,
    fault: "user",
    message: `${code} attachment request for ${programId ?? "the setting-suspended entries"} refused (${reason})${detail === undefined ? "" : `: ${detail.slice(0, 512)}`}`,
    repair: { id: repairId, params: { reason, programId, ...extra } },
  });
}

/**
 * KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED `basis-disconnected`: the entry's contract cannot be carried to `to` because no walkable
 * history connects its base to it. Re-declaring the operations against `rosterId` repairs it.
 */
export function disconnectedSuspensionV1(
  programId: string,
  to: AcceptedProjectRevisionV3,
  cause: AttachmentDisconnectedReasonV1,
): ProgramDiagnostic {
  return ownProgramDiagnostic({
    code: "KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED",
    fault: "user",
    message: `KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED attached program ${programId} suspended (basis-disconnected: ${cause})`,
    repair: {
      id: "declare-attachment-operations",
      params: {
        reason: "basis-disconnected",
        programId,
        cause,
        rosterId: to.authoredSites.rosterId,
      },
    },
  });
}

/** KST_ATTACHMENT_OPERATIONS_INVALID `basis-disconnected`: as above, for a request or a save; nothing changed. */
export function disconnectedRefusalV1(
  programId: string,
  to: AcceptedProjectRevisionV3,
  cause: AttachmentDisconnectedReasonV1,
): ProgramDiagnostic {
  return attachmentRequestRefusalV1("basis-disconnected", programId, {
    cause,
    rosterId: to.authoredSites.rosterId,
  });
}
