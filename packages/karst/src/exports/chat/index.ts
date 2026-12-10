/**
 * `karst/chat`: application chats (`conversations.open`) and
 * the chat parts. `<Chat>` and `<CompactChat>` assemble `<ChatRoot>`, `<ChatTranscript>`,
 * `<ChatComposer>`, `<ChatQueue>` and `<ChatStop>`, `<Chat>` also `<ChatPicks>`,
 * `<ChatPageContext>`, `<ChatRoutePicker>` and `<ChatModelPicker>`; a `<Program>` handle's
 * `conversation` renders in them too. This module holds the page's one copy of the chat: `karst/helm` imports it
 * through `chatInternals`. Loaded in a browser, it installs the application conversations
 * implementation on `globalThis[Symbol.for("karst.conversations.v1")]`, with or without a Helm
 * root on the page. Under the `node` export condition a server render resolves `server.ts`
 * instead.
 */
import type { Element as SolidElement } from "solid-js";

import {
  Chat as FullChat,
  ChatComposer as Composer,
  ChatQueue as Queue,
  ChatRoot as Root,
  ChatStop as Stop,
  ChatTranscript as Transcript,
  CompactChat as Compact,
} from "../../../../chat/src/chat";
import {
  ChatPageContext as PageContext,
  ChatPicks as Picks,
} from "../../../../chat/src/chat-picks";
import { installApplicationConversations } from "../../../../chat/src/conversations";
import { ChatModelPicker as ModelPicker } from "../../../../chat/src/model-picker";
import { ChatRoutePicker as RoutePicker } from "../../../../chat/src/route-picker";
import type {
  ChatComposerProps,
  ChatProps,
  ChatQueueProps,
  ChatRootProps,
  ChatTranscriptProps,
} from "./parts.js";

export { conversations } from "../../../../client-runtime/src/conversations.js";
export { chatInternals } from "./internals.js";

/** Full tool cards, Steer and Follow-up while Pi runs a turn, Pi's queues with Clear queue, and Stop. */
export const Chat: (props: ChatProps) => SolidElement = FullChat;
/** Messages with one line per tool call, notices, question forms, the host queue, a composer and Stop. */
export const CompactChat: (props: ChatProps) => SolidElement = Compact;
/** One chat's root: the parts inside it read its conversation. */
export const ChatRoot: (props: ChatRootProps) => SolidElement = Root;
/** Messages, tool calls, notices, the question forms this transcript claims and the delivery failure. */
export const ChatTranscript: (props: ChatTranscriptProps) => SolidElement = Transcript;
/** The message input over this conversation's draft; Enter sends, Shift+Enter breaks the line. */
export const ChatComposer: (props: ChatComposerProps) => SolidElement = Composer;
/** The messages waiting for the running turn. */
export const ChatQueue: (props: ChatQueueProps) => SolidElement = Queue;
/** Stop while there is something to stop (a turn, a run, host-queued sends). */
export const ChatStop: () => SolidElement = Stop;
/**
 * The chat's authoring route and its choices. A chat opened with `open({ route })` shows that route
 * locked, with the reason: the application's route wins.
 */
export const ChatRoutePicker: () => SolidElement = RoutePicker;
/**
 * The model and thinking level the chat runs on. Before the chat's Pi started, a choice is held
 * and set before the chat's next message.
 */
export const ChatModelPicker: () => SolidElement = ModelPicker;
/**
 * The draft's element picks, the target chooser and "Select element" (hold Ctrl to pick from the
 * chat whose composer was focused last). Disabled with the reason where the page offers no picks:
 * no running project application. With runtime tracking off a pick has no source; it still sends
 * its route and text.
 */
export const ChatPicks: () => SolidElement = Picks;
/**
 * "Include page context": while on, each message carries the current page (route, mounted
 * components and their visible text). Disabled with the reason where the page offers none.
 */
export const ChatPageContext: () => SolidElement = PageContext;

export type {
  Conversation,
  ConversationSummary,
  ConversationState,
  OpenConversationOptions,
} from "../../../../client-runtime/src/conversations.js";
export type {
  ChatComposerProps,
  ChatProps,
  ChatQueueProps,
  ChatRootProps,
  ChatTranscriptProps,
} from "./parts.js";

installApplicationConversations();
