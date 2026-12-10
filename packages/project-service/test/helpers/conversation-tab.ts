// One browser client's view of the conversation set: its events stream, reduced per conversation
// with the shared reducer exactly as the page channel does, and its subscription requests.

import {
  CONVERSATION_CURSORS_HEADER,
  CONVERSATION_PATHS_V1,
  conversationCommandsPathV1,
  formatConversationCursorsV1,
  ownHelmCommandResponseV1,
  ownHelmConversationRecordV1,
  ownHelmConversationUnavailableV1,
  ownHelmSessionListV1,
  ownConversationCreateReplyV1,
  ownConversationSubscriptionsReplyV1,
  type HelmConversationFrameV1,
  type HelmConversationRecordV1,
  type HelmConversationUnavailableV1,
  type HelmCursorV1,
} from "@karst/chat/protocol";
import { helmInputOfSseRecord, reduceHelm, type HelmState } from "@karst/chat/state";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";

import type { ProjectHelmPort, ProjectConversationStream } from "../../src/helm-port.js";

export interface ConversationTab {
  readonly clientId: string;
  /** Every record the open streams delivered, in order. */
  readonly records: HelmConversationRecordV1[];
  /** Every `unavailable` frame the open streams delivered, in order. */
  readonly unavailable: HelmConversationUnavailableV1[];
  /** The latest stream; undefined once closed or ended. */
  stream: ProjectConversationStream | undefined;
  /** Each conversation's cursor: its last applied record. */
  readonly cursors: Map<string, HelmCursorV1>;
  /** How many streams the set ended (a later stream of the client replaced them). */
  ended: number;
  /** Sequence faults the page channel would resync on; a correct stream has none. */
  readonly faults: string[];
  state(conversationId: string): HelmState;
  has(conversationId: string): boolean;
  /** Opens a stream; `set` is the complete subscription set with cursors (null asks for a snapshot). */
  open(set?: ReadonlyMap<string, HelmCursorV1 | null>): Promise<void>;
  /** Opens a stream that resumes every conversation from its cursor. */
  reconnect(): Promise<void>;
  close(): void;
  subscribe(conversationId: string, lastEventId?: string): Promise<readonly string[]>;
  unsubscribe(conversationId: string): Promise<readonly string[]>;
}

export async function openConversationTab(
  port: ProjectHelmPort,
  clientId: string,
  set: ReadonlyMap<string, HelmCursorV1 | null> = new Map(),
): Promise<ConversationTab> {
  const states = new Map<string, HelmState>();
  const tab: ConversationTab = {
    clientId,
    records: [],
    unavailable: [],
    stream: undefined,
    cursors: new Map(),
    ended: 0,
    faults: [],
    state(conversationId) {
      const state = states.get(conversationId);
      if (state === undefined) throw new Error(`no snapshot of ${conversationId} on ${clientId}`);
      return state;
    },
    has: (conversationId) => states.has(conversationId),
    async open(next = new Map()) {
      tab.close();
      const stream = await port.openStream(
        clientId,
        next,
        (record) => {
          if (record.kind === "unavailable") {
            tab.unavailable.push(record);
            return;
          }
          tab.records.push(record);
          const input = helmInputOfSseRecord(record);
          if (input === null) {
            if (record.kind === "snapshot") states.set(record.conversationId, record.state);
          } else {
            const held = states.get(record.conversationId);
            const cursor = tab.cursors.get(record.conversationId);
            // A conversation this tab does not hold (released, or not yet snapshotted) is ignored.
            if (held === undefined || cursor === undefined) return;
            // A resumed record already applied is skipped, as the page channel does.
            if (cursor.incarnation === record.incarnation && record.seq <= cursor.seq) return;
            if (cursor.incarnation !== record.incarnation || record.seq !== cursor.seq + 1) {
              tab.faults.push(
                `record ${record.incarnation}.${String(record.seq)} does not follow ${cursor.incarnation}.${String(cursor.seq)}`,
              );
              return;
            }
            states.set(record.conversationId, reduceHelm(held, input));
          }
          tab.cursors.set(record.conversationId, {
            incarnation: record.incarnation,
            seq: record.seq,
          });
        },
        () => {
          tab.ended += 1;
          if (tab.stream === stream) tab.stream = undefined;
        },
      );
      tab.stream = stream;
    },
    reconnect() {
      const next = new Map<string, HelmCursorV1 | null>();
      for (const conversationId of states.keys())
        next.set(conversationId, tab.cursors.get(conversationId) ?? null);
      return tab.open(next);
    },
    close() {
      tab.stream?.close();
      tab.stream = undefined;
    },
    async subscribe(conversationId, lastEventId) {
      const reply = await port.subscriptions(clientId, {
        subscribe: [{ conversationId, ...(lastEventId === undefined ? {} : { lastEventId }) }],
      });
      if (!reply.ok) throw new Error(JSON.stringify(reply.error));
      return reply.subscriptions;
    },
    async unsubscribe(conversationId) {
      const reply = await port.subscriptions(clientId, { unsubscribe: [conversationId] });
      if (!reply.ok) throw new Error(JSON.stringify(reply.error));
      states.delete(conversationId);
      tab.cursors.delete(conversationId);
      return reply.subscriptions;
    },
  };
  await tab.open(set);
  return tab;
}

/** The project gateway's conversation routes at `base`, as a page calls them. */
export function gatewayPort(base: string): ProjectHelmPort {
  const origin = new URL(base).origin;
  const post = async (path: string, clientId: string, body: unknown) => {
    const response = await fetch(new URL(path, base), {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
      },
      body: JSON.stringify(body),
    });
    return response.json() as Promise<unknown>;
  };
  return {
    async openStream(clientId, cursors, sink, ended) {
      const abort = new AbortController();
      const response = await fetch(new URL(CONVERSATION_PATHS_V1.events, base), {
        signal: abort.signal,
        headers: {
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          accept: "text/event-stream",
          ...(cursors.size === 0
            ? {}
            : { [CONVERSATION_CURSORS_HEADER]: formatConversationCursorsV1(cursors) }),
        },
      });
      if (response.status !== 200 || response.body === null)
        throw new Error(`events refused ${String(response.status)}`);
      void (async () => {
        const decoder = new TextDecoder();
        let buffered = "";
        try {
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            buffered += decoder.decode(chunk, { stream: true });
            for (let end = buffered.indexOf("\n\n"); end !== -1; end = buffered.indexOf("\n\n")) {
              const lines = buffered.slice(0, end).split("\n");
              buffered = buffered.slice(end + 2);
              const data = lines.find((line) => line.startsWith("data: "))?.slice(6);
              if (data === undefined || lines.includes("event: history")) continue;
              const frame: HelmConversationFrameV1 = lines.includes("event: unavailable")
                ? ownHelmConversationUnavailableV1(JSON.parse(data))
                : ownHelmConversationRecordV1(JSON.parse(data));
              sink(frame);
            }
          }
        } catch {
          /* Closed by the tab. */
        }
        ended();
      })();
      return { close: () => abort.abort() };
    },
    subscriptions: async (clientId, request) =>
      ownConversationSubscriptionsReplyV1(
        await post(CONVERSATION_PATHS_V1.subscriptions, clientId, request),
      ),
    list: async (kind) =>
      ownHelmSessionListV1(
        await (
          await fetch(
            new URL(
              `${CONVERSATION_PATHS_V1.collection}${kind === undefined ? "" : "?kind=app"}`,
              base,
            ),
          )
        ).json(),
      ),
    create: async (clientId, request) =>
      ownConversationCreateReplyV1(await post(CONVERSATION_PATHS_V1.collection, clientId, request)),
    command: async (clientId, conversationId, request) =>
      ownHelmCommandResponseV1(
        await post(conversationCommandsPathV1(conversationId), clientId, request),
      ),
  };
}
