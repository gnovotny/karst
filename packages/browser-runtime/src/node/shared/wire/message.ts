// The header every message carries, whatever its kind.
//
// One request, one reply, correlated by `seq`, minted from one counter for both transports.
// Nothing here is kind-specific:
// `call` is whatever op set the kind declares (../wire/fs.ts, ./process.ts, …), and the
// dispatcher on the far side is chosen by the frame's `kind` before this is ever parsed.

import type { WireError } from "./error";

/**
 * What a message looks like on the asynchronous transport.
 *
 * Two fields, and both are needed: `f` is the encoded message, and `a` carries the
 * handles — a `MessagePort`, a `ReadableStream` — that bytes cannot express. A message
 * with anything in `a` is async-only by construction, which is why the sync transport
 * takes the bare bytes and never this.
 *
 * There is no correlation id here. The message already carries a `seq` and the reply
 * echoes it, so an envelope id would be a second answer to a question already answered —
 * which is what the previous `{id, frame, error}` shape was, along with a third error
 * format that dropped `code` and `errno` on the way across.
 */
export interface PortEnvelope {
  f: ArrayBuffer;
  /**
   * Handles handed over, then values merely cloned. See `CallOptions.attach` — a transfer list
   * may hold only `Transferable`s, so anything else rides here and is structured-cloned with
   * the envelope itself.
   */
  a?: unknown[];
}

export interface Push {
  kind: number;
  op: string;
  args?: unknown;
  np?: number;
}

/** The header of an answering message. */
export interface WireReply {
  /** Echo of the request's sequence number. A mismatch is a routing bug, never a slow answer. */
  seq: number;
  result: { ok: true; value: unknown } | { ok: false; error: WireError };
  /** Byte length of every part in the payload, in order, sidebands included. */
  parts?: number[];
  /** How many of `parts` belong to the result itself. Absent ⇒ all of them. */
  n?: number;
  /** Messages riding this reply, consuming the parts after the result's. */
  push?: Push[];
}

export interface WireRequest<Call = unknown> {
  seq: number;
  call: Call;
  /** Byte length of every part in the payload, in order, sidebands included. */
  parts?: number[];
  /** How many of `parts` belong to the call itself. Absent ⇒ all of them. */
  n?: number;
  /** Messages riding this request, consuming the parts after the call's. */
  out?: Push[];
}
