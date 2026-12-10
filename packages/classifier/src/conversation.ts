// The conversation projection a classifier turn receives: the session's user
// messages (without the host blocks), Pi's assistant text and earlier classifier records' request and outcome. Tool calls, tool
// results, thinking, images and summaries are left out; a user message's attachments are each a
// line saying one is attached and unseen, so a later "this" has something behind it. The
// projection is trimmed oldest-first to a byte budget; whole entries are dropped, never cut.
import {
  HELM_CLASSIFIER_CUSTOM_TYPE,
  ownHelmClassifierRecordV1,
  type HelmClassifierRecordV1,
} from "@karst/chat/protocol";
import type { HelmMessage, HelmPart } from "@karst/chat/state";
import { readClassifierContextBlock } from "@karst/chat/classifier-context-block";

import { stripClassifierContextBlock } from "./context-selection.js";
import { PROGRAM_GENERATION_CANNOT_ASK, PROGRAM_GENERATION_MAY_ASK } from "./turn.js";

export type ClassifierConversationEntry =
  | { readonly role: "user"; readonly text: string }
  | { readonly role: "assistant"; readonly text: string }
  | { readonly role: "classifier"; readonly request: string; readonly outcome: string };

export interface ClassifierConversation {
  readonly entries: readonly ClassifierConversationEntry[];
  /** Entries dropped from the oldest end to fit the budget. */
  readonly omitted: number;
}

/** About 12k tokens at the client's estimate of one token per two bytes. */
export const CLASSIFIER_CONVERSATION_BUDGET_BYTES = 24 * 1024;

const encoder = new TextEncoder();

function textOf(parts: readonly HelmPart[]): string {
  return parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("");
}

/**
 * A user message as the classifier reads it: the text without the host blocks, then a line per
 * attachment its `<karst-attachments>` block lists, since the classifier sees neither the images
 * nor the files.
 */
function userText(parts: readonly HelmPart[]): string {
  const text = textOf(parts);
  const listing = readClassifierContextBlock(text)?.attachments;
  const stripped = stripClassifierContextBlock(text);
  if (listing === null || listing === undefined) return stripped;
  return [
    stripped,
    ...listing.images.map(() => "[Attached image: you cannot see it.]"),
    ...listing.files.map((file) => `[Attached file ${file.name}: you cannot read it.]`),
  ].join("\n");
}

/** The record of a `karst-classifier` custom message, or undefined when it has none or it is malformed. */
export function classifierRecordOf(message: HelmMessage): HelmClassifierRecordV1 | undefined {
  if (
    message.role !== "custom" ||
    message.customType !== HELM_CLASSIFIER_CUSTOM_TYPE ||
    message.details === undefined
  )
    return undefined;
  try {
    return ownHelmClassifierRecordV1(message.details);
  } catch {
    return undefined;
  }
}

/** The newest well-formed `karst-classifier` record, if any. */
export function newestClassifierRecord(
  messages: readonly HelmMessage[],
): HelmClassifierRecordV1 | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const record = classifierRecordOf(messages[index]!);
    if (record !== undefined) return record;
  }
  return undefined;
}

export function projectClassifierConversation(
  messages: readonly HelmMessage[],
  budgetBytes: number = CLASSIFIER_CONVERSATION_BUDGET_BYTES,
): ClassifierConversation {
  const entries: ClassifierConversationEntry[] = [];
  for (const message of messages) {
    if (message.role === "user" || message.role === "assistant") {
      // Context selection's block is not the user's words.
      const text = message.role === "user" ? userText(message.parts) : textOf(message.parts);
      if (text.trim() !== "") entries.push({ role: message.role, text });
      continue;
    }
    const record = classifierRecordOf(message);
    if (record !== undefined)
      entries.push({
        role: "classifier",
        request: record.request,
        outcome: record.outcome.summary,
      });
  }
  const sizes = entries.map((entry) => encoder.encode(JSON.stringify(entry)).length);
  let total = sizes.reduce((sum, size) => sum + size, 0);
  let omitted = 0;
  while (omitted < entries.length && total > budgetBytes) {
    total -= sizes[omitted]!;
    omitted += 1;
  }
  return Object.freeze({ entries: Object.freeze(entries.slice(omitted)), omitted });
}

/** A run message's last line, which belongs to its run, not to the request. */
const RUN_LINE_TAILS = [PROGRAM_GENERATION_MAY_ASK, PROGRAM_GENERATION_CANNOT_ASK].map(
  (line) => `\n\n${line}`,
);

/**
 * The original user-facing request of a program conversation's generation runs: the request of
 * the first generation-mode classifier record of the newest run (every generation
 * record carries its run, and later records of an asking run hold the user's replies), else the
 * first user message without its run's last line (an `agent`-route `generate` sent its prompt and that
 * line). Undefined when there is neither.
 */
export function originalGenerationRequest(messages: readonly HelmMessage[]): string | undefined {
  let newest: HelmClassifierRecordV1 | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const record = classifierRecordOf(messages[index]!);
    if (record?.mode !== "generation") continue;
    if (newest !== undefined && (newest.runId === undefined || record.runId !== newest.runId))
      break;
    newest = record;
  }
  if (newest !== undefined) return newest.request;
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = stripClassifierContextBlock(textOf(message.parts));
    const tail = RUN_LINE_TAILS.find((candidate) => text.endsWith(candidate));
    const request = tail === undefined ? text : text.slice(0, -tail.length);
    if (request.trim() !== "") return request;
  }
  return undefined;
}
