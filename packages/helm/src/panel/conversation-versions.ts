// A conversation's versions and its rewind points, read from the Pi tree. The version shape is
// openclaw's `SessionBranch` (MIT, openclaw/openclaw `packages/gateway-protocol/src/schema/sessions.ts`
// at 3dc7eb96a); its tips, headline and count follow openclaw's
// `src/config/sessions/session-accessor.sqlite-branch-summaries.ts`.

import { attachmentCount } from "@karst/chat/chat-attachments";
import { readClassifierContextBlock } from "@karst/chat/classifier-context-block";
import type { BrowserHistoryValueV1 } from "@karst/authoring-surface/project-history-browser";
import type { HelmCommandFailure } from "@karst/chat/binding";
import type { HelmTreeV1 } from "@karst/chat/protocol";
import { typedText } from "@karst/chat/retry-turn";
import type { HelmUserMessage } from "@karst/chat/state";
import { failureText } from "./conversation-rows";
import { historyStepToast, type HistoryToast } from "./history-actions";
import type { HistoryCommandResult } from "./history-channel";
import { restored } from "./history-restore";

type Entry = HelmTreeV1["entries"][number];
type RevisionHistoryEntry = Extract<
  BrowserHistoryValueV1,
  { kind: "revisions" }
>["page"]["entries"][number];

/** `from` and its ancestors, nearest first; bounded by the tree's size, so a cycle ends. */
function* path(byId: ReadonlyMap<string, Entry>, from: string | null | undefined) {
  for (
    let entry = from == null ? undefined : byId.get(from), steps = 0;
    entry !== undefined && steps < byId.size;
    entry = entry.parentId === null ? undefined : byId.get(entry.parentId), steps += 1
  )
    yield entry;
}

/** One version: the path from the root to a tip of the tree. */
export interface ConversationVersion {
  readonly leafEntryId: string;
  /** The latest user message on the path, or "" when it has none. */
  readonly headline: string;
  /** User and assistant messages on the path. */
  readonly messageCount: number;
  readonly updatedAt: string;
  readonly active: boolean;
}

/**
 * Every tip (an entry without children) and the current leaf, the current one first, then the
 * newest. A leaf with children is the cut a rewind leaves until the next message is sent.
 */
export function conversationVersions(tree: HelmTreeV1 | null): readonly ConversationVersion[] {
  if (tree === null || tree.entries.length === 0) return [];
  const byId = new Map(tree.entries.map((entry) => [entry.id, entry]));
  const parents = new Set(tree.entries.flatMap((entry) => entry.parentId ?? []));
  const order = new Map(tree.entries.map((entry, index) => [entry.id, index]));
  const tips = tree.entries.filter((entry) => !parents.has(entry.id) || entry.id === tree.leafId);
  return tips
    .map((tip): ConversationVersion => {
      let headline: string | undefined;
      let messageCount = 0;
      for (const entry of path(byId, tip.id)) {
        if (entry.type !== "message") continue;
        if (entry.role === "user" || entry.role === "assistant") messageCount += 1;
        if (headline === undefined && entry.role === "user" && entry.preview)
          headline = entry.preview;
      }
      return {
        leafEntryId: tip.id,
        headline: headline ?? "",
        messageCount,
        updatedAt: tip.timestamp,
        active: tip.id === tree.leafId,
      };
    })
    .sort(
      (left, right) =>
        Number(right.active) - Number(left.active) ||
        right.updatedAt.localeCompare(left.updatedAt) ||
        (order.get(right.leafEntryId) ?? 0) - (order.get(left.leafEntryId) ?? 0),
    );
}

/**
 * The tree entry of each user message on the current path, by its Pi message timestamp, which the
 * transcript's user message carries too. A timestamp two path entries share names neither.
 */
export function userMessageEntries(tree: HelmTreeV1 | null): ReadonlyMap<number, string> {
  const entries = new Map<number, string>();
  if (tree === null || tree.leafId === null) return entries;
  const byId = new Map(tree.entries.map((entry) => [entry.id, entry]));
  const shared = new Set<number>();
  for (const entry of path(byId, tree.leafId)) {
    const at = entry.messageTimestamp;
    if (entry.type !== "message" || entry.role !== "user" || at === undefined) continue;
    if (entries.has(at)) shared.add(at);
    entries.set(at, entry.id);
  }
  for (const at of shared) entries.delete(at);
  return entries;
}

/** The `karst-revision` record nearest above `entryId`, up to the previous user message; null for none. */
function nearestRecord(byId: ReadonlyMap<string, Entry>, entryId: string): Entry | null {
  for (const entry of path(byId, byId.get(entryId)?.parentId)) {
    if (entry.acceptedRevisionId !== undefined) return entry;
    if (entry.type === "message" && entry.role === "user") return null;
  }
  return null;
}

/**
 * The revision a rewind or fork at `entryId` (a user message) can restore the project to: the
 * `karst-revision` record among its ancestors written since the previous user message, the latest
 * accepted revision when it was sent; null when none was written there. A record that is also
 * another user message's nearest counts for neither: after a rewind the leaf is the message's
 * record, so a later send whose own record write failed hangs under it, and the record would name
 * a revision older than the one latest at that send.
 */
export function rewindRevision(tree: HelmTreeV1 | null, entryId: string): string | null {
  if (tree === null) return null;
  const byId = new Map(tree.entries.map((entry) => [entry.id, entry]));
  const record = nearestRecord(byId, entryId);
  if (record === null) return null;
  const shared = tree.entries.some(
    (entry) =>
      entry.id !== entryId &&
      entry.type === "message" &&
      entry.role === "user" &&
      nearestRecord(byId, entry.id) === record,
  );
  return shared ? null : record.acceptedRevisionId!;
}

/**
 * What opening a Rewind or Fork at a message does: act at once, or show the confirmation and the
 * revision its restore checkbox offers. A project chat (`restoreProject`) offers its message's
 * record (`rewindRevision`) unless it is the latest; `latest` is undefined until history status
 * arrives, and then the read decides. While a revision is offered the confirmation shows even when
 * `skip` (Fork's always, Rewind's after "Don't ask again").
 */
export function openConfirmation(input: {
  readonly restoreProject: boolean;
  readonly record: string | null;
  readonly latest: string | null | undefined;
  readonly skip: boolean;
}): { readonly confirm: boolean; readonly offer: string | null } {
  const offer =
    input.restoreProject && input.record !== null && input.record !== input.latest
      ? input.record
      : null;
  return { confirm: offer !== null || !input.skip, offer };
}

/** The project restore a rewind or fork offers: to `target`, planned against `latest`. */
export interface RestoreOffer {
  readonly target: RevisionHistoryEntry["annotation"]["accepted"];
  readonly latest: RevisionHistoryEntry["annotation"]["accepted"];
  /** How many revisions it reverts: the newest entry's sequence minus the target's. */
  readonly reverted: number;
}

/**
 * The restore to `revisionId` that `listed` (history's revisions, newest first) offers; null when
 * it does not list the revision or nothing came after it.
 */
export function restoreOffer(
  listed: readonly RevisionHistoryEntry[],
  revisionId: string,
): RestoreOffer | null {
  const entry = listed.find((item) => item.annotation.accepted.acceptedRevisionId === revisionId);
  const newest = listed[0]!; // Present whenever `entry` is.
  return entry === undefined || newest.sequence <= entry.sequence
    ? null
    : {
        target: entry.annotation.accepted,
        latest: newest.annotation.accepted,
        reverted: newest.sequence - entry.sequence,
      };
}

/**
 * How many attachments a rewind or fork at `message` leaves on its branch: Pi restores only its
 * text to the composer. Images count as the message's image blocks, or as its attachments block
 * lists them when Pi dropped one; files as the block lists them.
 */
export function droppedAttachments(message: HelmUserMessage): number {
  const images = message.parts.filter((part) => part.kind === "image").length;
  const listed = readClassifierContextBlock(typedText(message))?.attachments ?? null;
  return Math.max(images, listed?.images.length ?? 0) + (listed?.files.length ?? 0);
}

/** The notice after a rewind or fork that left `count` attachments behind; null for none. */
export function restoreNotice(count: number): string | null {
  return count === 0
    ? null
    : `${attachmentCount(count)} not restored: attach ${count === 1 ? "it" : "them"} again.`;
}

/** A rewind's or fork's command result. */
export type MoveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: HelmCommandFailure };

/** What a rewind or fork did. */
export interface RestoreThenMove {
  /** The restore's settled outcome; null when none ran or its confirmation was cancelled. */
  readonly restore: HistoryCommandResult | null;
  /** Null when the move was never sent. */
  readonly move: MoveResult | null;
}

/**
 * A rewind or fork (`move`) that first restores the project (`restore`, null for none; it settles
 * null when cancelled). The restore comes first: rewinding first and then failing the restore
 * would leave the chat before the message and the project after it. Only an `accepted` or
 * `unchanged` restore sends the move.
 */
export async function restoreThenMove(
  restore: (() => Promise<HistoryCommandResult | null>) | null,
  move: () => Promise<MoveResult>,
): Promise<RestoreThenMove> {
  if (restore === null) return { restore: null, move: await move() };
  const outcome = await restore();
  const sent = outcome !== null && restored(outcome) !== null;
  return { restore: outcome, move: sent ? await move() : null };
}

/**
 * The toasts for `result`: a refused restore, a refused move (naming an accepted restore before
 * it, and an unknown move outcome as unknown), a restore's warnings. `failed` titles a refused move
 * alone, as "Couldn't rewind".
 */
export function restoreThenMoveToasts(
  result: RestoreThenMove,
  failed: string,
  move: "rewind" | "fork",
): readonly HistoryToast[] {
  const restoreToast =
    result.restore === null ? null : historyStepToast("Project restore", result.restore);
  const toasts = restoreToast === null ? [] : [restoreToast];
  if (result.move === null || result.move.ok) return toasts;
  const failure = result.move.failure;
  const title =
    result.restore === null || restored(result.restore) !== "accepted"
      ? failed
      : failure.kind === "transport"
        ? `Project restored; ${move} outcome unknown`
        : `Project restored; chat not ${move === "rewind" ? "rewound" : "forked"}`;
  return [{ variant: "error", title, description: failureText(failure) }, ...toasts];
}
