/**
 * Host half of HTTP entry dispatch: method-table matching for the
 * selected image, the request a handler receives, and the handler's database transactions. `host.ts` owns the dispatch placement and the response.
 */
import { AsyncResource } from "node:async_hooks";

import { constantTimeEqual } from "@karst/crypto";
import { fileRouteHttpMatcherV1, type FileRouteHttpLookupV1 } from "@karst/nf-transform";

import type { HttpEntryTableV1, HttpEntryV1, RouteEntry } from "./artifact.js";
import type { DatabaseOperationSavepoint } from "./database-port.js";
import type { HostRequestHeaders } from "./http-exchange.js";
import {
  HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_HEADER,
  httpEntryPublicOriginCredentialV1,
  isKarstPrivateHeader,
} from "./http-entry-protocol.js";
import { scanAnonymousSurface, type AnonymousSurfaceScan } from "./local-anonymous-perimeter.js";
import type { AuthorizedModulePacket, ModuleDatabaseQueryCall } from "./module-database.js";

const MATCHERS = new WeakMap<
  HttpEntryTableV1,
  (pathname: string, method: string) => FileRouteHttpLookupV1<HttpEntryV1>
>();
const ROUTES = new WeakMap<HttpEntryV1, RouteEntry>();

/** The selected image's entry for one request. The matcher is built once per admitted table. */
export function matchHttpEntry(
  table: HttpEntryTableV1,
  pathname: string,
  method: string,
): FileRouteHttpLookupV1<HttpEntryV1> {
  let matcher = MATCHERS.get(table);
  if (matcher === undefined) {
    matcher = fileRouteHttpMatcherV1(table.entries);
    MATCHERS.set(table, matcher);
  }
  return matcher(pathname, method);
}

/**
 * The entry's authority as a module route: the shape database authorization and capability
 * narrowing read. It is never registered as a server-function route.
 */
export function httpEntryRoute(entry: HttpEntryV1): RouteEntry {
  let route = ROUTES.get(entry);
  if (route === undefined) {
    route = Object.freeze({
      path: `${entry.file}#${entry.export}`,
      handler: Object.freeze({
        kind: "module" as const,
        module: entry.binding.module,
        export: entry.binding.export,
        id: entry.entryId,
      }),
      envelope: entry.binding.envelope,
      capabilityImports: entry.binding.capabilityImports,
    });
    ROUTES.set(entry, route);
  }
  return route;
}

/**
 * A GET or HEAD a browser sends for a document: without a match it gets the document, not the
 * coded 404. `Sec-Fetch-Dest` decides when present; otherwise an `Accept` naming HTML does.
 */
export function isDocumentNavigation(method: string, headers: HostRequestHeaders): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  const destination = headers["sec-fetch-dest"];
  if (destination !== undefined) return destination === "document";
  return (headers.accept ?? "").includes("text/html");
}

/**
 * The public origin the project gateway forwarded the request from, when it sent one.
 * Its credential is an HMAC of the origin keyed on the host token, so only the gateway
 * can name it. A request without the header was not forwarded by a gateway and keeps its Host
 * origin. A header the credential does not prove, or one that names no origin, refuses as a Host
 * that names no URL does (`host-header-invalid`, user fault).
 */
export function httpEntryPublicOrigin(
  headers: HostRequestHeaders,
  secret: string,
): string | undefined {
  const origin = headers[HTTP_ENTRY_PUBLIC_ORIGIN_HEADER];
  const credential = headers[HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER];
  if (origin === undefined && credential === undefined) return undefined;
  const refused = () =>
    Object.assign(new Error("forwarded public origin is not proven by the gateway"), {
      code: "host-header-invalid" as const,
      fault: "user" as const,
    });
  if (origin === undefined || credential === undefined || secret === "") throw refused();
  const got = Buffer.from(credential, "utf8");
  const want = Buffer.from(httpEntryPublicOriginCredentialV1(secret, origin), "utf8");
  if (!constantTimeEqual(got, want)) throw refused();
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw refused();
  }
  if (parsed.origin !== origin) throw refused();
  return origin;
}

/**
 * The headers a handler receives: all of the request's, including its own `authorization`,
 * `cookie` and `x-api-key`, except every Karst-private `x-karst-*` header (the platform
 * identity header, the author activation header and the gateway's forward carriers among them).
 * Behind the gateway (`forwarded`), see {@link publicOriginHeader}.
 */
export function httpEntryRequestHeaders(
  headers: HostRequestHeaders,
  forwarded?: { readonly publicOrigin: string; readonly internalOrigin: string },
): readonly (readonly [string, string])[] {
  const pairs: [string, string][] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || isKarstPrivateHeader(name)) continue;
    pairs.push([
      name,
      forwarded === undefined ? value : publicOriginHeader(name, value, forwarded),
    ]);
  }
  return pairs;
}

/**
 * A request header behind the gateway: `host`, a present `origin` and a same-origin `referer`
 * name the public origin instead of the host's internal one, so they agree with the request URL.
 */
export function publicOriginHeader(
  name: string,
  value: string,
  forwarded: { readonly publicOrigin: string; readonly internalOrigin: string },
): string {
  if (name === "host") return new URL(forwarded.publicOrigin).host;
  if (name === "origin" && value === forwarded.internalOrigin) return forwarded.publicOrigin;
  if (name === "referer" && value.startsWith(`${forwarded.internalOrigin}/`)) {
    return `${forwarded.publicOrigin}${value.slice(forwarded.internalOrigin.length)}`;
  }
  return value;
}

/** A handler's response headers without the Karst-private names gateway and host trust. */
export function httpEntryResponseHeaders(
  headers: readonly (readonly [string, string])[],
): readonly (readonly [string, string])[] {
  return headers.some(([name]) => isKarstPrivateHeader(name))
    ? headers.filter(([name]) => !isKarstPrivateHeader(name))
    : headers;
}

export interface HttpEntryFaultDetail {
  readonly method: string;
  readonly path: string;
}

const HOST_FAULTS = new WeakSet<object>();

function coded(
  code: string,
  repairId: string,
  message: string,
  params: Readonly<Record<string, string | number | boolean>>,
) {
  const error = Object.assign(new Error(message), {
    code,
    fault: "user" as const,
    repair: Object.freeze({ id: repairId, params: Object.freeze(params) }),
  });
  HOST_FAULTS.add(error);
  return error;
}

/**
 * The repair of an HTTP entry fault: the host's own, or, for a Worker refusal, one rebuilt from
 * the entry the host dispatched. Worker-supplied repair params are never copied.
 */
export function httpEntryFaultRepair(
  error: unknown,
  entry: HttpEntryV1,
  method: string,
  workerRefusal: boolean,
): unknown {
  if (typeof error !== "object" || error === null) return undefined;
  if (HOST_FAULTS.has(error)) return (error as { readonly repair: unknown }).repair;
  const code = (error as { readonly code?: unknown }).code;
  if (
    !workerRefusal ||
    (code !== "KST_HTTP_RESPONSE_MISSING" &&
      code !== "KST_CAPABILITY_USED_AFTER_RETURN" &&
      code !== "KST_HTTP_STREAM_FAILED")
  )
    return undefined;
  const params = { method, path: entry.path, file: entry.file, export: entry.export };
  if (code === "KST_HTTP_STREAM_FAILED") {
    // The one Worker-supplied field kept is the closed reason, checked against its vocabulary.
    const reason = (
      error as { readonly repair?: { readonly params?: { readonly reason?: unknown } } }
    ).repair?.params?.reason;
    return Object.freeze({
      id: "http-stream-failed",
      params: Object.freeze({
        ...params,
        reason: reason === "not-bytes" ? "not-bytes" : "source-failed",
      }),
    });
  }
  return Object.freeze({
    id: code === "KST_HTTP_RESPONSE_MISSING" ? "http-response-missing" : "http-capability-lifetime",
    params: Object.freeze(params),
  });
}

/**
 * The anonymous secret scan of one HTTP entry response. `head` scans the
 * headers and the body bytes that crossed with them; the host runs it before the handler's
 * transaction commits, so a refused head of a whole-handler entry commits nothing. An immediate
 * entry's operations committed as they ran: the scan still refuses the response, and those writes
 * stay. `chunk` scans each later chunk as it passes, decoded
 * as one UTF-8 stream and together with the text of the chunk before it, so a match that spans one
 * chunk boundary is found; a match longer than one chunk can be missed. A hit in a chunk comes
 * after the commit: the host cuts the stream, and the committed writes stay committed.
 * FILE / COMMENT (security-finding-triage): bytes before a later-chunk hit have already left, and a
 * match spread over three chunks is missed. The scan is a detector on the anonymous surface, not
 * confinement; reassess here before external users.
 */
export interface HttpEntrySecretScanner {
  head(headers: readonly (readonly [string, string])[], body: Uint8Array): AnonymousSurfaceScan;
  chunk(body: Uint8Array): AnonymousSurfaceScan;
}

export function httpEntrySecretScanner(): HttpEntrySecretScanner {
  const decoder = new TextDecoder();
  let previous = "";
  const scanText = (bytes: Uint8Array): AnonymousSurfaceScan => {
    const text = decoder.decode(bytes, { stream: true });
    const scanned = scanAnonymousSurface({ text: previous + text, field: "diagnostic-payload" });
    previous = text;
    return scanned;
  };
  return {
    head(headers, body) {
      const scanned: Record<string, string[]> = {};
      for (const [name, value] of headers) (scanned[name] ??= []).push(value);
      return scanText(body) ?? scanAnonymousSurface({ headers: scanned });
    },
    chunk: scanText,
  };
}

/** KST_HTTP_ROUTE_NOT_FOUND: no entry serves the request path, or none serves its method. */
export function httpRouteNotFound(
  method: string,
  path: string,
  reason: "no-route" | "method" | "page",
) {
  return coded(
    "KST_HTTP_ROUTE_NOT_FOUND",
    "http-route-not-found",
    reason === "method"
      ? `no HTTP entry serves ${method} ${path}`
      : reason === "page"
        ? `the GET handler at ${path} returned undefined; the request falls through to its file's page`
        : `no HTTP entry matches ${path}`,
    { method, path, reason },
  );
}

/** KST_HTTP_BODY_TOO_LARGE: the buffered request body exceeds the limit. */
export function httpBodyTooLarge(limitBytes: number) {
  return coded(
    "KST_HTTP_BODY_TOO_LARGE",
    "http-body-too-large",
    `HTTP entry request body exceeds the ${limitBytes}-byte limit`,
    { limitBytes },
  );
}

/**
 * The stream fault a host reports when a handler's body ends badly after its head was sent:
 * the connection is cut and the diagnostic names the request and image,
 * never body bytes. What the handler committed stays committed.
 */
export interface HttpEntryStreamFault {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: unknown;
  readonly imageId: string;
  readonly method: string;
  readonly path: string;
  readonly file: string;
  readonly export: string;
}

/** KST_CAPABILITY_USED_AFTER_RETURN: a Karst capability was used after the handler returned. */
export function httpCapabilityLifetime(entry: HttpEntryV1) {
  return coded(
    "KST_CAPABILITY_USED_AFTER_RETURN",
    "http-capability-lifetime",
    `HTTP handler ${entry.file}#${entry.export} used a Karst capability after it returned`,
    { method: entry.method, path: entry.path, file: entry.file, export: entry.export },
  );
}

/**
 * KST_REQUEST_TRANSACTION_ABORTED: a handler's statement failed outside a collection operation's savepoint and the
 * handler caught it, so PostgreSQL aborted the transaction. Same code and repair as the export.
 */
export function httpRequestTransactionAborted(method: string, entry: HttpEntryV1) {
  return coded(
    "KST_REQUEST_TRANSACTION_ABORTED",
    "isolate-failed-statement",
    "KST_REQUEST_TRANSACTION_ABORTED: request-transaction-aborted",
    {
      method,
      path: entry.path,
    },
  );
}

/**
 * One handler's database use. {@link lazyHttpEntryTransaction} is its one transaction, begun by
 * its first database statement: a handler that never uses the database opens none. The first
 * statement starts the owner's transaction and stages the module query inside it; later statements
 * reuse it. `commit` ends it after the handler returned and its calls settled; `rollback` ends it
 * after a failure. Either one settles the transaction: a later statement refuses with `lifetime()`.
 * HTTP entries, module routes and program entries share it.
 *
 * Statements arrive from the Worker message handler, outside the transaction callback; the
 * staged query and its savepoints are bound to the callback's async context, as the server
 * function path binds its query at the transaction boundary.
 */
export interface HttpEntryTransaction {
  readonly databaseQuery: ModuleDatabaseQueryCall;
  /** Whether a statement began a transaction. */
  readonly begun: () => boolean;
  readonly commit: () => Promise<void>;
  readonly rollback: (reason: unknown) => Promise<void>;
}

interface HttpEntryTransactionInput<T> {
  /** Runs `body` inside one owner transaction; COMMIT follows its return, ROLLBACK its throw. */
  readonly begin: (body: (transaction: T) => Promise<void>) => Promise<void>;
  /** The staged module query of the open transaction. */
  readonly stage: (transaction: T) => ModuleDatabaseQueryCall;
  readonly lifetime: () => Error;
}

/**
 * One owner transaction held open across Worker messages. It begins now; `ready` resolves with its
 * staged query bound to the transaction callback's async context, and `end` or `abandon` settles it.
 */
function heldTransaction<T>(input: HttpEntryTransactionInput<T>): {
  readonly ready: Promise<ModuleDatabaseQueryCall>;
  readonly staged: () => ModuleDatabaseQueryCall | undefined;
  /** COMMIT; a failed COMMIT rejects. */
  readonly end: () => Promise<void>;
  /** ROLLBACK; `outcome` observes what the owner answered. */
  readonly abandon: (reason: unknown) => { readonly outcome: Promise<void> };
  /** Host work inside this transaction, bound to its callback's async context. */
  readonly within: <R>(work: (transaction: T) => Promise<R>) => Promise<R>;
} {
  let stagedQuery: ModuleDatabaseQueryCall | undefined;
  let held: T;
  let enter: (work: () => Promise<unknown>) => Promise<unknown>;
  let finish!: { resolve: () => void; reject: (reason: unknown) => void };
  const finished = new Promise<void>((resolve, reject) => {
    finish = { resolve, reject };
  });
  // The body observes `finished`; a rejection before the body runs is the begin failure.
  finished.catch(() => undefined);
  let outcome!: Promise<void>;
  const ready = new Promise<ModuleDatabaseQueryCall>((resolveReady, rejectReady) => {
    outcome = input.begin(async (transaction) => {
      const staged = (stagedQuery = input.stage(transaction));
      held = transaction;
      enter = AsyncResource.bind((work) => work());
      const savepoint = staged.operationSavepoint;
      resolveReady(
        Object.assign(
          AsyncResource.bind(staged),
          savepoint === undefined ? {} : { operationSavepoint: AsyncResource.bind(savepoint) },
        ),
      );
      await finished;
    });
    outcome.then(undefined, rejectReady);
  });
  return {
    ready,
    staged: () => stagedQuery,
    async end() {
      finish.resolve();
      await outcome;
    },
    abandon(reason) {
      finish.reject(reason);
      return { outcome };
    },
    async within<R>(work: (transaction: T) => Promise<R>): Promise<R> {
      await ready;
      return (await enter(() => work(held))) as R;
    },
  };
}

export interface LazyHttpEntryTransaction<T> extends HttpEntryTransaction {
  /**
   * A host read for authored code: inside the transaction once a statement began it, otherwise in
   * its own. Outside a begun one it would wait behind this invocation's own session on a
   * one-session engine, and the invocation would wait for the read.
   */
  readonly read: <R>(work: (transaction: T) => Promise<R>) => Promise<R>;
  /**
   * Settles the transaction. When one began, `last` runs inside it before COMMIT; a throw from
   * `last` or a failed COMMIT rejects and leaves the transaction to `rollback`.
   */
  readonly commit: (last?: (transaction: T) => Promise<void>) => Promise<void>;
}

export function lazyHttpEntryTransaction<T>(
  input: HttpEntryTransactionInput<T>,
): LazyHttpEntryTransaction<T> {
  let settled = false;
  let held: ReturnType<typeof heldTransaction<T>> | undefined;
  const open = (): Promise<ModuleDatabaseQueryCall> => {
    if (settled) return Promise.reject(input.lifetime());
    return (held ??= heldTransaction(input)).ready;
  };
  const query = async (packet: AuthorizedModulePacket): Promise<readonly unknown[]> =>
    (await open())(packet);
  const databaseQuery: ModuleDatabaseQueryCall = Object.assign(query, {
    operationSavepoint: async (): Promise<DatabaseOperationSavepoint> => {
      const staged = await open();
      if (staged.operationSavepoint === undefined) {
        throw Object.assign(
          new Error("KST_DATABASE_ADAPTER_MISSING: operation savepoint is unavailable"),
          {
            code: "KST_DATABASE_ADAPTER_MISSING" as const,
            fault: "system" as const,
          },
        );
      }
      return staged.operationSavepoint();
    },
    transactionAborted: () => held?.staged()?.transactionAborted?.() === true,
  });
  return Object.freeze({
    databaseQuery,
    begun: () => held !== undefined,
    async read<R>(work: (transaction: T) => Promise<R>): Promise<R> {
      if (settled) throw input.lifetime();
      if (held !== undefined) return held.within(work);
      let value: R;
      await input.begin(async (transaction) => {
        value = await work(transaction);
      });
      return value!;
    },
    async commit(last?: (transaction: T) => Promise<void>) {
      settled = true;
      if (held === undefined) return;
      if (last !== undefined) await held.within(last);
      await held.end();
    },
    async rollback(reason: unknown) {
      settled = true;
      await held?.abandon(reason).outcome.catch(() => undefined);
    },
  });
}

export interface ImmediateHttpEntryTransaction<T> extends HttpEntryTransaction {
  /**
   * A host read for authored code, on the same footing as a native statement: inside the operation
   * or `transaction` open now, otherwise in its own. Outside an open one it would wait behind this
   * invocation's own session on a one-session engine, and the invocation would wait for the read.
   */
  readonly read: <R>(work: (transaction: T) => Promise<R>) => Promise<R>;
}

/**
 * One immediate handler's database use. No transaction spans the handler: each collection operation
 * holds one owner transaction, opened by its savepoint, whose `release` commits and whose `rollback`
 * rolls back; a native statement outside an operation takes its own. The Worker serializes the
 * invocation's database work, so a statement that arrives while an operation is open belongs to it.
 *
 * An authored `transaction` holds one owner transaction across its callback (`transactionScope`).
 * While it is open, operations, nested `transaction`s and native statements all run inside it, the
 * first two under savepoints, so a caught failure keeps the writes before it.
 *
 * `commit` and `rollback` end the handler's database use: a later statement refuses with
 * `lifetime()`. An operation or `transaction` still open then rolls back, which is how a deadline
 * frees the connection. The Worker ends every operation it ran before it answers, so one left open
 * at `commit` is refused too and never reported as a success.
 */
export function immediateHttpEntryTransaction<T>(
  input: HttpEntryTransactionInput<T>,
): ImmediateHttpEntryTransaction<T> {
  let settled = false;
  let begun = false;
  let operation: ReturnType<typeof heldTransaction<T>> | undefined;
  let group: ReturnType<typeof heldTransaction<T>> | undefined;
  const rollBack = async (held: ReturnType<typeof heldTransaction<T>>): Promise<void> => {
    const reason = Object.freeze({ kind: "immediate-operation-rollback" as const });
    await held.abandon(reason).outcome.catch((error: unknown) => {
      if (error !== reason) throw error;
    });
  };
  /** The held transaction, opened and answering with one savepoint-shaped end. */
  const holdOne = async (
    forget: () => void,
    remember: (held: ReturnType<typeof heldTransaction<T>>) => void,
  ): Promise<DatabaseOperationSavepoint> => {
    begun = true;
    const held = heldTransaction(input);
    remember(held);
    try {
      await held.ready;
    } catch (error) {
      forget();
      throw error;
    }
    return Object.freeze({
      release: async () => {
        forget();
        await held.end();
      },
      rollback: async () => {
        forget();
        await rollBack(held);
      },
    });
  };
  const savepointIn = async (
    held: ReturnType<typeof heldTransaction<T>>,
  ): Promise<DatabaseOperationSavepoint> => {
    const staged = await held.ready;
    if (staged.operationSavepoint === undefined) {
      throw Object.assign(
        new Error("KST_DATABASE_ADAPTER_MISSING: operation savepoint is unavailable"),
        {
          code: "KST_DATABASE_ADAPTER_MISSING" as const,
          fault: "system" as const,
        },
      );
    }
    return staged.operationSavepoint();
  };
  const query = async (packet: AuthorizedModulePacket): Promise<readonly unknown[]> => {
    if (settled) throw input.lifetime();
    if (group !== undefined) return (await group.ready)(packet);
    if (operation !== undefined) return (await operation.ready)(packet);
    begun = true;
    let rows: readonly unknown[] | undefined;
    await input.begin(async (transaction) => {
      rows = await input.stage(transaction)(packet);
    });
    return rows!;
  };
  const databaseQuery: ModuleDatabaseQueryCall = Object.assign(query, {
    operationSavepoint: async (): Promise<DatabaseOperationSavepoint> => {
      if (settled) throw input.lifetime();
      if (group !== undefined) return savepointIn(group);
      return holdOne(
        () => {
          operation = undefined;
        },
        (held) => {
          operation = held;
        },
      );
    },
    transactionScope: async (): Promise<DatabaseOperationSavepoint> => {
      if (settled) throw input.lifetime();
      if (group !== undefined) return savepointIn(group);
      return holdOne(
        () => {
          group = undefined;
        },
        (held) => {
          group = held;
        },
      );
    },
    transactionAborted: () => group?.staged()?.transactionAborted?.() === true,
  });
  const abandonOpen = (): Promise<void> | undefined => {
    const held = group ?? operation;
    group = undefined;
    operation = undefined;
    return held === undefined ? undefined : rollBack(held);
  };
  return Object.freeze({
    databaseQuery,
    begun: () => begun,
    async read<R>(work: (transaction: T) => Promise<R>): Promise<R> {
      if (settled) throw input.lifetime();
      const held = group ?? operation;
      if (held !== undefined) return held.within(work);
      let value: R;
      await input.begin(async (transaction) => {
        value = await work(transaction);
      });
      return value!;
    },
    async commit() {
      settled = true;
      const abandoned = abandonOpen();
      if (abandoned === undefined) return;
      await abandoned;
      throw input.lifetime();
    },
    async rollback() {
      settled = true;
      await abandonOpen()?.catch(() => undefined);
    },
  });
}
