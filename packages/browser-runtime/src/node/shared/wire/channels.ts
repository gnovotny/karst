// Named channels between the page and a program running in the worker.
//
// Everything else the page can say to a program goes through its stdio, and a control
// protocol multiplexed onto stdout is fine right up until the program prints something
// unexpected — which for a shell is not a hypothetical.
//
// `chan.open` hands the program a real `MessagePort`; `chan.request` asks the host by name and
// `chan.event` delivers an unsolicited value. All three are async-only.

/** One channel operation. */
export type ChanCall =
  /** Page → worker: here is the port for `name`. Reply attaches nothing. */
  | { op: "chan.open"; name: string }
  /** Worker → page: the whole argument is cloned beside the frame. Async-only. */
  | { op: "chan.request"; name: string; valueAttachment: number }
  /** Page → worker: an unsolicited cloned value. Async-only. */
  | { op: "chan.event"; name: string; valueAttachment: number };

/** The whole cloned result, after any transferred handles in the attachment list. */
export interface ChanAttachment {
  valueAttachment: number;
}

/** Read an explicitly indexed clone value; missing payloads never become plausible undefined. */
export function channelAttachment(attachments: readonly unknown[], index: number): unknown {
  if (!Number.isInteger(index) || index < 0 || index >= attachments.length) {
    throw Object.assign(new Error("channel value attachment is missing"), { code: "EINVAL" });
  }
  return attachments[index];
}

interface ChanResults {
  "chan.open": null;
  "chan.request": ChanAttachment;
  "chan.event": null;
}

type ChanOpName = ChanCall["op"];
export type ChanResult<K extends ChanOpName> = ChanResults[K];
