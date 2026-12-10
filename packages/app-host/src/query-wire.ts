import { workCount, workObserved } from "@karst/crypto/work";

import type { HostResponse } from "./http-exchange.js";

import { QUERY_WIRE_MAX_ARGUMENT_BYTES } from "@karst/server-operation/query";
import type { ChangeCursor } from "@karst/server-operation/query";

import type {
  QueryRefreshBindingRecord,
  QueryRefreshScan,
  QueryRefreshScanOutcome,
} from "./query-refresh-binding.js";
import type { AnonymousSessionIncarnation } from "./server-operation-transport.js";
import type { PinnedVersion } from "./serving-state.js";
import { scanAnonymousSurface } from "./local-anonymous-perimeter.js";

export const QUERY_WIRE_PATH = "_server/query-refresh";
export const QUERY_WIRE_CONTENT_TYPE = "application/x-ndjson";
export { QUERY_WIRE_MAX_ARGUMENT_BYTES };

const REQUEST_KEYS = new Set(["bindings"]);
const BINDING_HANDLE = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * One document attaches all of its live queries on one stream, which the browser carries as a
 * virtual stream on the tab's one stream mux carrier.
 */
export const QUERY_WIRE_MAX_BINDINGS = 64;
// Local forwarding uses Node fetch, whose idle response-body timeout is five minutes.
// A blank transport line keeps a quiet stream open without advancing any binding.
const QUERY_WIRE_KEEPALIVE_MS = 30_000;

const SYSTEM_FAULT_MESSAGE = "system fault";
const QUERY_WIRE_REPORT_MESSAGE = "query wire refused";
const QUERY_WIRE_REPORT_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export interface QueryWireRequest {
  /** Distinct handles; each frame names its binding by index into this list. */
  readonly bindings: readonly string[];
}

interface QueryRefreshFailure {
  readonly code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: string;
  readonly retryable: boolean;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "adapter";
      readonly generation: number;
    };
  };
}

export type QueryRefreshFrame =
  | { readonly type: "ready"; readonly generation: number }
  | { readonly type: "refresh"; readonly generation: number }
  | { readonly type: "disconnect"; readonly generation: number }
  | {
      readonly type: "failure";
      readonly generation: number;
      readonly failure: QueryRefreshFailure;
    }
  | { readonly type: "close"; readonly generation: number };

/**
 * A frame after which the binding sends nothing more on this response: `close` and `failure`, and
 * `disconnect`, which the host sends for a binding a switch carried to another image, so the old
 * response does not hold that image pinned.
 */
function isTerminalFrame(event: QueryRefreshFrame): boolean {
  return event.type === "close" || event.type === "failure" || event.type === "disconnect";
}

/** One NDJSON line: `index` selects the request's binding; `event` is that binding's frame. */
interface QueryRefreshWireLine {
  readonly index: number;
  readonly event: QueryRefreshFrame;
}

export interface QueryRefreshWirePort {
  readonly lookup: (handle: string) => QueryRefreshBindingRecord | undefined;
  readonly scanBinding: (handle: string) => Promise<QueryRefreshScan | undefined>;
  /**
   * The record of a binding this image does not hold that another image of the host holds: a
   * switch carried it there, during or before an attach admitted here.
   */
  readonly carried?: (handle: string) => QueryRefreshBindingRecord | undefined;
  readonly subscribeLive?: (handle: string, publish: (event: QueryRefreshFrame) => boolean) => void;
  readonly unsubscribeLive?: (
    handle: string,
    publish: (event: QueryRefreshFrame) => boolean,
  ) => void;
}

export interface QueryWireController {
  /** Idempotently release this connection's pin. */
  readonly dispose: () => void;
  /** Emit a terminal landed query failure when headers are already committed. */
  readonly fail: () => void;
  /** Fence publication and close the stream without synthesizing a post-fence frame. */
  readonly closeForTransition: () => Promise<void>;
  /** Resolves after the pin and response are closed. */
  readonly closed: Promise<void>;
}

type QueryWireRefusalReason = "query-binding-refused" | "query-open-failed";

type QueryWireReportReason = "query-ingress-refused" | QueryWireRefusalReason;

type QueryWireRefusalPhase =
  | "host-ingress"
  | "binding-lookup"
  | "after-head-scan"
  | "response-commit";

export type QueryWireIngressRefusalDiscriminator =
  | "profile-absent"
  | "pre-ready"
  | "classifier-refused"
  | "content-type"
  | "body-unparseable"
  /**
   * The body parsed as JSON and was then rejected for a reason that is NOT
   * "unparseable". These two used to share `body-unparseable` with the genuine
   * parse failure, so an operator reading the report could not tell a malformed
   * body from a well-formed one carrying a forbidden attachment claim, nor
   * either from one whose shape the query DTO refuses.
   *
   * This is the SERVER-SIDE report only. The client's answer is the uniform
   * failure either way.
   */
  | "attachment-claim"
  | "dto-shape"
  | "context-mint-failed";

/** Server-side-only report carried through the host's internal diagnostic sink. */
export interface QueryWireOpenReport {
  /** A bounded cause code/reason/name when present; otherwise the refusal reason. */
  readonly code: string;
  /** Fixed text only. Free-form cause messages never enter this report. */
  readonly message: typeof QUERY_WIRE_REPORT_MESSAGE;
  readonly reason: QueryWireReportReason;
  readonly phase: QueryWireRefusalPhase;
  /** Bounded failure shape only; never client-supplied values. */
  readonly discriminator: string;
}

export type QueryWireOpenReportSink = (report: QueryWireOpenReport) => void;

/** Host post-header failure branch: query streams fail through their writer. */
export function failQueryWireAfterHeaders(controller: QueryWireController | undefined): boolean {
  if (controller === undefined) return false;
  controller.fail();
  return true;
}

export type OpenQueryWireResult =
  | {
      readonly ok: true;
      readonly controller: QueryWireController;
    }
  | {
      readonly ok: false;
      readonly reason: QueryWireRefusalReason;
    };

function boundedQueryWireReportToken(value: unknown, fallback: string): string {
  if (
    (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) &&
    QUERY_WIRE_REPORT_TOKEN.test(String(value))
  ) {
    return String(value);
  }
  return fallback;
}

function queryWireReportProperty(value: unknown, property: string): unknown {
  if (!((typeof value === "object" && value !== null) || typeof value === "function")) {
    return undefined;
  }
  try {
    return Reflect.get(value, property);
  } catch {
    return undefined;
  }
}

function queryWireCauseCodeReasonOrName(cause: unknown, fallback: QueryWireReportReason): string {
  const value =
    (typeof cause === "object" && cause !== null) || typeof cause === "function"
      ? cause
      : Object(cause);
  const diagnostic = queryWireReportProperty(value, "diagnostic");
  const repair = queryWireReportProperty(diagnostic, "repair");
  const params = queryWireReportProperty(repair, "params");
  const nestedReason = boundedQueryWireReportToken(queryWireReportProperty(params, "reason"), "");
  if (nestedReason !== "") return nestedReason;
  const ownRepair = queryWireReportProperty(value, "repair");
  const ownParams = queryWireReportProperty(ownRepair, "params");
  const ownReason = boundedQueryWireReportToken(queryWireReportProperty(ownParams, "reason"), "");
  if (ownReason !== "") return ownReason;
  const code = boundedQueryWireReportToken(queryWireReportProperty(value, "code"), "");
  if (code !== "") return code;
  const constructor = queryWireReportProperty(value, "constructor");
  return boundedQueryWireReportToken(queryWireReportProperty(constructor, "name"), fallback);
}

function reportQueryWireRefusal(
  sink: QueryWireOpenReportSink | undefined,
  refusal: Readonly<{
    readonly reason: QueryWireReportReason;
    readonly phase: QueryWireRefusalPhase;
    readonly discriminator: string;
    readonly code?: string;
    readonly cause?: unknown;
  }>,
): void {
  const report = Object.freeze({
    code:
      refusal.cause === undefined
        ? boundedQueryWireReportToken(refusal.code, refusal.reason)
        : queryWireCauseCodeReasonOrName(refusal.cause, refusal.reason),
    message: QUERY_WIRE_REPORT_MESSAGE,
    reason: refusal.reason,
    phase: refusal.phase,
    discriminator: refusal.discriminator,
  });
  const emit = (): void => {
    try {
      console.error(JSON.stringify(report));
    } catch {
      console.error(`query wire refused; code=${report.code}`);
    }
  };
  if (sink === undefined) {
    emit();
  } else {
    try {
      sink(report);
    } catch {
      emit();
    }
  }
}

/** Report one fixed host-ingress arm through the query wire's existing sink. */
export function reportQueryWireIngressRefusal(
  sink: QueryWireOpenReportSink | undefined,
  code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
  discriminator: QueryWireIngressRefusalDiscriminator,
): void {
  reportQueryWireRefusal(sink, {
    code,
    reason: "query-ingress-refused",
    phase: "host-ingress",
    discriminator,
  });
}

function refuseQueryWire(
  sink: QueryWireOpenReportSink | undefined,
  refusal: Readonly<{
    readonly reason: QueryWireRefusalReason;
    readonly phase: QueryWireRefusalPhase;
    readonly discriminator: string;
    readonly code?: string;
    readonly cause?: unknown;
  }>,
): OpenQueryWireResult {
  reportQueryWireRefusal(sink, refusal);
  return { ok: false, reason: refusal.reason };
}

export function isQueryWireJsonContentType(value: string | undefined): boolean {
  if (value === undefined) return false;
  const separator = value.indexOf(";");
  const mediaType = (separator === -1 ? value : value.slice(0, separator)).trim().toLowerCase();
  return mediaType === "application/json";
}

/**
 * The browser body is a closed DTO. Presenting a list of distinct B handles is
 * the only admitted field; cursor, scope, generation, query selection,
 * executable authority and retirement flags are refused before any binding is
 * attached. Presenting B can only attach; it cannot dispose B.
 */
export function parseQueryWireRequest(value: unknown): QueryWireRequest | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return undefined;
  }
  const keys = Object.keys(value);
  if (keys.length !== REQUEST_KEYS.size || !keys.every((key) => REQUEST_KEYS.has(key))) {
    return undefined;
  }
  const bindings = (value as Readonly<Record<string, unknown>>)["bindings"];
  if (
    !Array.isArray(bindings) ||
    bindings.length === 0 ||
    bindings.length > QUERY_WIRE_MAX_BINDINGS ||
    !bindings.every((binding) => typeof binding === "string" && BINDING_HANDLE.test(binding)) ||
    new Set(bindings).size !== bindings.length
  ) {
    return undefined;
  }
  return Object.freeze({ bindings: Object.freeze([...(bindings as string[])]) });
}

/** The terminal frame of a refused or closed binding: the client refetches, which makes a new one. */
export function queryTransportFailure(generation: number): QueryRefreshFrame {
  return Object.freeze({
    type: "failure" as const,
    generation,
    failure: Object.freeze({
      code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" as const,
      fault: "system" as const,
      message: SYSTEM_FAULT_MESSAGE,
      retryable: true,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          phase: "adapter" as const,
          generation,
        }),
      }),
    }),
  });
}

function sameCursor(left: ChangeCursor, right: ChangeCursor): boolean {
  return left.streamId === right.streamId && left.position === right.position;
}

function bindingMatchesRequest(
  record: QueryRefreshBindingRecord,
  input: {
    readonly session: AnonymousSessionIncarnation;
    readonly userId: string | null;
    readonly callerRoles: string | null;
    readonly releaseImageId: PinnedVersion["releaseImageId"];
    readonly activationId: string;
  },
): { readonly ok: true } | { readonly ok: false; readonly discriminator: string } {
  if (
    record.identity.sessionId !== input.session.sessionId ||
    record.identity.sessionIncarnation !== input.session.incarnation
  ) {
    return { ok: false, discriminator: "session-mismatch" };
  }
  if (record.identity.userId !== input.userId) {
    return { ok: false, discriminator: "user-mismatch" };
  }
  if (record.identity.callerRoles !== input.callerRoles) {
    return { ok: false, discriminator: "roles-mismatch" };
  }
  if (record.identity.releaseImageId !== input.releaseImageId) {
    return { ok: false, discriminator: "program-mismatch" };
  }
  if (input.activationId.length === 0) {
    return { ok: false, discriminator: "activation-source-absent" };
  }
  if (record.identity.activationId !== input.activationId) {
    return { ok: false, discriminator: "activation-mismatch" };
  }
  return { ok: true };
}

function exactAttachableBinding(
  attachment: QueryRefreshWirePort,
  admitted: QueryRefreshBindingRecord,
  input: {
    readonly session: AnonymousSessionIncarnation;
    readonly userId: string | null;
    readonly callerRoles: string | null;
    readonly releaseImageId: PinnedVersion["releaseImageId"];
    readonly activationId: string;
  },
):
  | { readonly ok: true; readonly record: QueryRefreshBindingRecord }
  | { readonly ok: false; readonly discriminator: string } {
  const current = attachment.lookup(admitted.handle);
  if (current === undefined) {
    return { ok: false, discriminator: "binding-inactive" };
  }
  const matches = bindingMatchesRequest(current, input);
  if (!matches.ok) return matches;
  if (current.identity.generation !== admitted.identity.generation) {
    return { ok: false, discriminator: "generation-mismatch" };
  }
  if (!sameCursor(current.head, admitted.head)) {
    return { ok: false, discriminator: "head-mismatch" };
  }
  return { ok: true, record: current };
}

function carriedAway(generation: number): BindingAdmission {
  workCount("server-host.query-binding.carried-during-attach");
  return { ok: "carried", generation };
}

/**
 * Whether `record`, which a switch carried to another image, is one the request could attach had
 * it pinned that image: the same session id, user, roles and activation. Its image and session
 * incarnation are the switch's, so they are not compared. Only such a request learns, by `close`,
 * that the binding moved.
 */
function carriedFor(
  record: QueryRefreshBindingRecord | undefined,
  input: {
    readonly session: AnonymousSessionIncarnation;
    readonly userId: string | null;
    readonly callerRoles: string | null;
    readonly activationId: string;
  },
): record is QueryRefreshBindingRecord {
  return (
    record !== undefined &&
    record.identity.sessionId === input.session.sessionId &&
    record.identity.userId === input.userId &&
    record.identity.callerRoles === input.callerRoles &&
    input.activationId.length > 0 &&
    record.identity.activationId === input.activationId
  );
}

function closeFrame(generation: number): QueryRefreshFrame {
  return Object.freeze({ type: "close" as const, generation });
}

function readyFrame(generation: number): QueryRefreshFrame {
  return Object.freeze({ type: "ready" as const, generation });
}

function refreshFrame(generation: number): QueryRefreshFrame {
  return Object.freeze({ type: "refresh" as const, generation });
}

function projectFailure(failure: QueryRefreshFailure): QueryRefreshFailure {
  if (failure.message === SYSTEM_FAULT_MESSAGE) return failure;
  return Object.freeze({
    ...failure,
    message: SYSTEM_FAULT_MESSAGE,
  });
}

function projectEvent(event: QueryRefreshFrame): QueryRefreshFrame {
  if (event.type !== "failure") return event;
  const failure = projectFailure(event.failure);
  return failure === event.failure ? event : Object.freeze({ ...event, failure });
}

/**
 * ONE per-frame socket chokepoint. Every event is projected, serialized, and
 * scanned before this function writes a semantic frame. The writer's fixed blank
 * keepalive carries no fields. A scanner rejection is replaced with a terminal producer
 * invariant for that binding; the rejected bytes never reach the socket.
 */
function writeQueryFrame(
  res: HostResponse,
  index: number,
  event: QueryRefreshFrame,
  generation: number,
): { readonly wrote: boolean; readonly terminal: boolean } {
  const line = (frame: QueryRefreshFrame): string =>
    JSON.stringify({ index, event: frame } satisfies QueryRefreshWireLine);
  let wireEvent: QueryRefreshFrame;
  let json: string;
  let synthesized = false;
  try {
    wireEvent = projectEvent(event);
    json = line(wireEvent);
  } catch {
    synthesized = true;
    wireEvent = queryTransportFailure(generation);
    json = line(wireEvent);
  }
  const headers = { "content-type": QUERY_WIRE_CONTENT_TYPE };
  const rejection =
    scanAnonymousSurface({
      bytes: Buffer.from(json),
      field: "diagnostic-payload",
    }) ?? scanAnonymousSurface({ headers });
  if (rejection !== undefined) {
    synthesized = true;
    wireEvent = queryTransportFailure(generation);
    json = line(wireEvent);
  }
  return {
    wrote: res.write(`${json}\n`),
    terminal: synthesized || isTerminalFrame(wireEvent),
  };
}

interface FrameQueue {
  readonly index: number;
  readonly event: QueryRefreshFrame;
}

/**
 * One response carries every binding of the request. A binding ends at its own
 * terminal frame; the response ends once every binding has ended.
 */
function openFrameWriter(
  res: HostResponse,
  generations: readonly number[],
  onBindingEnded: (index: number) => void,
  onTerminal: () => void,
): {
  readonly publish: (index: number, event: QueryRefreshFrame) => boolean;
  readonly accepts: (index: number) => boolean;
  /** A socket write threw; the response ended without its frames. */
  readonly broken: () => boolean;
  readonly commit: () => void;
  readonly fail: () => void;
  readonly closeForTransition: () => Promise<void>;
  readonly dispose: () => void;
} {
  const queue: FrameQueue[] = [];
  /** Bindings whose terminal frame has not been written. */
  const open = new Set(generations.keys());
  /** Bindings with no terminal frame queued: they still accept frames. */
  const accepting = new Set(generations.keys());
  let committed = false;
  let blocked = false;
  let disposed = false;
  let broken = false;
  let keepalive: ReturnType<typeof setInterval> | undefined;

  const stopKeepalive = (): void => {
    clearInterval(keepalive);
    keepalive = undefined;
  };

  const finish = (): void => {
    if (disposed) return;
    disposed = true;
    stopKeepalive();
    offWritable();
    try {
      if (!res.ended) res.close();
    } catch {
      // The terminal frames were already attempted through writeQueryFrame.
    } finally {
      onTerminal();
    }
  };

  const end = (index: number): void => {
    accepting.delete(index);
    if (!open.delete(index)) return;
    if (open.size === 0) stopKeepalive();
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i]!.index === index) queue.splice(i, 1);
    }
    onBindingEnded(index);
  };

  const failAll = (): void => {
    stopKeepalive();
    queue.length = 0;
    for (const index of open) {
      queue.push({ index, event: queryTransportFailure(generations[index]!) });
    }
    accepting.clear();
  };

  const flush = (): void => {
    if (!committed || blocked || disposed) return;
    while (queue.length > 0 && !blocked && !disposed) {
      const next = queue.shift()!;
      let result: ReturnType<typeof writeQueryFrame>;
      try {
        result = writeQueryFrame(res, next.index, next.event, generations[next.index]!);
      } catch {
        broken = true;
        finish();
        return;
      }
      blocked = !result.wrote;
      if (result.terminal) end(next.index);
    }
    if (open.size === 0 && queue.length === 0 && !blocked) finish();
  };

  function drain(): void {
    blocked = false;
    flush();
  }

  const offWritable = res.onWritable(drain);
  return {
    publish(index, event) {
      if (disposed || !accepting.has(index)) return false;
      queue.push({ index, event });
      if (isTerminalFrame(event)) accepting.delete(index);
      flush();
      return !disposed && accepting.has(index);
    },
    accepts: (index) => !disposed && accepting.has(index),
    broken: () => broken,
    commit() {
      if (disposed || committed) return;
      committed = true;
      try {
        res.open(200, {
          "content-type": QUERY_WIRE_CONTENT_TYPE,
        });
        flush();
        if (!disposed) {
          keepalive = setInterval(() => {
            if (disposed || blocked || accepting.size === 0) return;
            try {
              blocked = !res.write("\n");
            } catch {
              broken = true;
              finish();
            }
          }, QUERY_WIRE_KEEPALIVE_MS);
          keepalive.unref();
        }
      } catch (error) {
        if (res.committed) {
          failAll();
          flush();
          return;
        }
        throw error;
      }
    },
    fail() {
      if (disposed || accepting.size === 0) return;
      failAll();
      flush();
    },
    async closeForTransition() {
      if (disposed) return;
      accepting.clear();
      queue.length = 0;
      finish();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopKeepalive();
      queue.length = 0;
      offWritable();
    },
  };
}

type BindingRefusal = Readonly<{
  readonly reason: QueryWireRefusalReason;
  readonly phase: QueryWireRefusalPhase;
  readonly discriminator: string;
  readonly cause?: unknown;
}>;

type BindingAdmission =
  | {
      readonly ok: true;
      readonly record: QueryRefreshBindingRecord;
      readonly outcome: Exclude<QueryRefreshScanOutcome, "fenced">;
    }
  | {
      readonly ok: false;
      readonly generation: number;
      readonly refusal: BindingRefusal;
    }
  /** Carried to another image during its admission: the page reads after the update settles. */
  | { readonly ok: "carried"; readonly generation: number };

/**
 * Admit one presented B: exact identity, then the scan after its scan position,
 * then identity again. A fence is retained on B, so a repeated attach refuses too.
 */
async function admitBinding(
  attachment: QueryRefreshWirePort,
  handle: string,
  input: {
    readonly session: AnonymousSessionIncarnation;
    readonly userId: string | null;
    readonly callerRoles: string | null;
    readonly releaseImageId: PinnedVersion["releaseImageId"];
    readonly activationId: string;
  },
): Promise<BindingAdmission> {
  const record = attachment.lookup(handle);
  const generation =
    record !== undefined &&
    Number.isSafeInteger(record.identity.generation) &&
    record.identity.generation > 0
      ? record.identity.generation
      : 1;
  const refuse = (refusal: BindingRefusal): BindingAdmission => {
    if (workObserved()) workCount(`server-host.query-binding.refused.${refusal.discriminator}`);
    return { ok: false, generation, refusal };
  };
  if (record === undefined) {
    // A switch between this request's pin and its session context moved it on.
    const moved = attachment.carried?.(handle);
    if (carriedFor(moved, input)) return carriedAway(moved.identity.generation);
    return refuse({
      reason: "query-binding-refused",
      phase: "binding-lookup",
      discriminator: "binding-inactive",
    });
  }
  const admitted = bindingMatchesRequest(record, input);
  if (!admitted.ok) {
    return refuse({
      reason: "query-binding-refused",
      phase: "binding-lookup",
      discriminator: admitted.discriminator,
    });
  }
  if (!Number.isSafeInteger(record.identity.generation) || record.identity.generation <= 0) {
    return refuse({
      reason: "query-binding-refused",
      phase: "binding-lookup",
      discriminator: "generation-invalid",
    });
  }
  if (
    !Number.isInteger(record.identity.sessionIncarnation) ||
    record.identity.sessionIncarnation < 0
  ) {
    return refuse({
      reason: "query-binding-refused",
      phase: "binding-lookup",
      discriminator: "session-mismatch",
    });
  }

  let scan: QueryRefreshScan | undefined;
  try {
    scan = await attachment.scanBinding(record.handle);
  } catch (cause) {
    return refuse({
      reason: "query-open-failed",
      phase: "after-head-scan",
      discriminator: "exception",
      cause,
    });
  }
  if (scan === undefined) {
    if (attachment.carried?.(handle) !== undefined) return carriedAway(generation);
    return refuse({
      reason: "query-binding-refused",
      phase: "after-head-scan",
      discriminator: "scan-missed",
    });
  }
  if (scan.outcome === "fenced") {
    workCount("server-host.query-binding.fenced.shape-at-attach");
    return refuse({
      reason: "query-binding-refused",
      phase: "after-head-scan",
      discriminator: "shape-fenced",
    });
  }
  const stillExact = exactAttachableBinding(attachment, record, input);
  if (
    !stillExact.ok &&
    attachment.lookup(handle) === undefined &&
    attachment.carried?.(handle) !== undefined
  )
    return carriedAway(generation);
  if (!stillExact.ok) {
    return refuse({
      reason: "query-binding-refused",
      phase: "after-head-scan",
      discriminator: stillExact.discriminator,
    });
  }
  return { ok: true, record: stillExact.record, outcome: scan.outcome };
}

/**
 * Attach every presented host-owned refresh binding on one response and scan
 * facts after each binding's H before declaring it ready. The request presents
 * only opaque B handles. When no binding is admitted, the request is refused
 * before headers; otherwise a refused binding receives its own terminal
 * failure frame and the admitted ones stay live.
 */
export async function openQueryWire(input: {
  readonly attachment: QueryRefreshWirePort;
  readonly pinned: PinnedVersion;
  readonly session: AnonymousSessionIncarnation;
  /** The user and roles the request runs as: a binding attaches only for those it read as. */
  readonly userId: string | null;
  readonly callerRoles: string | null;
  readonly activationId: string;
  readonly wireRequest: QueryWireRequest;
  readonly response: HostResponse;
  readonly diagnosticSink?: QueryWireOpenReportSink;
}): Promise<OpenQueryWireResult> {
  const identity = {
    session: input.session,
    userId: input.userId,
    callerRoles: input.callerRoles,
    releaseImageId: input.pinned.releaseImageId,
    activationId: input.activationId,
  };
  const admissions = await Promise.all(
    input.wireRequest.bindings.map((handle) => admitBinding(input.attachment, handle, identity)),
  );
  let firstRefusal: BindingRefusal | undefined;
  for (const admission of admissions) {
    if (admission.ok !== false) continue;
    firstRefusal ??= admission.refusal;
    reportQueryWireRefusal(input.diagnosticSink, admission.refusal);
  }
  if (admissions.every((admission) => admission.ok === false)) {
    input.pinned.release();
    return { ok: false, reason: firstRefusal!.reason };
  }

  let released = false;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const release = (): void => {
    if (released) return;
    released = true;
    input.pinned.release();
    resolveClosed();
  };
  const publishers = new Map<number, (event: QueryRefreshFrame) => boolean>();
  const unsubscribe = (index: number): void => {
    const publish = publishers.get(index);
    if (publish === undefined) return;
    publishers.delete(index);
    input.attachment.unsubscribeLive?.(input.wireRequest.bindings[index]!, publish);
  };
  const writer = openFrameWriter(
    input.response,
    admissions.map((admission) =>
      admission.ok === true ? admission.record.identity.generation : admission.generation,
    ),
    unsubscribe,
    release,
  );
  const closeListener = (): void => {
    for (const index of [...publishers.keys()]) unsubscribe(index);
    writer.dispose();
    release();
  };
  const offClosed = input.response.onClosed(closeListener);

  try {
    writer.commit();
  } catch (cause) {
    offClosed();
    writer.dispose();
    release();
    return refuseQueryWire(input.diagnosticSink, {
      reason: "query-open-failed",
      phase: "response-commit",
      discriminator: "exception",
      cause,
    });
  }

  admissions.forEach((admission, index) => {
    if (admission.ok === "carried") {
      writer.publish(index, closeFrame(admission.generation));
      return;
    }
    if (!admission.ok) {
      writer.publish(index, queryTransportFailure(admission.generation));
      return;
    }
    const generation = admission.record.identity.generation;
    const current = input.attachment.lookup(admission.record.handle);
    // Carried away while another binding of this request was being admitted.
    if (
      current === undefined &&
      input.attachment.carried?.(admission.record.handle) !== undefined
    ) {
      workCount("server-host.query-binding.carried-during-attach");
      writer.publish(index, closeFrame(generation));
      return;
    }
    // Closed while another binding of this request was being admitted: nothing would ever follow.
    if (current === undefined) {
      if (workObserved()) workCount("server-host.query-binding.refused.closed-during-admission");
      writer.publish(index, queryTransportFailure(generation));
      return;
    }
    // `refresh` includes dirtiness an earlier scan left on B, or one that landed
    // while the other bindings of this request were still being admitted.
    const dirty = current.dirtyHead !== undefined;
    writer.publish(
      index,
      admission.outcome === "refresh" || dirty ? refreshFrame(generation) : readyFrame(generation),
    );
  });
  if (writer.broken()) {
    offClosed();
    return refuseQueryWire(input.diagnosticSink, {
      reason: "query-open-failed",
      phase: "response-commit",
      discriminator: "ready-frame-refused",
    });
  }
  admissions.forEach((admission, index) => {
    if (admission.ok !== true || !writer.accepts(index)) return;
    const publish = (event: QueryRefreshFrame): boolean => writer.publish(index, event);
    publishers.set(index, publish);
    input.attachment.subscribeLive?.(admission.record.handle, publish);
  });

  return {
    ok: true,
    controller: Object.freeze({
      dispose: closeListener,
      fail: writer.fail,
      closeForTransition: writer.closeForTransition,
      closed,
    }),
  };
}
