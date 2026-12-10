/** Pi's private argument notifications feed standard preparation; no notification saves source. */
import type {
  SourceTargetBasisV1,
  SourceTargetModuleChangeV1,
  SourceTargetResultV1,
  SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import type {
  ToolInvocationContextV1,
  ToolInvocationIdV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeSource, NormalizeError } from "@karst/nf-transform";
import { resolveModuleExecutionSelection, type CatalogRecordResolverV1 } from "@karst/nf-core";
import { executionDirectivesOfModuleV1 } from "@karst/authoring/program-admission";
import { workCount } from "@karst/crypto/work";
import {
  createApplicationWriteIntentDecoderV1,
  createSourceTargetIntentDecoderV1,
  type ApplicationWriteIntentDecoderV1,
  type ApplicationWriteIntentV1,
  type SourceTargetIntentDecoderV1,
  type SourceTargetIntentV1,
  type SourceTargetPartialReplaceV1,
  type SourceTargetPartialWriteV1,
} from "./source-target-intent-decoder.js";
import {
  createPartialComponentProjectorV1,
  createPartialImportStandInsV1,
  verifyPartialComponentManifestV1,
  partialComponentExecutionHeaderV1,
  type PartialComponentManifestV1,
} from "./partial-component-projector.js";
import { partialStylesheetSourceV1 } from "./partial-stylesheet.js";
import type {
  SourceTargetCallSessionV1,
  SourceTargetCallSessionViewV1,
} from "./source-target-call-session.js";
import {
  type SourceTargetCallApplicationStepV1,
  type SourceTargetCallSourceStepV1,
  type SourceTargetCallStepV1,
  type SourceTargetCandidateV1,
  type SourceTargetPreviewConfirmationV1,
  type SourceTargetPreviewShapeInputV1,
  type SourceTargetPreviewShapeV1,
} from "./source-target-authoring.js";
import type { SourceTargetOwnerV1 } from "./source-target-tool-host.js";
import { canonicalJson, type JsonValue } from "./atomic-store.js";
import { isBoundaryChannelFailure } from "./diagnostics.js";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  admissionSubjectPairV1,
  type SourceTargetPreviewAnswersV1,
} from "./source-target-preview-answers.js";
import type {
  AdmissionReasonSubjectLabelV1,
  AdmissionReasonSubjectV1,
} from "@karst/authoring/project-session";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeRenameAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import type { AssessedShapeMisfit, ShapeRenameQuestion } from "@karst/app-host/shape-activation";
import { choicesAnswerShapeMisfits, shapeRowRulesOfChoices } from "./project-shape-misfits.js";

export const SOURCE_TARGET_PREVIEW_NOTIFICATION_V1 = "notifications/karst/source-preview";
export type SourceTargetPreviewEventV1 =
  | {
      readonly phase: "start";
      readonly toolName: "apply_patch" | "source_edit" | "application_write";
    }
  | { readonly phase: "delta"; readonly delta: string }
  | { readonly phase: "arguments-end" }
  | { readonly phase: "settled" }
  | { readonly phase: "cancel" };
/**
 * A prepared preview: delivery reads `preparedPlan` through the target's adapter, and `shape` is
 * its data shape change, never a held one. A source call's candidate travels with it, and a
 * partial-component projection needs it, since delivery verifies the projected module's source
 * from its files. An `application_write` prefix carries neither.
 *
 * `focusPaths`: the files the step's newest bytes went to, which delivery turns into the page's
 * focus (the last page among them first). A source step names one: the projected file, else the
 * request's last file operation (`lastWrittenPathV1`); a prefix names the files its newest
 * entries wrote (`writtenSinceV1`), else, when they wrote none, the files the call's prefixes
 * last named. Absent for a save's plan and a deletion.
 */
export type SourceTargetPreviewDeliveryV1 = {
  readonly epoch: string;
  readonly callId: string;
  readonly target: SourceTargetV1;
  readonly basis: SourceTargetBasisV1;
  readonly preparedPlan: JsonValue;
  readonly shape: Exclude<SourceTargetPreviewShapeV1, { readonly kind: "held" }>;
  readonly focusPaths?: readonly string[];
} & (
  | {
      readonly candidate: SourceTargetCandidateV1;
      readonly projection?: PartialComponentManifestV1;
    }
  | {
      readonly candidate?: undefined;
      readonly projection?: undefined;
    }
);
/**
 * The path a source request's last file operation writes: `source_edit`'s last `files` entry, or
 * `apply_patch`'s last `Add File`, `Update File` or `Move to` header. Undefined when that operation
 * deletes its file.
 */
export function lastWrittenPathV1(request: Readonly<Record<string, unknown>>): string | undefined {
  if (Array.isArray(request.files)) {
    const last = request.files.at(-1) as Readonly<Record<string, unknown>> | undefined;
    return typeof last?.path === "string" && last.kind !== "delete" ? last.path : undefined;
  }
  if (typeof request.patch !== "string") return undefined;
  const headers = [
    ...request.patch.matchAll(/^\*\*\* (Add File|Update File|Move to|Delete File): (.+)$/gmu),
  ];
  const last = headers.at(-1);
  return last === undefined || last[1] === "Delete File" ? undefined : last[2]!.trim();
}
/** Whether two reports of one module's change from a batch's preparation are equal. */
const sameModuleChange = (a: SourceTargetModuleChangeV1, b: SourceTargetModuleChangeV1) =>
  a.change === "removed" || b.change === "removed"
    ? a.change === b.change
    : a.change === b.change &&
      a.lineCount === b.lineCount &&
      ("diff" in a
        ? "diff" in b && a.diff === b.diff
        : !("diff" in b) && a.text === b.text && a.utf8Bytes === b.utf8Bytes);
/**
 * The paths an `application_write` prefix's preparation (`modules`) writes otherwise than the
 * call's previously prepared prefix did (`previous`, its modules by path), in the order the
 * preparation reports them: the files the entries closed since then wrote, created or changed, not
 * removed. A module both report alike is not one of them, so an entry that changes no module (a data
 * operation) names none.
 */
export function writtenSinceV1(
  previous: ReadonlyMap<string, SourceTargetModuleChangeV1> | undefined,
  modules: readonly SourceTargetModuleChangeV1[],
): readonly string[] {
  return modules.flatMap((module) => {
    if (module.change === "removed") return [];
    const before = previous?.get(module.path);
    return before !== undefined && sameModuleChange(before, module) ? [] : [module.path];
  });
}
/** A prepared preview before its data shape is read (`holds`). */
export type SourceTargetPreviewUnshapedV1 = SourceTargetPreviewDeliveryV1 extends infer Delivery
  ? Delivery extends unknown
    ? Omit<Delivery, "shape">
    : never
  : never;
/** The streamed call a preview question is asked on; `toolCallId` when the bridge sent one. */
export interface SourceTargetPreviewCallRefV1 {
  readonly attachmentKey: string;
  readonly invocationId: string;
  readonly epoch: string;
  readonly toolCallId?: string;
}
/** Subject labels a question shows; a consent also covers the counted rest (`more`). */
export const SOURCE_TARGET_PREVIEW_QUESTION_LABELS_V1 = 64;
/**
 * What a held candidate asks the person, by `questionId` (`<epoch>:<n>`). `admission`: the reasons
 * its save would ask about, labels of the subjects the person already allowed and of those asked
 * now (each capped), `more` asked beyond the cap and `total` asked. `shape`: the rename questions
 * while any is open (`renames`: earlier answers still offered), else the misfits no earlier answer
 * settles (`prefilledChoices`: earlier choices whose action is still offered).
 */
export interface SourceTargetPreviewQuestionV1 {
  readonly questionId: string;
  readonly admission?: {
    readonly reasons: readonly string[];
    readonly allowed: readonly AdmissionReasonSubjectLabelV1[];
    readonly asked: readonly AdmissionReasonSubjectLabelV1[];
    readonly more: number;
    readonly total: number;
  };
  readonly shape?:
    | {
        readonly renameQuestions: readonly ShapeRenameQuestion[];
        readonly renames: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
      }
    | {
        readonly misfits: readonly AssessedShapeMisfit[];
        readonly prefilledChoices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
      };
}
/**
 * The person's answer to an open question: `consent` exactly when it asks admission, a choice for
 * each misfit it lists, an answer for each rename question it lists.
 */
export interface SourceTargetPreviewQuestionAnswerV1 {
  readonly consent?: boolean;
  readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
  readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
}
/**
 * A program conversation's targets: an omitted target names `defaultTarget` (without a scope, the
 * project). A call whose target `admits` refuses is never prepared or delivered.
 */
interface SourceTargetPreviewScopeV1 {
  readonly defaultTarget: SourceTargetV1;
  admits(target: SourceTargetV1): Promise<boolean>;
}
export interface SourceTargetPreviewsV1 {
  event(
    context: ToolInvocationContextV1,
    event: SourceTargetPreviewEventV1,
    scope?: SourceTargetPreviewScopeV1,
  ): Promise<void>;
  saved(target: SourceTargetV1): Promise<void>;
  cancelAttachment(attachmentKey: string): Promise<void>;
  idle(): Promise<void>;
  /**
   * Records the person's answer to the open question `questionId` of this key's call in its
   * session, at the session's basis (a consent or decline covers every subject the question
   * asked), resolves the question and settles the call's newest candidate again. Refused
   * KST_PREVIEW_ANSWER_NOT_RECORDED: `closed` (no open question by that id, or the call's save arrived), `changed` (a
   * newer question replaced it), `invalid-answer` (a part unanswered, an option not offered, a
   * part not asked).
   */
  answer(
    attachmentKey: string,
    questionId: string,
    answer: SourceTargetPreviewQuestionAnswerV1,
  ): GateDiagnostic | undefined;
  /**
   * Ends the preview of the call whose epoch is `epoch`, as a delivery that ends it does: after the
   * call's queue settles. Never awaited inside that queue.
   */
  endPreview(epoch: string): Promise<void>;
}
type SavePlan = Parameters<NonNullable<SourceTargetCallSessionViewV1["save"]>>[0];
const targetKey = (target: SourceTargetV1) =>
  target.kind === "project" ? "project" : `program:${target.programId}`;
/**
 * Why a refused `application_write` prefix ends its call's preview, or undefined when only this
 * prefix is skipped. KST_SOURCE_TARGET_STALE naming no entry is a moved basis, as for a source call. A refusal of the call itself recurs in every later prefix, so preparing them is wasted: a
 * program target (KST_SOURCE_REQUEST_INVALID `unsupported-operation` on `target`), a one-entry prefix the write routes
 * (KST_SOURCE_REQUEST_INVALID `unsupported-operation`), a draft-only turn (KST_DRAFT_TURN_WRITE_REFUSED) or a dirty draft (KST_WORKING_DRAFT_PENDING). An
 * `unsupported-operation` refusal of a longer prefix names one of its entries and is skipped.
 * KST_SOURCE_TARGET_STALE naming an entry by `index` (a stale node address, `unknown-roster`) refuses that entry,
 * like any entry's refusal.
 */
function applicationPrefixEnd(
  result: SourceTargetResultV1,
  entries: number,
): "basis-moved" | "stopped" | undefined {
  for (const row of result.diagnostics) {
    const params = row.repair?.params as Readonly<Record<string, unknown>> | undefined;
    if (row.code === "KST_SOURCE_TARGET_STALE" && typeof params?.index !== "number")
      return "basis-moved";
    if (
      row.code === "KST_DRAFT_TURN_WRITE_REFUSED" ||
      row.code === "KST_WORKING_DRAFT_PENDING" ||
      (row.code === "KST_SOURCE_REQUEST_INVALID" &&
        params?.reason === "unsupported-operation" &&
        (params.field === "target" || entries === 1))
    )
      return "stopped";
  }
  return undefined;
}
/** A question open on a call's card, as asked: an answer records against exactly these parts. */
interface OpenQuestion {
  readonly id: string;
  /** What it asks, subjects by key: a later candidate with an equal need keeps it open. */
  readonly need: string;
  /** Every admission subject asked, the ones beyond the shown labels included (Q30). */
  readonly subjects?: readonly AdmissionReasonSubjectV1[];
  readonly renameQuestions?: readonly ShapeRenameQuestion[];
  readonly misfits?: readonly AssessedShapeMisfit[];
  /** The assessment's delete selections, stored beside a `keep-one` or `delete-rows` choice. */
  readonly selections?: Readonly<Record<string, string>>;
}
/**
 * What a candidate's save would ask the person about admission that the call's answers do not
 * settle: undefined when nothing (no confirmation, or every subject allowed); `declined` once the
 * person declined during the call (held, never asked again); `uncovered` when no reason is named
 * or one has no subject, so no consent can cover it.
 */
type AdmissionNeed =
  | undefined
  | "declined"
  | "uncovered"
  | {
      readonly reasons: readonly string[];
      readonly allowed: readonly AdmissionReasonSubjectV1[];
      readonly asked: readonly AdmissionReasonSubjectV1[];
    };
function admissionNeed(
  confirmation: SourceTargetPreviewConfirmationV1,
  recorded: SourceTargetPreviewAnswersV1 | undefined,
): AdmissionNeed {
  if (confirmation === null) return undefined;
  const subjects = confirmation.subjects ?? [];
  const covers =
    confirmation.reasons.length > 0 &&
    confirmation.reasons.every((reason) => subjects.some((subject) => subject.reason === reason));
  const allowed = (subject: AdmissionReasonSubjectV1) =>
    recorded?.allowed.has(admissionSubjectPairV1(subject)) === true;
  if (covers && subjects.every(allowed)) return undefined;
  if ((recorded?.declined.size ?? 0) > 0) return "declined";
  if (!covers) return "uncovered";
  return {
    reasons: confirmation.reasons,
    allowed: subjects.filter(allowed),
    asked: subjects.filter((subject) => !allowed(subject)),
  };
}
/** Whether `choice` is an option `misfit` offers, a typed value included. */
function offersChoice(misfit: AssessedShapeMisfit, choice: HistoryShapeMisfitChoiceV1): boolean {
  try {
    shapeRowRulesOfChoices([misfit], { [misfit.id]: choice });
    return true;
  } catch {
    return false;
  }
}
const offersRename = (question: ShapeRenameQuestion, answer: HistoryShapeRenameAnswerV1) =>
  question.options.some(
    (option) =>
      option.action === answer.action &&
      (option.action === "unrelated" || option.to === (answer as { to?: unknown }).to),
  );
/**
 * The shape part of a held candidate's question, or undefined when its hold asks nothing: the
 * rename questions while any is open, else the misfits the call's choices do not answer. A
 * `keep-one` or `delete-rows` choice answers only while the assessment lists the selection stored
 * with it, as at the save.
 */
function shapeNeed(
  shape: SourceTargetPreviewShapeV1,
  recorded: SourceTargetPreviewAnswersV1 | undefined,
): Pick<OpenQuestion, "renameQuestions" | "misfits" | "selections"> | undefined {
  if (shape.kind !== "held") return undefined;
  if (shape.renameQuestions.length > 0) return { renameQuestions: shape.renameQuestions };
  const misfits = shape.misfits.filter((misfit) => {
    const choice = recorded?.choices[misfit.id];
    if (choice === undefined || !offersChoice(misfit, choice)) return true;
    if (choice.action !== "keep-one" && choice.action !== "delete-rows") return false;
    const selection = shape.selections?.[misfit.id];
    return selection === undefined || recorded!.selections[misfit.id] !== selection;
  });
  if (misfits.length === 0) return undefined;
  return { misfits, ...(shape.selections === undefined ? {} : { selections: shape.selections }) };
}
const isEmpty = (value: object | undefined) =>
  value === undefined || Object.keys(value).length === 0;
const focusOf = (paths: readonly (string | undefined)[]) => {
  const named = paths.filter((path) => path !== undefined);
  return named.length === 0 ? {} : { focusPaths: named };
};
interface Call {
  readonly id: string;
  readonly attachmentKey: string;
  readonly invocationId: ToolInvocationIdV1;
  readonly epoch: string;
  readonly toolCallId?: string;
  readonly stream:
    | { readonly kind: "source"; readonly decoder: SourceTargetIntentDecoderV1 }
    | { readonly kind: "application-write"; readonly decoder: ApplicationWriteIntentDecoderV1 };
  target?: SourceTargetV1;
  readonly scope?: SourceTargetPreviewScopeV1;
  /** The target `scope` admitted for this call. */
  admitted?: string;
  /**
   * The call's session on its target's coordinator, opened when the call binds the target: its
   * steps prepare the call's candidates, and it holds the call's answers and pinned basis.
   */
  session?: SourceTargetCallSessionV1;
  /** The call's save painting its plan: a close reverts after it. */
  paints?: Promise<void>;
  /** The type errors of the candidate the call last painted, as last reported (`typeErrors`). */
  typeErrors: number;
  /**
   * A candidate held unasked while its renames may still arrive: their close offers it again
   * while it is still the call's newest (`intent`).
   */
  renamesHeld?: { readonly intent: SourceTargetIntentV1; readonly step: SourceTargetCallStepV1 };
  readonly order: number;
  ended: boolean;
  /** How many questions the call asked, and the one open on its card. */
  asked: number;
  question?: OpenQuestion;
  intent?: SourceTargetIntentV1;
  workingSourceId?: string;
  lastPartial?: string;
  /**
   * The newest closed-entry candidate not yet prepared: one a partial step displaced (offered in
   * the same delta, or queued behind) prepares when that step shows nothing.
   */
  unprepared?: SourceTargetCallSourceStepV1;
  readonly projectors: Map<string, ReturnType<typeof createPartialComponentProjectorV1>>;
  /**
   * A streamed replacement's text, by destination, and the working file's text around it once
   * composed (null: it does not stream). The call's draft is pinned, so it is composed once.
   */
  readonly splices: Map<
    string,
    { readonly next: ReturnType<typeof spliceTextV1>; around?: Splice | null }
  >;
  readonly importStandIns: ReturnType<typeof createPartialImportStandInsV1>;
  readonly projections: Map<
    string,
    { readonly source: string; readonly manifest: PartialComponentManifestV1 }
  >;
  readonly deliveredProjections: Map<string, string>;
  /** Projections skipped for an admission subject not yet allowed: an answer may let them paint. */
  readonly admissionSkipped: Map<string, string>;
  readonly executionHeaders: Map<string, { readonly source: string; readonly eligible: boolean }>;
  /** The call's shape assessments, by what they read; an equal later candidate reads nothing. */
  readonly shapes: Map<string, SourceTargetPreviewShapeV1>;
  /**
   * The modules of the call's last prepared `application_write` prefix, by path, and the files
   * the call's prefixes last wrote (`writtenSinceV1`), which each later prefix names until one
   * writes others.
   */
  written?: {
    readonly byPath: ReadonlyMap<string, SourceTargetModuleChangeV1>;
    readonly paths: readonly string[];
  };
}
/**
 * Whether the call's candidates may still prepare and paint: its preview has not ended and its
 * session is open (not quiet after a hold no question settles, not saving, not closed).
 */
const active = (call: Call): boolean =>
  !call.ended && (call.session === undefined || call.session.state === "open");
const isPreviewEnded = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === "KST_PROGRAM_ENDED";
/** `specifier` (`./a.css`, `../b.css`) from the folder `directory` (segments), as a project path. */
function relativePathV1(directory: readonly string[], specifier: string): string {
  const segments = [...directory];
  for (const part of specifier.split("/"))
    if (part === "..") segments.pop();
    else if (part !== "." && part !== "") segments.push(part);
  return segments.join("/");
}
type Splice = Readonly<{ before: string; after: string }>;
type Streamed = NonNullable<ReturnType<ReturnType<typeof spliceTextV1>>>;
/**
 * The working file with a replace partial's closed replacements applied, `text`, and where its
 * open `oldText` matches there, `at`: each must match exactly once, ordered in the text the earlier
 * ones left, original in `saved` with none overlapping (D3).
 */
function spliceSiteV1(
  saved: string,
  { mode, closed, oldText }: SourceTargetPartialReplaceV1,
): { readonly text: string; readonly at: number } | undefined {
  const once = (text: string, find: string) => {
    const at = text.indexOf(find);
    return at !== -1 && text.indexOf(find, at + 1) === -1 ? at : undefined;
  };
  if (mode === "ordered") {
    let text = saved;
    for (const edit of closed) {
      const at = once(text, edit.oldText);
      if (at === undefined) return undefined;
      text = text.slice(0, at) + edit.newText + text.slice(at + edit.oldText.length);
    }
    const at = once(text, oldText);
    return at === undefined ? undefined : { text, at };
  }
  // The open replacement as one that keeps its text, so it is matched and mapped with the rest.
  const edits = [...closed, { oldText, newText: oldText }];
  const found = edits.map((edit) => ({ ...edit, from: once(saved, edit.oldText) }));
  const open = found.at(-1)!;
  let text = "",
    end = 0,
    at = 0;
  for (const edit of found.sort((a, b) => (a.from ?? -1) - (b.from ?? -1))) {
    if (edit.from === undefined || edit.from < end) return undefined;
    text += saved.slice(end, edit.from);
    if (edit === open) at = text.length;
    text += edit.newText;
    end = edit.from + edit.oldText.length;
  }
  return { text: text + saved.slice(end), at };
}
/**
 * A replacement's received `newText` (`P`, append-only) against its `oldText` (design §2 step 2):
 * none while `P` repeats `oldText`; then `c`, their shared length when `P` left it, moved back
 * before a `<` the shared text leaves open, and `inserted`, `P[c..]` less its longest suffix that
 * is a prefix of `oldText[c..]` (a prefix function over that text), which only grows.
 */
function spliceTextV1(oldText: string) {
  let shared = 0,
    c: number | undefined,
    kept = "",
    fail = new Int32Array(0),
    fed = 0,
    matched = 0;
  return (prefix: string): { readonly c: number; readonly inserted: string } | undefined => {
    if (c === undefined) {
      while (shared < prefix.length && prefix[shared] === oldText[shared]) shared++;
      if (shared === prefix.length) return undefined;
      const tag = shared === 0 ? -1 : oldText.lastIndexOf("<", shared - 1);
      c = fed = tag !== -1 && !oldText.slice(tag, shared).includes(">") ? tag : shared;
      kept = oldText.slice(c);
      fail = new Int32Array(kept.length);
      for (let index = 1, k = 0; index < kept.length; index++) {
        while (k > 0 && kept[index] !== kept[k]) k = fail[k - 1]!;
        if (kept[index] === kept[k]) k++;
        fail[index] = k;
      }
    }
    for (; fed < prefix.length; fed++) {
      while (matched > 0 && (matched === kept.length || kept[matched] !== prefix[fed]))
        matched = fail[matched - 1]!;
      if (matched < kept.length && kept[matched] === prefix[fed]) matched++;
    }
    return { c, inserted: prefix.slice(c, prefix.length - matched) };
  };
}

/** The call's rename answers and misfit choices, which a shape assessment takes as a save does. */
function shapeInput(
  recorded: SourceTargetPreviewAnswersV1 | undefined,
): SourceTargetPreviewShapeInputV1 {
  return {
    ...(isEmpty(recorded?.renames) ? {} : { answers: recorded!.renames }),
    ...(isEmpty(recorded?.choices) ? {} : { choices: recorded!.choices }),
    ...(isEmpty(recorded?.selections) ? {} : { selections: recorded!.selections }),
  };
}
export function createSourceTargetPreviewsV1(ports: {
  readonly owner: (target: SourceTargetV1) => SourceTargetOwnerV1 | Promise<SourceTargetOwnerV1>;
  /** The target owner's records `texts` name, read in one batch before a parse of them. */
  readonly catalogRecords: (
    target: SourceTargetV1,
    texts: readonly string[],
  ) => CatalogRecordResolverV1 | Promise<CatalogRecordResolverV1>;
  /**
   * Delivers a prepared candidate: `delivered`, `held` (nothing changed; what painted stays), or
   * `ended` (the call's preview must end, as when its server apply cannot be published). Only
   * `ended` acts; a port that never ends a preview may answer nothing.
   */
  readonly deliver: (
    candidate: SourceTargetPreviewDeliveryV1,
  ) => Promise<"delivered" | "held" | "ended" | void>;
  /**
   * Whether `deliver` would hold the candidate whatever its data shape, counting the hold as
   * `deliver` does; read by a save's paint before its shape. Absent: never.
   */
  readonly holds?: (candidate: SourceTargetPreviewUnshapedV1) => boolean;
  /** `untilRelease`: the target's saved progress ended the preview; its release replaces it. */
  readonly revert: (target: SourceTargetV1, epoch: string, untilRelease: boolean) => Promise<void>;
  /** Whether the conversation's turn is draft-only, read per `application_write` prefix. */
  readonly draftOnly?: (attachmentKey: string) => boolean;
  readonly enabled?: boolean;
  readonly partialComponentPreviews?: boolean;
  readonly diagnostic?: (error: unknown) => void;
  /**
   * A request to Helm: shows `question` on the call's card; false when none can be shown (no tool
   * call id, no conversation for the key, a policy that refuses `confirm_operation`). Absent: never
   * shown.
   */
  readonly ask?: (
    call: SourceTargetPreviewCallRefV1,
    question: SourceTargetPreviewQuestionV1,
  ) => Promise<boolean>;
  /**
   * Posted to Helm after the `ask` it closes: the call's question closed (answered, replaced, no
   * longer needed, or its answers ended).
   */
  readonly resolved?: (call: SourceTargetPreviewCallRefV1, questionId: string) => void;
  /**
   * Posted to Helm when it changes: the type errors (KST_TYPE_ERROR rows) of the candidate the call
   * last painted, 0 once a clean one paints.
   */
  readonly typeErrors?: (call: SourceTargetPreviewCallRefV1, count: number) => void;
}): SourceTargetPreviewsV1 {
  let nextOrder = 0;
  const calls = new Map<string, Call>();
  const ownership = new Map<string, Call>();
  const tasks = new Set<Promise<void>>();
  function track(task: Promise<void>): Promise<void> {
    const safe = task.catch((error) => {
      ports.diagnostic?.(error);
    });
    tasks.add(safe);
    void safe.finally(() => tasks.delete(safe));
    return safe;
  }
  /** Counts a held shape, unless a projection holds it, and logs an uncoded fault. */
  function heldShape(
    shape: Extract<SourceTargetPreviewShapeV1, { readonly kind: "held" }>,
    counted = true,
  ): void {
    if (counted) workCount(`project-service.preview.held.${shape.reason}`);
    if (shape.fault !== undefined) ports.diagnostic?.(shape.fault);
  }
  const callRef = (call: Call): SourceTargetPreviewCallRefV1 => ({
    attachmentKey: call.attachmentKey,
    invocationId: call.invocationId,
    epoch: call.epoch,
    ...(call.toolCallId === undefined ? {} : { toolCallId: call.toolCallId }),
  });
  function resolveQuestion(call: Call): void {
    const open = call.question;
    if (open === undefined) return;
    call.question = undefined;
    ports.resolved?.(callRef(call), open.id);
  }
  /**
   * Whether a prepared candidate paints: only when its save would ask nothing the call's answers
   * (as its step read them) leave open. Otherwise it holds (what painted stays) and the call's card
   * asks what is open, replacing the call's question when that changed; a hold that asks nothing
   * closes the question. `stop`: an admission hold whose question cannot be shown quiets the
   * call's session, and its save asks. Callers quiet an `uncovered` hold before reading the shape.
   * Only an ask waits (a request to Helm), so a paint takes no turn between the caller's checks and
   * its delivery; the step waiting keeps the call's next step out until Helm answered.
   */
  function settle(
    call: Call,
    recorded: SourceTargetPreviewAnswersV1 | undefined,
    confirmation: SourceTargetPreviewConfirmationV1,
    shape: SourceTargetPreviewShapeV1,
    countHeld: () => void,
  ): "paint" | "held" | Promise<"held" | "stop"> {
    const admission = admissionNeed(confirmation, recorded);
    if (shape.kind === "held") heldShape(shape);
    if (admission === undefined && shape.kind !== "held") {
      resolveQuestion(call);
      return "paint";
    }
    if (admission !== undefined) countHeld();
    const asking = typeof admission === "object" ? admission : undefined;
    const parts = shapeNeed(shape, recorded);
    if (asking === undefined && parts === undefined) {
      resolveQuestion(call);
      return "held";
    }
    const labels = (subjects: readonly AdmissionReasonSubjectV1[]) =>
      subjects.slice(0, SOURCE_TARGET_PREVIEW_QUESTION_LABELS_V1).map((subject) => subject.label);
    const content: Omit<SourceTargetPreviewQuestionV1, "questionId"> = {
      ...(asking === undefined
        ? {}
        : {
            admission: {
              reasons: asking.reasons,
              allowed: labels(asking.allowed),
              asked: labels(asking.asked),
              more: Math.max(0, asking.asked.length - SOURCE_TARGET_PREVIEW_QUESTION_LABELS_V1),
              total: asking.asked.length,
            },
          }),
      ...(parts?.renameQuestions !== undefined
        ? {
            shape: {
              renameQuestions: parts.renameQuestions,
              renames: Object.fromEntries(
                parts.renameQuestions.flatMap((question) => {
                  const answer = recorded?.renames[question.id];
                  return answer !== undefined && offersRename(question, answer)
                    ? [[question.id, answer]]
                    : [];
                }),
              ),
            },
          }
        : parts?.misfits !== undefined
          ? {
              shape: {
                misfits: parts.misfits,
                prefilledChoices: Object.fromEntries(
                  parts.misfits.flatMap((misfit) => {
                    const choice = recorded?.choices[misfit.id];
                    return choice !== undefined &&
                      misfit.options.some((option) => option.action === choice.action)
                      ? [[misfit.id, choice]]
                      : [];
                  }),
                ),
              },
            }
          : {}),
    };
    const need = canonicalJson({
      content,
      subjects: asking?.asked.map(admissionSubjectPairV1) ?? null,
      allowed: asking?.allowed.map(admissionSubjectPairV1) ?? null,
      selections: parts?.selections ?? null,
    } as unknown as JsonValue);
    if (call.question?.need === need) return "held";
    resolveQuestion(call);
    const question = { questionId: `${call.epoch}:${++call.asked}`, ...content };
    // Open before Helm answers, so a close meanwhile posts its `resolved` after this ask.
    call.question = {
      id: question.questionId,
      need,
      ...(asking === undefined ? {} : { subjects: asking.asked }),
      ...parts,
    };
    // An ask the failed port rejected (R10) shows nothing, so the step ends and the session is
    // free; any other refusal propagates.
    const shown = (ports.ask?.(callRef(call), question) ?? Promise.resolve(false)).catch(
      (error: unknown) => {
        if (isBoundaryChannelFailure(error)) return false;
        throw error;
      },
    );
    return shown.then((shows): "held" | "stop" => {
      if (shows) return "held";
      if (call.question?.id === question.questionId) call.question = undefined;
      return asking === undefined ? "held" : "stop";
    });
  }
  /**
   * `untilRelease`: the target's saved progress ended the preview; its release replaces it. The
   * call's session closes; the revert waits for its running step, which may be delivering.
   */
  async function close(call: Call, untilRelease = false): Promise<void> {
    if (call.ended) return;
    call.ended = true;
    calls.delete(call.id);
    resolveQuestion(call);
    // What painted reverts: its type-error note goes with it.
    if (call.typeErrors !== 0) {
      call.typeErrors = 0;
      ports.typeErrors?.(callRef(call), 0);
    }
    const session = call.session;
    const steps = session?.close() ?? Promise.resolve();
    if (session !== undefined) void track(session.idle());
    const target = call.intent?.target ?? call.target;
    if (target === undefined) return;
    const key = targetKey(target);
    if (ownership.get(key) !== call) return;
    ownership.delete(key);
    await Promise.all([steps, call.paints]);
    workCount("project-service.preview.reverted");
    await ports.revert(target, call.epoch, untilRelease);
  }
  /** Quiets the call's session and ends its preview after the step that ends it completes. */
  function end(call: Call): void {
    call.session?.quiet();
    void track(Promise.resolve().then(() => close(call)));
  }
  /**
   * Offers the call's newest candidate to its session, which prepares the newest on its next
   * step. A call another call owns the target from offers nothing.
   */
  function offer(call: Call, step: SourceTargetCallStepV1): void {
    const session = call.session;
    const target = call.target;
    // An ended call offers nothing: its close released the target, and an offer would claim it back.
    if (call.ended || session === undefined || target === undefined) return;
    const key = targetKey(target);
    if (ownership.has(key) && ownership.get(key) !== call) return;
    ownership.set(key, call);
    void track(session.offer(step));
  }
  /**
   * A step's outcome once delivery answered: `painted` unless it held or ended the preview. A paint
   * reports its candidate's `typeErrors` count when it differs from the last one reported, unless
   * the call ended meanwhile (its close reported 0).
   */
  function delivered(
    call: Call,
    answer: "delivered" | "held" | "ended" | void,
    typeErrors = 0,
  ): string {
    if (answer === "ended") end(call);
    if (answer === "ended") return "ended";
    if (answer === "held") return "delivery-held";
    if (!call.ended && call.typeErrors !== typeErrors) {
      call.typeErrors = typeErrors;
      ports.typeErrors?.(callRef(call), typeErrors);
    }
    return "painted";
  }
  /**
   * One `application_write` prefix, the call's entries closed so far, prepared on a step of the
   * call's session and delivered. Delivery must not call this target's coordinator. A prefix that
   * started delivers even if a newer one closed meanwhile; the newer one prepares next.
   */
  function applicationStep(
    call: Call,
    intent: ApplicationWriteIntentV1,
  ): SourceTargetCallApplicationStepV1 {
    const key = targetKey(intent.target);
    return {
      key: intent.key,
      request: {
        attachmentKey: call.attachmentKey,
        ...(intent.basis === undefined ? {} : { basis: intent.basis }),
        applicationWrite: intent.applicationWrite,
        ...(ports.draftOnly?.(call.attachmentKey) === true ? { draftOnly: true } : {}),
      },
      async consume(prepared, answers) {
        if (prepared.kind === "cancelled") return undefined;
        if (prepared.kind !== "prepared") {
          const ending = applicationPrefixEnd(
            prepared.result,
            intent.applicationWrite.operations.length,
          );
          if (ending !== undefined) end(call);
          return ending ?? "refused";
        }
        if (!active(call)) return undefined;
        // Read whether or not it paints: a later prefix names what its own entries wrote. One
        // that wrote nothing names the call's last written files again, since the paint that
        // named them may never have reached the page (held, or superseded there).
        const { modules } = prepared;
        if (modules !== undefined) {
          const written = writtenSinceV1(call.written?.byPath, modules);
          call.written = {
            byPath: new Map(modules.map((module) => [module.path, module])),
            paths: written.length > 0 ? written : (call.written?.paths ?? []),
          };
        }
        const focusPaths = call.written?.paths ?? [];
        // No answer can paint a reason with no subject: no later prefix prepares; the save asks.
        if (admissionNeed(prepared.confirmation, answers) === "uncovered") {
          resolveQuestion(call);
          call.session?.quiet();
          return "held";
        }
        if (!(await prepared.isCurrent())) {
          end(call);
          return "not-current";
        }
        // A held prefix is skipped and may ask; what painted stays and a later prefix prepares.
        const shape = await prepared.shape(shapeInput(answers), call.shapes);
        // An answer recorded since this step started settles the newest on the step it queued.
        if (!active(call) || call.session?.answers !== answers) return undefined;
        let held = false;
        const settled = settle(call, answers, prepared.confirmation, shape, () => {
          held = true;
        });
        const verdict = typeof settled === "string" ? settled : await settled;
        if (verdict === "stop") call.session?.quiet();
        if (verdict !== "paint" || shape.kind === "held") return held ? "held" : "shape";
        if (ownership.get(key) !== call) return "not-owner";
        return delivered(
          call,
          await ports.deliver({
            epoch: call.epoch,
            callId: call.invocationId,
            target: intent.target,
            basis: prepared.basis,
            preparedPlan: prepared.plan,
            shape,
            ...focusOf(focusPaths),
          }),
          prepared.typeErrors?.length ?? 0,
        );
      },
      fault(error) {
        // A fault ends this call's preview; an ended ephemeral program (KST_PROGRAM_ENDED) is not one.
        end(call);
        if (isPreviewEnded(error)) return undefined;
        ports.diagnostic?.(error);
        return "failed";
      },
    };
  }
  /**
   * `files` and a stand-in module for each project module their writes import but neither they nor
   * the working source hold (`createPartialImportStandInsV1`); `files` itself when none is missing.
   */
  function withImportStandIns(
    call: Call,
    files: readonly Readonly<Record<string, unknown>>[],
    workingFiles: readonly { readonly path: string }[],
  ): readonly Readonly<Record<string, unknown>>[] {
    const known = new Set(workingFiles.map((file) => file.path));
    for (const file of files) if (typeof file.path === "string") known.add(file.path);
    const standIns = call.importStandIns(
      files.filter(
        (file): file is { kind: "write"; path: string; source: string } =>
          file.kind === "write" && typeof file.path === "string" && typeof file.source === "string",
      ),
      known,
    );
    if (standIns.length === 0) return files;
    return [...files, ...standIns.map((file) => ({ kind: "write", ...file }))];
  }
  /**
   * One source candidate prepared on a step of the call's session and delivered. A candidate that
   * started prepares and delivers even if a newer one arrived meanwhile: the session steps in
   * order, so the newer one paints next. Were it dropped, a file arriving faster than one
   * preparation would paint nothing until its last byte. A projection (`partial`) holds only the
   * source received so far: it has no key, so no save equals it. A replacement's open `newText`
   * projects its `streamed` text between the file's text around it (`splice`), which never closes
   * the call (D2).
   */
  function sourceStep(
    call: Call,
    intent: SourceTargetIntentV1,
    partial?: SourceTargetPartialWriteV1 | SourceTargetPartialReplaceV1,
    streamed?: Streamed,
  ): SourceTargetCallSourceStepV1 {
    const key = targetKey(intent.target);
    let projection: PartialComponentManifestV1 | undefined;
    /** The closed-entry candidate a partial's request holds. */
    const holds = partial === undefined ? undefined : call.unprepared;
    /**
     * A partial that paints nothing offers again the closed-entry candidate it displaced, which
     * then shows on its own; the next delta offers the partial again.
     */
    const fallBack = () => {
      if (partial === undefined || call.unprepared === undefined || !active(call)) return;
      call.lastPartial = undefined;
      offer(call, call.unprepared);
    };
    /** The streamed stylesheet this step prepares, by its destination and source id. */
    let stylesheet: { readonly destination: string; readonly sourceId: string } | undefined;
    /** Why `project` prepared nothing (null: the call's session is no longer open). */
    let skipped: "ineligible" | "invalid" | "pending" | "unchanged" | null | undefined;
    // A projection prepared once is not prepared again for the same source, whatever became of it.
    const consumed = () => {
      if (projection !== undefined)
        call.deliveredProjections.set(projection.destination, projection.sourceId);
      if (stylesheet !== undefined)
        call.deliveredProjections.set(stylesheet.destination, stylesheet.sourceId);
    };
    /** A closed-entry candidate holding stand-ins: no save adopts it (`key`). */
    let standingIn = false;
    const project =
      partial === undefined
        ? async ({
            files: workingFiles,
          }: Parameters<NonNullable<SourceTargetCallSourceStepV1["request"]["project"]>>[0]) => {
            const files = intent.request.files;
            if (!Array.isArray(files)) return intent.request;
            const standIns = withImportStandIns(call, files, workingFiles);
            if (standIns === files) return intent.request;
            standingIn = true;
            return { ...intent.request, files: standIns };
          }
        : async ({
            basis,
            files: workingFiles,
            draft,
            execution,
          }: Parameters<NonNullable<SourceTargetCallSourceStepV1["request"]["project"]>>[0]) => {
            const skip = (reason: NonNullable<typeof skipped> | null) => {
              skipped = reason;
              return undefined;
            };
            if (!active(call)) return skip(null);
            if (execution === undefined) return skip("ineligible");
            const { destination, path } = partial;
            // A stylesheet: its complete statements after the saved file's rules, with the
            // closed files before it whole (`partial-stylesheet.ts`). One prepared, or held for
            // an admission no answer allowed yet, is not prepared again for the same source.
            if (partial.kind === "write" && path.endsWith(".css")) {
              const files = partial.request.files as readonly Readonly<Record<string, unknown>>[];
              const known = new Set(workingFiles.map((file) => file.path));
              for (const file of files) if (typeof file.path === "string") known.add(file.path);
              const directory = path.split("/").slice(0, -1);
              const saved = workingFiles.find((file) => file.path === path)?.source ?? "";
              const source = partialStylesheetSourceV1(saved, partial.prefix, (specifier) =>
                known.has(relativePathV1(directory, specifier)),
              );
              const sourceId = hashCanonicalId("b3:", new TextEncoder().encode(source));
              if (call.deliveredProjections.get(destination) === sourceId) return skip("unchanged");
              stylesheet = { destination, sourceId };
              return {
                ...partial.request,
                files: [...files.slice(0, -1), { kind: "write", path, source }],
              };
            }
            // A splice's text: the received `newText` past `c`, between the file's text before
            // and after it.
            let text = partial.prefix,
              splice: Splice | undefined;
            if (partial.kind === "replace") {
              const state = call.splices.get(destination)!;
              const { oldText } = partial;
              const { c, inserted } = streamed!;
              // An insertion right before old text, not markup, would paint beside the text it
              // replaces: it paints only as it closes.
              if (state.around === undefined) {
                const saved = workingFiles.find((file) => file.path === path)?.source;
                const site = saved === undefined ? undefined : spliceSiteV1(saved, partial);
                const after =
                  site === undefined
                    ? ""
                    : oldText.slice(c) + site.text.slice(site.at + oldText.length);
                state.around =
                  site !== undefined && /^\s*[<{]/u.test(after)
                    ? { before: site.text.slice(0, site.at) + oldText.slice(0, c), after }
                    : null;
              }
              if (state.around === null) return skip("ineligible");
              splice = state.around;
              text = inserted;
            }
            // A splice's directive prologue is the saved file's, before the splice.
            const header = partialComponentExecutionHeaderV1(splice?.before ?? text);
            if (header.kind === "invalid" && splice === undefined) {
              ports.diagnostic?.(
                new NormalizeError("KST_PARSE_ERROR", header.reason, {
                  id: "fix-parse-error",
                  params: { candidateFile: path, candidateStart: 0, candidateLength: text.length },
                }),
              );
              void track(Promise.resolve().then(() => close(call)));
              return skip("invalid");
            }
            if (header.kind !== "complete") return skip("pending");
            let selection = call.executionHeaders.get(destination);
            if (selection?.source !== header.source) {
              const module = await normalizeSource(header.source, {
                catalogRecords: await ports.catalogRecords(intent.target, [header.source]),
              });
              const directives = executionDirectivesOfModuleV1(module, path);
              if (directives.diagnostics.length > 0) {
                ports.diagnostic?.(directives.diagnostics[0]);
                return skip("ineligible");
              }
              const resolved = resolveModuleExecutionSelection({
                directives: directives.directives,
                defaults: execution.admissionConfiguration,
                sourceOwner: intent.target.kind === "project" ? "project" : "program",
                ...(execution.programProfile === null
                  ? {}
                  : { programProfile: execution.programProfile }),
              });
              // A preview runs on the client, so the client executor decides.
              selection = {
                source: header.source,
                eligible: resolved.ok && resolved.selection.client === "interpreter",
              };
              call.executionHeaders.set(destination, selection);
            }
            if (!selection.eligible) return skip("ineligible");
            if (!active(call)) return skip(null);
            call.workingSourceId ??= hashCanonicalId(
              "b3:",
              new TextEncoder().encode(canonicalJson(workingFiles)),
            );
            let projector = call.projectors.get(destination);
            if (projector === undefined) {
              projector = createPartialComponentProjectorV1({
                callId: call.invocationId,
                target: intent.target,
                basis,
                destination,
                workingSourceId: call.workingSourceId,
                draftGeneration: draft.generation,
                ...(splice === undefined ? {} : { splice }),
              });
              call.projectors.set(destination, projector);
            }
            // Only a write's projection is invalid: a splice holds instead (D2).
            const projected = projector.project(text);
            if (projected.kind === "invalid") {
              ports.diagnostic?.(
                new NormalizeError("KST_PARSE_ERROR", projected.reason, {
                  id: "fix-parse-error",
                  params: { candidateFile: path, candidateStart: text.length, candidateLength: 0 },
                }),
              );
              void track(Promise.resolve().then(() => close(call)));
              return skip("invalid");
            }
            if (projected.kind === "candidate") call.projections.set(destination, projected);
            if (projected.kind === "pending") return skip("pending");
            // A projection whose preparation threw is prepared again by a later delta that leaves
            // it unchanged; every other preparation consumes it.
            const retained = call.projections.get(destination);
            if (retained === undefined) return skip("pending");
            if (call.deliveredProjections.get(destination) === retained.manifest.sourceId)
              return skip("unchanged");
            if (
              !verifyPartialComponentManifestV1(retained.manifest, {
                callId: call.invocationId,
                target: intent.target,
                basis,
                destination,
                source: retained.source,
                workingSourceId: call.workingSourceId,
                draftGeneration: draft.generation,
              })
            )
              throw new TypeError("Invalid host projection manifest");
            projection = retained.manifest;
            const files = [
              ...(partial.request.files as readonly Readonly<Record<string, unknown>>[]).slice(
                0,
                -1,
              ),
              { kind: "write", path, source: retained.source },
            ];
            return { ...partial.request, files: withImportStandIns(call, files, workingFiles) };
          };
    const step: SourceTargetCallSourceStepV1 = {
      // A closed-entry candidate is its input's, so a save of the same input adopts it; one that
      // holds stand-ins, and a projection, are no save's.
      get key() {
        return partial === undefined && !standingIn ? intent.key : undefined;
      },
      request: {
        attachmentKey: call.attachmentKey,
        ...(intent.basis === undefined ? {} : { basis: intent.basis }),
        adapter: intent.adapter,
        request: intent.request,
        ...(intent.renames === undefined ? {} : { renames: intent.renames }),
        project,
      },
      async consume(prepared, answers) {
        if (prepared.kind === "cancelled") return undefined;
        // A closed-entry candidate is done once its own step runs, or once a partial that holds it
        // paints; a partial that paints nothing offers it again (`fallBack`).
        if (partial === undefined && call.unprepared === step) call.unprepared = undefined;
        if (prepared.kind !== "prepared") {
          if (skipped !== "invalid") fallBack();
          if (skipped !== undefined) return skipped ?? undefined;
          consumed();
          const moved = prepared.result.diagnostics.find(
            (row) => row.code === "KST_SOURCE_TARGET_STALE",
          );
          if (moved !== undefined) {
            void track(Promise.resolve().then(() => close(call)));
            const reason = (moved.repair?.params as { reason?: unknown } | undefined)?.reason;
            return reason === "draft-moved" ? "draft-moved" : "not-current";
          }
          return prepared.result.status === "unchanged" ? "unchanged" : "refused";
        }
        consumed();
        if (!active(call)) return undefined;
        const admission = admissionNeed(prepared.confirmation, answers);
        // A projection holds only the regions received so far, so a removal it shows may be only
        // apparent: unless the person allowed it, skip it; it never asks. A complete candidate
        // holds and asks as an `application_write` prefix does.
        if (partial !== undefined && admission !== undefined) {
          const skippedFor = projection ?? stylesheet;
          if (skippedFor !== undefined)
            call.admissionSkipped.set(skippedFor.destination, skippedFor.sourceId);
          fallBack();
          return "admission";
        }
        if (admission === "uncovered") {
          workCount("project-service.preview.held.confirmation");
          resolveQuestion(call);
          call.session?.quiet();
          return "held";
        }
        if (!(await prepared.isCurrent())) {
          // End through the caller after this step completes to avoid waiting on itself.
          void track(Promise.resolve().then(() => close(call)));
          return "not-current";
        }
        // A held shape holds this candidate only; a projection's removed fields may be only
        // apparent, so it is skipped and asks nothing, as for a confirmation.
        const shape = await prepared.shape(shapeInput(answers), call.shapes);
        if (partial !== undefined && shape.kind === "held") {
          heldShape(shape, false);
          fallBack();
          return "shape";
        }
        // A rename the call may still declare is not the person's to answer: held unasked until
        // the renames close or the call completes; the save asks if they never come.
        if (
          call.stream.kind === "source" &&
          call.stream.decoder.renamesOpen &&
          shape.kind === "held" &&
          shape.renameQuestions.length > 0
        ) {
          heldShape(shape, false);
          call.renamesHeld = { intent, step };
          return "renames-open";
        }
        // An answer recorded since this step started settles the newest on the step it queued.
        if (!active(call) || call.session?.answers !== answers) return undefined;
        const settled = settle(call, answers, prepared.confirmation, shape, () =>
          workCount("project-service.preview.held.confirmation"),
        );
        const verdict = typeof settled === "string" ? settled : await settled;
        if (verdict === "stop") call.session?.quiet();
        if (verdict !== "paint" || shape.kind === "held") return "held";
        if (ownership.get(key) !== call) return "not-owner";
        if (partial !== undefined && call.unprepared === holds) call.unprepared = undefined;
        return delivered(
          call,
          await ports.deliver({
            epoch: call.epoch,
            callId: call.invocationId,
            target: intent.target,
            basis: prepared.candidate.basis,
            candidate: prepared.candidate,
            preparedPlan: prepared.plan,
            shape,
            ...(projection === undefined ? {} : { projection }),
            ...focusOf([partial?.path ?? lastWrittenPathV1(intent.request)]),
          }),
          prepared.typeErrors?.length ?? 0,
        );
      },
      fault(error) {
        if (call.unprepared === step) call.unprepared = undefined;
        // An ended ephemeral program (KST_PROGRAM_ENDED) closes this call; it is not a status failure.
        if (isPreviewEnded(error)) {
          void track(Promise.resolve().then(() => close(call)));
          return undefined;
        }
        // A forward component declaration can still arrive in this open source string; the
        // projection that names it changes when it does.
        if (
          partial !== undefined &&
          error instanceof NormalizeError &&
          error.code === "KST_UNRESOLVED_IDENTIFIER" &&
          error.repair.id === "declare-element-reference"
        ) {
          consumed();
          fallBack();
          return "forward-reference";
        }
        ports.diagnostic?.(error);
        return "failed";
      },
    };
    return step;
  }
  /**
   * The call's save holds its plan, before its pending record and commit: the preview paints it
   * under the call's epoch when the call owns the target, the plan asks nothing, delivery would not
   * hold it and it keeps the data shape. Answers `painted`, else why not. Never rejects: a fault is
   * logged (`failed`) and never changes the save.
   */
  async function paintSave(call: Call, prepared: SavePlan): Promise<string> {
    const target = prepared.candidate.target;
    if (ownership.get(targetKey(target)) !== call) return "not-owner";
    const paint = async (): Promise<string> => {
      if (prepared.confirmation() !== null) return "confirmation";
      const candidate = {
        epoch: call.epoch,
        callId: call.invocationId,
        target,
        basis: prepared.candidate.basis,
        candidate: prepared.candidate,
        preparedPlan: prepared.plan,
      };
      // Before the shape read, which a candidate the delivery holds (an ES-module client) would
      // pay on the save's path to its commit.
      if (ports.holds?.(candidate) === true) return "delivery-held";
      const shape = await prepared.shape(shapeInput(call.session?.answers), call.shapes);
      if (shape.kind !== "unchanged") {
        if (shape.kind === "held") heldShape(shape, false);
        return "shape";
      }
      // Closed during the shape read (a call keeps the target it owns until it closes).
      if (call.ended) return "ended";
      const answer = await ports.deliver({ ...candidate, shape });
      if (answer === "ended") {
        void track(Promise.resolve().then(() => close(call)));
        return "ended";
      }
      // A saved plan checked clean.
      return delivered(call, answer);
    };
    // The paint never waits for the session's steps: they exit, and one waiting for the target
    // waits for this save. A close meanwhile reverts after it (`paints`).
    const painting = paint().catch((error: unknown) => {
      ports.diagnostic?.(error);
      return "failed";
    });
    call.paints = track(painting.then(() => undefined));
    return painting;
  }
  /**
   * Claims the target the call has received or assumed and opens the call's session on it: the
   * first call owns it, so a later-started owner ends. False when the call's preview ended.
   */
  async function bind(call: Call, binding: SourceTargetIntentDecoderV1["binding"]) {
    if (binding === null) return true;
    if (call.scope !== undefined && call.admitted !== targetKey(binding.target)) {
      // A target outside the conversation's grant is refused by the call itself; never preview it.
      if (!(await call.scope.admits(binding.target))) {
        await track(close(call));
        return false;
      }
      if (call.ended) return false;
      call.admitted = targetKey(binding.target);
    }
    call.target = binding.target;
    const owner = ownership.get(targetKey(binding.target));
    if (owner !== undefined && owner !== call && owner.order > call.order)
      await track(close(owner));
    if (!ownership.has(targetKey(binding.target))) ownership.set(targetKey(binding.target), call);
    if (call.session === undefined) {
      try {
        const { coordinator } = await ports.owner(binding.target);
        if (call.ended) return false;
        call.session ??= coordinator.session(call.attachmentKey, call.invocationId, {
          // A fault closing the question (a Helm listener) is logged; it never fails the save.
          arrived: () => {
            try {
              resolveQuestion(call);
            } catch (error) {
              ports.diagnostic?.(error);
            }
          },
          // A routed `application_write` entry saves through the source save too; its call paints
          // only prefixes.
          ...(call.stream.kind === "source"
            ? { save: (plan: SavePlan) => paintSave(call, plan) }
            : {}),
        });
      } catch (error) {
        // An ended ephemeral program (KST_PROGRAM_ENDED) closes the call; anything else is a fault too.
        if (!isPreviewEnded(error)) ports.diagnostic?.(error);
        await track(close(call));
        return false;
      }
    }
    return !call.ended;
  }
  const api: SourceTargetPreviewsV1 = {
    async event(context, event, scope) {
      if (ports.enabled === false) return;
      const key = context.attachment?.key;
      if (key === undefined) return;
      const id = `${key}\0${context.invocationId}`;
      if (event.phase === "start") {
        if (calls.has(id)) return;
        const defaultTarget = scope === undefined ? {} : { defaultTarget: scope.defaultTarget };
        let stream: Call["stream"];
        if (event.toolName === "application_write")
          stream = {
            kind: "application-write",
            decoder: createApplicationWriteIntentDecoderV1(defaultTarget),
          };
        else if (event.toolName === "apply_patch" || event.toolName === "source_edit")
          stream = {
            kind: "source",
            decoder: createSourceTargetIntentDecoderV1({
              toolName: event.toolName,
              ...defaultTarget,
              ...(ports.partialComponentPreviews === undefined
                ? {}
                : { partialComponentPreviews: ports.partialComponentPreviews }),
            }),
          };
        // Another tool's stream has no preview; its later events find no call.
        else return;
        const call: Call = {
          id,
          attachmentKey: key,
          invocationId: context.invocationId,
          ...(context.toolCallId === undefined ? {} : { toolCallId: context.toolCallId }),
          order: nextOrder++,
          epoch: globalThis.crypto.randomUUID(),
          ...(scope === undefined ? {} : { scope }),
          stream,
          ended: false,
          asked: 0,
          typeErrors: 0,
          projectors: new Map(),
          splices: new Map(),
          importStandIns: createPartialImportStandInsV1(),
          projections: new Map(),
          deliveredProjections: new Map(),
          admissionSkipped: new Map(),
          executionHeaders: new Map(),
          shapes: new Map(),
        };
        calls.set(id, call);
        return;
      }
      const call = calls.get(id);
      if (call === undefined || call.ended) return;
      if (event.phase === "cancel" || event.phase === "settled") {
        await track(close(call));
        return;
      }
      if (call.stream.kind === "application-write") {
        const { decoder } = call.stream;
        const intent = event.phase === "delta" ? decoder.push(event.delta) : decoder.finish();
        // A dry run, a late selector or malformed arguments: what showed reverts, and nothing logs.
        if (decoder.error !== null) {
          await track(close(call));
          return;
        }
        if (!(await bind(call, decoder.binding)) || intent === null || !active(call)) return;
        // Only a closed entry yields a prefix; the session's next step takes the newest.
        offer(call, applicationStep(call, intent));
        return;
      }
      const { decoder } = call.stream;
      const intent = event.phase === "delta" ? decoder.push(event.delta) : decoder.finish();
      if (decoder.error !== null) {
        await track(close(call));
        return;
      }
      // A partial is a source_edit request. A candidate of another adapter (an apply_patch's closed
      // sections, which the partial holds converted and source_edit may read otherwise) goes first,
      // and the partial streams from the next delta. A write with no text yet shows nothing, unless
      // a stylesheet's, which shows the saved one.
      let partial =
        event.phase === "delta" && (intent === null || intent.adapter === SOURCE_EDIT_ADAPTER_V2)
          ? decoder.partialWrite
          : null;
      if (partial?.kind === "write" && partial.prefix === "" && !partial.path.endsWith(".css"))
        partial = null;
      // A replacement's newText offers a step only while its splice may show something (D6, D3);
      // one that shows nothing prepares the closed-entry candidate it displaced (`unprepared`).
      let streamed: Streamed | undefined;
      if (partial?.kind === "replace") {
        let state = call.splices.get(partial.destination);
        if (state === undefined) {
          state = { next: spliceTextV1(partial.oldText) };
          call.splices.set(partial.destination, state);
        }
        if (!partial.path.endsWith(".css") && state.around !== null)
          streamed = state.next(partial.prefix);
        if (streamed === undefined) partial = null;
      }
      if (decoder.error !== null) {
        await track(close(call));
        return;
      }
      if (!(await bind(call, decoder.binding)) || !active(call)) return;
      // The renames closed without a new candidate: the one held for them is offered again.
      const held = call.renamesHeld;
      if (
        intent === null &&
        held !== undefined &&
        held.intent === call.intent &&
        !decoder.renamesOpen
      ) {
        call.renamesHeld = undefined;
        offer(call, held.step);
        return;
      }
      const selected =
        partial === null
          ? intent
          : {
              target: partial.target,
              ...(partial.basis === undefined ? {} : { basis: partial.basis }),
              // Every partial is a source_edit request, an apply_patch call's too.
              adapter: SOURCE_EDIT_ADAPTER_V2,
              request: partial.request,
            };
      if (selected === null) return;
      if (partial !== null) {
        // A replacement's text within its trimmed old-text tail shows nothing new.
        const identity = `${partial.destination}\0${streamed?.inserted ?? partial.prefix}`;
        if (identity === call.lastPartial) return;
        call.lastPartial = identity;
      }
      call.intent = selected;
      if (intent !== null && partial !== null) call.unprepared = sourceStep(call, intent);
      const step = sourceStep(call, selected, partial ?? undefined, streamed);
      if (partial === null) call.unprepared = step;
      offer(call, step);
      // Notification delivery does not wait for qualification; a later chunk's candidate replaces
      // one whose step has not started.
    },
    async saved(target) {
      await Promise.all(
        [...calls.values()]
          .filter((call) => {
            const selected = call.intent?.target ?? call.target;
            return selected !== undefined && targetKey(selected) === targetKey(target);
          })
          .map((call) => track(close(call, true))),
      );
    },
    async cancelAttachment(key) {
      await Promise.all(
        [...calls.values()]
          .filter((call) => call.attachmentKey === key)
          .map((call) => track(close(call))),
      );
    },
    async idle() {
      while (tasks.size > 0) await Promise.all([...tasks]);
    },
    answer(attachmentKey, questionId, given) {
      const refuse = (reason: "closed" | "changed" | "invalid-answer"): GateDiagnostic => ({
        code: "KST_PREVIEW_ANSWER_NOT_RECORDED",
        fault: "user",
        message:
          reason === "closed"
            ? "This answer was not recorded: the question is no longer open, the call's preview ended, or its save already took the answers given during it"
            : reason === "changed"
              ? "This answer was not recorded: a newer question about the call replaced the one it answers"
              : "This answer was not recorded: it leaves a part of the question unanswered, picks an option the question does not offer, or answers a part the question does not ask",
        repair: { id: "answer-current-preview-question", params: { reason } },
      });
      const epoch = questionId.slice(0, questionId.lastIndexOf(":"));
      const call = [...calls.values()].find(
        (open) => open.epoch === epoch && open.attachmentKey === attachmentKey,
      );
      const open = call?.question;
      // A session no longer open is ending, quiet, or its save arrived: nothing would apply it.
      if (call === undefined || !active(call) || call.session === undefined || open === undefined)
        return refuse("closed");
      if (open.id !== questionId) {
        const n = Number(questionId.slice(epoch.length + 1));
        return refuse(Number.isInteger(n) && n >= 1 && n < call.asked ? "changed" : "closed");
      }
      const { choices, renames } = given;
      const answersRenames = (questions: readonly ShapeRenameQuestion[]) => {
        if (renames === undefined || Object.keys(renames).length !== questions.length) return false;
        const names = questions.flatMap((question) => {
          const answer = Object.hasOwn(renames, question.id) ? renames[question.id] : undefined;
          if (answer === undefined || !offersRename(question, answer)) return [undefined];
          return answer.action === "rename" ? [answer.to] : [];
        });
        // Two questions may offer one name; only one may take it.
        return !names.includes(undefined) && new Set(names).size === names.length;
      };
      const answersMisfits = (misfits: readonly AssessedShapeMisfit[]) => {
        if (choices === undefined || !choicesAnswerShapeMisfits(misfits, choices)) return false;
        try {
          shapeRowRulesOfChoices(misfits, choices);
          return true;
        } catch {
          return false;
        }
      };
      if (
        (open.subjects !== undefined) !== (typeof given.consent === "boolean") ||
        (open.renameQuestions === undefined
          ? !isEmpty(renames)
          : !answersRenames(open.renameQuestions)) ||
        (open.misfits === undefined ? !isEmpty(choices) : !answersMisfits(open.misfits))
      )
        return refuse("invalid-answer");
      // A delete stores the selection the question listed, so it carries only to the same one.
      const selections = Object.fromEntries(
        Object.entries(choices ?? {}).flatMap(([id, choice]) => {
          const selection = open.selections?.[id];
          return (choice.action === "keep-one" || choice.action === "delete-rows") &&
            selection !== undefined
            ? [[id, selection]]
            : [];
        }),
      );
      // A projection skipped only for admission may paint now: it no longer counts as consumed.
      // Cleared before the answer queues its step.
      const skipped = [...call.admissionSkipped];
      const recorded = call.session.record({
        ...(open.subjects === undefined
          ? {}
          : given.consent === true
            ? { allowed: open.subjects }
            : { declined: open.subjects }),
        ...(isEmpty(choices) ? {} : { choices: choices! }),
        ...(isEmpty(selections) ? {} : { selections }),
        ...(isEmpty(renames) ? {} : { renames: renames! }),
      });
      if (recorded !== "recorded") return refuse(recorded);
      resolveQuestion(call);
      for (const [destination, sourceId] of skipped)
        if (call.deliveredProjections.get(destination) === sourceId)
          call.deliveredProjections.delete(destination);
      call.admissionSkipped.clear();
      // The newest candidate settles again with the answer on the step the record queued.
      void track(call.session.idle());
      return undefined;
    },
    endPreview(epoch) {
      const call = [...calls.values()].find((open) => open.epoch === epoch);
      if (call === undefined) return Promise.resolve();
      call.session?.quiet();
      return track(Promise.resolve().then(() => close(call)));
    },
  };
  return Object.freeze(api);
}
