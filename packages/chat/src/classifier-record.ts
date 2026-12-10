// The recorded classifier turns a conversation holds, read without the form: pure, so the activity
// model and the transcript share one decode per message.
import {
  HELM_CLASSIFIER_CUSTOM_TYPE,
  ownHelmClassifierRecordV1,
  type HelmClassifierPendingV2,
  type HelmClassifierRecordV1,
} from "./protocol";
import type { HelmMessage } from "./state";

// Reducer messages are immutable, so one strict decode per message object serves every reader
// (the transcript row, the open-question scans) across streamed deltas.
const decodedRecords = new WeakMap<HelmMessage, HelmClassifierRecordV1 | null>();

/** The recorded classifier turn a `karst-classifier` custom message carries, or undefined. */
export function classifierRecord(message: HelmMessage): HelmClassifierRecordV1 | undefined {
  if (
    message.role !== "custom" ||
    message.customType !== HELM_CLASSIFIER_CUSTOM_TYPE ||
    message.details === undefined
  )
    return undefined;
  let record = decodedRecords.get(message);
  if (record === undefined) {
    try {
      record = ownHelmClassifierRecordV1(message.details);
    } catch {
      record = null;
    }
    decodedRecords.set(message, record);
  }
  return record ?? undefined;
}

/** The run question a conversation's host publishes: the run and the record it waits on. */
export type ClassifierWaiting = { readonly runId: string; readonly turnId: string } | null;

export type OpenClassifierRecord = HelmClassifierRecordV1 & {
  readonly pending: HelmClassifierPendingV2;
};

/**
 * The conversation's one open classifier question: the newest record's, when it asks one and is a
 * chat record, or a run record that `waiting` names. Any other record is closed.
 */
export function openClassifierQuestion(
  messages: readonly HelmMessage[],
  waiting: ClassifierWaiting,
): OpenClassifierRecord | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const record = classifierRecord(messages[index]!);
    if (record === undefined) continue;
    if (record.pending === undefined) return undefined;
    const open =
      record.runId === undefined ||
      (waiting?.runId === record.runId && waiting.turnId === record.turnId);
    return open ? (record as OpenClassifierRecord) : undefined;
  }
  return undefined;
}
