/**
 * One ordered channel over a message port between the service's two sides. Each side wraps
 * its end of one `MessagePort` (a `worker_threads` port, a `Worker` or `parentPort`, or a
 * same-thread `MessageChannel`), so both directions share the port's one order.
 *
 * - **Requests** `{id, verb, member, value}` and their replies by id. A Response-like reply crosses
 *   as `{status, statusText, headers, body}`, and a plain-object reply value's own fields that
 *   hold a `ReadableStream` cross as streams of their items (an export's files). Only those
 *   top-level fields may hold a stream: a nested one is refused with the clone's DataCloneError
 *   and its source is left open, so a handler must not return one. Each stream opens with
 *   its first chunk, read eagerly, and each later chunk crosses only when a read of the receiving
 *   stream pulls (`pull`, `chunk`; it never prefetches); a cancel crosses as `cancel`. A reply
 *   waits for every first chunk, so a body that never starts (an event stream) does not cross; it
 *   stays on serving. The receiver must consume or cancel each stream, or the callee's source
 *   stays open.
 * - **Abort.** `abort {id}` aborts the callee's per-request signal. The caller still waits for the
 *   callee's reply, so a mutating request's outcome stays known.
 * - **Posts** `{verb, member, value}` and **events** `{value}`: one way.
 * - **Order (R1, R2).** A reply follows every event and post sent before it. Inbound messages are
 *   handled strictly in arrival order through one queue, replies and chunks included; a handler
 *   declared `ordered` holds later messages until its promise settles. `abort` alone skips the
 *   queue, so it can reach the request that holds it. A reply or chunk that arrives for a request
 *   or read an ordered handler made while it holds the queue would wait behind that handler
 *   forever: it rejects at once instead, with KST_RUNTIME_OPERATION_FAILED, and `onError` hears it.
 * - **Timing mode.** Each sent message is measured with `v8.serialize` and `v8.deserialize`:
 *   for the `timing` option, or, without one, as a `boundary.clone` work mark when a measurement
 *   harness asks for `boundary-channel.clone` (`workMeasured`). Otherwise nothing is measured.
 *   Under the browser runtime profile, where `node:v8` refuses, a `structuredClone` of the message
 *   is timed as its serialize time, with no byte count and no deserialize time.
 * - **Errors** cross as data ({@link encodeBoundaryError}); structured clone would drop a
 *   diagnostic's `code`.
 * - **Failure (R10).** When the port closes, a message cannot be read or {@link
 *   BoundaryChannelV1.fail} is called, the channel closes the port, so the peer fails too; every
 *   request pending in either direction rejects or aborts with KST_RUNTIME_OPERATION_FAILED `boundary-channel`, and
 *   open streams error. A later request rejects with it; a later post or event is dropped.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { deserialize, serialize } from "node:v8";
import { workMark, workMeasured } from "@karst/crypto/work";
import { BROWSER_RUNTIME_PROFILE, BROWSER_RUNTIME_PROFILE_ENV } from "@karst/os/browser-profile";
import { ProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { isRecognizedProjectDiagnostic, projectRuntimeFailed } from "./diagnostics.js";
import { ProviderSessionClaimError } from "./provider-session-claims.js";

/** The port surface used: Node's `MessagePort`, `Worker` and `parentPort` satisfy it. */
export interface BoundaryPortV1 {
  postMessage(value: unknown, transfer?: readonly ArrayBuffer[]): void;
  on(event: "message" | "close" | "messageerror", listener: (value: unknown) => void): unknown;
  off(event: "message" | "close" | "messageerror", listener: (value: unknown) => void): unknown;
  close?(): void;
}

/**
 * A handler. `ordered` makes the inbound queue wait for its promise before the next message, so
 * an ordered handler never awaits anything the peer sends on this channel (a reply to its own
 * request, a chunk of a body it reads): that message queues behind the handler, which then never
 * settles.
 */
export interface BoundaryHandlerV1<Handle> {
  readonly ordered?: boolean;
  readonly handle: Handle;
}
export type BoundaryRequestHandlerV1 = BoundaryHandlerV1<
  (member: string, value: unknown, signal: AbortSignal) => unknown
>;
export type BoundaryPostHandlerV1 = BoundaryHandlerV1<(member: string, value: unknown) => unknown>;

/** One sent message, measured by `v8.serialize` and `v8.deserialize`. */
export interface BoundaryTimingV1 {
  /**
   * The message kind; a request, its reply and a post add `verb.member`, an event its `kind` and
   * its update's (`event served/preview`).
   */
  readonly kind: string;
  /** Absent under the browser runtime profile: the whole `structuredClone` is `serializeMs`. */
  readonly bytes?: number;
  readonly serializeMs: number;
  readonly deserializeMs?: number;
}

export interface BoundaryChannelOptionsV1 {
  readonly requests?: Readonly<Record<string, BoundaryRequestHandlerV1>>;
  readonly posts?: Readonly<Record<string, BoundaryPostHandlerV1>>;
  readonly events?: BoundaryHandlerV1<(value: unknown) => unknown>;
  /**
   * A post or event handler failed, a post named no handler, or an ordered handler awaited its
   * peer. Must not throw.
   */
  readonly onError: (error: unknown) => void;
  /** The channel failed (R10), once; after every pending request rejected. Must not throw. */
  readonly onFail?: (error: ProjectDiagnosticError) => void;
  /**
   * Timing mode: each sent message is measured. Absent, a harness that asks for
   * `boundary-channel.clone` gets each record as a `boundary.clone` work mark; otherwise nothing
   * is measured.
   */
  readonly timing?: (record: BoundaryTimingV1) => void;
}

export interface BoundaryChannelV1 {
  request(
    verb: string,
    member: string,
    value: unknown,
    options?: { readonly signal?: AbortSignal; readonly transfer?: readonly ArrayBuffer[] },
  ): Promise<unknown>;
  post(verb: string, member: string, value: unknown): void;
  event(value: unknown): void;
  /** Fails the channel (R10) and closes the port; later calls do nothing. */
  fail(evidence: string): void;
  /** `fail` for an orderly close. */
  close(): void;
}

/**
 * A thrown value as data. Every error keeps its `name` and `message` and, when present, its
 * `code`, `fault`, `repair` and `reason`, and its `cause` one level deep. `rebuild` names the
 * classes a receiver checks with `instanceof`: `ProjectDiagnosticError` (Helm's KST_AGENT_ATTACHMENT_REFUSED check;
 * it keeps its other `diagnostics` rows too) and `ProviderSessionClaimError` (authoring's claim
 * refusals from serving's claim store). Any other class arrives as an `Error`.
 */
export interface BoundaryErrorV1 {
  readonly name: string;
  readonly message: string;
  readonly rebuild?: "ProjectDiagnosticError" | "ProviderSessionClaimError";
  readonly code?: unknown;
  readonly fault?: unknown;
  readonly repair?: unknown;
  readonly reason?: unknown;
  readonly diagnostics?: readonly unknown[];
  readonly cause?: BoundaryErrorV1;
}

const CODED_FIELDS = ["code", "fault", "repair", "reason"] as const;
const CLAIM_PREFIX = /^provider session claim refused \([^)]*\): /u;

export function encodeBoundaryError(error: unknown, nested = false): BoundaryErrorV1 {
  if (!(error instanceof Error)) return { name: "Error", message: String(error) };
  const data: { -readonly [Key in keyof BoundaryErrorV1]: BoundaryErrorV1[Key] } = {
    name: error.name,
    message: error.message,
  };
  for (const field of CODED_FIELDS) if (field in error) data[field] = Reflect.get(error, field);
  if (error instanceof ProviderSessionClaimError) data.rebuild = "ProviderSessionClaimError";
  if (error instanceof ProjectDiagnosticError) {
    data.rebuild = "ProjectDiagnosticError";
    data.diagnostics = error.diagnostics
      ?.slice(1)
      .map((row) => (row instanceof Error ? encodeBoundaryError(row, true) : row));
  }
  if (!nested && error.cause !== undefined) data.cause = encodeBoundaryError(error.cause, true);
  return data;
}

/**
 * Freezes a received value and what it holds. A clone arrives unfrozen, and the repair check
 * requires the nested values (a protocol list, port evidence) the sender's constructor froze.
 */
function freezeReceived(value: unknown): void {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const inner of Object.values(value)) freezeReceived(inner);
}

export function decodeBoundaryError(data: BoundaryErrorV1): Error {
  const cause = data.cause === undefined ? undefined : decodeBoundaryError(data.cause);
  if (data.rebuild === "ProjectDiagnosticError") freezeReceived(data.repair);
  // An unrecognized code or repair arrives as a plain coded Error, which the guard refuses.
  if (data.rebuild === "ProjectDiagnosticError" && isRecognizedProjectDiagnostic(data)) {
    const prefix = `${data.code}: `;
    return new ProjectDiagnosticError(
      data.code,
      data.fault,
      data.message.startsWith(prefix) ? data.message.slice(prefix.length) : data.message,
      data.repair,
      {
        ...(cause === undefined ? {} : { cause }),
        ...(data.diagnostics === undefined ? {} : { diagnostics: data.diagnostics }),
      },
    );
  }
  if (data.rebuild === "ProviderSessionClaimError")
    return new ProviderSessionClaimError(
      data.reason as ProviderSessionClaimError["reason"],
      data.message.replace(CLAIM_PREFIX, ""),
    );
  const error = new Error(data.message, cause === undefined ? undefined : { cause });
  error.name = data.name;
  for (const field of CODED_FIELDS)
    if (field in data)
      Object.defineProperty(error, field, { value: data[field], enumerable: true });
  return error;
}

/** A stream as it crosses: its id and its first chunk, absent when the stream ended at once. */
interface StreamDataV1 {
  readonly streamId: number;
  readonly first?: unknown;
  readonly done: boolean;
}

/** A reply value's stream fields: each field's name and its stream. */
type StreamFieldsV1 = readonly (readonly [string, StreamDataV1])[];

interface ResponseDataV1 {
  readonly status: number;
  readonly statusText: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: StreamDataV1 | null;
}

interface RequestMessage {
  readonly k: "request";
  readonly id: number;
  readonly verb: string;
  readonly member: string;
  readonly value: unknown;
}

type MessageV1 =
  | RequestMessage
  | {
      readonly k: "reply";
      readonly id: number;
      readonly value?: unknown;
      /** The value's stream fields, taken out of `value`. */
      readonly streams?: StreamFieldsV1;
      readonly response?: ResponseDataV1;
      readonly error?: BoundaryErrorV1;
    }
  | { readonly k: "post"; readonly verb: string; readonly member: string; readonly value: unknown }
  | { readonly k: "event"; readonly value: unknown }
  | { readonly k: "abort"; readonly id: number }
  | { readonly k: "pull" | "cancel"; readonly streamId: number }
  | {
      readonly k: "chunk";
      readonly streamId: number;
      readonly value?: unknown;
      readonly done?: true;
      readonly error?: BoundaryErrorV1;
    };

/** An ordered handler's hold on the inbound queue, while its promise is pending. */
interface Hold {
  readonly label: string;
}

/** The hold of the ordered handler whose task this is, if any. */
const holdContext = new AsyncLocalStorage<Hold>();

interface Sink {
  readonly controller: ReadableStreamDefaultController<unknown>;
  waiting?: {
    readonly resolve: () => void;
    readonly reject: (error: unknown) => void;
    readonly hold: Hold | undefined;
  };
}

export function createBoundaryChannel(
  port: BoundaryPortV1,
  options: BoundaryChannelOptionsV1,
): BoundaryChannelV1 {
  const timing =
    options.timing ??
    (workMeasured("boundary-channel.clone")
      ? (record: BoundaryTimingV1) => workMark("boundary.clone", { ...record })
      : undefined);
  const cloneOnly =
    timing !== undefined && process.env[BROWSER_RUNTIME_PROFILE_ENV] === BROWSER_RUNTIME_PROFILE;
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: unknown) => void;
      readonly label: string;
      readonly hold: Hold | undefined;
    }
  >();
  const inbound = new Map<number, AbortController>();
  const sources = new Map<number, ReadableStreamDefaultReader<unknown>>();
  const sinks = new Map<number, Sink>();
  const queue: MessageV1[] = [];
  let nextId = 0;
  let draining = false;
  /** The ordered handler holding the queue now. */
  let holding: Hold | undefined;
  let failure: ProjectDiagnosticError | undefined;

  /** `label` names a reply's request for timing. */
  const send = (message: MessageV1, transfer?: readonly ArrayBuffer[], label?: string): void => {
    if (failure !== undefined) return;
    if (timing !== undefined) measure(timing, message, label, cloneOnly);
    port.postMessage(message, transfer);
  };

  const fail = (evidence: string): void => {
    if (failure !== undefined) return;
    const error = projectRuntimeFailed("boundary-channel", evidence);
    failure = error;
    port.off("message", receive);
    port.off("close", onClose);
    port.off("messageerror", onMessageError);
    port.close?.();
    queue.length = 0;
    for (const { reject } of pending.values()) reject(error);
    for (const controller of inbound.values()) controller.abort(error);
    for (const reader of sources.values()) reader.cancel(error).catch(() => undefined);
    for (const sink of sinks.values()) {
      sink.controller.error(error);
      sink.waiting?.reject(error);
    }
    pending.clear();
    inbound.clear();
    sources.clear();
    sinks.clear();
    options.onFail?.(error);
  };
  /** A reply or chunk its own holder waits for: rejected now, since the queue would hold it. */
  const heldBack = (label: string, hold: Hold): ProjectDiagnosticError => {
    const error = projectRuntimeFailed(
      "boundary-channel",
      `the ordered handler ${hold.label} awaited its peer's answer to ${label}`,
    );
    options.onError(error);
    return error;
  };
  const onClose = (): void => fail("the port closed");
  const onMessageError = (error: unknown): void =>
    fail(`a message could not be read: ${error instanceof Error ? error.message : String(error)}`);

  /** Reads one chunk of a local body and sends it; the source closes on `done` or an error. */
  const readChunk = async (streamId: number): Promise<void> => {
    const reader = sources.get(streamId);
    if (reader === undefined) return;
    try {
      const { done, value } = await reader.read();
      if (done) sources.delete(streamId);
      send(done ? { k: "chunk", streamId, done: true } : { k: "chunk", streamId, value });
    } catch (error) {
      sources.delete(streamId);
      send({ k: "chunk", streamId, error: encodeBoundaryError(error) });
    }
  };

  const cancelSource = (streamId: number, reason?: unknown): void => {
    const reader = sources.get(streamId);
    sources.delete(streamId);
    reader?.cancel(reason).catch(() => undefined);
  };

  /** Reads a local stream's first chunk and holds the rest as a source the peer pulls. */
  const encodeStream = async (stream: ReadableStream<unknown>): Promise<StreamDataV1> => {
    const reader = stream.getReader();
    const { done, value } = await reader.read();
    const streamId = nextId++;
    if (done) return { streamId, done };
    if (failure === undefined) sources.set(streamId, reader);
    else reader.cancel(failure).catch(() => undefined);
    return { streamId, first: value, done };
  };

  const encodeResponse = async (response: Response): Promise<ResponseDataV1> => ({
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers],
    body: response.body === null ? null : await encodeStream(response.body),
  });

  /**
   * A reply value: a plain object's own `ReadableStream` fields leave it and cross as streams.
   * Any other value (an array, a typed array, a class instance) is sent as it is, unscanned.
   */
  const encodeValue = async (
    result: unknown,
  ): Promise<{ readonly value: unknown; readonly streams?: StreamFieldsV1 }> => {
    if (result === null || typeof result !== "object") return { value: result };
    const prototype: unknown = Object.getPrototypeOf(result);
    if (prototype !== Object.prototype && prototype !== null) return { value: result };
    const fields = Object.entries(result).filter(
      (field): field is [string, ReadableStream<unknown>] => field[1] instanceof ReadableStream,
    );
    if (fields.length === 0) return { value: result };
    const value: Record<string, unknown> = { ...result };
    const streams: (readonly [string, StreamDataV1])[] = [];
    try {
      for (const [key, stream] of fields) {
        delete value[key];
        streams.push([key, await encodeStream(stream)]);
      }
    } catch (error) {
      // The failed stream is errored; close the ones opened before it and those after it.
      for (const [, data] of streams) cancelSource(data.streamId, error);
      for (const [, stream] of fields.slice(streams.length + 1))
        stream.cancel(error).catch(() => undefined);
      throw error;
    }
    return { value, streams };
  };

  const decodeStream = (data: StreamDataV1): ReadableStream<unknown> => {
    const { streamId } = data;
    let sink: Sink | undefined;
    return new ReadableStream<unknown>(
      {
        start(controller) {
          if ("first" in data) controller.enqueue(data.first);
          if (data.done) controller.close();
          else sinks.set(streamId, (sink = { controller }));
        },
        pull() {
          if (failure !== undefined) throw failure;
          return new Promise<void>((resolve, reject) => {
            if (sink !== undefined)
              sink.waiting = { resolve, reject, hold: holdContext.getStore() };
            send({ k: "pull", streamId });
          });
        },
        cancel() {
          if (sinks.delete(streamId)) send({ k: "cancel", streamId });
        },
      },
      // Pull only on a read: the receiver never prefetches, so the callee's source is read past
      // a chunk only once the reader asked for the next one.
      { highWaterMark: 0 },
    );
  };

  const decodeResponse = (data: ResponseDataV1): Response =>
    new Response(
      data.body === null ? null : (decodeStream(data.body) as ReadableStream<Uint8Array>),
      {
        status: data.status,
        statusText: data.statusText,
        headers: data.headers as [string, string][],
      },
    );

  /** The streams a reply opened, which a reply that cannot be sent closes. */
  const streamIdsOf = (message: MessageV1): number[] =>
    message.k !== "reply"
      ? []
      : [
          ...(message.response?.body == null ? [] : [message.response.body.streamId]),
          ...(message.streams ?? []).map(([, data]) => data.streamId),
        ];

  /** Runs a request's handler and sends its reply; a reply that cannot be cloned sends the error. */
  const answer = async (request: RequestMessage, handler?: BoundaryRequestHandlerV1) => {
    const { id, verb, member, value } = request;
    const label = `reply ${verb}.${member}`;
    let message: MessageV1;
    try {
      if (handler === undefined) throw new TypeError(`boundary request has no handler: ${verb}`);
      const signal = inbound.get(id)?.signal ?? AbortSignal.abort();
      const result: unknown = await handler.handle(member, value, signal);
      message =
        result instanceof Response
          ? { k: "reply", id, response: await encodeResponse(result) }
          : { k: "reply", id, ...(await encodeValue(result)) };
    } catch (error) {
      message = { k: "reply", id, error: encodeBoundaryError(error) };
    }
    inbound.delete(id);
    try {
      send(message, undefined, label);
    } catch (error) {
      for (const streamId of streamIdsOf(message)) cancelSource(streamId, error);
      send({ k: "reply", id, error: encodeBoundaryError(error) }, undefined, label);
    }
  };

  const oneWay = async (handle: () => unknown): Promise<void> => {
    try {
      await handle();
    } catch (error) {
      options.onError(error);
    }
  };

  /** Handles one inbound message; returns the promise the queue must wait for, if any. */
  const dispatch = (message: MessageV1): Promise<void> | undefined => {
    switch (message.k) {
      case "request": {
        const handler = options.requests?.[message.verb];
        if (handler?.ordered !== true) {
          void answer(message, handler);
          return undefined;
        }
        return held(`request ${message.verb}.${message.member}`, () => answer(message, handler));
      }
      case "reply": {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        if (entry === undefined) return undefined;
        if (message.error !== undefined) entry.reject(decodeBoundaryError(message.error));
        else if (message.response !== undefined) entry.resolve(decodeResponse(message.response));
        else if (message.streams !== undefined)
          entry.resolve({
            ...(message.value as object),
            ...Object.fromEntries(message.streams.map(([key, data]) => [key, decodeStream(data)])),
          });
        else entry.resolve(message.value);
        return undefined;
      }
      case "post": {
        const handler = options.posts?.[message.verb];
        if (handler === undefined) {
          options.onError(new TypeError(`boundary post has no handler: ${message.verb}`));
          return undefined;
        }
        const run = () => oneWay(() => handler.handle(message.member, message.value));
        if (handler.ordered !== true) {
          void run();
          return undefined;
        }
        return held(`post ${message.verb}.${message.member}`, run);
      }
      case "event": {
        const handler = options.events;
        if (handler === undefined) return undefined;
        const run = () => oneWay(() => handler.handle(message.value));
        if (handler.ordered !== true) {
          void run();
          return undefined;
        }
        return held("event", run);
      }
      case "pull":
        void readChunk(message.streamId);
        return undefined;
      case "cancel":
        cancelSource(message.streamId);
        return undefined;
      case "chunk": {
        const sink = sinks.get(message.streamId);
        if (sink === undefined) return undefined;
        const waiting = sink.waiting;
        sink.waiting = undefined;
        if (message.error !== undefined) {
          sinks.delete(message.streamId);
          sink.controller.error(decodeBoundaryError(message.error));
        } else if (message.done === true) {
          sinks.delete(message.streamId);
          sink.controller.close();
        } else sink.controller.enqueue(message.value);
        waiting?.resolve();
        return undefined;
      }
      case "abort":
        return undefined;
    }
  };

  /** Runs an ordered handler in its hold's context; the queue waits for the promise. */
  const held = (label: string, run: () => Promise<void>): Promise<void> => {
    const hold: Hold = { label };
    holding = hold;
    return holdContext.run(hold, run);
  };

  const drain = async (): Promise<void> => {
    draining = true;
    try {
      for (let message = queue.shift(); message !== undefined; message = queue.shift()) {
        const hold = dispatch(message);
        if (hold === undefined) continue;
        try {
          await hold;
        } finally {
          holding = undefined;
        }
      }
    } finally {
      draining = false;
    }
  };

  function receive(value: unknown): void {
    if (failure !== undefined) return;
    const message = value as MessageV1;
    if (typeof message !== "object" || message === null || typeof message.k !== "string") {
      fail("a message is not a boundary message");
      return;
    }
    // `abort` skips the queue: a request an ordered handler holds must still hear it.
    if (message.k === "abort") {
      inbound.get(message.id)?.abort(new DOMException("The request was aborted", "AbortError"));
      return;
    }
    if (message.k === "request") inbound.set(message.id, new AbortController());
    if (holding !== undefined) {
      if (message.k === "reply") {
        const entry = pending.get(message.id);
        if (entry?.hold === holding) {
          pending.delete(message.id);
          entry.reject(heldBack(entry.label, holding));
        }
      } else if (message.k === "chunk") {
        const sink = sinks.get(message.streamId);
        if (sink?.waiting?.hold === holding) {
          sinks.delete(message.streamId);
          const error = heldBack(`a chunk of stream ${String(message.streamId)}`, holding);
          sink.controller.error(error);
          sink.waiting.reject(error);
        }
      }
    }
    queue.push(message);
    if (!draining) void drain();
  }

  port.on("message", receive);
  port.on("close", onClose);
  port.on("messageerror", onMessageError);

  return {
    request(verb, member, value, requestOptions) {
      if (failure !== undefined) return Promise.reject(failure);
      const id = nextId++;
      const signal = requestOptions?.signal;
      return new Promise<unknown>((resolve, reject) => {
        // The callee answers an abort; its reply settles this request, so it keeps its order.
        const onAbort = (): void => {
          if (pending.has(id)) send({ k: "abort", id });
        };
        const settled = (): void => signal?.removeEventListener("abort", onAbort);
        pending.set(id, {
          label: `request ${verb}.${member}`,
          hold: holdContext.getStore(),
          resolve(result) {
            settled();
            resolve(result);
          },
          reject(error) {
            settled();
            reject(error);
          },
        });
        try {
          send({ k: "request", id, verb, member, value }, requestOptions?.transfer);
        } catch (error) {
          pending.delete(id);
          throw error;
        }
        if (signal?.aborted === true) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
    // After a failure a post or an event is dropped: the failure was reported once, and a post in
    // a `finally` must not replace its command's result.
    post(verb, member, value) {
      send({ k: "post", verb, member, value });
    },
    event(value) {
      send({ k: "event", value });
    },
    fail,
    close() {
      fail("the channel was closed");
    },
  };
}

/** An event's `kind`, and its update's (`served/preview`) when it carries one. */
function eventKindOf(value: unknown): string {
  // Every event and update kind is a string.
  const event = value as { readonly kind?: string; readonly update?: { readonly kind?: string } };
  const kind = String(event?.kind);
  return event?.update?.kind === undefined ? kind : `${kind}/${event.update.kind}`;
}

function measure(
  timing: (record: BoundaryTimingV1) => void,
  message: MessageV1,
  label: string | undefined,
  cloneOnly: boolean,
): void {
  const kind =
    label ??
    ("verb" in message
      ? `${message.k} ${message.verb}.${message.member}`
      : message.k === "event"
        ? `event ${eventKindOf(message.value)}`
        : message.k);
  const start = performance.now();
  if (cloneOnly) {
    structuredClone(message);
    timing({ kind, serializeMs: performance.now() - start });
    return;
  }
  const bytes = serialize(message);
  const serialized = performance.now();
  deserialize(bytes);
  timing({
    kind,
    bytes: bytes.byteLength,
    serializeMs: serialized - start,
    deserializeMs: performance.now() - serialized,
  });
}
