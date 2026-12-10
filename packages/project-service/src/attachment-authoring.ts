/**
 * The product agent's attachment surface:
 * anchor discovery for `application_read {node, attachments: true}`, the `attach_program` port,
 * and the attachment state `read_programs` serves.
 *
 * DISCOVERY reads the compiled support tables the host retains for the current accepted base (the
 * same tables the coordinator requalifies against) and projects each anchor's supported operations,
 * its host's site and the scope bindings visible there. It never derives anything from JSX or
 * names. With `execution.attachmentHooks` off the base has no tables: discovery throws KST_ATTACHMENT_HOOKS_OFF,
 * which the read serves as a diagnostic on the node's detail, and only the user can change the
 * setting (`karst.config.json`, restart, reload).
 *
 * PLACEMENT goes through the coordinator's one succession sequence; this module only maps the
 * request and its result. INSPECTION separates what the saved head declares, the coordinator's
 * entry (running, pending, suspended with its repair offer) and what open pages report.
 */
import type { AcceptedProjectRevisionV3 } from "@karst/authoring/project-session";
import {
  attachmentDeclarationSlotV1,
  attachmentAnchorRefusalCode,
  attachmentOperationSupportV1,
  type AttachmentAnchorAnswerV1,
  type AttachmentSupportV1,
} from "@karst/client-compiler/attachment-support";
import type {
  AttachedProgramRequestV1,
  AttachedProgramResultV1,
  AttachmentSelectionIdV1,
} from "@karst/authoring-surface/attached-program-contract";
import type {
  ProgramAttachmentSummaryV1,
  ProgramAttachmentViewV1,
  ProgramDiagnosticV1,
} from "@karst/authoring-surface/program-contract";
import type {
  ApplicationAttachmentDeclarationV1,
  ApplicationAttachmentFactsV1,
  ApplicationAttachmentOperationV1,
  ApplicationAttachmentUnavailableReasonV1,
  ApplicationElementSiteV1,
} from "@karst/authoring-surface/application-projection-contract";
import { ATTACHMENT_HOOKS_SETTING, type AuthoredSiteRef, type SlotId } from "@karst/atlas";

import type { AttachmentCoordinatorV1, AttachmentRepairOfferV1 } from "./attachment-coordinator.js";
import {
  attachmentRequestRefusalV1,
  requalificationFaultDiagnosticV1,
} from "./attachment-qualification.js";
import { attachmentHookAbiForAcceptedRevisionV1 } from "./attachment-selection-admission.js";
import type { ProgramMaterialV1 } from "./program-assembly.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import type { ProgramService } from "./program-service.js";
import { programAttachmentContractSummaryV1 } from "./program-source-target.js";

/** What open pages report for one program at one selection; `unknown` until a page reports. */
type AttachmentPageReportV1 = ProgramAttachmentViewV1["pages"];

export interface AttachmentAuthoringPortsV1 {
  /** The coordinator of the running session; undefined before it opens. */
  coordinator(): AttachmentCoordinatorV1 | undefined;
  /** The current accepted record. */
  accepted(): AcceptedProjectRevisionV3 | null;
  /** The base's attachment support. */
  support(accepted: AcceptedProjectRevisionV3): AttachmentSupportV1 | undefined;
  /** `execution.attachmentHooks` in `karst.config.json` now; null when the file cannot be read. */
  configuredHooks(): Promise<boolean | null>;
  readonly programs: Pick<ProgramService, "open">;
  /** A request to serving: page status aggregated per program for the current selection. */
  pages?(programId: ProgramId, selectionId: string): Promise<AttachmentPageReportV1>;
}

export interface AttachmentAuthoringV1 {
  /**
   * The attachment anchors of `elements` at the current accepted base (`application_read
   * {node, attachments: true}`). Throws the coded refusal when hooks are off, the tables are not
   * retained, or the elements belong to another base.
   */
  attachmentAnchors(
    elements: readonly Pick<ApplicationElementSiteV1, "address">[],
  ): Promise<ApplicationAttachmentFactsV1>;
  /** `attach_program`. */
  attachProgram(request: AttachedProgramRequestV1): Promise<AttachedProgramResultV1>;
  /** The program read's `attachment` block. */
  programView(programId: ProgramId): Promise<ProgramAttachmentViewV1>;
  /** The program list's `attachments` summary. */
  projectSummary(): Promise<ProgramAttachmentSummaryV1>;
}

function coded(
  code: string,
  fault: "user" | "system",
  message: string,
  repair: { readonly id: string; readonly params: Record<string, unknown> },
): Error {
  return Object.assign(new Error(message), { code, fault, repair });
}

/** KST_ATTACHMENT_HOOKS_OFF for a discovery read, served beside the node's detail: only the user can turn the setting on. */
function hooksOff(configured: boolean | null): Error {
  const message =
    configured === true
      ? "Attachment anchors were left out: the running build has attachment hooks off, although karst.config.json now enables execution.attachmentHooks. " +
        "Ask the user to restart Karst and reload open pages; then read the attachments again."
      : "Attachment anchors were left out: execution.attachmentHooks is off in this project, so it compiles no attachment hooks. " +
        "Ask the user to set execution.attachmentHooks: true in karst.config.json, restart Karst and reload open pages; " +
        "you cannot change that file. Then read the attachments again.";
  return coded("KST_ATTACHMENT_HOOKS_OFF", "user", message, {
    id: "enable-attachment-hooks",
    params: { setting: ATTACHMENT_HOOKS_SETTING, programs: [] },
  });
}

function supportUnavailable(): Error {
  const diagnostic = requalificationFaultDiagnosticV1(
    "support-unavailable",
    null,
    "no compiled support tables are retained for the current accepted base",
  );
  return coded(diagnostic.code, "system", diagnostic.message, {
    id: diagnostic.repair.id,
    params: { ...diagnostic.repair.params },
  });
}

function operationsOf(row: AttachmentAnchorAnswerV1): readonly ApplicationAttachmentOperationV1[] {
  const operations: ApplicationAttachmentOperationV1[] = [];
  for (const kind of ["insert-before", "insert-after"] as const) {
    const support = attachmentOperationSupportV1(row, kind);
    if ("placement" in support)
      operations.push(
        Object.freeze({ kind, supported: true as const, placement: support.placement }),
      );
    else if ("code" in support) {
      operations.push(
        Object.freeze({
          kind,
          supported: false as const,
          refusal: Object.freeze({ code: support.code, reason: support.params.reason }),
        }),
      );
    }
  }
  for (const handler of row.handlers) {
    operations.push(
      Object.freeze(
        !("refused" in handler)
          ? { kind: "replace-handler" as const, event: handler.event, supported: true as const }
          : {
              kind: "replace-handler" as const,
              event: handler.event,
              supported: false as const,
              refusal: Object.freeze({
                code: attachmentAnchorRefusalCode(handler.refused),
                reason: handler.refused,
              }),
            },
      ),
    );
  }
  return Object.freeze(operations);
}

/** One declaration's anchors, each with its host's site and the bindings visible at it. */
function declarationFactsOf(
  rosterId: string,
  slot: SlotId,
  support: AttachmentSupportV1,
  rows: readonly AttachmentAnchorAnswerV1[],
): ApplicationAttachmentDeclarationV1 {
  const address = (ref: AuthoredSiteRef) =>
    Object.freeze({ rosterId: rosterId as `b3:${string}`, ref });
  return Object.freeze({
    declaration: slot,
    anchors: Object.freeze(
      rows.map((row) =>
        Object.freeze({
          address: address(row.ref),
          host: row.host === null ? null : address(row.host),
          bindings: Object.freeze(
            (support.scope(row.ref) ?? []).map((binding) =>
              Object.freeze({
                name: binding.name,
                kind: binding.kind,
                assignable: binding.assignable,
                position: Object.freeze([...binding.position]),
                targetable: binding.site !== null,
              }),
            ),
          ),
          operations: operationsOf(row),
        }),
      ),
    ),
  });
}

function iso(epochMs: number | null): string | null {
  return epochMs === null ? null : new Date(epochMs).toISOString();
}

function offerView(
  offer: AttachmentRepairOfferV1,
): NonNullable<NonNullable<ProgramAttachmentViewV1["attached"]>["offer"]> {
  return Object.freeze({
    expectedSelectionId: offer.expectedSelectionId,
    expectedRevisionId: offer.expectedRevisionId,
    remedy: offer.remedy,
    headRevisionId: offer.headRevisionId,
    base: Object.freeze({
      acceptedRevisionId: offer.base.acceptedRevisionId,
      acceptedRecordId: offer.base.acceptedRecordId,
      rosterId: offer.base.rosterId,
    }),
    changes: JSON.parse(JSON.stringify(offer.changes)) as Readonly<Record<string, unknown>>[],
  });
}

const NOT_READY = (programId: string | null): readonly ProgramDiagnosticV1[] =>
  Object.freeze([
    attachmentRequestRefusalV1("not-ready", programId),
  ]) as unknown as readonly ProgramDiagnosticV1[];

export function createAttachmentAuthoringV1(
  ports: AttachmentAuthoringPortsV1,
): AttachmentAuthoringV1 {
  async function attachmentAnchors(
    elements: readonly Pick<ApplicationElementSiteV1, "address">[],
  ): Promise<ApplicationAttachmentFactsV1> {
    const accepted = ports.accepted();
    if (accepted === null) throw supportUnavailable();
    if (!attachmentHookAbiForAcceptedRevisionV1(accepted).attachmentHooks)
      throw hooksOff(await ports.configuredHooks());
    const rosterId = accepted.authoredSites.rosterId;
    if (elements.some((element) => element.address.rosterId !== rosterId)) {
      throw coded(
        "KST_SOURCE_TARGET_STALE",
        "user",
        "Accepted source moved since this observation; reread before reading attachments",
        { id: "reread-source-basis", params: { reason: "expected-hash" } },
      );
    }
    const support = ports.support(accepted);
    if (support === undefined) throw supportUnavailable();
    const base = Object.freeze({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      rosterId,
    });
    const held = new Map<SlotId, AttachmentAnchorAnswerV1[]>();
    const missing = new Map<ApplicationAttachmentUnavailableReasonV1, number>();
    const lack = (reason: ApplicationAttachmentUnavailableReasonV1) =>
      missing.set(reason, (missing.get(reason) ?? 0) + 1);
    for (const { address } of elements) {
      const row = support.anchor(address.ref);
      if ("refused" in row) {
        lack(row.refused);
        continue;
      }
      // An answered anchor sits in a module-level declaration.
      const slot = attachmentDeclarationSlotV1(address.ref)!;
      const rows = held.get(slot);
      if (rows === undefined) held.set(slot, [row]);
      else rows.push(row);
    }
    return Object.freeze({
      base,
      declarations: Object.freeze(
        [...held].map(([slot, rows]) => declarationFactsOf(rosterId, slot, support, rows)),
      ),
      ...(missing.size === 0
        ? {}
        : {
            unavailable: Object.freeze(
              [...missing].map(([reason, count]) => Object.freeze({ reason, count })),
            ),
          }),
    });
  }

  async function attachProgram(
    request: AttachedProgramRequestV1,
  ): Promise<AttachedProgramResultV1> {
    const programId = "programId" in request ? request.programId : null;
    const coordinator = ports.coordinator();
    const answer = (
      fields: Omit<AttachedProgramResultV1, "action" | "programId" | "selectionId">,
    ): AttachedProgramResultV1 =>
      Object.freeze({
        action: request.action,
        programId,
        selectionId: (coordinator?.current()?.selection.selectionId ??
          null) as AttachmentSelectionIdV1 | null,
        ...fields,
      });
    if (coordinator === undefined)
      return answer({ outcome: "refused", diagnostics: NOT_READY(programId) });
    const id = programId as ProgramId;
    const expectedSelectionId = request.expectedSelectionId;
    if (request.action === "repair-all") {
      const result = await coordinator.repairSettingSuspensions({ expectedSelectionId });
      if (result.kind === "refused")
        return answer({
          outcome: "refused",
          diagnostics: result.diagnostics as readonly ProgramDiagnosticV1[],
        });
      return answer({
        outcome: "admitted",
        diagnostics: Object.freeze([]),
        resumed: result.resumed,
        suspended: result.suspended as AttachedProgramResultV1["suspended"],
        unavailable: result.unavailable as AttachedProgramResultV1["unavailable"],
      });
    }
    const result =
      request.action === "detach"
        ? await coordinator.detach({ programId: id, expectedSelectionId })
        : request.action === "repair"
          ? await coordinator.repair({
              programId: id,
              expectedSelectionId,
              expectedRevisionId: request.expectedRevisionId,
              ...(request.revisionId === undefined ? {} : { revisionId: request.revisionId }),
            })
          : await coordinator[request.action]({
              programId: id,
              expectedSelectionId,
              ...(request.expectedRevisionId === undefined
                ? {}
                : { expectedRevisionId: request.expectedRevisionId }),
              ...(request.expiresAt === undefined ? {} : { expiresAt: request.expiresAt }),
            });
    return Object.freeze({
      action: request.action,
      programId,
      outcome: result.kind,
      // The request's own selection when it admitted one; otherwise the running selection.
      selectionId: ("selection" in result
        ? result.selection.selection.selectionId
        : (coordinator.current()?.selection.selectionId ?? null)) as AttachmentSelectionIdV1 | null,
      diagnostics: (result.kind === "refused" || result.kind === "suspended"
        ? result.diagnostics
        : []) as readonly ProgramDiagnosticV1[],
    });
  }

  async function programView(programId: ProgramId): Promise<ProgramAttachmentViewV1> {
    const coordinator = ports.coordinator();
    // The agent's read is a demand: the program is checked at the current source first (FIRST RENDER).
    await coordinator?.check(programId);
    const selectionId = coordinator?.current()?.selection.selectionId ?? null;
    const program = await ports.programs.open(programId);
    const contract =
      program === null
        ? null
        : programAttachmentContractSummaryV1(
            program.head as {
              readonly admittedAgainst: typeof program.head.admittedAgainst;
              readonly material: ProgramMaterialV1;
            },
          );
    const entry = coordinator?.entries().find((row) => row.programId === programId);
    let attached: ProgramAttachmentViewV1["attached"] = null;
    if (entry !== undefined) {
      const offer =
        entry.status === "suspended"
          ? (await coordinator!.repairOffers()).entries.find((row) => row.programId === programId)
          : undefined;
      const state = entry.running
        ? ("running" as const)
        : entry.status === "suspended"
          ? ("suspended" as const)
          : ("pending" as const);
      attached = Object.freeze({
        revisionId: entry.revisionId,
        isHead: program?.head.revisionId === entry.revisionId,
        state,
        expiresAt: iso(entry.expiresAt),
        qualifiedAt:
          entry.qualifiedAt === null
            ? null
            : Object.freeze({
                acceptedRevisionId: entry.qualifiedAt.acceptedRevisionId,
                acceptedRecordId: entry.qualifiedAt.acceptedRecordId,
              }),
        diagnostics: (state === "suspended"
          ? (entry.suspension?.diagnostics ?? [])
          : state === "pending"
            ? (entry.unavailable ?? [])
            : []) as readonly ProgramDiagnosticV1[],
        offer: offer === undefined ? null : offerView(offer),
      });
    }
    return Object.freeze({
      selectionId,
      declared:
        program === null || contract === null
          ? null
          : Object.freeze({
              revisionId: program.head.revisionId,
              contract: contract as unknown as Readonly<Record<string, unknown>>,
            }),
      attached,
      // Draining calls outlive a detach or an update, so pages are read whatever the entry's state.
      pages:
        selectionId !== null && ports.pages !== undefined
          ? await ports.pages(programId, selectionId)
          : Object.freeze({ status: "unknown" as const }),
    });
  }

  async function projectSummary(): Promise<ProgramAttachmentSummaryV1> {
    const coordinator = ports.coordinator();
    const accepted = ports.accepted();
    const running =
      accepted === null ? false : attachmentHookAbiForAcceptedRevisionV1(accepted).attachmentHooks;
    const configured = await ports.configuredHooks();
    const offers = coordinator === undefined ? null : await coordinator.repairOffers();
    return Object.freeze({
      selectionId: coordinator?.current()?.selection.selectionId ?? null,
      hooks: Object.freeze({
        running,
        configured,
        restartRequired: configured !== null && configured !== running,
      }),
      bulkRepair:
        offers?.bulk === null || offers?.bulk === undefined
          ? null
          : Object.freeze({
              expectedSelectionId: offers.bulk.expectedSelectionId,
              programIds: offers.bulk.programIds,
            }),
      diagnostics: (coordinator?.diagnostics() ?? []) as readonly ProgramDiagnosticV1[],
    });
  }

  return Object.freeze({ attachmentAnchors, attachProgram, programView, projectSummary });
}
