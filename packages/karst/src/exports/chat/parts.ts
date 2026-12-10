import type { Element as SolidElement } from "solid-js";
import type { Conversation } from "../../../../client-runtime/src/conversations.js";

/**
 * The public props of `karst/chat`'s parts. `<ChatRoot>` sets the
 * chat the parts read; every other part outside a `<ChatRoot>` is a `TypeError`. `<ChatPicks>`,
 * `<ChatPageContext>`, `<ChatRoutePicker>` and `<ChatModelPicker>` take no props. `<Chat>` and
 * `<CompactChat>` are the parts in one arrangement.
 */

export interface ChatProps {
  /** Nothing renders while undefined. */
  readonly conversation: Conversation | undefined;
  /** `false` leaves out the composer. */
  readonly composer?: boolean;
}

export interface ChatRootProps {
  /** Nothing renders while undefined. */
  readonly conversation: Conversation | undefined;
  /** The root element's classes; `flex min-w-0 flex-col gap-3 text-sm` when omitted. */
  readonly class?: string;
  readonly children?: SolidElement;
}

export interface ChatTranscriptProps {
  /** One line per tool call and no tool result messages; turn groups with tool rows otherwise. */
  readonly compact?: boolean;
  /** `false` leaves out the notices. */
  readonly notices?: boolean;
  /** `false` leaves `dialog` questions to another view of the conversation. */
  readonly dialogs?: boolean;
}

export interface ChatComposerProps {
  /** Every message is a routed send, host-queued while a turn runs. Full: Steer and Follow-up while Pi runs a turn. */
  readonly compact?: boolean;
  /** The input's accessible name; "Message" when omitted. */
  readonly label?: string;
  readonly placeholder?: string;
  /** Disables sending. */
  readonly disabled?: boolean;
}

export interface ChatQueueProps {
  /** The host queue only. Full: Pi's steering and follow-up queues too, with Clear queue. */
  readonly compact?: boolean;
  /** The host queue's line label; "Queued" when omitted. */
  readonly hostLabel?: string;
}
