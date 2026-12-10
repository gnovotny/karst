/** Closed, browser-safe history wire. Runtime imports are pure request codecs only. */
import type {
  AcceptedProjectRevisionSelectorV2,
  MilestoneMemberHistoryPageV1,
  MilestoneHistoryPageV1,
  ProjectMilestoneSummaryV1,
  ProjectViewSelectionV1,
  RestoreDeliveryObservationV1,
  RevisionAnnotationV1,
  RevisionHistoryPageV1,
} from "@karst/authoring/project-history-metadata";
import { REVISION_ORIGINS_V1 } from "@karst/atlas";
import {
  parseHistoryShapeRenameAnswersV1,
  parseProjectHistoryRequestV1,
  historyRequestRefV1,
  type HistoryDiagnosticV1,
  type HistoryShapeMisfitV1,
  type HistoryShapeRenameAnswerV1,
  type HistoryShapeRenameQuestionV1,
  type HistoryUpdateV1,
  type HistoryViewTargetV1,
  type ProjectHistoryRequestV1,
  type ResolvedProjectHistoryRequestV1,
} from "./project-history-contract.js";
import {
  parseHistoryShapeMisfitsV1,
  parseHistoryShapePrefilledChoicesV1,
  parseHistoryShapeRenameQuestionsV1,
} from "./project-history-shape.js";
export {
  parseHistoryShapeMisfitsV1,
  parseHistoryShapePrefilledChoicesV1,
  parseHistoryShapeRenameQuestionsV1,
};
/** The one short form of a revision id, for Helm: `shortRevisionId(id, status.shortLength)`. */
export { shortRevisionId } from "@karst/atlas";
/** The operation id prefixes of Helm's Undo and Redo restores, which history records as origins. */
export { REDO_OPERATION_PREFIX, UNDO_OPERATION_PREFIX } from "@karst/atlas";

/** A browser request names every revision by its full selector; a `{ref}` is the agent's and the CLI's. */
export type BrowserHistoryRequestV1 =
  | {
      readonly kind: "read_history";
      readonly query: Exclude<
        Extract<ResolvedProjectHistoryRequestV1, { kind: "read_history" }>["query"],
        { kind: "source" }
      >;
    }
  | {
      readonly kind: "update_history";
      readonly operationId: string;
      readonly operation: HistoryUpdateV1<AcceptedProjectRevisionSelectorV2>;
    }
  | {
      readonly kind: "view_revision";
      readonly operationId: string;
      readonly target: HistoryViewTargetV1<AcceptedProjectRevisionSelectorV2>;
    }
  | (Extract<ResolvedProjectHistoryRequestV1, { kind: "restore_revision" }> & {
      readonly expectedLatest: AcceptedProjectRevisionSelectorV2;
    });

export interface BrowserHistoryStatusV1 {
  readonly incarnation: string;
  readonly selection: ProjectViewSelectionV1;
  readonly activation:
    | null
    | { readonly kind: "active" }
    | { readonly kind: "held"; readonly reason: string; readonly detail: string };
  readonly latest: AcceptedProjectRevisionSelectorV2 | null;
  /** `latest`'s accepted entry sequence, the `#N` a person reads. */
  readonly latestSequence: number | null;
  /** The hex length `shortRevisionId` cuts every revision id of this project to. */
  readonly shortLength: number;
  readonly active: null | {
    readonly selector: AcceptedProjectRevisionSelectorV2;
    readonly sequence: number;
    readonly versionId: string;
  };
  /**
   * The served promotion record: its browser release (`versionId`, `clientImageId`) and promotion
   * cursor name the exact page basis it serves.
   */
  readonly served: null | {
    readonly selector: AcceptedProjectRevisionSelectorV2;
    readonly sequence: number;
    readonly versionId: string;
    readonly clientImageId: string;
    readonly promotionCursor: { readonly epoch: string; readonly seq: number };
    readonly availability: "active" | "durable-prior";
  };
  /**
   * Whether a service conversation's turn or generation run holds the agent writer, so Helm's
   * projection writes refuse (KST_HELM_EDIT_DURING_AGENT_TURN). A terminal attachment does not count.
   */
  readonly agentEditing: boolean;
  /**
   * The starter `.karst/starter.json` records (`"empty"`, ...) while no revision since the opening
   * changed the project's content (library swaps, startup upgrade or configuration successors and
   * a restore among such revisions do not); null for good after a content revision (an agent
   * write, a Helm edit, a dependency change), and null without a valid record.
   */
  readonly untouchedStarter: string | null;
  /**
   * Whether every revision since the opening kept the opening's content (`openingContentKept`, as
   * `untouchedStarter` reads it), whatever records the starter: karstbox's replay load asks it (D15).
   */
  readonly starterContent: boolean;
}

export type BrowserHistoryUpdateValueV1 =
  | RevisionAnnotationV1
  | ProjectMilestoneSummaryV1
  | { readonly deletedMilestoneId: string; readonly ungroupedCount: number }
  | { readonly defaultMilestoneId: string | null };

export type BrowserHistoryValueV1 =
  | { readonly kind: "status"; readonly status: BrowserHistoryStatusV1 }
  | { readonly kind: "revisions"; readonly page: RevisionHistoryPageV1 }
  | { readonly kind: "milestones"; readonly page: MilestoneHistoryPageV1 }
  | { readonly kind: "milestone-members"; readonly page: MilestoneMemberHistoryPageV1 }
  | { readonly kind: "revision"; readonly revision: RevisionAnnotationV1 }
  | { readonly kind: "milestone"; readonly milestone: ProjectMilestoneSummaryV1 }
  | {
      readonly kind: "update";
      readonly operation: HistoryUpdateV1["kind"];
      readonly observationVersion: number;
      readonly changed: boolean;
      readonly value: BrowserHistoryUpdateValueV1;
    }
  | {
      readonly kind: "view";
      readonly selection: ProjectViewSelectionV1;
      readonly currentSelection?: ProjectViewSelectionV1;
      readonly activation:
        | {
            readonly kind: "active" | "held";
            readonly reason?: string;
            readonly detail?: string;
            readonly diagnostics?: readonly HistoryDiagnosticV1[];
          }
        | "superseded"
        | "replayed";
    }
  | {
      readonly kind: "restore";
      readonly outcome: "accepted" | "unchanged";
      readonly target: AcceptedProjectRevisionSelectorV2;
      readonly accepted: AcceptedProjectRevisionSelectorV2;
      readonly delivery: RestoreDeliveryObservationV1;
      readonly revisionAnnotation?: RevisionAnnotationV1;
      /** Coded warnings of an accepted restore, such as a composed rename that did not fit (KST_RENAME_ANSWERS_INVALID). */
      readonly warnings?: readonly HistoryDiagnosticV1[];
    }
  | {
      readonly kind: "restore";
      readonly outcome: "confirmation-required";
      readonly target: AcceptedProjectRevisionSelectorV2;
      readonly confirmation: BrowserRestoreConfirmationV1;
      readonly rejectedConfirmation?: boolean;
    };

/**
 * A restore confirmation: the policy reasons (possibly empty) and the misfits. Answer
 * by resubmitting `{assessmentId, reasons, choices}` with one choice per misfit id. Rename
 * questions come first and alone: answer them with `renames`, one answer per question
 * id; `renames` here repeats the answers taken, which the next answer carries again.
 */
export interface BrowserRestoreConfirmationV1 {
  readonly assessmentId: string;
  readonly reasons: readonly string[];
  readonly misfits?: readonly HistoryShapeMisfitV1[];
  readonly renameQuestions?: readonly HistoryShapeRenameQuestionV1[];
  readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
}

/** Revision 2 reports `sequence` beside each selector and the status's `shortLength`. */
export type BrowserHistoryResultV1 =
  | { readonly revision: 2; readonly outcome: "served"; readonly value: BrowserHistoryValueV1 }
  | {
      readonly revision: 2;
      readonly outcome: "refused";
      readonly diagnostics: readonly HistoryDiagnosticV1[];
    };

export interface BrowserHistoryEventV1 {
  readonly revision: 2;
  readonly kind: "status";
  readonly status: BrowserHistoryStatusV1;
}

/**
 * Call after the shared request parser. Source-file reads and `{ref}` selectors never enter the
 * browser route. A person's restore names the latest it was planned against, so it never reverts
 * a revision saved meanwhile.
 */
export function narrowBrowserHistoryRequestV1(
  request: ProjectHistoryRequestV1,
): BrowserHistoryRequestV1 {
  if (request.kind === "read_history" && request.query.kind === "source")
    throw new TypeError("browser history source reads are unavailable");
  if (request.kind === "restore_revision" && request.expectedLatest === undefined)
    throw new TypeError("browser restores require expectedLatest");
  if (historyRequestRefV1(request) !== null)
    throw new TypeError("browser history requests name revisions by full selector");
  return request as BrowserHistoryRequestV1;
}

function row(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function integer(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError(`${label} must be a nonnegative integer`);
  return value as number;
}
function string(value: unknown, label: string, max = 4096): string {
  if (typeof value !== "string" || !value || new TextEncoder().encode(value).length > max)
    throw new TypeError(`${label} is invalid`);
  return value;
}
function boundedText(value: unknown, label: string, max = 4096): string {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > max)
    throw new TypeError(`${label} is invalid`);
  return value;
}
function milestoneId(value: unknown): string {
  const id = string(value, "milestone ID", 128);
  if (/\s/u.test(id)) throw new TypeError("milestone ID is invalid");
  return id;
}
function nullableDescription(value: unknown): string | null {
  return value === null ? null : boundedText(value, "description");
}
function nullableMilestoneId(value: unknown): string | null {
  return value === null ? null : milestoneId(value);
}

/** Validate a saved browser operation through the one shared history grammar. */
export function parseBrowserHistoryRequestV1(value: unknown): BrowserHistoryRequestV1 {
  return narrowBrowserHistoryRequestV1(parseProjectHistoryRequestV1(value));
}
function choice<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value !== "string" || !values.includes(value as T))
    throw new TypeError(`${label} is invalid`);
  return value as T;
}
function selector(value: unknown): AcceptedProjectRevisionSelectorV2 {
  const x = row(value, "accepted selector");
  const acceptedRevisionId = string(x.acceptedRevisionId, "accepted revision ID", 128);
  const acceptedRecordId = string(x.acceptedRecordId, "accepted record ID", 128);
  if (
    !/^apr2_b3:[a-f0-9]{32}$/.test(acceptedRevisionId) ||
    !/^aprr3_b3:[a-f0-9]{32}$/.test(acceptedRecordId)
  )
    throw new TypeError("accepted selector is invalid");
  return {
    acceptedRevisionId:
      acceptedRevisionId as AcceptedProjectRevisionSelectorV2["acceptedRevisionId"],
    acceptedRecordId: acceptedRecordId as AcceptedProjectRevisionSelectorV2["acceptedRecordId"],
  };
}
function cursor(value: unknown): { readonly epoch: string; readonly seq: number } {
  const x = row(value, "served promotion cursor");
  return {
    epoch: string(x.epoch, "served promotion cursor epoch", 256),
    seq: integer(x.seq, "served promotion cursor seq"),
  };
}
function selection(value: unknown): ProjectViewSelectionV1 {
  const x = row(value, "selection");
  const generation = integer(x.generation, "selection generation");
  if (x.mode === "latest") return { mode: "latest", generation };
  if (x.mode !== "historical") throw new TypeError("selection mode is invalid");
  const origin = row(x.origin, "selection origin");
  const parsedOrigin =
    origin.kind === "revision"
      ? { kind: "revision" as const }
      : origin.kind === "milestone"
        ? {
            kind: "milestone" as const,
            milestoneId: milestoneId(origin.milestoneId),
            milestoneTitle: string(origin.milestoneTitle, "milestone title", 256),
          }
        : null;
  if (parsedOrigin === null) throw new TypeError("selection origin is invalid");
  return { mode: "historical", generation, target: selector(x.target), origin: parsedOrigin };
}
function provenance(value: unknown): RevisionAnnotationV1["restoreProvenance"] {
  if (value === null) return null;
  const x = row(value, "restore provenance");
  const common = {
    target: selector(x.target),
    targetSequence: integer(x.targetSequence, "restore target sequence"),
    ...(x.operationId === undefined
      ? {}
      : { operationId: string(x.operationId, "operation ID", 256) }),
  };
  if (x.kind === "revision")
    return {
      kind: "revision",
      ...common,
      ...(x.targetTitle === undefined
        ? {}
        : { targetTitle: string(x.targetTitle, "target title", 1024) }),
    };
  if (x.kind === "milestone")
    return {
      kind: "milestone",
      ...common,
      milestoneId: milestoneId(x.milestoneId),
      milestoneTitle: string(x.milestoneTitle, "milestone title", 256),
    };
  throw new TypeError("restore provenance kind is invalid");
}
function annotation(value: unknown): RevisionAnnotationV1 {
  const x = row(value, "revision annotation");
  if (x.revision !== 1) throw new TypeError("revision annotation version is invalid");
  const titleSource = choice(x.titleSource, ["supplied", "generated"], "title source");
  const titleFormatVersion = titleSource === "generated" ? (1 as const) : null;
  if (x.titleFormatVersion !== titleFormatVersion)
    throw new TypeError("title format version is invalid");
  return {
    revision: 1,
    accepted: selector(x.accepted),
    title: string(x.title, "revision title", 1024),
    description: nullableDescription(x.description),
    milestoneId: nullableMilestoneId(x.milestoneId),
    titleSource,
    titleFormatVersion,
    version: integer(x.version, "annotation version"),
    sequence: integer(x.sequence, "revision sequence"),
    acceptedAt: integer(x.acceptedAt, "revision acceptedAt"),
    origin: choice(x.origin, REVISION_ORIGINS_V1, "revision origin"),
    restoreProvenance: provenance(x.restoreProvenance),
  };
}
function milestone(value: unknown): ProjectMilestoneSummaryV1 {
  const x = row(value, "milestone");
  if (x.revision !== 1) throw new TypeError("milestone revision is invalid");
  const status = choice(x.status, ["open", "completed"], "milestone status");
  const returnTarget = x.returnTarget === null ? null : selector(x.returnTarget);
  if (status === "completed" && returnTarget === null)
    throw new TypeError("completed milestone has no target");
  return {
    revision: 1,
    id: milestoneId(x.id),
    title: string(x.title, "milestone title", 256),
    description: nullableDescription(x.description),
    status,
    returnTarget,
    returnTargetSequence:
      returnTarget === null ? null : integer(x.returnTargetSequence, "return target sequence"),
    version: integer(x.version, "milestone version"),
    memberCount: integer(x.memberCount, "member count"),
  };
}
function diagnostic(value: unknown): HistoryDiagnosticV1 {
  const x = row(value, "history diagnostic");
  const repair = row(x.repair, "history repair");
  return {
    code: string(x.code, "diagnostic code", 48),
    fault: choice(x.fault, ["user", "system"], "diagnostic fault"),
    message: string(x.message, "diagnostic message", 8192),
    repair: {
      id: string(repair.id, "repair ID", 128),
      params: row(repair.params, "repair params"),
    },
  };
}
function diagnostics(value: unknown): readonly HistoryDiagnosticV1[] {
  if (!Array.isArray(value) || value.length > 16)
    throw new TypeError("history diagnostics are invalid");
  return value.map(diagnostic);
}
function delivery(value: unknown): RestoreDeliveryObservationV1 {
  const x = row(value, "restore delivery");
  const phase = (input: unknown, values: readonly string[]) =>
    choice(row(input, "delivery phase").kind, values, "delivery phase");
  return {
    sourceSynchronization: {
      kind: phase(x.sourceSynchronization, [
        "pending",
        "synchronized",
        "not-applicable",
        "held",
        "unknown",
      ]) as RestoreDeliveryObservationV1["sourceSynchronization"]["kind"],
    },
    application: {
      kind: phase(x.application, [
        "active",
        "held",
        "inactive",
        "none",
        "unavailable",
        "unknown",
      ]) as RestoreDeliveryObservationV1["application"]["kind"],
    },
    servedPromotion: {
      kind: phase(x.servedPromotion, [
        "served",
        "pending",
        "held",
        "none",
        "unavailable",
        "unknown",
      ]) as RestoreDeliveryObservationV1["servedPromotion"]["kind"],
    },
  };
}
/**
 * The service's status (`latest` an accepted revision, `project` the control status) or its
 * projection: the service form's sequences are the heads' `seq`, the entry sequence.
 */
function status(value: unknown): BrowserHistoryStatusV1 {
  const x = row(value, "history status");
  const service = x.project !== undefined;
  const project = service ? row(x.project, "project status") : x;
  const activation =
    x.activation === null
      ? null
      : (() => {
          const a = row(x.activation, "history activation");
          if (a.kind === "active") return { kind: "active" as const };
          if (a.kind === "held")
            return {
              kind: "held" as const,
              reason: string(a.reason, "hold reason", 128),
              detail: boundedText(a.detail, "hold detail", 8192),
            };
          throw new TypeError("history activation is invalid");
        })();
  const application = project.application === undefined ? x.active : project.application;
  const promotion = project.promotion === undefined ? x.served : project.promotion;
  const activeRow =
    application === null || application === undefined
      ? null
      : row(application, "active application");
  const servedRow =
    promotion === null || promotion === undefined ? null : row(promotion, "served promotion");
  const active =
    activeRow === null ||
    activeRow.kind === "none" ||
    activeRow.kind === "inactive" ||
    activeRow.kind === "unavailable"
      ? null
      : activeRow.kind === "active" || activeRow.selector !== undefined
        ? {
            selector:
              activeRow.selector === undefined ? selector(activeRow) : selector(activeRow.selector),
            sequence: headSequence(activeRow, "active application"),
            versionId: string(activeRow.versionId, "active version", 256),
          }
        : (() => {
            throw new TypeError("active application is invalid");
          })();
  const served =
    servedRow === null || servedRow.kind === "none" || servedRow.kind === "unavailable"
      ? null
      : servedRow.kind === "served" || servedRow.selector !== undefined
        ? {
            selector:
              servedRow.selector === undefined ? selector(servedRow) : selector(servedRow.selector),
            sequence: headSequence(servedRow, "served promotion"),
            versionId: string(servedRow.versionId, "served version", 256),
            clientImageId: string(servedRow.clientImageId, "served client image", 256),
            promotionCursor: cursor(servedRow.promotionCursor),
            availability: choice(
              servedRow.availability,
              ["active", "durable-prior"],
              "served availability",
            ),
          }
        : (() => {
            throw new TypeError("served promotion is invalid");
          })();
  if (typeof x.agentEditing !== "boolean") throw new TypeError("agent editing is invalid");
  if (typeof x.starterContent !== "boolean") throw new TypeError("starter content is invalid");
  const shortLength = integer(x.shortLength, "short length");
  if (shortLength < 7 || shortLength > 32) throw new TypeError("short length is invalid");
  return {
    incarnation: string(x.incarnation, "service incarnation", 128),
    selection: selection(x.selection),
    activation,
    latest: x.latest === null ? null : selector(x.latest),
    latestSequence:
      x.latest === null
        ? null
        : service
          ? integer(row(row(x.latest, "latest").head, "latest head").seq, "latest sequence")
          : integer(x.latestSequence, "latest sequence"),
    shortLength,
    active,
    served,
    agentEditing: x.agentEditing,
    untouchedStarter:
      x.untouchedStarter === null ? null : string(x.untouchedStarter, "untouched starter", 128),
    starterContent: x.starterContent,
  };
}
/** A service application or promotion row's `acceptedHead.seq`, or a projected row's `sequence`. */
function headSequence(value: Record<string, unknown>, label: string): number {
  return value.selector === undefined
    ? integer(row(value.acceptedHead, `${label} head`).seq, `${label} sequence`)
    : integer(value.sequence, `${label} sequence`);
}
export function parseBrowserHistoryEventV1(value: unknown): BrowserHistoryEventV1 {
  const x = row(value, "history event");
  if (x.revision !== 2 || x.kind !== "status") throw new TypeError("history event is invalid");
  return { revision: 2, kind: "status", status: status(x.status) };
}
function revisions(value: unknown): RevisionHistoryPageV1 {
  const x = row(value, "revision page");
  if (x.order !== "newest-first" || !Array.isArray(x.entries) || x.entries.length > 100)
    throw new TypeError("revision page is invalid");
  const observationVersion = integer(x.observationVersion, "observation version");
  const entries = x.entries.map((item) => {
    const e = row(item, "revision entry");
    return {
      sequence: integer(e.sequence, "revision sequence"),
      annotation: annotation(e.annotation),
    };
  });
  const nextCursor =
    x.nextCursor === null
      ? null
      : (() => {
          const c = row(x.nextCursor, "revision cursor");
          return {
            observationVersion: integer(c.observationVersion, "cursor version"),
            beforeSequence: integer(c.beforeSequence, "cursor sequence"),
          };
        })();
  return { observationVersion, order: "newest-first", entries, nextCursor };
}
function milestones(value: unknown): MilestoneHistoryPageV1 {
  const x = row(value, "milestone page");
  if (!Array.isArray(x.entries) || x.entries.length > 100)
    throw new TypeError("milestone page is invalid");
  return {
    observationVersion: integer(x.observationVersion, "observation version"),
    entries: x.entries.map(milestone),
    nextCursor: x.nextCursor === null ? null : string(x.nextCursor, "milestone cursor", 512),
    defaultMilestoneId: nullableMilestoneId(x.defaultMilestoneId),
  };
}
function members(value: unknown): MilestoneMemberHistoryPageV1 {
  const x = row(value, "milestone member page");
  if (!Array.isArray(x.entries) || x.entries.length > 100)
    throw new TypeError("milestone member page is invalid");
  const entries = x.entries.map((item) => {
    const e = row(item, "milestone member");
    return { sequence: integer(e.sequence, "member sequence"), selector: selector(e.selector) };
  });
  const nextCursor =
    x.nextCursor === null
      ? null
      : (() => {
          const c = row(x.nextCursor, "member cursor");
          return {
            observationVersion: integer(c.observationVersion, "cursor version"),
            afterSequence: integer(c.afterSequence, "cursor sequence"),
          };
        })();
  return {
    observationVersion: integer(x.observationVersion, "observation version"),
    milestoneId: milestoneId(x.milestoneId),
    entries,
    nextCursor,
  };
}
function updateValue(
  operation: HistoryUpdateV1["kind"],
  value: unknown,
): BrowserHistoryUpdateValueV1 {
  if (operation === "annotate-revision") return annotation(value);
  if (operation === "delete-milestone") {
    const x = row(value, "deletion receipt");
    return {
      deletedMilestoneId: milestoneId(x.deletedMilestoneId),
      ungroupedCount: integer(x.ungroupedCount, "ungrouped count"),
    };
  }
  if (operation === "set-default-milestone") {
    const x = row(value, "default receipt");
    return { defaultMilestoneId: nullableMilestoneId(x.defaultMilestoneId) };
  }
  return milestone(value);
}

/** Decode a served restore confirmation: reasons, misfits or rename questions, and taken rename answers; never choices. */
export function parseRestoreConfirmationV1(value: unknown): BrowserRestoreConfirmationV1 {
  const c = row(value, "restore confirmation");
  const misfits = c.misfits === undefined ? undefined : parseHistoryShapeMisfitsV1(c.misfits);
  const renameQuestions =
    c.renameQuestions === undefined
      ? undefined
      : parseHistoryShapeRenameQuestionsV1(c.renameQuestions);
  const renames = c.renames === undefined ? undefined : parseHistoryShapeRenameAnswersV1(c.renames);
  if (misfits !== undefined && renameQuestions !== undefined)
    throw new TypeError("a confirmation asks rename questions before misfits");
  if (
    !Array.isArray(c.reasons) ||
    c.reasons.length <
      (misfits === undefined && renameQuestions === undefined && renames === undefined ? 1 : 0) ||
    c.reasons.length > 40
  ) {
    throw new TypeError("confirmation reasons are invalid");
  }
  return {
    assessmentId: string(c.assessmentId, "assessment ID", 128),
    reasons: c.reasons.map((reason) => string(reason, "confirmation reason", 512)),
    ...(misfits === undefined ? {} : { misfits }),
    ...(renameQuestions === undefined ? {} : { renameQuestions }),
    ...(renames === undefined ? {} : { renames }),
  };
}

/** Project a service reply and decode the projected wire with the same function. */
export function projectBrowserHistoryResultV1(
  request: BrowserHistoryRequestV1,
  raw: unknown,
): BrowserHistoryResultV1 {
  const envelope = row(raw, "history result");
  if (envelope.revision !== 2) throw new TypeError("history result revision is invalid");
  if (envelope.outcome === "refused")
    return { revision: 2, outcome: "refused", diagnostics: diagnostics(envelope.diagnostics) };
  if (envelope.outcome !== "served") throw new TypeError("history outcome is invalid");
  const rawValue = row(envelope.value, "history value");
  const expectedKind =
    request.kind === "read_history"
      ? request.query.kind
      : request.kind === "update_history"
        ? "update"
        : request.kind === "view_revision"
          ? "view"
          : "restore";
  if (rawValue.kind !== undefined && rawValue.kind !== expectedKind)
    throw new TypeError("history result kind does not match the request");
  let value: BrowserHistoryValueV1;
  if (request.kind === "read_history") {
    switch (request.query.kind) {
      case "status":
        value = {
          kind: "status",
          status: status(rawValue.kind === "status" ? rawValue.status : rawValue),
        };
        break;
      case "revisions":
        value = {
          kind: "revisions",
          page: revisions(rawValue.kind === "revisions" ? rawValue.page : rawValue),
        };
        break;
      case "milestones":
        value = {
          kind: "milestones",
          page: milestones(rawValue.kind === "milestones" ? rawValue.page : rawValue),
        };
        break;
      case "milestone-members":
        value = {
          kind: "milestone-members",
          page: members(rawValue.kind === "milestone-members" ? rawValue.page : rawValue),
        };
        break;
      case "revision": {
        const x = rawValue.kind === "revision" ? row(rawValue, "revision value") : rawValue;
        value = {
          kind: "revision",
          revision: annotation(x.revision),
        };
        break;
      }
      case "milestone":
        value = {
          kind: "milestone",
          milestone: milestone(rawValue.kind === "milestone" ? rawValue.milestone : rawValue),
        };
        break;
    }
  } else if (request.kind === "update_history") {
    const x = rawValue.kind === "update" ? rawValue : rawValue;
    value = {
      kind: "update",
      operation: request.operation.kind,
      observationVersion: integer(x.observationVersion, "observation version"),
      changed:
        x.changed === true
          ? true
          : x.changed === false
            ? false
            : (() => {
                throw new TypeError("changed is invalid");
              })(),
      value: updateValue(request.operation.kind, x.value),
    };
  } else if (request.kind === "view_revision") {
    const activation =
      rawValue.activation === "superseded" || rawValue.activation === "replayed"
        ? rawValue.activation
        : (() => {
            const x = row(rawValue.activation, "view activation");
            const kind = choice(x.kind, ["active", "held"], "view activation kind");
            return {
              kind,
              ...(x.reason === undefined ? {} : { reason: string(x.reason, "hold reason", 128) }),
              ...(x.detail === undefined
                ? {}
                : { detail: boundedText(x.detail, "hold detail", 8192) }),
              ...(x.diagnostics === undefined ? {} : { diagnostics: diagnostics(x.diagnostics) }),
            };
          })();
    value = {
      kind: "view",
      selection: selection(rawValue.selection),
      activation,
      ...(rawValue.currentSelection === undefined
        ? {}
        : { currentSelection: selection(rawValue.currentSelection) }),
    };
  } else {
    const outcome = choice(
      rawValue.outcome,
      ["accepted", "unchanged", "confirmation-required"],
      "restore outcome",
    );
    const target = selector(rawValue.target);
    if (outcome === "confirmation-required") {
      value = {
        kind: "restore",
        outcome,
        target,
        confirmation: parseRestoreConfirmationV1(rawValue.confirmation),
        ...(rawValue.rejectedConfirmation === true ? { rejectedConfirmation: true } : {}),
      };
    } else {
      value = {
        kind: "restore",
        outcome,
        target,
        accepted: selector(rawValue.accepted),
        delivery: delivery(rawValue.delivery),
        ...(rawValue.revisionAnnotation === undefined
          ? {}
          : { revisionAnnotation: annotation(rawValue.revisionAnnotation) }),
        ...(rawValue.warnings === undefined ? {} : { warnings: diagnostics(rawValue.warnings) }),
      };
    }
  }
  return { revision: 2, outcome: "served", value };
}
