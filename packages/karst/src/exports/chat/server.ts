/**
 * `karst/chat` under the `node` export condition: what an SSR server render resolves. The
 * browser module's parts are DOM-compiled JSX, which the server render cannot load, and nothing
 * installs a conversations implementation here, so `conversations.open` and `list` reject KST_CONVERSATION_API_OUTSIDE_BROWSER.
 * `<Chat>`, `<CompactChat>` and `<ChatRoot>` create the one empty `Show` the browser module creates
 * while a document hydrates, so server markup and every sibling's hydration id match. The browser
 * renders the parts inside a `<ChatRoot>` only after hydration, so the server never reaches them
 * there; outside one they are the browser's `TypeError`.
 */
import { createComponent, Show, type Element as SolidElement } from "solid-js";

import type {
  ChatComposerProps,
  ChatProps,
  ChatQueueProps,
  ChatRootProps,
  ChatTranscriptProps,
} from "./parts.js";

export { conversations } from "../../../../client-runtime/src/conversations.js";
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

function emptySlot(): SolidElement {
  return createComponent(Show, {
    when: undefined,
    keyed: true,
    children: () => undefined,
  } as never);
}

function outsideRoot(part: string): never {
  throw new TypeError(`${part} needs a ChatRoot (or ChatProvider) around it`);
}

export function Chat(_props: ChatProps): SolidElement {
  return emptySlot();
}

export function CompactChat(_props: ChatProps): SolidElement {
  return emptySlot();
}

export function ChatRoot(_props: ChatRootProps): SolidElement {
  return emptySlot();
}

export function ChatTranscript(_props: ChatTranscriptProps): SolidElement {
  return outsideRoot("ChatTranscript");
}

export function ChatComposer(_props: ChatComposerProps): SolidElement {
  return outsideRoot("ChatComposer");
}

export function ChatQueue(_props: ChatQueueProps): SolidElement {
  return outsideRoot("ChatQueue");
}

export function ChatStop(): SolidElement {
  return outsideRoot("ChatStop");
}

export function ChatRoutePicker(): SolidElement {
  return outsideRoot("ChatRoutePicker");
}

export function ChatModelPicker(): SolidElement {
  return outsideRoot("ChatModelPicker");
}

export function ChatPicks(): SolidElement {
  return outsideRoot("ChatPicks");
}

export function ChatPageContext(): SolidElement {
  return outsideRoot("ChatPageContext");
}
