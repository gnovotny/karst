import type { Duplex } from "node:stream";
import {
  DATABASE_PORT_REFUSAL_KINDS,
  DatabasePortRefusal,
  type DatabasePortRefusalKind,
  type DatabaseResultExpectation,
  type DatabaseRowMode,
} from "@karst/os/database-source";
import { decodePGliteWireValue, encodePGliteWireValue } from "./pglite-wire-codec.js";

export const PGLITE_TRANSPORT_PROTOCOL_REVISION = 1;
export const PGLITE_TRANSPORT_MAX_FRAME_BYTES = 64 * 1024 * 1024;

export interface PGliteWorkerBindingV1 {
  readonly revision: 1;
  readonly projectInstanceId: string;
  readonly incarnation: string;
  readonly token: string;
  readonly manifestDigest: string;
}

export type PGliteWireOperation =
  | "bind"
  | "connect"
  | "begin"
  | "query"
  | "control"
  | "commit"
  | "rollback"
  | "release";

export interface PGliteWireFailure {
  readonly operation: PGliteWireOperation;
  readonly sqlstate?: string;
  readonly severity?: PGliteWireSeverity;
  readonly constraint?: string;
  /** SQLite's extended result code. */
  readonly errcode?: number;
  /** A refusal of the SQLite core, which the far port must recognize as a refusal. */
  readonly refusal?: DatabasePortRefusalKind;
}

/** The severities of a PostgreSQL ErrorResponse; the database port reads them to track an abort. */
const PGLITE_WIRE_SEVERITIES = ["ERROR", "FATAL", "PANIC"] as const;
type PGliteWireSeverity = (typeof PGLITE_WIRE_SEVERITIES)[number];

function isPGliteWireSeverity(value: unknown): value is PGliteWireSeverity {
  return (PGLITE_WIRE_SEVERITIES as readonly unknown[]).includes(value);
}

export type PGliteTransportRequestV1 =
  | Readonly<{
      revision: 1;
      kind: "bind";
      requestId: number;
      binding: PGliteWorkerBindingV1;
    }>
  | Readonly<{
      revision: 1;
      kind: "connect";
      requestId: number;
    }>
  | Readonly<{
      revision: 1;
      kind: "begin";
      requestId: number;
      connectionId: string;
      /**
       * SQLite only, except `preview`, a lease that never commits. Absent on PGlite, whose client
       * ends a transaction by its own statements.
       */
      mode?: "write" | "snapshot" | "preview";
      foreignKeys?: "checked-at-commit";
    }>
  | Readonly<{
      revision: 1;
      kind: "query";
      requestId: number;
      connectionId: string;
      leaseId?: string;
      sql: string;
      params?: readonly unknown[];
      rowMode?: DatabaseRowMode;
      /** SQLite only, which counts affected rows on request. */
      expectation?: DatabaseResultExpectation;
      /** A preview lease's temporary DDL: the server vacuums PGlite's catalogs after the lease. */
      temporary?: true;
    }>
  /**
   * SQLite only: a savepoint statement of a held lease, or a preview lease's
   * `PRAGMA query_only=ON`, either of which its `query` refuses.
   */
  | Readonly<{
      revision: 1;
      kind: "control";
      requestId: number;
      connectionId: string;
      leaseId: string;
      sql: string;
    }>
  | Readonly<{
      revision: 1;
      kind: "commit" | "rollback";
      requestId: number;
      connectionId: string;
      leaseId: string;
    }>
  | Readonly<{
      revision: 1;
      kind: "release";
      requestId: number;
      connectionId: string;
    }>;

export type PGliteTransportReplyV1 =
  | Readonly<{
      revision: 1;
      kind: "reply";
      requestId: number;
      ok: true;
      value?: unknown;
    }>
  | Readonly<{
      revision: 1;
      kind: "reply";
      requestId: number;
      ok: false;
      failure: PGliteWireFailure;
    }>;

function ownField(value: unknown, field: string): unknown {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") {
    return undefined;
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

export function pgliteWireFailure(
  operation: PGliteWireOperation,
  error?: unknown,
): PGliteWireFailure {
  const code = ownField(error, "code");
  const severity = ownField(error, "severity");
  const constraint = ownField(error, "constraint");
  // A browser quota refusal (KST_BROWSER_STORAGE_QUOTA_EXCEEDED) crosses as 53100 disk_full, which the application database
  // host codes back to KST_BROWSER_STORAGE_QUOTA_EXCEEDED. It carries no severity: PostgreSQL did not fail a statement, and
  // the Worker that held the transaction is stopped.
  const sqlstate = code === "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" ? "53100" : code;
  const errcode = ownField(error, "errcode");
  return Object.freeze({
    operation,
    ...(typeof sqlstate === "string" && /^[0-9A-Z]{5}$/u.test(sqlstate) ? { sqlstate } : {}),
    ...(isPGliteWireSeverity(severity) ? { severity } : {}),
    ...(typeof constraint === "string" && constraint.length > 0 ? { constraint } : {}),
    ...(Number.isSafeInteger(errcode) ? { errcode: errcode as number } : {}),
    ...(error instanceof DatabasePortRefusal ? { refusal: error.kind } : {}),
  });
}

export function samePGliteWorkerBinding(
  left: PGliteWorkerBindingV1,
  right: PGliteWorkerBindingV1,
): boolean {
  return (
    left.revision === right.revision &&
    left.projectInstanceId === right.projectInstanceId &&
    left.incarnation === right.incarnation &&
    left.token === right.token &&
    left.manifestDigest === right.manifestDigest
  );
}

function exactRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("PGlite transport value must be an object");
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  if (
    required.some((key) => !Object.hasOwn(record, key)) ||
    Object.keys(record).some((key) => !allowed.has(key))
  ) {
    throw new TypeError("PGlite transport value has an invalid shape");
  }
  return record;
}

function nonEmptyString(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${at} must be a non-empty string`);
  }
  return value;
}

function requestId(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new TypeError("PGlite transport request id is invalid");
  }
  return value as number;
}

export function ownPGliteWorkerBinding(value: unknown): PGliteWorkerBindingV1 {
  const row = exactRecord(value, [
    "revision",
    "projectInstanceId",
    "incarnation",
    "token",
    "manifestDigest",
  ]);
  if (row.revision !== 1) throw new TypeError("PGlite worker binding revision is invalid");
  return Object.freeze({
    revision: 1,
    projectInstanceId: nonEmptyString(row.projectInstanceId, "project instance id"),
    incarnation: nonEmptyString(row.incarnation, "worker incarnation"),
    token: (() => {
      const token = nonEmptyString(row.token, "worker token");
      if (!/^[0-9a-f]{32}$/u.test(token)) throw new TypeError("worker token is invalid");
      return token;
    })(),
    manifestDigest: nonEmptyString(row.manifestDigest, "worker manifest digest"),
  });
}

export function ownPGliteTransportRequest(value: unknown): PGliteTransportRequestV1 {
  const base = exactRecord(
    value,
    ["revision", "kind", "requestId"],
    [
      "binding",
      "connectionId",
      "leaseId",
      "sql",
      "params",
      "rowMode",
      "expectation",
      "temporary",
      "mode",
      "foreignKeys",
    ],
  );
  if (base.revision !== 1) throw new TypeError("PGlite transport revision is invalid");
  const id = requestId(base.requestId);
  switch (base.kind) {
    case "bind": {
      exactRecord(value, ["revision", "kind", "requestId", "binding"]);
      return Object.freeze({
        revision: 1,
        kind: "bind",
        requestId: id,
        binding: ownPGliteWorkerBinding(base.binding),
      });
    }
    case "connect":
      exactRecord(value, ["revision", "kind", "requestId"]);
      return Object.freeze({ revision: 1, kind: "connect", requestId: id });
    case "begin":
      exactRecord(
        value,
        ["revision", "kind", "requestId", "connectionId"],
        ["mode", "foreignKeys"],
      );
      if (
        base.mode !== undefined &&
        base.mode !== "write" &&
        base.mode !== "snapshot" &&
        base.mode !== "preview"
      ) {
        throw new TypeError("PGlite transport transaction mode is invalid");
      }
      if (
        base.foreignKeys !== undefined &&
        (base.foreignKeys !== "checked-at-commit" || base.mode !== "write")
      ) {
        throw new TypeError("PGlite transport foreign key option is invalid");
      }
      return Object.freeze({
        revision: 1,
        kind: "begin",
        requestId: id,
        connectionId: nonEmptyString(base.connectionId, "connection id"),
        ...(base.mode === undefined ? {} : { mode: base.mode }),
        ...(base.foreignKeys === undefined ? {} : { foreignKeys: base.foreignKeys }),
      });
    case "query": {
      exactRecord(
        value,
        ["revision", "kind", "requestId", "connectionId", "sql"],
        ["leaseId", "params", "rowMode", "expectation", "temporary"],
      );
      if (base.temporary !== undefined && (base.temporary !== true || base.leaseId === undefined)) {
        throw new TypeError("PGlite transport temporary statement is invalid");
      }
      if (base.params !== undefined && !Array.isArray(base.params)) {
        throw new TypeError("PGlite transport query parameters are invalid");
      }
      if (base.rowMode !== undefined && base.rowMode !== "object" && base.rowMode !== "array") {
        throw new TypeError("PGlite transport row mode is invalid");
      }
      if (
        base.expectation !== undefined &&
        base.expectation !== "rows" &&
        base.expectation !== "affected-rows"
      ) {
        throw new TypeError("PGlite transport result expectation is invalid");
      }
      return Object.freeze({
        revision: 1,
        kind: "query",
        requestId: id,
        connectionId: nonEmptyString(base.connectionId, "connection id"),
        ...(base.leaseId === undefined
          ? {}
          : { leaseId: nonEmptyString(base.leaseId, "lease id") }),
        sql: nonEmptyString(base.sql, "query SQL"),
        ...(base.params === undefined ? {} : { params: Object.freeze([...base.params]) }),
        ...(base.rowMode === undefined ? {} : { rowMode: base.rowMode }),
        ...(base.expectation === undefined ? {} : { expectation: base.expectation }),
        ...(base.temporary === undefined ? {} : { temporary: true as const }),
      });
    }
    case "control":
      exactRecord(value, ["revision", "kind", "requestId", "connectionId", "leaseId", "sql"]);
      return Object.freeze({
        revision: 1,
        kind: "control",
        requestId: id,
        connectionId: nonEmptyString(base.connectionId, "connection id"),
        leaseId: nonEmptyString(base.leaseId, "lease id"),
        sql: nonEmptyString(base.sql, "control SQL"),
      });
    case "commit":
    case "rollback":
      exactRecord(value, ["revision", "kind", "requestId", "connectionId", "leaseId"]);
      return Object.freeze({
        revision: 1,
        kind: base.kind,
        requestId: id,
        connectionId: nonEmptyString(base.connectionId, "connection id"),
        leaseId: nonEmptyString(base.leaseId, "lease id"),
      });
    case "release":
      exactRecord(value, ["revision", "kind", "requestId", "connectionId"]);
      return Object.freeze({
        revision: 1,
        kind: "release",
        requestId: id,
        connectionId: nonEmptyString(base.connectionId, "connection id"),
      });
    default:
      throw new TypeError("PGlite transport request kind is invalid");
  }
}

export function ownPGliteTransportReply(value: unknown): PGliteTransportReplyV1 {
  const base = exactRecord(value, ["revision", "kind", "requestId", "ok"], ["value", "failure"]);
  if (base.revision !== 1 || base.kind !== "reply") {
    throw new TypeError("PGlite transport reply envelope is invalid");
  }
  const id = requestId(base.requestId);
  if (base.ok === true) {
    exactRecord(value, ["revision", "kind", "requestId", "ok"], ["value"]);
    return Object.freeze({
      revision: 1,
      kind: "reply",
      requestId: id,
      ok: true,
      ...(Object.hasOwn(base, "value") ? { value: base.value } : {}),
    });
  }
  if (base.ok !== false) throw new TypeError("PGlite transport reply outcome is invalid");
  exactRecord(value, ["revision", "kind", "requestId", "ok", "failure"]);
  const failure = exactRecord(
    base.failure,
    ["operation"],
    ["sqlstate", "severity", "constraint", "errcode", "refusal"],
  );
  if (
    !["bind", "connect", "begin", "query", "control", "commit", "rollback", "release"].includes(
      String(failure.operation),
    )
  )
    throw new TypeError("PGlite transport failure operation is invalid");
  if (
    failure.sqlstate !== undefined &&
    (typeof failure.sqlstate !== "string" || !/^[0-9A-Z]{5}$/u.test(failure.sqlstate))
  ) {
    throw new TypeError("PGlite transport SQLSTATE is invalid");
  }
  if (failure.severity !== undefined && !isPGliteWireSeverity(failure.severity)) {
    throw new TypeError("PGlite transport severity is invalid");
  }
  if (
    failure.constraint !== undefined &&
    (typeof failure.constraint !== "string" || failure.constraint.length === 0)
  ) {
    throw new TypeError("PGlite transport constraint is invalid");
  }
  if (failure.errcode !== undefined && !Number.isSafeInteger(failure.errcode)) {
    throw new TypeError("PGlite transport result code is invalid");
  }
  if (
    failure.refusal !== undefined &&
    !(DATABASE_PORT_REFUSAL_KINDS as readonly unknown[]).includes(failure.refusal)
  ) {
    throw new TypeError("PGlite transport refusal is invalid");
  }
  return Object.freeze({
    revision: 1,
    kind: "reply",
    requestId: id,
    ok: false,
    failure: Object.freeze({
      operation: failure.operation as PGliteWireOperation,
      ...(failure.sqlstate === undefined ? {} : { sqlstate: failure.sqlstate as string }),
      ...(failure.severity === undefined ? {} : { severity: failure.severity }),
      ...(failure.constraint === undefined ? {} : { constraint: failure.constraint as string }),
      ...(failure.errcode === undefined ? {} : { errcode: failure.errcode as number }),
      ...(failure.refusal === undefined
        ? {}
        : { refusal: failure.refusal as DatabasePortRefusalKind }),
    }),
  });
}

/** A value past the bound refuses here, before a byte reaches the socket, so the channel stays good. */
export function encodePGliteTransportFrame(value: unknown): Buffer {
  const body = encodePGliteWireValue(value);
  if (body.byteLength > PGLITE_TRANSPORT_MAX_FRAME_BYTES) {
    throw new DatabasePortRefusal("statement-limit");
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(body.byteLength, 0);
  return Buffer.concat([header, body]);
}

export class PGliteTransportFrameDecoder {
  #buffer = Buffer.alloc(0);

  push(chunk: Uint8Array): unknown[] {
    if (!(chunk instanceof Uint8Array)) throw new TypeError("PGlite frame chunk must be bytes");
    if (chunk.byteLength > 0) this.#buffer = Buffer.concat([this.#buffer, Buffer.from(chunk)]);
    const frames: unknown[] = [];
    while (this.#buffer.byteLength >= 4) {
      const length = this.#buffer.readUInt32BE(0);
      if (length === 0 || length > PGLITE_TRANSPORT_MAX_FRAME_BYTES) {
        throw new TypeError("PGlite transport frame length is invalid");
      }
      if (this.#buffer.byteLength < length + 4) break;
      const body = this.#buffer.subarray(4, length + 4);
      this.#buffer = this.#buffer.subarray(length + 4);
      frames.push(decodePGliteWireValue(body));
    }
    return frames;
  }

  finish(): void {
    if (this.#buffer.byteLength !== 0) throw new TypeError("PGlite transport frame is incomplete");
  }
}

export class PGliteTransportFrameWriter {
  #tail: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(private readonly socket: Duplex) {}

  send(value: unknown): Promise<void> {
    if (this.#closed || this.socket.destroyed) {
      return Promise.reject(new TypeError("PGlite transport socket is closed"));
    }
    const bytes = encodePGliteTransportFrame(value);
    const write = this.#tail.then(
      () =>
        new Promise<void>((resolve, reject) => {
          if (this.#closed || this.socket.destroyed) {
            reject(new TypeError("PGlite transport socket is closed"));
            return;
          }
          this.socket.write(bytes, (error) => (error == null ? resolve() : reject(error)));
        }),
    );
    this.#tail = write.catch(() => undefined);
    return write;
  }

  close(): void {
    this.#closed = true;
  }
}
