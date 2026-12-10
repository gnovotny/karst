// The seam between the browser gateway and the service-owned conversations.
// The gateway owns HTTP: guards, body limits, request decoding, SSE framing and
// heartbeats. The port owns Pi, each conversation's snapshot and seq ring, per-client
// subscription sets and resume.

import type {
  HelmCommandRequestV1,
  HelmCommandResponseV1,
  HelmConversationFrameV1,
  HelmCursorV1,
  HelmSessionListV1,
  ConversationCreateReplyV1,
  ConversationCreateRequestV1,
  ConversationSubscriptionsReplyV1,
  ConversationSubscriptionsRequestV1,
} from "@karst/chat/protocol";
import type {
  SettingsCommandResultV1,
  SettingsCommandV1,
  SettingsLoginAnswerV1,
  SettingsLaunchV1,
  SettingsLoginEventV2,
  SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";
import type { AppLogEntryV1 } from "@karst/authoring-surface/app-tools-contract";
import type { RenderReport } from "./render-evidence.js";
import type {
  ConversationAttachmentQuery,
  ConversationAttachmentRead,
} from "./helm-attachment-read.js";

/** One client's open events stream. */
export interface ProjectConversationStream {
  /** Stops delivery to the stream's sink. Idempotent. */
  close(): void;
}

export interface ProjectHelmPort {
  /**
   * Opens the client's one events stream. An earlier stream of the same client is ended through
   * its `ended` callback. The client's subscription set becomes exactly the ids of `cursors` that
   * can be served; each receives the records after its cursor when resumable, else one snapshot,
   * before live records follow. Records are pushed to `sink` in per-conversation seq order. An id
   * that cannot be served (unknown, or its session file unreadable) is dropped and gets one
   * `unavailable` frame. Never rejects for a malformed or stale cursor.
   */
  openStream(
    clientId: string,
    cursors: ReadonlyMap<string, HelmCursorV1 | null>,
    sink: (frame: HelmConversationFrameV1) => void,
    ended: () => void,
  ): Promise<ProjectConversationStream>;
  /** Changes the client's subscription set; an open stream receives each new subscription's records. */
  subscriptions(
    clientId: string,
    request: ConversationSubscriptionsRequestV1,
  ): Promise<ConversationSubscriptionsReplyV1>;
  /** The project's conversation catalogue; `kind: "app"` lists the application chats only. */
  list(kind?: "app"): Promise<HelmSessionListV1>;
  /**
   * Creates a Helm conversation and starts its child, or opens or creates an application
   * chat without starting Pi. The client is subscribed to the result.
   */
  create(
    clientId: string,
    request: ConversationCreateRequestV1,
  ): Promise<ConversationCreateReplyV1>;
  /**
   * Executes one decoded, allowlisted command on one conversation. Never throws for Pi or
   * lifecycle failures; they are returned as `ok: false` responses carrying a Pi error or a coded
   * diagnostic.
   */
  command(
    clientId: string,
    conversationId: string,
    request: HelmCommandRequestV1,
  ): Promise<HelmCommandResponseV1>;
  /**
   * Forgets a client the gateway no longer knows (gateway reset, or the client's end after the
   * client grace): its stream ends, its set clears.
   */
  releaseClient?(clientId: string): void;
  /** The user a conversation's row belongs to; null for any other conversation, or none. */
  conversationOwner?(conversationId: string): string | null;
  /**
   * One attachment of a conversation as sent, read from its session file
   * (`HelmSessionSet.readAttachment`); `missing` for an unknown conversation or attachment.
   */
  readAttachment?(
    conversationId: string,
    query: ConversationAttachmentQuery,
  ): Promise<ConversationAttachmentRead>;
  /**
   * Whether a conversation is subscribed by the client, or by `reloadedFrom`, the client whose
   * document it replaced: then the page sends render reports (`report: true` on its client-state
   * answer).
   */
  renderReportWanted?(clientId: string, reloadedFrom?: string): boolean;
  /**
   * A render report the gateway admitted for the client: its cursor was issued to the client, Helm
   * wants a report from it or from its `reloadedFrom`, and every string is cleaned. The records of
   * the conversations either one is subscribed to keep it; the port answers nothing.
   */
  renderReport?(clientId: string, report: RenderReport): void;
  /**
   * Page events the gateway admitted for the client (uncaught errors, console output, route
   * changes), every string cleaned and bounded, with how many the document left out before them.
   * The event logs of the conversations the client is subscribed to keep them; the port answers
   * nothing.
   */
  pageEvents?(clientId: string, entries: readonly AppLogEntryV1[], dropped: number): void;
  /**
   * The client's document opened its carrier. The gateway tells it only of a client that reached
   * this port through a conversation route, after writing its own carrier record
   * (`gateway/carriers.ts`), which an app request reads for the tab and the order.
   */
  carrierOpened?(clientId: string): void;
  /** The client's carrier ended, told as `carrierOpened` is; the same document may open another. */
  carrierEnded?(clientId: string): void;
}

/** Private, project-wide management operations; never enter a conversation's replay stream. */
export interface ProjectHelmManagementPort {
  /** With `conversationId`, `running` describes that conversation's live child. */
  settingsSnapshot(clientId: string, conversationId?: string): Promise<SettingsSnapshotV1>;
  /** The launch selection and the login check: one read of Pi's configuration, without the settings snapshot's classifier reads. */
  settingsLaunch(clientId: string): Promise<SettingsLaunchV1>;
  settingsCommand(
    clientId: string,
    command: SettingsCommandV1,
    signal?: AbortSignal,
  ): Promise<SettingsCommandResultV1>;
  settingsLoginEvent(
    clientId: string,
    attemptId: string,
    signal: AbortSignal,
  ): Promise<SettingsLoginEventV2>;
  settingsLoginAnswer(
    clientId: string,
    answer: SettingsLoginAnswerV1,
  ): Promise<{
    readonly revision: 1;
    readonly ok: boolean;
    readonly error?: {
      readonly code: string;
      readonly message: string;
      readonly repair?: {
        readonly id: string;
        readonly params?: Readonly<Record<string, unknown>>;
      };
    };
  }>;
}
