/**
 * Branded coded handler reject. DomainOp throws this so the coordinator can
 * settle a user-reject terminal instead of mapping every throw to KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN.
 * WeakSet identity — `instanceof` walks attacker-controlled [[GetPrototypeOf]].
 */

import { types } from "node:util";
import { handlerRejectDiagnostic, isTypedHandlerRejectCode } from "./handler-reject-diagnostic";

const HANDLER_REJECTS = new WeakSet<object>();

const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/;
const SYSTEM_ONLY = new Set([
  "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
  "KST_SERVER_TRANSPORT_UNAVAILABLE",
]);

export interface HandlerRejectFields {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly thrown?: string;
  readonly repair?: unknown;
}

/** Frozen reject payload stored on a journal `rejected` terminal. */
export type PublishedHandlerReject = {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly thrown?: string;
  readonly repair?: unknown;
};

type DataRecord = Readonly<Record<string, unknown>>;

function exactDataRecord(value: unknown, allowed?: readonly string[]): DataRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value) || types.isProxy(value)) {
    return undefined;
  }
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const keys = Reflect.ownKeys(value);
    if (
      keys.some((key) => typeof key !== "string" || allowed?.includes(key) === false) ||
      allowed?.every((key) => key === "params" || keys.includes(key)) === false
    )
      return undefined;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor?.enumerable !== true || !("value" in descriptor)) return undefined;
    }
    return value as DataRecord;
  } catch {
    return undefined;
  }
}

function dataValue(record: DataRecord, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

function exactStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || types.isProxy(value)) return undefined;
  try {
    if (Object.getPrototypeOf(value) !== Array.prototype) return undefined;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1 || !keys.includes("length")) return undefined;
    const copy: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (
        descriptor?.enumerable !== true ||
        !("value" in descriptor) ||
        typeof descriptor.value !== "string"
      )
        return undefined;
      copy.push(descriptor.value);
    }
    return Object.freeze(copy);
  } catch {
    return undefined;
  }
}

function legacyRepairParams(value: unknown): Readonly<Record<string, unknown>> | undefined {
  const params = exactDataRecord(value, ["add", "remove"]);
  if (params === undefined) return undefined;
  const add = exactStringArray(dataValue(params, "add"));
  const remove = exactStringArray(dataValue(params, "remove"));
  return add === undefined || remove === undefined ? undefined : Object.freeze({ add, remove });
}

/** A user fault outside the typed table keeps strings and string lists, so it stays plain text. */
function plainRepairParams(value: unknown): Readonly<Record<string, unknown>> | undefined {
  const params = exactDataRecord(value);
  if (params === undefined) return undefined;
  const plain: Record<string, string | readonly string[]> = {};
  for (const key of Object.keys(params)) {
    const entry = dataValue(params, key);
    const accepted = typeof entry === "string" ? entry : exactStringArray(entry);
    if (accepted === undefined) return undefined;
    plain[key] = accepted;
  }
  return Object.freeze(plain);
}

/** Admit only exact coded repair spellings a handler reject may persist. */
function sanitizeHandlerRejectRepair(
  r: unknown,
  code?: string,
  fault?: "user" | "system",
): unknown {
  // KST_UNCAUGHT_THROW is typed only with its `thrown`, which a repair alone does not carry.
  const typedRepairCode = code !== "KST_UNCAUGHT_THROW" && isTypedHandlerRejectCode(code);
  if (typeof r === "string") return typedRepairCode ? undefined : r;
  const repair = exactDataRecord(r, ["id", "params"]);
  if (repair === undefined) return undefined;
  const id = dataValue(repair, "id");
  const params = dataValue(repair, "params");
  if (typeof id !== "string") return undefined;
  if (typedRepairCode) {
    if (types.isProxy(params)) return undefined;
    return handlerRejectDiagnostic(code, fault, repair)?.repair;
  }
  if (params === undefined) {
    return Object.freeze({ id });
  }
  const accepted = fault === "user" ? plainRepairParams(params) : legacyRepairParams(params);
  return accepted === undefined ? undefined : Object.freeze({ id, params: accepted });
}

/**
 * The store refused the write as full. A browser's store has stopped by then, so no later write or
 * read answers, and this answer stands without the failed transaction's own journal mark.
 */
export const isStorageRefusal = (reject: PublishedHandlerReject): boolean =>
  reject.code === "KST_BROWSER_STORAGE_QUOTA_EXCEEDED";

export function publishHandlerReject(
  fields: HandlerRejectFields,
): PublishedHandlerReject | undefined {
  if (!DIAGNOSTIC_CODE.test(fields.code) || SYSTEM_ONLY.has(fields.code)) {
    return undefined;
  }
  if (fields.fault !== "user" && fields.fault !== "system") return undefined;
  const published: {
    code: string;
    fault: "user" | "system";
    thrown?: string;
    repair?: unknown;
  } = { code: fields.code, fault: fields.fault };
  if (typeof fields.thrown === "string") published.thrown = fields.thrown;
  const repair = sanitizeHandlerRejectRepair(fields.repair, fields.code, fields.fault);
  if (repair !== undefined) published.repair = repair;
  return Object.freeze(published);
}

/**
 * Validate a journal-bound reject payload. Extra keys, non-strings, and
 * coordinator codes (KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN/KST_SERVER_TRANSPORT_UNAVAILABLE) refuse — those settle as `failed`.
 */
export function validatePublishedHandlerReject(raw: unknown): PublishedHandlerReject | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const value = raw as Record<string, unknown>;
  const keys = Object.keys(value).sort();
  const allowed = new Set(["code", "fault", "repair", "thrown"]);
  if (keys.some((key) => !allowed.has(key))) return undefined;
  if (typeof value["code"] !== "string" || typeof value["fault"] !== "string") {
    return undefined;
  }
  if (value["thrown"] !== undefined && typeof value["thrown"] !== "string") {
    return undefined;
  }
  return publishHandlerReject({
    code: value["code"],
    fault: value["fault"] as "user" | "system",
    ...(typeof value["thrown"] === "string" ? { thrown: value["thrown"] } : {}),
    ...(value["repair"] !== undefined ? { repair: value["repair"] } : {}),
  });
}

export class HandlerReject extends Error {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly thrown?: string;
  readonly repair?: unknown;

  constructor(fields: HandlerRejectFields) {
    super(fields.code);
    this.name = "HandlerReject";
    this.code = fields.code;
    this.fault = fields.fault;
    if (fields.thrown !== undefined) this.thrown = fields.thrown;
    if (fields.repair !== undefined) this.repair = fields.repair;
    HANDLER_REJECTS.add(this);
    Object.freeze(this);
  }
}

export const isHandlerReject = (e: unknown): e is HandlerReject =>
  typeof e === "object" && e !== null && HANDLER_REJECTS.has(e as object);
