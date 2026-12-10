/**
 * How each member of `runtime-boundary.ts` crosses a boundary channel, as one table per
 * interface, and the code that turns a table into
 * handlers on one end and a proxy on the other (`authoring-proxy.ts`, `serving-proxy.ts`).
 *
 * A leaf is a request (its reply settles the call), a post (one way), or data the proxy is built
 * with. A member path is its verb on the channel (`serving.runs.end`); a `named` request's first
 * argument names a member of its own (`program`, `control`, `classifier`, `programChild`,
 * `databaseStore`) and is
 * its channel member, which timing records. A request's `AbortSignal` argument crosses as the
 * request's signal (`abort {id}`).
 *
 * **Ordered (R2).** A handler is `ordered` only when it settles in the task it starts, awaiting
 * nothing: then no later message can wait behind it, and it sees the messages before it and
 * none after, as a call does on one thread. Every handler that awaits is not ordered, so the
 * queue never holds behind work that may wait on the peer (a reply, a stream chunk, a freeze
 * serving thaws, history behind a promotion's ack, Pi or the user). Not ordered still means
 * started in arrival order: each handler runs its synchronous part when its message is handled.
 * The channel rejects, KST_RUNTIME_OPERATION_FAILED, a reply an ordered handler awaits from its peer.
 */
import type {
  BoundaryChannelV1,
  BoundaryPostHandlerV1,
  BoundaryRequestHandlerV1,
} from "./boundary-channel.js";

type LeafV1 =
  | { readonly kind: "request"; readonly ordered: boolean; readonly named?: true }
  | { readonly kind: "post"; readonly ordered: boolean }
  | { readonly kind: "data" };

export interface PortTableV1 {
  readonly [member: string]: LeafV1 | PortTableV1;
}

/** Answers at once: ordered. */
const settles = { kind: "request", ordered: true } as const;
/** Awaits: not ordered. */
const awaits = { kind: "request", ordered: false } as const;
/** Awaits, and its first argument names the member. */
const awaitsNamed = { kind: "request", ordered: false, named: true } as const;
const post = { kind: "post", ordered: true } as const;
const data = { kind: "data" } as const;

/**
 * `AuthoringPortsV1` as authoring answers it. Not in the table: `events` (channel events),
 * `portsWired` and `controlMembers` (one-shot posts), `fence` (both ends).
 */
export const AUTHORING_PORTS_V1 = {
  requests: {
    // Generate, repair and retry reach the runner's `start()`, which waits on a freeze serving's
    // `runs.end` reply thaws; restart and reset await `runs.end`; history commands await the
    // promotion ack (G13).
    route: awaits,
    control: awaitsNamed,
    // The program requests; `cancelStartedBy` awaits `abortTurn`.
    program: awaitsNamed,
  },
  checkAttachments: awaits,
  locateStatement: awaits,
  acceptedCollections: awaits,
  // Awaits each host child's answer.
  resources: awaits,
  emitActivity: post,
  servedRefused: post,
} as const satisfies PortTableV1;

/** `HelmAuthoringPortsV1` as authoring answers it, sent at `startHelm`. */
export const HELM_PORTS_V1 = {
  attachment: { attachConversation: awaits, releaseAgent: awaits },
  writerHolds: { begin: awaits, end: awaits },
  createdPrograms: awaits,
  programs: { conversation: awaits, link: awaits, exists: awaits },
  programRuns: {
    cancel: settles,
    ended: awaits,
    // `begin` and `end` are handled in arrival order: `end` ends the claim `begin` made.
    turns: { begin: settles, end: post },
  },
  listSource: awaits,
  questions: { reply: settles, abortConversation: post },
  confirmOperation: awaits,
  previewQuestions: { answer: settles },
  programCurrent: awaits,
  latestAcceptedRevision: settles,
  // A restore awaits its delivery.
  replayReset: {
    check: awaits,
    emptyEnvironment: awaits,
    emptyDatabase: awaits,
    restoreOpening: awaits,
    serveLatest: awaits,
  },
  draftOnly: { begin: settles, end: post },
  classifierProgramContext: awaits,
  // Opens and reads a catalog session or the source target host.
  classifier: awaitsNamed,
} as const satisfies PortTableV1;

/**
 * `ServingPortsV1` as serving answers it. Not in the table: `startHelm` (it exposes the Helm
 * ports first), `fence`, `onPeerFailure`.
 */
export const SERVING_PORTS_V1 = {
  attachmentPageStatus: awaits,
  // Not ordered by B3d's rule, though Helm answers it at once.
  askPreview: awaits,
  resolvePreview: post,
  previewTypeErrors: post,
  conversationForAttachment: settles,
  readPageContext: settles,
  // Reads the conversation's session file.
  attachmentFiles: awaits,
  attachmentBytes: awaits,
  // Waits for the pages' render reports: an ordered handler would hold serving's queue.
  renderEvidence: awaits,
  // Waits for the sender's tab to answer: an ordered handler would hold serving's queue.
  appRequest: awaits,
  providerClaims: awaits,
  classifier: { configuration: data, helpersEnabled: awaits, ask: awaits },
  runs: { end: settles, turnsEnded: awaits },
  lifecycle: { requireReset: awaits, request: post },
  // `hold` can reach authoring's attach request, `classifierTurn` its classifier requests;
  // `turnsIdle` and `awaitClassifierReply` wait on Pi and the user.
  programChild: awaitsNamed,
  // A store's open waits on its Worker; a stop on its close.
  databaseStore: awaitsNamed,
  listen: awaits,
  publishControl: post,
  controlServer: awaits,
  closeHelm: awaits,
  closeControl: awaits,
  closeListener: awaits,
} as const satisfies PortTableV1;

/** A call's arguments as they cross; an `AbortSignal` argument travels as the request's signal. */
interface CrossedArgsV1 {
  readonly args: readonly unknown[];
  readonly signalAt?: number;
}

function crossArgs(args: readonly unknown[]): {
  readonly value: CrossedArgsV1;
  readonly signal?: AbortSignal;
} {
  const at = args.findIndex((arg) => arg instanceof AbortSignal);
  if (at < 0) return { value: { args } };
  if (args.slice(at + 1).some((arg) => arg instanceof AbortSignal))
    throw new TypeError("a boundary request carries at most one AbortSignal");
  const sent = [...args];
  sent[at] = null;
  return { value: { args: sent, signalAt: at }, signal: args[at] as AbortSignal };
}

function receivedArgs(value: unknown, signal?: AbortSignal): unknown[] {
  const crossed = value as CrossedArgsV1;
  const args = [...crossed.args];
  if (crossed.signalAt !== undefined) args[crossed.signalAt] = signal;
  return args;
}

const isLeaf = (entry: LeafV1 | PortTableV1): entry is LeafV1 => typeof entry.kind === "string";

/**
 * A request's reply as it crosses, by member path: `member` is a named request's member, else "".
 * The exposing end encodes the value its handler answered; the proxy decodes the value it received.
 */
export type ReplyCodecsV1 = Readonly<Record<string, (member: string, value: unknown) => unknown>>;

/** An end's handlers, filled as its ports are exposed. */
export interface BoundaryHandlersV1 {
  readonly requests: Record<string, BoundaryRequestHandlerV1>;
  readonly posts: Record<string, BoundaryPostHandlerV1>;
}

/**
 * Registers each member of `table` that `target` has as a handler under `prefix`, and answers the
 * paths registered: the proxy on the other end builds exactly those.
 */
export function exposePortsV1(
  table: PortTableV1,
  target: object | undefined,
  prefix: string,
  handlers: BoundaryHandlersV1,
  encode: ReplyCodecsV1 = {},
): string[] {
  const exposed: string[] = [];
  for (const [key, entry] of Object.entries(table)) {
    const path = `${prefix}.${key}`;
    const value: unknown = target === undefined ? undefined : Reflect.get(target, key);
    if (!isLeaf(entry)) {
      if (value !== undefined && value !== null)
        exposed.push(...exposePortsV1(entry, value as object, path, handlers, encode));
      continue;
    }
    if (entry.kind === "data" || typeof value !== "function") continue;
    const call = (value as (...args: unknown[]) => unknown).bind(target);
    const codec = encode[path];
    if (entry.kind === "request")
      handlers.requests[path] = {
        ordered: entry.ordered,
        handle:
          codec === undefined
            ? (_member, crossed, signal) => call(...receivedArgs(crossed, signal))
            : async (member, crossed, signal) =>
                codec(member, await call(...receivedArgs(crossed, signal))),
      };
    else
      handlers.posts[path] = {
        ordered: entry.ordered,
        handle: (_member, crossed) => call(...receivedArgs(crossed)),
      };
    exposed.push(path);
  }
  return exposed;
}

/**
 * The proxy of `table` under `prefix` over `channel`: each member `exposed` names, and each data
 * member from `values` by path. A sub-table with no such member is absent, as an optional port.
 */
export function proxyPortsV1(
  table: PortTableV1,
  channel: BoundaryChannelV1,
  prefix: string,
  exposed: ReadonlySet<string>,
  values: Readonly<Record<string, unknown>> = {},
  decode: ReplyCodecsV1 = {},
): Record<string, unknown> | undefined {
  const proxy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(table)) {
    const path = `${prefix}.${key}`;
    if (!isLeaf(entry)) {
      const nested = proxyPortsV1(entry, channel, path, exposed, values, decode);
      if (nested !== undefined) proxy[key] = nested;
    } else if (entry.kind === "data") {
      if (path in values) proxy[key] = values[path];
    } else if (exposed.has(path)) {
      const named = entry.kind === "request" && entry.named === true;
      const codec = decode[path];
      proxy[key] =
        entry.kind === "request"
          ? (...args: unknown[]) => {
              const { value, signal } = crossArgs(args);
              const member = named && typeof args[0] === "string" ? args[0] : "";
              const reply = channel.request(
                path,
                member,
                value,
                signal === undefined ? {} : { signal },
              );
              return codec === undefined ? reply : reply.then((answer) => codec(member, answer));
            }
          : (...args: unknown[]) => channel.post(path, "", crossArgs(args).value);
    }
  }
  return Object.keys(proxy).length === 0 ? undefined : Object.freeze(proxy);
}

/** The data members of `table` that `target` holds, by path. */
export function portDataV1(
  table: PortTableV1,
  target: object | undefined,
  prefix: string,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(table)) {
    const value: unknown = target === undefined ? undefined : Reflect.get(target, key);
    if (!isLeaf(entry)) {
      if (value !== undefined && value !== null)
        Object.assign(values, portDataV1(entry, value as object, `${prefix}.${key}`));
    } else if (entry.kind === "data" && value !== undefined) values[`${prefix}.${key}`] = value;
  }
  return values;
}
