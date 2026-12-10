/**
 * What a caller finds under the conversation routes, with auth enabled: a conversation is reached under
 * the write rule with its row's owner, so a no-role account reaches its own rows and an author every row
 * but a user's. A row hidden from a caller answers as an unknown conversation does, because the
 * port is asked about an id no conversation has: the answer cannot differ, whatever the command.
 */
import type { ProjectHelmPort } from "./helm-port.js";
import { writesProgram, type ProgramCaller } from "./program-reach.js";

const NO_CONVERSATION = "00000000-0000-4000-8000-000000000000";

/**
 * Whether `caller` reaches a conversation: the write rule with its row's owner. An `ask_questions`
 * answer is reached the same way, since its question has no program.
 */
export const reachesConversation = (
  port: Pick<ProjectHelmPort, "conversationOwner">,
  caller: ProgramCaller,
  conversationId: string,
): boolean => writesProgram(port.conversationOwner?.(conversationId) ?? null, caller);

export function conversationsReachedBy(
  port: ProjectHelmPort,
  caller: ProgramCaller,
): ProjectHelmPort {
  const reaches = (conversationId: string): boolean =>
    reachesConversation(port, caller, conversationId);
  return {
    // A client id outlives who holds it, so its set may name what this caller cannot reach: every
    // frame is checked, not only what this stream subscribes.
    async openStream(clientId, cursors, sink, ended) {
      const reached = new Map(cursors);
      const hidden = [...cursors.keys()].filter((id) => !reaches(id));
      for (const id of hidden) reached.delete(id);
      if (hidden.length > 0) reached.set(NO_CONVERSATION, null);
      return port.openStream(
        clientId,
        reached,
        (frame) => {
          if (frame.conversationId === NO_CONVERSATION) {
            for (const conversationId of hidden) sink({ ...frame, conversationId });
          } else if (reaches(frame.conversationId)) sink(frame);
        },
        ended,
      );
    },
    async subscriptions(clientId, request) {
      const reply = await port.subscriptions(clientId, {
        ...request,
        ...(request.subscribe === undefined
          ? {}
          : {
              subscribe: request.subscribe.map((entry) =>
                reaches(entry.conversationId) ? entry : { conversationId: NO_CONVERSATION },
              ),
            }),
      });
      return reply.ok ? { ...reply, subscriptions: reply.subscriptions.filter(reaches) } : reply;
    },
    async list(kind) {
      const list = await port.list(kind);
      return { ...list, sessions: list.sessions.filter((row) => reaches(row.id)) };
    },
    create: (clientId, request) => port.create(clientId, request),
    // A hidden row's attachment is read as an unknown conversation's: `missing`.
    ...(port.readAttachment === undefined
      ? {}
      : {
          readAttachment: (conversationId, query) =>
            port.readAttachment!(reaches(conversationId) ? conversationId : NO_CONVERSATION, query),
        }),
    // FILE · COMMENT (security-finding-triage): reach decides which chat, not which command, so a
    // no-role account's chat takes `set_model` and `compact` on the project's provider credentials. Chokepoint:
    // here. Reassess before admitting external users.
    command: (clientId, conversationId, request) =>
      port.command(clientId, reaches(conversationId) ? conversationId : NO_CONVERSATION, request),
  };
}
