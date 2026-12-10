/**
 * Browser-side refresh-only wire. Values never travel here; GET /_server remains
 * the query-value path. The request presents only opaque host binding B.
 */

export type QueryRefreshFetch = (body: string, signal: AbortSignal) => Promise<Response>;

export type QueryRefreshFailure = {
  readonly code: string;
  readonly fault: "system";
  readonly message: string;
  readonly retryable: boolean;
  readonly repair?: {
    readonly id: string;
    readonly params?: Readonly<Record<string, unknown>>;
  };
};

export type QueryRefreshEvent =
  | { readonly type: "ready"; readonly generation: number }
  | { readonly type: "refresh"; readonly generation: number }
  | { readonly type: "disconnect"; readonly generation: number }
  | {
      readonly type: "failure";
      readonly generation: number;
      readonly failure: QueryRefreshFailure;
    }
  | { readonly type: "close"; readonly generation: number };

export type QueryRefreshSink = {
  readonly publish: (event: QueryRefreshEvent) => void;
};

export type QueryRefreshRequest = {
  readonly binding: string;
};

function wireBody(bindings: readonly string[]): string {
  return JSON.stringify({ bindings });
}

const EVENT_KEYS = Object.freeze({
  ready: new Set(["type", "generation"]),
  refresh: new Set(["type", "generation"]),
  disconnect: new Set(["type", "generation"]),
  failure: new Set(["type", "generation", "failure"]),
  close: new Set(["type", "generation"]),
});

const VALUE_BEARING_TYPES = new Set(["snapshot", "delta"]);

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.size && keys.every((key) => expected.has(key));
}

function isFailure(value: unknown): value is QueryRefreshFailure {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const failure = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(failure);
  if (
    keys.some(
      (key) =>
        key !== "code" &&
        key !== "fault" &&
        key !== "message" &&
        key !== "retryable" &&
        key !== "repair",
    ) ||
    typeof failure["code"] !== "string" ||
    failure["fault"] !== "system" ||
    typeof failure["message"] !== "string" ||
    typeof failure["retryable"] !== "boolean"
  ) {
    return false;
  }
  const repair = failure["repair"];
  if (repair === undefined) return true;
  if (repair === null || typeof repair !== "object" || Array.isArray(repair)) {
    return false;
  }
  const repairRecord = repair as Readonly<Record<string, unknown>>;
  const repairKeys = Object.keys(repairRecord);
  return (
    repairKeys.every((key) => key === "id" || key === "params") &&
    typeof repairRecord["id"] === "string" &&
    (repairRecord["params"] === undefined ||
      (repairRecord["params"] !== null &&
        typeof repairRecord["params"] === "object" &&
        !Array.isArray(repairRecord["params"])))
  );
}

function isQueryRefreshEvent(value: unknown): value is QueryRefreshEvent {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const event = value as Readonly<Record<string, unknown>>;
  if (VALUE_BEARING_TYPES.has(event["type"] as string)) return false;
  if (
    Object.prototype.hasOwnProperty.call(event, "value") ||
    Object.prototype.hasOwnProperty.call(event, "cursor") ||
    Object.prototype.hasOwnProperty.call(event, "scope") ||
    Object.prototype.hasOwnProperty.call(event, "encodedArguments") ||
    Object.prototype.hasOwnProperty.call(event, "versionId")
  ) {
    return false;
  }
  if (!Number.isSafeInteger(event["generation"]) || (event["generation"] as number) <= 0) {
    return false;
  }
  switch (event["type"]) {
    case "ready":
    case "refresh":
    case "disconnect":
    case "close":
      return hasExactKeys(event, EVENT_KEYS[event["type"]]);
    case "failure":
      return hasExactKeys(event, EVENT_KEYS.failure) && isFailure(event["failure"]);
    default:
      return false;
  }
}

type ProtocolFailureReason = "query-frame-unparseable" | "query-event-nonconforming";

function protocolFailure(generation: number, reason: ProtocolFailureReason): QueryRefreshEvent {
  return Object.freeze({
    type: "failure" as const,
    generation,
    failure: Object.freeze({
      code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      fault: "system" as const,
      message: "authoritative query producer invariant",
      retryable: true,
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({
          phase: "adapter",
          generation,
          reason,
        }),
      }),
    }),
  });
}

/**
 * The bodies of the gateway's 409s that the page's next update ends: a request under a release
 * other than the one the gateway serves the page (it has not installed the release the gateway
 * promoted), and one while a UI delivery to the page is still pending. Its other refusals, a
 * changed page user among them, name other reasons.
 */
const RELEASE_PENDING_BODIES: ReadonlySet<string> = new Set([
  "project-release-refused",
  "project-ui-transition-pending",
]);

/**
 * The deployment refused the stream: `query-release-pending` when the gateway named a release the
 * page has not installed, else `query-route-refused`.
 */
function routeRefusal(
  generation: number,
  reason: "query-route-refused" | "query-release-pending",
): QueryRefreshEvent {
  return Object.freeze({
    type: "failure" as const,
    generation,
    failure: Object.freeze({
      code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      fault: "system" as const,
      message: "this deployment refused the query read",
      retryable: true,
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({
          reason,
          generation,
        }),
      }),
    }),
  });
}

function disconnect(generation: number): QueryRefreshEvent {
  return Object.freeze({
    type: "disconnect" as const,
    generation,
  });
}

/** One `open` call: its binding, sink and the generation its first valid frame pinned. */
type Attachment = {
  readonly binding: string;
  readonly sink: QueryRefreshSink;
  generation: number;
  /** A terminal event reached it; it is never attached again. */
  ended: boolean;
  /** Its last event was a disconnect, so a stream end is already reported. */
  gapReported: boolean;
  /** It has received `ready` or `refresh`. */
  established: boolean;
  /**
   * It has received `refresh`. Its binding stays dirty until the refetch that refresh started
   * replaces it, and that refetch reads every fact committed before it ran; a later fact dirties
   * the successor binding instead. A replayed `refresh` therefore adds nothing.
   */
  refreshed: boolean;
};

type RefreshStream = {
  readonly controller: AbortController;
  /** Request order; a line's `index` names `bindings[index]`. */
  readonly bindings: readonly string[];
  readonly attachments: ReadonlySet<Attachment>;
  /** Bindings the host has not ended with a terminal frame. */
  readonly hostOpen: Set<string>;
  /**
   * Established attachments re-attached by this stream; their replayed `ready` is dropped, and so is
   * a replayed `refresh` once they have received one.
   */
  readonly replaying: Set<Attachment>;
};

const LINE_KEYS = new Set(["index", "event"]);
/** The longest a stream replacement waits for live reads still on the wire. */
const READ_WAIT_MS = 50;

function publishTo(attachment: Attachment, event: QueryRefreshEvent): void {
  if (attachment.ended) return;
  if (event.type === "close" || event.type === "failure") attachment.ended = true;
  if (event.type === "ready" || event.type === "refresh") attachment.established = true;
  if (event.type === "refresh") attachment.refreshed = true;
  attachment.gapReported = event.type === "disconnect";
  try {
    attachment.sink.publish(event);
  } catch {
    // A nonconforming sink ends only its own attachment.
    if (attachment.ended) return;
    attachment.ended = true;
    try {
      attachment.sink.publish(disconnect(attachment.generation || 1));
    } catch {
      // It cannot receive its own transport terminal either.
    }
  }
}

/**
 * Browser-side refresh transport backed by the pinned chunked-NDJSON wire.
 *
 * Every open binding of this transport shares one stream, which the page
 * carries as a virtual stream on the tab's one stream mux carrier. When the set of open bindings changes, one replacement
 * stream presents the whole set, newest first, and the previous stream is aborted. A replacement is never reported as a disconnect,
 * and an established binding's replayed `ready` is dropped. A replayed
 * `refresh` reaches it only if it has not received one: facts may have landed
 * during the swap. Once it has, the host's own repeat on the live stream
 * recovers a refetch that failed.
 *
 * A replacement waits briefly while live reads are on the wire, because each
 * answer opens a binding and a stream sent earlier would be aborted by the next.
 *
 * The request presents only opaque B handles. Value-bearing frames, database
 * cursors, decoded scope and executable selection are protocol failures. Each
 * attachment pins the first valid generation it receives and refuses any later
 * different generation.
 */
export function createHttpQueryRefreshTransport(options: {
  readonly fetch: QueryRefreshFetch;
  /** Captured when a refresh starts and checked before any event reaches a query sink. */
  readonly queryPublicationGuard?: () => () => boolean;
}): {
  readonly open: (
    request: QueryRefreshRequest,
    sink: QueryRefreshSink,
  ) => { readonly dispose: () => void };
  /** A live read went on the wire. The returned function says its answer is decoded. */
  readonly beginRead: () => () => void;
} {
  const attachments = new Set<Attachment>();
  let stream: RefreshStream | undefined;
  let scheduled = false;
  const readsOnTheWire = new Set<object>();
  let readWait: ReturnType<typeof setTimeout> | undefined;

  const endStream = (
    current: RefreshStream,
    terminal: (attachment: Attachment) => QueryRefreshEvent | undefined,
  ): void => {
    for (const attachment of current.attachments) {
      if (attachment.ended || !attachments.has(attachment)) continue;
      const event = terminal(attachment);
      if (event !== undefined) publishTo(attachment, event);
      attachment.ended = true;
    }
  };

  const exact = (current: RefreshStream, live: readonly Attachment[]): boolean =>
    live.every((attachment) => current.attachments.has(attachment)) &&
    [...current.hostOpen].every((binding) =>
      live.some((attachment) => attachment.binding === binding),
    );

  const reconcile = (): void => {
    scheduled = false;
    const live = [...attachments].filter((attachment) => !attachment.ended);
    const current = stream;
    if (current !== undefined && exact(current, live)) return;
    if (current !== undefined) {
      stream = undefined;
      current.controller.abort();
    }
    if (live.length === 0) return;
    const bindings = [...new Set(live.map((attachment) => attachment.binding).reverse())];
    const next: RefreshStream = {
      controller: new AbortController(),
      bindings,
      attachments: new Set(live),
      hostOpen: new Set(bindings),
      replaying: new Set(live.filter((attachment) => attachment.established)),
    };
    stream = next;
    void readStream(next);
  };

  const schedule = (): void => {
    if (scheduled) return;
    if (readsOnTheWire.size > 0) {
      readWait ??= setTimeout(() => {
        readWait = undefined;
        // A read still out is slow or lost: nothing waits for it again.
        readsOnTheWire.clear();
        schedule();
      }, READ_WAIT_MS);
      return;
    }
    clearTimeout(readWait);
    readWait = undefined;
    scheduled = true;
    queueMicrotask(reconcile);
  };

  const failAll = (current: RefreshStream, reason: ProtocolFailureReason): void => {
    endStream(current, (attachment) => protocolFailure(attachment.generation || 1, reason));
    current.controller.abort();
  };

  const deliver = (current: RefreshStream, line: unknown): boolean => {
    if (
      line === null ||
      typeof line !== "object" ||
      Array.isArray(line) ||
      !hasExactKeys(line as Readonly<Record<string, unknown>>, LINE_KEYS)
    ) {
      return false;
    }
    const { index, event } = line as Readonly<Record<string, unknown>>;
    if (
      !Number.isSafeInteger(index) ||
      (index as number) < 0 ||
      (index as number) >= current.bindings.length ||
      !isQueryRefreshEvent(event)
    ) {
      return false;
    }
    const binding = current.bindings[index as number]!;
    if (event.type === "close" || event.type === "failure") current.hostOpen.delete(binding);
    for (const attachment of current.attachments) {
      if (attachment.binding !== binding || attachment.ended || !attachments.has(attachment))
        continue;
      if (attachment.generation === 0) {
        attachment.generation = event.generation;
      } else if (event.generation !== attachment.generation) {
        publishTo(attachment, protocolFailure(attachment.generation, "query-event-nonconforming"));
        attachment.ended = true;
        schedule();
        continue;
      }
      // A replacement stream is invisible: an established attachment already knows it is live.
      if (
        current.replaying.delete(attachment) &&
        (event.type === "ready" || (event.type === "refresh" && attachment.refreshed))
      )
        continue;
      publishTo(attachment, event);
    }
    return true;
  };

  const readStream = async (current: RefreshStream): Promise<void> => {
    const { signal } = current.controller;
    const mayPublish = options.queryPublicationGuard?.();
    const stale = (): boolean => mayPublish?.() === false;
    const retireStale = (): void => endStream(current, () => undefined);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await options.fetch(wireBody(current.bindings), signal);
      if (signal.aborted) return;
      if (stale()) {
        retireStale();
        return;
      }
      if (!response.ok) {
        const reason =
          response.status === 409 &&
          RELEASE_PENDING_BODIES.has(await response.text().catch(() => ""))
            ? "query-release-pending"
            : "query-route-refused";
        if (signal.aborted) return;
        endStream(current, (attachment) => routeRefusal(attachment.generation || 1, reason));
        return;
      }
      if (response.body === null) {
        endStream(current, (attachment) => disconnect(attachment.generation || 1));
        return;
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      for (;;) {
        const chunk = await reader.read();
        if (signal.aborted) return;
        if (stale()) {
          retireStale();
          return;
        }
        pending += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });

        let newline = pending.indexOf("\n");
        while (newline !== -1) {
          const text = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          // Transport keepalive only: it carries no binding, generation or event.
          if (text.length === 0) {
            newline = pending.indexOf("\n");
            continue;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            failAll(current, "query-frame-unparseable");
            return;
          }
          if (stale()) {
            retireStale();
            return;
          }
          if (!deliver(current, parsed)) {
            failAll(current, "query-event-nonconforming");
            return;
          }
          if (signal.aborted) return;
          newline = pending.indexOf("\n");
        }
        if (chunk.done) {
          endStream(current, (attachment) =>
            attachment.gapReported ? undefined : disconnect(attachment.generation || 1),
          );
          return;
        }
      }
    } catch {
      if (stale()) retireStale();
      else if (!signal.aborted) {
        endStream(current, (attachment) =>
          attachment.gapReported ? undefined : disconnect(attachment.generation || 1),
        );
      }
    } finally {
      reader?.releaseLock();
      if (stream === current) {
        stream = undefined;
        schedule();
      }
    }
  };

  return Object.freeze({
    open(request: QueryRefreshRequest, sink: QueryRefreshSink) {
      const attachment: Attachment = {
        binding: request.binding,
        sink,
        generation: 0,
        ended: false,
        gapReported: false,
        established: false,
        refreshed: false,
      };
      attachments.add(attachment);
      schedule();
      return Object.freeze({
        dispose(): void {
          if (!attachments.delete(attachment)) return;
          schedule();
        },
      });
    },
    beginRead() {
      const read = {};
      readsOnTheWire.add(read);
      return () => {
        if (!readsOnTheWire.delete(read) || readsOnTheWire.size > 0 || readWait === undefined)
          return;
        // Its binding opens in this turn's microtasks, if it has one; if not, stop waiting anyway.
        clearTimeout(readWait);
        readWait = setTimeout(() => {
          readWait = undefined;
          schedule();
        }, 0);
      };
    },
  });
}
