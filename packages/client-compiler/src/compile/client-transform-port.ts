import {
  ClientCompileError,
  ClientDuplicateBindingError,
  ClientHeldExportError,
  ClientReservedAttributeError,
  ClientUnboundTagError,
} from "./contracts";
import { compileDeclarationJob } from "./declaration-job";
import {
  checkMergedModuleJob,
  checkProjectedModuleJob,
  chunkIdentifiersJob,
  chunkOccupancyJob,
  chunkPartsJob,
  chunkScanJob,
  type ChunkScanV1,
} from "./merge-job";
import { workCount } from "@karst/crypto/work";

/**
 * One op: a pure function and the shape check a decoded reply of it must
 * pass. The check guards only the clone boundary; in process the function's
 * own object is returned.
 */
interface ClientTransformOpEntry<I, O> {
  readonly run: (input: I) => O;
  readonly output: (value: unknown) => boolean;
}

function clientTransformOp<I, O>(
  run: (input: I) => O,
  output: (value: unknown) => boolean,
): ClientTransformOpEntry<I, O> {
  return Object.freeze({ run, output });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Map) &&
    !(value instanceof Set)
  );
}

const isString = (value: unknown): value is string => typeof value === "string";
const isStringList = (value: unknown): boolean => Array.isArray(value) && value.every(isString);
const isList = (value: unknown, row: (item: unknown) => boolean): boolean =>
  Array.isArray(value) && value.every(row);
const isFrozenStringList = (value: unknown): boolean =>
  isStringList(value) && Object.isFrozen(value);
const isStringSet = (value: unknown): boolean => value instanceof Set && [...value].every(isString);

function isSiteObservation(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.isFrozen(value) &&
    isString(value.source) &&
    (value.siteTree === undefined || Array.isArray(value.siteTree))
  );
}

/** Shape check of a `compileDeclaration` output crossing a boundary (worker reply or snapshot). */
export function isCompiledDeclarationJobOutputV1(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !isString(value.code) ||
    !(value.map === null || isRecord(value.map)) ||
    !isStringList(value.specifiers) ||
    !isStringList(value.slotReads) ||
    !isStringList(value.environmentNames) ||
    !isSiteObservation(value.observation)
  )
    return false;
  if (
    value.sourceMapWarnings !== undefined &&
    !isList(
      value.sourceMapWarnings,
      (warning) =>
        isRecord(warning) &&
        warning.code === "KST_CLIENT_SOURCE_MAP_PARTIAL" &&
        warning.severity === "warning" &&
        isRecord(warning.params) &&
        isRecord(warning.repair),
    )
  )
    return false;
  const support = value.attachmentSupport;
  if (
    support !== undefined &&
    !(
      isRecord(support) &&
      support.revision === 2 &&
      isList(support.anchors, isRecord) &&
      isList(
        support.hosts,
        (host) =>
          isRecord(host) &&
          typeof host.host === "number" &&
          isRecord(host.site) &&
          isList(host.bindings, isRecord),
      )
    )
  ) {
    return false;
  }
  const facts = value.facts;
  if (facts === undefined) return true;
  if (
    !isRecord(facts) ||
    !isRecord(facts.sites) ||
    typeof facts.signalOriginTags !== "number" ||
    !isList(facts.authoredSiteBindings, isRecord) ||
    !isList(facts.authoredSiteAttributes, isRecord)
  ) {
    return false;
  }
  const signal = facts.signalFacts;
  return (
    isRecord(signal) &&
    isList(signal.origins, isRecord) &&
    isList(signal.links, isRecord) &&
    isList(signal.untagged, isRecord)
  );
}

function isSourceSlice(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.start === "number" &&
    typeof value.end === "number" &&
    isString(value.text)
  );
}

function isChunkParts(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.isFrozen(value) &&
    isList(
      value.imports,
      (row) =>
        isRecord(row) &&
        isString(row.specifier) &&
        isList(
          row.named,
          (named) => isRecord(named) && isString(named.imported) && isString(named.local),
        ),
    ) &&
    isList(value.scopeSlices, isSourceSlice) &&
    (value.body === undefined || isSourceSlice(value.body)) &&
    isFrozenStringList(value.events)
  );
}

function isChunkOccupancy(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.isFrozen(value) &&
    isFrozenStringList(value.moduleTop) &&
    isFrozenStringList(value.wrapTop) &&
    isStringSet(value.moduleAll) &&
    isStringSet(value.wrapAll)
  );
}

function isChunkScan(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.isFrozen(value) &&
    (value.occupancy === null || isChunkOccupancy(value.occupancy)) &&
    (value.parts === null || isChunkParts(value.parts)) &&
    (value.identifiers === null || isStringSet(value.identifiers))
  );
}

function isProjectedModuleCheck(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.kind === "checked" || value.kind === "unparsed" || value.kind === "unused-import")
  );
}

function isMergedModuleCheck(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.kind === "checked" || (value.kind === "unreferenced" && isStringList(value.locals)))
  );
}

/**
 * Pure client compile work: structured-clone data in, data out, no module
 * state read or written. An op runs identically in process and in a worker;
 * adding one is one entry here, its function and its reply shape check.
 */
const CLIENT_TRANSFORM_OPS = Object.freeze({
  compileDeclaration: clientTransformOp(compileDeclarationJob, isCompiledDeclarationJobOutputV1),
  chunkOccupancy: clientTransformOp(chunkOccupancyJob, isChunkOccupancy),
  chunkParts: clientTransformOp(chunkPartsJob, isChunkParts),
  chunkIdentifiers: clientTransformOp(chunkIdentifiersJob, isStringSet),
  chunkScan: clientTransformOp(chunkScanJob, isChunkScan),
  checkMergedModule: clientTransformOp(checkMergedModuleJob, isMergedModuleCheck),
  checkProjectedModule: clientTransformOp(checkProjectedModuleJob, isProjectedModuleCheck),
});

type ClientTransformOps = typeof CLIENT_TRANSFORM_OPS;
export type ClientTransformOp = keyof ClientTransformOps;
export type ClientTransformInput<K extends ClientTransformOp> = Parameters<
  ClientTransformOps[K]["run"]
>[0];
export type ClientTransformOutput<K extends ClientTransformOp> = ReturnType<
  ClientTransformOps[K]["run"]
>;

/** Existing worker-boundary shape checks, also used for disposable snapshots. */
export function isClientTransformOutputV1<K extends ClientTransformOp>(
  op: K,
  value: unknown,
): value is ClientTransformOutput<K> {
  return CLIENT_TRANSFORM_OPS[op].output(value);
}

export interface ClientTransformPort {
  run<K extends ClientTransformOp>(
    op: K,
    input: ClientTransformInput<K>,
  ): Promise<ClientTransformOutput<K>>;
  /**
   * Stop the worker's idle chunk scans until the returned release runs; holds nest. A port with
   * no idle scans has none.
   */
  holdIdleScans?(): () => void;
}

function runClientTransformOp<K extends ClientTransformOp>(
  op: K,
  input: ClientTransformInput<K>,
): ClientTransformOutput<K> {
  const run = CLIENT_TRANSFORM_OPS[op].run as (
    input: ClientTransformInput<K>,
  ) => ClientTransformOutput<K>;
  return run(input);
}

/** Today's functions on the calling thread; a throw rejects with the same error object. */
export const inProcessClientTransformPort: ClientTransformPort = Object.freeze({
  run<K extends ClientTransformOp>(op: K, input: ClientTransformInput<K>) {
    try {
      return Promise.resolve(runClientTransformOp(op, input));
    } catch (error) {
      return Promise.reject(error);
    }
  },
});

let currentPort: ClientTransformPort = inProcessClientTransformPort;

/** The port compile work runs through in this process. */
export function clientTransformPort(): ClientTransformPort {
  return currentPort;
}

const NO_HOLD = (): void => undefined;

/**
 * Hold the installed port's idle chunk scans while a caller sends requests one stretch after
 * another, as an emission's owners compile and link in turn. Between two stretches the worker
 * has nothing to answer, so without the hold it starts a scan there and the next request waits
 * for it. The held scans run once the last hold is released. Release it in a `finally`.
 */
export function holdClientTransformIdleScansV1(): () => void {
  return currentPort.holdIdleScans?.() ?? NO_HOLD;
}

/** Install a port for this process; the returned function restores the previous one. */
export function installClientTransformPort(port: ClientTransformPort): () => void {
  const previous = currentPort;
  currentPort = port;
  return () => {
    currentPort = previous;
  };
}

// ---------------------------------------------------------------------------
// Boundary codec. A worker receives `ClientTransformRequest` and answers with
// `ClientTransformReply`; both are plain structured-clone data. Structured
// clone drops `Object.freeze`, so each payload carries the indexes of its
// frozen objects in walk order and the receiver refreezes exactly those.
// ---------------------------------------------------------------------------

const BOUNDARY_SLOT = "<client-transform>";
/** The slot a coded fault of the boundary itself names (codec, worker pool). */
export const CLIENT_TRANSFORM_BOUNDARY_SLOT = BOUNDARY_SLOT;

export interface ClientTransformRequest {
  readonly op: string;
  readonly input: unknown;
  readonly frozen: readonly number[];
}

export interface EncodedClientTransformErrorV1 {
  readonly class:
    | "ClientCompileError"
    | "ClientUnboundTagError"
    | "ClientDuplicateBindingError"
    | "ClientHeldExportError"
    | "ClientReservedAttributeError"
    | "Error";
  readonly name: string;
  readonly message: string;
  /** Coded fields; present for the ClientCompileError family only. */
  readonly coded?: Readonly<{
    code: string;
    fault: string;
    slot: string;
    phase: string;
    params: unknown;
    repair: unknown;
  }>;
  readonly cause?: Readonly<{ name: string; message: string }>;
}

export type ClientTransformReply =
  | Readonly<{ ok: true; op: ClientTransformOp; output: unknown; frozen: readonly number[] }>
  | Readonly<{ ok: false; error: EncodedClientTransformErrorV1 }>;

function boundaryFault(message: string): ClientCompileError {
  return new ClientCompileError(BOUNDARY_SLOT, "transform", message);
}

function isPlainPrototype(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return (
    prototype === Object.prototype ||
    prototype === null ||
    prototype === Array.prototype ||
    prototype === Map.prototype ||
    prototype === Set.prototype ||
    ArrayBuffer.isView(value)
  );
}

/**
 * Visit each object of a value graph once, depth first, in an order a
 * structured clone preserves: own enumerable keys, then Map and Set entries.
 * Anything a clone would drop or change is refused with its path.
 */
function walkCloneGraph(root: unknown, label: string, visit: (value: object) => void): void {
  const seen = new Set<object>();
  // Path segments of the current value; joined only when a refusal names it.
  const trail: string[] = ["<root>"];
  const refuse = (what: string): never => {
    throw boundaryFault(`${label} is not structured-clone data at ${trail.join(".")}: ${what}`);
  };
  const step = (value: unknown, segment: string | undefined): void => {
    if (segment !== undefined) trail.push(segment);
    if (typeof value === "function" || typeof value === "symbol") refuse(typeof value);
    if (value !== null && typeof value === "object" && !seen.has(value)) {
      if (!isPlainPrototype(value)) refuse("class instance");
      seen.add(value);
      visit(value);
      if (ArrayBuffer.isView(value)) {
        // No members to visit.
      } else if (value instanceof Map) {
        let index = 0;
        for (const [key, item] of value) {
          step(key, `<key ${index}>`);
          step(item, `<value ${index}>`);
          index += 1;
        }
      } else if (value instanceof Set) {
        let index = 0;
        for (const item of value) step(item, `<item ${index++}>`);
      } else {
        for (const key of Object.keys(value)) step((value as Record<string, unknown>)[key], key);
      }
    }
    if (segment !== undefined) trail.pop();
  };
  step(root, undefined);
}

function frozenIndexesOf(value: unknown, label: string): number[] {
  const frozen: number[] = [];
  let index = 0;
  walkCloneGraph(value, label, (object) => {
    if (Object.isFrozen(object)) frozen.push(index);
    index += 1;
  });
  return frozen;
}

function refreeze(value: unknown, frozen: unknown, label: string): void {
  if (!Array.isArray(frozen)) throw boundaryFault(`${label} has no frozen-object index list`);
  let index = 0;
  let next = 0;
  walkCloneGraph(value, label, (object) => {
    if (frozen[next] === index) {
      Object.freeze(object);
      next += 1;
    }
    index += 1;
  });
  if (next !== frozen.length)
    throw boundaryFault(`${label} frozen-object indexes do not match its graph`);
}

/** Caller side: a request carrying only data, or a coded refusal naming what is not data. */
export function encodeClientTransformRequest<K extends ClientTransformOp>(
  op: K,
  input: ClientTransformInput<K>,
): ClientTransformRequest {
  return { op, input, frozen: frozenIndexesOf(input, `client transform ${op} input`) };
}

const CODED_ERROR_CLASSES = new Map<object, EncodedClientTransformErrorV1["class"]>([
  [ClientCompileError.prototype, "ClientCompileError"],
  [ClientUnboundTagError.prototype, "ClientUnboundTagError"],
  [ClientDuplicateBindingError.prototype, "ClientDuplicateBindingError"],
  [ClientHeldExportError.prototype, "ClientHeldExportError"],
  [ClientReservedAttributeError.prototype, "ClientReservedAttributeError"],
]);

/**
 * A thrown value as plain data. The coded classes keep their class and
 * fields; any other ClientCompileError subclass cannot be rebuilt as itself,
 * so it crosses as a boundary fault naming the class, never as its base.
 */
export function encodeClientTransformError(error: unknown): EncodedClientTransformErrorV1 {
  if (
    error instanceof ClientCompileError &&
    !CODED_ERROR_CLASSES.has(Object.getPrototypeOf(error))
  ) {
    return encodeClientTransformError(
      boundaryFault(
        `client transform cannot carry ${error.constructor.name} (${error.code}): ${error.message}`,
      ),
    );
  }
  if (!(error instanceof Error)) {
    return { class: "Error", name: "Error", message: String(error) };
  }
  const cause =
    "cause" in error && error.cause !== undefined
      ? error.cause instanceof Error
        ? { name: error.cause.name, message: error.cause.message }
        : // oxlint-disable-next-line typescript/no-base-to-string -- String() is total; JSON.stringify can throw on this never-throw path
          { name: "Error", message: String(error.cause) }
      : undefined;
  const base = {
    name: error.name,
    message: error.message,
    ...(cause === undefined ? {} : { cause }),
  };
  if (!(error instanceof ClientCompileError)) return { class: "Error", ...base };
  return {
    class: CODED_ERROR_CLASSES.get(Object.getPrototypeOf(error))!,
    ...base,
    coded: {
      code: error.code,
      fault: error.fault,
      slot: error.slot,
      phase: error.phase,
      params: JSON.parse(JSON.stringify(error.params)),
      repair: JSON.parse(JSON.stringify(error.repair)),
    },
  };
}

/** Worker side: validate, run, and answer with data. Never throws. */
export function handleClientTransformRequest(message: unknown): ClientTransformReply {
  try {
    if (!isRecord(message) || typeof message.op !== "string") {
      throw boundaryFault("client transform request is malformed");
    }
    const op = message.op;
    if (!Object.hasOwn(CLIENT_TRANSFORM_OPS, op)) {
      throw boundaryFault(`unknown client transform op ${JSON.stringify(op)}`);
    }
    refreeze(message.input, message.frozen, `client transform ${op} input`);
    const output = runClientTransformOp(
      op as ClientTransformOp,
      message.input as ClientTransformInput<ClientTransformOp>,
    );
    return {
      ok: true,
      op: op as ClientTransformOp,
      output,
      frozen: frozenIndexesOf(output, `client transform ${op} output`),
    };
  } catch (error) {
    return { ok: false, error: encodeClientTransformError(error) };
  }
}

/**
 * Worker to caller, unrequested: the scan (`chunkScanJob`) of the chunk the compile request `id`
 * returned. The caller already holds that chunk's text from the reply, so the text is not sent.
 */
export interface ClientTransformChunkScanMessageV1 {
  readonly id: number;
  readonly scan: unknown;
  readonly frozen: readonly number[];
}

/**
 * The most compiled chunks waiting for an idle scan; an older one is dropped. A held emission
 * queues all its compiles (a warm ESM prefix at 64 pages: 17 under CSR, about 30 under SSR).
 */
const IDLE_SCANS_QUEUED_LIMIT = 64;

/**
 * Worker side of idle chunk scans. A compile's reply is sent first; its chunk then waits here and
 * is scanned only when the worker has no request to answer (`next`, called from `setImmediate`
 * after the queued requests are drained) and no caller holds the scans (`hold`, from the pool's
 * `holdIdleScans`), one chunk per turn. The scan goes to the caller as its own message, where the
 * link that merges the chunk reads it instead of sending a `chunkScan` job.
 * A `chunkScan` request for a queued chunk drops it from the queue, since the caller then scans it
 * itself. A scan that throws is dropped (`next` returns `undefined`), and the caller scans that
 * chunk itself. A request sent while an idle scan ran waited for the rest of it; `handle` counts
 * those requests and their wait from the send time the caller stamps (`sentAt`, epoch ms).
 */
export function createClientTransformIdleScansV1(
  options: {
    readonly now?: () => number;
    readonly scan?: (code: string) => ChunkScanV1;
  } = {},
): {
  handle(message: unknown, id: number, sentAt?: number): ClientTransformReply;
  hold(held: boolean): void;
  next(): ClientTransformChunkScanMessageV1 | undefined;
  /** A chunk waits and no hold stops its scan. */
  readonly pending: () => boolean;
} {
  const now = options.now ?? (() => performance.timeOrigin + performance.now());
  const scanChunk = options.scan ?? ((code) => chunkScanJob({ code, filename: "chunk-0.js" }));
  const queued: { readonly id: number; readonly code: string }[] = [];
  let lastScan: { readonly start: number; readonly end: number } | undefined;
  let held = false;
  return {
    handle(message, id, sentAt) {
      if (
        lastScan !== undefined &&
        sentAt !== undefined &&
        sentAt > lastScan.start &&
        sentAt < lastScan.end
      ) {
        workCount("client-transform.idle-scan.delayed-jobs");
        workCount("client-transform.idle-scan.delayed-ms", lastScan.end - sentAt);
      }
      if (isRecord(message) && message.op === "chunkScan" && isRecord(message.input)) {
        const scanned = message.input.code;
        const index = queued.findIndex((entry) => entry.code === scanned);
        if (index >= 0) queued.splice(index, 1);
      }
      const reply = handleClientTransformRequest(message);
      if (reply.ok && reply.op === "compileDeclaration") {
        const { code } = reply.output as { readonly code: string };
        if (!queued.some((entry) => entry.code === code)) queued.push({ id, code });
        if (queued.length > IDLE_SCANS_QUEUED_LIMIT) queued.shift();
      }
      return reply;
    },
    hold(value) {
      held = value;
    },
    next() {
      if (held) return undefined;
      const entry = queued.shift();
      if (entry === undefined) return undefined;
      const start = now();
      try {
        const scan = scanChunk(entry.code);
        const frozen = frozenIndexesOf(scan, "client transform idle scan");
        workCount("client-transform.idle-scan.scanned");
        return { id: entry.id, scan, frozen };
      } catch {
        workCount("client-transform.idle-scan.failed");
        return undefined;
      } finally {
        lastScan = { start, end: now() };
      }
    },
    pending: () => !held && queued.length > 0,
  };
}

/** Caller side: an idle scan message as its compile request id and scan, or a boundary fault. */
export function decodeClientTransformChunkScanV1(message: unknown): {
  readonly id: number;
  readonly scan: ChunkScanV1;
} {
  if (!isRecord(message) || typeof message.id !== "number") {
    throw boundaryFault("client transform idle scan message is malformed");
  }
  refreeze(message.scan, message.frozen, "client transform idle scan");
  if (!isChunkScan(message.scan)) {
    throw boundaryFault("client transform idle scan has an unexpected shape");
  }
  return { id: message.id, scan: message.scan as ChunkScanV1 };
}

function decodeError(encoded: unknown): Error {
  if (
    !isRecord(encoded) ||
    typeof encoded.name !== "string" ||
    typeof encoded.message !== "string"
  ) {
    return boundaryFault("client transform error reply is malformed");
  }
  const cause = encoded.cause;
  if (
    cause !== undefined &&
    (!isRecord(cause) || typeof cause.name !== "string" || typeof cause.message !== "string")
  ) {
    return boundaryFault("client transform error cause is malformed");
  }
  let error: Error;
  if (encoded.class === "Error") {
    error = new Error(encoded.message);
  } else {
    const coded = encoded.coded;
    if (
      !isRecord(coded) ||
      typeof coded.code !== "string" ||
      typeof coded.fault !== "string" ||
      typeof coded.slot !== "string" ||
      typeof coded.phase !== "string" ||
      !isRecord(coded.params) ||
      !isRecord(coded.repair)
    ) {
      return boundaryFault("client transform coded error reply is malformed");
    }
    const repairParams = isRecord(coded.repair.params) ? coded.repair.params : {};
    if (encoded.class === "ClientUnboundTagError" && typeof repairParams.tag === "string") {
      error = new ClientUnboundTagError(coded.slot, repairParams.tag);
    } else if (
      encoded.class === "ClientDuplicateBindingError" &&
      typeof repairParams.path === "string" &&
      typeof repairParams.name === "string"
    ) {
      error = new ClientDuplicateBindingError(repairParams.path, repairParams.name);
    } else if (
      encoded.class === "ClientHeldExportError" &&
      typeof repairParams.specifier === "string" &&
      typeof repairParams.name === "string" &&
      Array.isArray(repairParams.exports) &&
      repairParams.exports.every((exported) => typeof exported === "string")
    ) {
      error = new ClientHeldExportError(
        coded.slot,
        repairParams.specifier,
        repairParams.name,
        repairParams.exports,
      );
    } else if (
      encoded.class === "ClientReservedAttributeError" &&
      (repairParams.name === "data-tro" || repairParams.name === "data-tro-table")
    ) {
      error = new ClientReservedAttributeError(coded.slot, repairParams.name);
    } else if (encoded.class === "ClientCompileError") {
      error = new ClientCompileError(coded.slot, coded.phase as ClientCompileError["phase"], "");
    } else {
      return boundaryFault("client transform coded error reply names no known class");
    }
    // The constructor rebuilt each field; keep its object unless the wire says otherwise.
    const target = error as unknown as Record<string, unknown>;
    for (const key of ["code", "fault", "slot", "phase", "params", "repair"] as const) {
      if (JSON.stringify(target[key]) !== JSON.stringify(coded[key])) target[key] = coded[key];
    }
  }
  error.name = encoded.name;
  error.message = encoded.message;
  if (isRecord(cause)) {
    const rebuilt = new Error(cause.message as string);
    rebuilt.name = cause.name as string;
    Object.defineProperty(error, "cause", {
      value: rebuilt,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
  return error;
}

/**
 * Caller side: the op's output with its original freezing, or the rebuilt
 * error thrown. The output must pass its op's shape check; a caller that
 * knows the op it asked for passes it, and a reply for another op is refused.
 */
export function decodeClientTransformReply(reply: unknown, expected?: ClientTransformOp): unknown {
  if (!isRecord(reply) || typeof reply.ok !== "boolean") {
    throw boundaryFault("client transform reply is malformed");
  }
  if (!reply.ok) throw decodeError(reply.error);
  const op = reply.op;
  if (typeof op !== "string" || !Object.hasOwn(CLIENT_TRANSFORM_OPS, op)) {
    throw boundaryFault("client transform reply names no known op");
  }
  if (expected !== undefined && op !== expected) {
    throw boundaryFault(`client transform reply for ${op} answers a ${expected} request`);
  }
  if (!("output" in reply)) throw boundaryFault("client transform reply has no output");
  refreeze(reply.output, reply.frozen, `client transform ${op} output`);
  if (!CLIENT_TRANSFORM_OPS[op as ClientTransformOp].output(reply.output)) {
    throw boundaryFault(`client transform ${op} reply has an unexpected output shape`);
  }
  return reply.output;
}

/**
 * Every request and reply crosses `structuredClone` and the codec, exactly
 * as it would cross a worker boundary. Tests and differential checks only.
 */
export const structuredCloneClientTransformPort: ClientTransformPort = Object.freeze({
  run<K extends ClientTransformOp>(op: K, input: ClientTransformInput<K>) {
    return new Promise<ClientTransformOutput<K>>((resolve) => {
      const request = structuredClone(encodeClientTransformRequest(op, input));
      const reply = structuredClone(handleClientTransformRequest(request));
      resolve(decodeClientTransformReply(reply, op) as ClientTransformOutput<K>);
    });
  },
});
