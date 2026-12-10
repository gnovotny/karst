/**
 * Draft-only mode of a classifier handoff turn.
 *
 * Problem: the classifier writes the covered part of a request to the conversation's working draft and hands
 * the rest to Pi. Every valid source-target mutation normally saves, so Pi's first valid edit would
 * save the half-finished request. While the mode holds for a conversation (its attachment key, the
 * Pi session id), its mutations are sent with `draftOnly`: they write to the draft and never save;
 * only `accept_draft` saves (the coordinator applies this per request).
 *
 * Helm session holds the mode: it begins it before the handoff packet is written to Pi and
 * ends it when another turn of that conversation starts (Pi's `agent_start` for another prompt, a
 * queued follow-up, or a classifier turn), when Pi's run ends, or when the conversation changes. Tool calls
 * run only inside turns, so for Pi the mode covers exactly the handed-off turn, including a tool
 * call that reaches the host late after an abort. A saved accept_draft ends it here, so later edits
 * in the same turn save as usual. Each mutation reads the mode once, when it enters the host.
 * A host caller's `saveDirectly` mutation (`await_program`'s new template form) saves and leaves
 * the mode held: accepting a draft for it would end the mode for the project's edits too.
 */
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";

/**
 * Keyed by attachment key, and held by one hold id, so Helm posts `begin` and `end` as data. A
 * hold's own end ends the mode only while that hold is the key's current one: a retired child's late
 * end never ends a newer child's hold for the same conversation.
 */
export interface ClassifierDraftOnlyModes {
  begin(attachmentKey: string, holdId: string): void;
  active(attachmentKey: string): boolean;
  /** End the mode for this key: Helm's own end (with its hold id), or a saved accept_draft (any hold). */
  end(attachmentKey: string, holdId?: string): void;
}

/**
 * Helm's port onto the modes, by conversation id and hold id. `begin` is a request Helm awaits
 * before the handoff packet reaches Pi, so the mode holds before Pi's first tool call reaches
 * authoring (over the agent socket, not this port); `end` is a post.
 */
export interface ClassifierDraftOnlyPortV1 {
  begin(attachmentKey: string, holdId: string): Promise<void>;
  end(attachmentKey: string, holdId: string): void;
}

/** The port over authoring's modes; each handler answers without awaiting serving. */
export function classifierDraftOnlyPort(
  modes: ClassifierDraftOnlyModes,
): ClassifierDraftOnlyPortV1 {
  return Object.freeze({
    begin: async (attachmentKey: string, holdId: string) => modes.begin(attachmentKey, holdId),
    end: (attachmentKey: string, holdId: string) => modes.end(attachmentKey, holdId),
  });
}

export function createClassifierDraftOnlyModes(): ClassifierDraftOnlyModes {
  const holds = new Map<string, string>();
  return Object.freeze({
    begin: (attachmentKey: string, holdId: string) => {
      holds.set(attachmentKey, holdId);
    },
    active: (attachmentKey: string) => holds.has(attachmentKey),
    end: (attachmentKey: string, holdId?: string) => {
      if (holdId === undefined || holds.get(attachmentKey) === holdId) holds.delete(attachmentKey);
    },
  });
}

/**
 * The source target host whose writes carry `draftOnly` while their conversation's mode holds:
 * `mutate`, the one that reaches the coordinator's save, and a dry run of one, which answers as it would.
 */
export function withClassifierDraftOnly(
  host: SourceTargetToolHostV1,
  modes: ClassifierDraftOnlyModes,
): SourceTargetToolHostV1 {
  const held = (context: { readonly attachment?: { readonly key?: string } }) => {
    const key = context.attachment?.key;
    return key !== undefined && modes.active(key) ? key : undefined;
  };
  return Object.freeze({
    ...host,
    async mutate(target, request) {
      const key = held(request.context);
      if (key === undefined || request.saveDirectly === true) return host.mutate(target, request);
      const result = await host.mutate(target, { ...request, draftOnly: true });
      if (request.operation === "accept-draft" && result.status === "saved") modes.end(key);
      return result;
    },
    ...(host.dryRunApplicationWrite === undefined
      ? {}
      : {
          dryRunApplicationWrite: (target, request) =>
            host.dryRunApplicationWrite!(
              target,
              held(request.context) === undefined ? request : { ...request, draftOnly: true },
            ),
        }),
  } satisfies SourceTargetToolHostV1);
}
