// Agent-writer holds of service conversations. Every Pi child the
// service starts (a Helm development, application or program chat) holds agent-writer mode only
// while one of its turns or generation runs is running, and only when its grant admits the project
// target, so human file saves wait during the turn and are accepted between turns. A terminal
// attachment holds the writer for its whole attachment, because the service cannot see its turns:
// while one is held, holds neither enter nor leave the writer. Holds and releases apply in order. A
// hold ends only once the conversation's attachment has no tool call in flight: after an abort,
// cancel or Pi exit a server-side mutation may still be running, and it must not land after human
// saves resumed. A Helm projection write holds the writer the same way, under its own key, but
// enters only while no other conversation holds it (`beginUnlessOthersHold`): it never saves into
// a running turn.

export interface ConversationWriterPorts {
  /** Enter agent-writer mode; throws (coded) when the project source cannot be handed over. */
  enter(): Promise<void>;
  /** Leave agent-writer mode when `shouldLeave` still holds once the transition runs. */
  leave(shouldLeave: () => boolean): Promise<void>;
  /** Live and socket-retired terminal attachments; while any exists the writer stays held for them. */
  terminalCount(): number;
  /** Resolves once no tool call of the conversation's attachment is in flight. */
  drained(conversationId: string): Promise<void>;
  /** Called after a hold was added or removed. */
  changed?(): void;
}

export interface ConversationWriterHolds {
  begin(conversationId: string): Promise<void>;
  end(conversationId: string): Promise<void>;
  /**
   * Enter `conversationId`'s hold only when no other conversation holds the writer, and return
   * whether it did. It is serialized with every begin and end, so a begin called before it is seen.
   * Terminal attachments do not count.
   */
  beginUnlessOthersHold(conversationId: string): Promise<boolean>;
  /** Whether any conversation's turn or run holds the writer (a terminal detach keeps it then). */
  held(): boolean;
  /** Whether a conversation other than `conversationId` holds the writer. */
  heldByOthers(conversationId: string): boolean;
}

export function createConversationWriterHolds(
  ports: ConversationWriterPorts,
): ConversationWriterHolds {
  const holds = new Set<string>();
  /** Raised by every begin; an end whose drain a newer turn's begin overtook leaves the hold to that turn. */
  const turns = new Map<string, number>();
  let tail = Promise.resolve();
  const serial = (operation: () => Promise<void>): Promise<void> => {
    const run = tail.then(operation);
    tail = run.catch(() => undefined);
    return run;
  };
  const heldByOthers = (conversationId: string) => holds.size > (holds.has(conversationId) ? 1 : 0);
  const hold = async (conversationId: string) => {
    if (holds.has(conversationId)) return;
    if (holds.size === 0 && ports.terminalCount() === 0) await ports.enter();
    holds.add(conversationId);
    ports.changed?.();
  };
  return Object.freeze({
    begin: (conversationId: string) => {
      turns.set(conversationId, (turns.get(conversationId) ?? 0) + 1);
      return serial(() => hold(conversationId));
    },
    beginUnlessOthersHold: async (conversationId: string) => {
      turns.set(conversationId, (turns.get(conversationId) ?? 0) + 1);
      let entered = false;
      await serial(async () => {
        if (heldByOthers(conversationId)) return;
        await hold(conversationId);
        entered = true;
      });
      return entered;
    },
    end: async (conversationId: string) => {
      const turn = turns.get(conversationId);
      await ports.drained(conversationId);
      await serial(async () => {
        if (turns.get(conversationId) !== turn || !holds.delete(conversationId)) return;
        turns.delete(conversationId);
        ports.changed?.();
        if (holds.size > 0 || ports.terminalCount() > 0) return;
        await ports.leave(() => holds.size === 0 && ports.terminalCount() === 0);
      });
    },
    held: () => holds.size > 0,
    heldByOthers,
  });
}
