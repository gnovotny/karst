import { decodeFrame, encodeFrame, frameKind, hasSideband } from "./frame";
import { primordials } from "./primordials";
import { primaryParts, unpackSidebands } from "./pack";
import { isAsyncOnlyOp, isSyncCapable, kindName } from "./kinds";
import { toWireError } from "./error";
import type { WireReply, WireRequest } from "./message";

/**
 * An answer, and the handles that go with it.
 *
 * A dispatcher that has nothing to hand over returns the bytes alone; one whose reply
 * carries a `MessagePort` or a stream returns both. Those handles are what makes an op
 * async-only — a blocking reply cannot hold one — which is why the kind they belong to is
 * declared non-sync in ./kinds.ts rather than discovered when a caller hangs.
 */
export interface DispatchResult {
  frame: Uint8Array;
  transfer?: Transferable[];
  /** Clone values after the transferred-handle prefix. */
  attach?: unknown[];
  /** Internal continuation; called once after the endpoint attempts to post the answer. */
  afterReply?(posted: boolean): void;
}

/**
 * What a kind's handler does: bytes in, bytes out, plus any handles either way.
 *
 * `attachments` are the handles that arrived *with* the request — the console streams on
 * `init`, the port on `chan.open`. Most dispatchers ignore them.
 *
 * Failures ride *inside* the answer rather than being thrown past it. A dispatcher that
 * throws anyway is caught here and packed the same way, so the worker parked on the other
 * end always gets a message back.
 */
export type Dispatcher = (
  frame: ArrayBuffer | Uint8Array,
  attachments: readonly unknown[],
) => Promise<Uint8Array | DispatchResult>;

/**
 * Encode an answering message.
 *
 * `parts` are the payload; their lengths are derived here rather than at each call
 * site, which is the half the process dispatcher used to get wrong.
 */
export function encodeReply(
  kind: number,
  body: WireReply,
  parts?: readonly Uint8Array[],
): Uint8Array {
  if (parts && parts.length) body.parts = primordials.arrayMap(parts, (p: Uint8Array) => p.length);
  return encodeFrame(body, parts, kind);
}

/**
 * Encode a failure.
 *
 * `seq` must be the *message's* own sequence number. Answering with anything else — a
 * transport-local counter, say — produces a reply the worker rejects as a crossed
 * response, which reports the plumbing rather than the failure that actually happened.
 */
function encodeErrorReply(kind: number, seq: number, err: unknown, syscall?: string): Uint8Array {
  return encodeFrame(
    { seq, result: { ok: false, error: toWireError(err, syscall) } },
    undefined,
    kind,
  );
}

/** What a kind's handler returns for one op. */
export interface Answered {
  value?: unknown;
  /** Explicit failed answer for handlers that need a continuation after the refusal posts. */
  error?: unknown;
  parts?: readonly Uint8Array[];
  /** Handles to attach to the reply. Makes the op async-only. */
  transfer?: Transferable[];
  attach?: unknown[];
  afterReply?(posted: boolean): void;
}

function failedAnswer(
  kind: number,
  seq: number,
  err: unknown,
  syscall: string | undefined,
  cloneMetadata: boolean,
): DispatchResult {
  const metadata =
    cloneMetadata && err !== null && typeof err === "object"
      ? (err as { metadata?: unknown }).metadata
      : undefined;
  const error = toWireError(err, syscall);
  if (metadata !== undefined) error.metadataAttachment = 0;
  return {
    frame: encodeReply(kind, { seq, result: { ok: false, error } }),
    attach: metadata !== undefined ? [metadata] : undefined,
  };
}

/**
 * Build a dispatcher from a plain `(call) => answer` function.
 *
 * Decode, dispatch, encode, and turn a throw into an in-band `WireError` — every kind
 * needs those four and none of them differ between kinds. Writing them out per dispatcher
 * is how the process side ended up deriving `parts` by hand and answering an undecodable
 * message with a syscall name the filesystem had chosen.
 *
 * `syscallOf` names the operation in an error, so `err.syscall` reads as node's would.
 */
export function makeDispatcher<Call extends { op: string }>(
  kind: number,
  handle: (
    call: Call,
    parts: Uint8Array[],
    attachments: readonly unknown[],
  ) => Promise<Answered | void>,
  syscallOf?: (call: Call) => string | undefined,
): Dispatcher {
  return async (frame, attachments) => {
    let request: WireRequest<Call>;
    let parts: Uint8Array[];
    try {
      const decoded = decodeFrame<WireRequest<Call>>(frame);
      request = decoded.header;
      parts = primaryParts(decoded.header, decoded.parts);
    } catch (err) {
      // Nothing to echo, so answer with seq 0: it matches no outstanding request, which
      // makes the sender report its own diagnostic rather than trusting a fabricated one.
      return { frame: encodeErrorReply(kind, 0, err) };
    }
    const asyncOnly = !isSyncCapable(kind) || isAsyncOnlyOp(request.call.op);

    let answer: Uint8Array;
    let answered: Answered | undefined;
    try {
      answered = (await handle(request.call, parts, attachments)) ?? {};
      if ("error" in answered) {
        const failure = failedAnswer(
          kind,
          request.seq,
          answered.error,
          syscallOf?.(request.call),
          asyncOnly,
        );
        return { ...failure, afterReply: answered.afterReply };
      }
      answer = encodeReply(
        kind,
        {
          seq: request.seq,
          result: { ok: true, value: answered.value ?? null },
        },
        answered.parts,
      );
      if (answered.transfer || answered.attach || answered.afterReply) {
        return {
          frame: answer,
          transfer: answered.transfer,
          attach: answered.attach,
          afterReply: answered.afterReply,
        };
      }
    } catch (err) {
      // Metadata is an opaque structured-clone payload, available only on async ops.
      const failure = failedAnswer(kind, request.seq, err, syscallOf?.(request.call), asyncOnly);
      answer = failure.frame;
      if (failure.attach || answered?.afterReply) {
        const afterReply = answered?.afterReply;
        return { ...failure, afterReply: afterReply ? () => afterReply(false) : undefined };
      }
    }
    return { frame: answer };
  };
}

/**
 * Best-effort `seq` for a message that could not be handed to a dispatcher.
 *
 * Answering with the wrong `seq` is worse than answering with 0: the worker checks it
 * and reports a crossed reply, burying the real reason. 0 never matches an outstanding
 * request, so the sender falls back to its own diagnostic — the honest outcome when the
 * message was unroutable in the first place.
 */
function seqOf(frame: ArrayBuffer | Uint8Array): number {
  try {
    const { header } = decodeFrame<{ seq?: number }>(frame);
    return typeof header?.seq === "number" ? header.seq : 0;
  } catch {
    return 0;
  }
}

/**
 * Answer a message that could not be handled at all.
 *
 * Takes the *message* rather than a seq, because the seq is the thing most easily got
 * wrong here: a transport that answers with its own counter produces a reply the worker
 * rejects as a crossed response, reporting the plumbing instead of the failure. The kind
 * comes from the message too, so a broken process message is not answered as a
 * filesystem one.
 */
export function replyToBrokenFrame(
  frame: ArrayBuffer | Uint8Array,
  err: unknown,
  syscall?: string,
): Uint8Array {
  return encodeErrorReply(frameKind(frame), seqOf(frame), err, syscall);
}

export class Router {
  #kinds = new primordials.Map<number, Dispatcher>();

  /**
   * Route every message riding this one, ignoring failures.
   *
   * A push cannot be reported on — there is nobody waiting for it — so a handler that
   * throws is logged by the handler itself or not at all. What must not happen is a
   * sideband failure taking down the carrier, which is a real message with a real caller.
   */
  #deliverSidebands(frame: ArrayBuffer | Uint8Array): void {
    // One bit test on the common path. Almost no message carries anything, and decoding
    // every one of them to find that out would double the JSON parsing on the hot path.
    if (!hasSideband(frame)) return;
    let sidebands;
    try {
      const decoded = decodeFrame<{
        n?: number;
        out?: import("./message").Push[];
      }>(frame);
      if (!decoded.header?.out?.length) return;
      sidebands = unpackSidebands(decoded.header, decoded.parts).sidebands;
    } catch {
      // The carrier's own dispatcher will report the decode failure properly.
      return;
    }
    for (let i = 0; i < sidebands.length; i++) {
      const { push, parts } = sidebands[i];
      const dispatcher = primordials.mapGet(this.#kinds, push.kind);
      if (!dispatcher) continue;
      void primordials.promiseCatch(
        primordials.promiseThen(primordials.promiseResolve(), () =>
          dispatcher(
            encodeFrame(
              { seq: 0, call: { op: push.op, ...(push.args as object) } },
              parts,
              push.kind,
            ),
            [],
          ),
        ),
        () => {
          // Nothing is waiting on a push, so there is nowhere to report this.
        },
      );
    }
  }

  register(kind: number, dispatcher: Dispatcher): void {
    if (primordials.mapHas(this.#kinds, kind)) {
      throw new primordials.Error(`wire: dispatcher for ${kindName(kind)} already registered`);
    }
    primordials.mapSet(this.#kinds, kind, dispatcher);
  }

  has(kind: number): boolean {
    return primordials.mapHas(this.#kinds, kind);
  }

  /**
   * Route one message and answer it. Never rejects.
   *
   * A message for a kind nobody registered is answered with ENOSYS rather than
   * dropped: dropping it parks the worker until a timeout it cannot distinguish from
   * a hung page, and the sender is owed the difference.
   */
  async handle(
    frame: ArrayBuffer | Uint8Array,
    attachments: readonly unknown[] = [],
  ): Promise<DispatchResult> {
    // Anything riding this message is delivered first, and separately.
    //
    // First because a sideband is by definition older than its carrier: the bytes a
    // program printed before it called `readFileSync` were queued before that call was
    // made, and the terminal has to see them in that order. Separately because a push has
    // no reply — it rode here precisely because there was no round trip to give it.
    this.#deliverSidebands(frame);

    const kind = frameKind(frame);
    const dispatcher = primordials.mapGet(this.#kinds, kind);
    if (!dispatcher) {
      return {
        frame: encodeErrorReply(
          kind,
          seqOf(frame),
          primordials.objectAssign(
            new primordials.Error(
              `ENOSYS: no handler for ${kindName(kind)} messages, this build registered none`,
            ),
            { code: "ENOSYS" },
          ),
        ),
      };
    }
    try {
      const out = await dispatcher(frame, attachments);
      return out instanceof Uint8Array ? { frame: out } : out;
    } catch (err) {
      // A dispatcher is supposed to pack its own failures in-band; reaching here
      // means one threw past that, and the worker is still waiting either way.
      return { frame: encodeErrorReply(kind, seqOf(frame), err) };
    }
  }
}
