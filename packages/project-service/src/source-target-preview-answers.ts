/**
 * The person's answers during a streamed call's preview: an immutable value its call session holds
 * (`source-target-call-session.ts`), replaced on each answer, which the call's save reads and
 * carries where it still fits what the save asks.
 */
import {
  parseHistoryShapeMisfitChoicesV1,
  parseHistoryShapeRenameAnswersV1,
  type HistoryShapeMisfitChoiceV1,
  type HistoryShapeRenameAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import type { AdmissionReasonSubjectV1 } from "@karst/authoring/project-session";

/**
 * A subject's identity for a consent: its `(reason, key)` pair. One object's key can stand under
 * two reasons (a removal and the blast radius it counts toward), and a consent to one is not a
 * consent to the other.
 */
export function admissionSubjectPairV1(
  subject: Pick<AdmissionReasonSubjectV1, "reason" | "key">,
): string {
  return `${subject.reason}\0${subject.key}`;
}

/**
 * What a misfit's delete selects, listed beside it by the assessment and stored with an answer
 * that deletes: `kr1_<digest>` of the rows a `keep-one` keeps, or `where:<null|all|equals|includes>` for
 * `delete-rows`. A carried delete applies only while the save lists the same selection. Throws a
 * TypeError when malformed.
 */
export function ownPreviewSelectionsV1(value: unknown): Readonly<Record<string, string>> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("preview selections are invalid");
  const entries = Object.entries(value);
  if (
    entries.length === 0 ||
    entries.length > 1024 ||
    entries.some(
      ([id, selection]) =>
        id.length === 0 ||
        id.length > 2048 ||
        typeof selection !== "string" ||
        !/^(?:kr1_[0-9a-f]{64}|where:(?:null|all|equals|includes))$/u.test(selection),
    )
  )
    throw new TypeError("preview selections are invalid");
  return Object.freeze(Object.fromEntries(entries)) as Readonly<Record<string, string>>;
}

/** One answer the person gave on a call's question; every part is optional and merges. */
export interface SourceTargetPreviewAnswerV1 {
  /** Subjects the person consented to: the server's full set for the question asked. */
  readonly allowed?: readonly AdmissionReasonSubjectV1[];
  /** Subjects the person declined. */
  readonly declined?: readonly AdmissionReasonSubjectV1[];
  /** Misfit choices by misfit id. */
  readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
  /** Beside a `keep-one` or `delete-rows` choice: the selection the question listed for its misfit. */
  readonly selections?: Readonly<Record<string, string>>;
  /** Rename answers by question id. */
  readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
}

/**
 * A call's answers as its save reads them, at its session's basis. `allowed` and `declined` are
 * keyed by `admissionSubjectPairV1`; a later answer about a subject replaces an earlier one, so
 * the two never share a pair.
 */
export interface SourceTargetPreviewAnswersV1 {
  readonly allowed: ReadonlySet<string>;
  readonly declined: ReadonlyMap<string, AdmissionReasonSubjectV1>;
  readonly choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
  readonly selections: Readonly<Record<string, string>>;
  readonly renames: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
}

/**
 * `previous` with `answer` merged in. `invalid-answer` when the merged answers are not what the
 * save can take (the save's own parsers); then nothing is recorded.
 */
export function recordPreviewAnswerV1(
  previous: SourceTargetPreviewAnswersV1 | undefined,
  answer: SourceTargetPreviewAnswerV1,
): SourceTargetPreviewAnswersV1 | "invalid-answer" {
  const choices = { ...previous?.choices, ...answer.choices };
  const selections = { ...previous?.selections, ...answer.selections };
  const renames = { ...previous?.renames, ...answer.renames };
  const subject = (value: unknown) =>
    value !== null &&
    typeof value === "object" &&
    typeof (value as AdmissionReasonSubjectV1).reason === "string" &&
    typeof (value as AdmissionReasonSubjectV1).key === "string";
  try {
    if (Object.keys(choices).length > 0) parseHistoryShapeMisfitChoicesV1(choices);
    if (Object.keys(selections).length > 0) ownPreviewSelectionsV1(selections);
    if (Object.keys(renames).length > 0) parseHistoryShapeRenameAnswersV1(renames);
    if (![...(answer.allowed ?? []), ...(answer.declined ?? [])].every(subject))
      return "invalid-answer";
  } catch {
    return "invalid-answer";
  }
  const allowed = new Set(previous?.allowed);
  const declined = new Map(previous?.declined);
  for (const subject of answer.allowed ?? []) {
    const pair = admissionSubjectPairV1(subject);
    declined.delete(pair);
    allowed.add(pair);
  }
  for (const subject of answer.declined ?? []) {
    const pair = admissionSubjectPairV1(subject);
    allowed.delete(pair);
    declined.set(pair, subject);
  }
  return Object.freeze({
    allowed,
    declined,
    choices: Object.freeze(choices),
    selections: Object.freeze(selections),
    renames: Object.freeze(renames),
  });
}
