/**
 * One domain-separated canonical codec for operation transport values.
 * Equivalent values (including object-property insertion-order differences)
 * share one encoding. Encode/decode route through the fail-closed walker
 * ({@link ./transport-walk}). Decode is a closed inverse: after JSON.parse,
 * refuse exotic shapes and return detached snapshots. Native Date
 * internal values remain mutable; canonical bytes own their retained authority.
 */

import {
  validateCallableContract,
  type ServerCallableContract,
  type TransportValueContract,
  type TransportTupleContract,
} from "./contracts";
import type { ValidationFailure } from "./failure";
import { transportDateMilliseconds } from "./transport-date";
import {
  walkReasonToValidationReason,
  walkTransportValue,
  walkTransportTupleShape,
  type TransportWalkOptions,
} from "./transport-walk";
import {
  deepFreezeTransport,
  structuralCopyAndFreeze,
  validateTransportTuple,
  validateTransportValue,
} from "./transport-value";

/** Domain separation so an encoded tuple cannot be confused for a bare value. */
export const CODEC_DOMAIN_VALUE = "karst.server-operation.v1/value" as const;
export const CODEC_DOMAIN_TUPLE = "karst.server-operation.v1/tuple" as const;
const CODEC_DOMAIN_NATIVE_TUPLE = "karst.server-operation.v1/native-tuple" as const;
export const TRANSPORT_CODEC_HEADER = "x-karst-transport-codec" as const;
export const TRANSPORT_CODEC_REVISION = "canonical-v1" as const;
const DATED_DOMAIN_SUFFIX = "/dated";
const OPTIONAL_DOMAIN_SUFFIX = "/optional";
/**
 * A callable that completes without a value (`undefined`) records this fixed
 * encoding instead of a value-domain body. Standalone `undefined` is not a
 * transport value, so it never aliases `null` or any other value encoding.
 */
export const CODEC_DOMAIN_UNIT = "karst.server-operation.v1/unit" as const;
export const ENCODED_UNIT_RESULT = `${CODEC_DOMAIN_UNIT}\n` as const;
/**
 * A native action result that carries response metadata records canonical
 * `{ result, revalidate?, redirect? }` under this domain: `result` is the inner
 * unit or value encoding, `revalidate` the raw `X-Revalidate` header text and
 * `redirect` a thrown `redirect(...)` (unit result only). Written only when
 * metadata is present, so an omitted selection keeps the plain unit/value bytes.
 */
const CODEC_DOMAIN_RESPONSE = "karst.server-operation.v1/response" as const;
/** The pinned `@solidjs/web` `RESPONSE_HEADER_VALUE_LIMIT`. */
export const REVALIDATE_SELECTION_LIMIT = 4096;
/**
 * A character Node's `setHeader` refuses in a header value (`ERR_INVALID_CHAR`).
 * `Headers` accepts some of them (`\x01`, `\x7f`); a stored selection holding one
 * would commit, then fail its emission and every replay.
 */
export const REVALIDATE_SELECTION_INVALID_CHAR = /[^\t\x20-\x7e\x80-\xff]/;

function emittableSelection(selection: unknown): selection is string {
  return (
    typeof selection === "string" &&
    selection.length <= REVALIDATE_SELECTION_LIMIT &&
    !REVALIDATE_SELECTION_INVALID_CHAR.test(selection)
  );
}

/** The statuses `@solidjs/web` masks into its redirect carrier for scripted calls. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/**
 * HTTP carrier of a committed redirect: `<status> <location>`, the location as
 * the author wrote it. The client resolves it against the function address it
 * called, as upstream resolves it against `request.url`, and hands Router the
 * absolute `X-Server-Function-Redirect` value.
 */
export const REDIRECT_RESULT_HEADER = "x-karst-redirect" as const;

/** A thrown `redirect(...)`: its status and raw `Location`. */
export interface OperationRedirect {
  readonly status: number;
  readonly location: string;
}

/** Response metadata committed with an action result. */
export interface OperationResponseMetadata {
  readonly revalidate?: string;
  readonly redirect?: OperationRedirect;
}

/**
 * A redirect the host can emit and Router can follow: a masked status, a
 * non-empty emittable `Location` within the header bound, and an http(s)
 * navigation target (upstream refuses any other scheme).
 */
export function admittedRedirect(value: unknown): value is OperationRedirect {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(",") !== "location,status") return false;
  const { status, location } = record;
  if (typeof status !== "number" || !REDIRECT_STATUSES.has(status)) return false;
  if (!emittableSelection(location) || location.length === 0) return false;
  try {
    const protocol = new URL(location, "http://base.invalid").protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
/**
 * HTTP marker for a successful unit result. The response omits its value
 * position (empty plain body, no single-flight `value` key); a client restores
 * `undefined` only when this header is exactly `1`.
 */
export const UNIT_RESULT_HEADER = "x-karst-unit-result" as const;

export type CodecResult =
  | { readonly ok: true; readonly encoded: string }
  | { readonly ok: false; readonly failure: ValidationFailure };

export type DecodeResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: ValidationFailure };

export type OperationResponseDecodeResult =
  | {
      readonly ok: true;
      readonly value: unknown;
      readonly revalidate?: string;
      readonly redirect?: OperationRedirect;
    }
  | { readonly ok: false; readonly failure: ValidationFailure };

function fail(
  reason: string,
  path?: readonly string[],
): Extract<CodecResult, { readonly ok: false }> {
  return {
    ok: false,
    failure: Object.freeze({
      reason,
      ...(path ? { path: Object.freeze([...path]) } : {}),
    }),
  };
}

function failDecode(reason: string, path?: readonly string[]): DecodeResult {
  return {
    ok: false,
    failure: Object.freeze({
      reason,
      ...(path ? { path: Object.freeze([...path]) } : {}),
    }),
  };
}

type CanonicalizeFailureCode = "cycle" | "mutable-host-object" | "unsupported-value";

class CanonicalizeError extends Error {
  constructor(readonly code: CanonicalizeFailureCode) {
    super("canonical transport refusal");
    this.name = "CanonicalizeError";
  }
}

class DatedTransport extends Error {}
class OptionalTransport extends Error {}

/**
 * Canonicalize a walker-accepted JSON-like value: sort object keys, freeze
 * shape as a plain structure suitable for stable JSON.stringify.
 *
 * Callers must walker-refuse first (encode paths do). Uses a gray set so
 * shared non-cyclic substructure is allowed; true cycles refuse.
 */
function canonicalize(
  value: unknown,
  visiting = new WeakSet<object>(),
  dated = false,
  optional = false,
): unknown {
  if (value === undefined) {
    if (!optional) throw new OptionalTransport();
    return ["undefined", null];
  }
  if (value === null) return dated ? ["value", null] : null;
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new CanonicalizeError("unsupported-value");
    }
    return dated ? ["value", value] : value;
  }
  if (typeof value !== "object") {
    throw new CanonicalizeError("unsupported-value");
  }
  if (Object.getPrototypeOf(value) === Date.prototype) {
    const milliseconds = transportDateMilliseconds(value);
    if (milliseconds === undefined) throw new CanonicalizeError("mutable-host-object");
    if (!dated) throw new DatedTransport();
    return ["date", milliseconds];
  }
  if (visiting.has(value)) throw new CanonicalizeError("cycle");
  visiting.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
        if (!descriptor || !("value" in descriptor)) {
          throw new CanonicalizeError("mutable-host-object");
        }
        out.push(canonicalize(descriptor.value, visiting, dated, optional));
      }
      return dated ? ["array", out] : out;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new CanonicalizeError("mutable-host-object");
    }
    const keys = Object.keys(value as object).sort();
    // Null-prototype builder so a "__proto__" key cannot hit Object.prototype.
    const out: Record<string, unknown> = Object.create(null);
    for (const k of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, k);
      if (!descriptor || !("value" in descriptor)) {
        throw new CanonicalizeError("mutable-host-object");
      }
      Object.defineProperty(out, k, {
        value: canonicalize(descriptor.value, visiting, dated, optional),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return dated ? ["object", keys.map((key) => [key, out[key]])] : out;
  } finally {
    visiting.delete(value);
  }
}

/** Tagged leaves preserve Date and explicit undefined without lookalike collisions. */
function restoreTagged(value: unknown, optional = false): unknown {
  if (!Array.isArray(value) || value.length !== 2) throw new CanonicalizeError("unsupported-value");
  const [kind, payload] = value;
  if (optional && kind === "undefined" && payload === null) return undefined;
  if (
    kind === "value" &&
    (payload === null || ["boolean", "number", "string"].includes(typeof payload))
  )
    return payload;
  if (
    kind === "date" &&
    typeof payload === "number" &&
    Number.isInteger(payload) &&
    Math.abs(payload) <= 8_640_000_000_000_000 &&
    !Object.is(payload, -0)
  ) {
    return new Date(payload);
  }
  if (kind === "array" && Array.isArray(payload))
    return payload.map((entry) => restoreTagged(entry, optional));
  if (kind === "object" && Array.isArray(payload)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const entry of payload) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        Object.hasOwn(out, entry[0])
      ) {
        throw new CanonicalizeError("unsupported-value");
      }
      Object.defineProperty(out, entry[0], {
        value: restoreTagged(entry[1], optional),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  throw new CanonicalizeError("unsupported-value");
}

function encodeDomain(
  domain: string,
  value: unknown,
  walkOptions?: TransportWalkOptions,
): CodecResult {
  // Walker-refuse before canonical JSON (same authority as validate/copy).
  const walked = walkTransportValue(value, [], walkOptions);
  if (!walked.ok) {
    return fail(walkReasonToValidationReason(walked.reason), walked.path);
  }
  try {
    let canon: unknown;
    let dated = false;
    let optional = false;
    // At most two upgrades: preserve existing JSON/Date bytes, then select the
    // tagged optional domain only when an explicit record undefined is found.
    for (;;) {
      try {
        canon = canonicalize(value, new WeakSet<object>(), dated, optional);
        break;
      } catch (error) {
        if (error instanceof OptionalTransport && !optional) {
          dated = true;
          optional = true;
        } else if (error instanceof DatedTransport && !dated) dated = true;
        else throw error;
      }
    }
    const selectedDomain =
      domain + (optional ? OPTIONAL_DOMAIN_SUFFIX : dated ? DATED_DOMAIN_SUFFIX : "");
    const body = JSON.stringify(canon);
    if (body === undefined) return fail("unserializable");
    return { ok: true, encoded: `${selectedDomain}\n${body}` };
  } catch (error) {
    if (error instanceof CanonicalizeError) return fail(error.code);
    return fail("encode-failed");
  }
}

/**
 * Decode a domain-encoded payload. Closed inverse of encode: after JSON.parse,
 * refuse impossible/empty bodies and exotic shapes via the
 * walker; return detached copies with frozen structural containers.
 */
function decodeDomain(
  domain: string,
  encoded: string,
  opts?: { requireArray?: boolean; walkOptions?: TransportWalkOptions },
): DecodeResult {
  if (typeof encoded !== "string") return failDecode("not-encoded-string");
  const nl = encoded.indexOf("\n");
  if (nl < 0) return failDecode("missing-domain-separator");
  const got = encoded.slice(0, nl);
  const dated = got === `${domain}${DATED_DOMAIN_SUFFIX}`;
  const optional = got === `${domain}${OPTIONAL_DOMAIN_SUFFIX}`;
  if (got !== domain && !dated && !optional) return failDecode("domain-mismatch");
  const body = encoded.slice(nl + 1);
  // Empty body is not valid JSON transport (JSON.parse("") throws; reject
  // whitespace-only / empty explicitly as closed grammar).
  if (body.length === 0 || body.trim().length === 0) {
    return failDecode("empty-body");
  }
  let value: unknown;
  try {
    value = JSON.parse(body) as unknown;
  } catch {
    return failDecode("json-parse-failed");
  }
  if (dated || optional) {
    // Validate the closed JSON tree before restoring any typed native leaves.
    const parsed = walkTransportValue(value, [], opts?.walkOptions);
    if (!parsed.ok) return failDecode(walkReasonToValidationReason(parsed.reason), parsed.path);
    try {
      value = restoreTagged(value, optional);
    } catch {
      return failDecode("non-canonical-encoding");
    }
  }
  // Undefined restored in record fields retains presence; root/array slots
  // still refuse through the walker. Null/false/0/"" remain ordinary values.
  // Tuple domain must be an array (including empty arity-0).
  if (opts?.requireArray && !Array.isArray(value)) {
    return failDecode("tuple-not-array");
  }
  const walked = walkTransportValue(value, [], opts?.walkOptions);
  if (!walked.ok) {
    return failDecode(walkReasonToValidationReason(walked.reason), walked.path);
  }
  // JSON.parse accepts semantically equivalent but non-canonical spellings
  // (whitespace, unsorted or duplicate keys, alternate number forms). Closed
  // decoding accepts only the exact body our canonical encoder emits.
  try {
    const reencoded = encodeDomain(domain, value, opts?.walkOptions);
    if (!reencoded.ok || reencoded.encoded !== encoded) {
      return failDecode("non-canonical-encoding");
    }
  } catch {
    return failDecode("non-canonical-encoding");
  }
  // Structural containers freeze; native Dates are fresh detached snapshots.
  // Their mutation cannot rewrite the encoded authority used by another decode.
  try {
    const frozen = structuralCopyAndFreeze(value, opts?.walkOptions);
    return { ok: true, value: deepFreezeTransport(frozen) };
  } catch {
    return failDecode("decode-freeze-failed");
  }
}

/** Encode a transport value (not a positional tuple envelope). */
export function encodeTransportValue(
  value: unknown,
  walkOptions?: TransportWalkOptions,
): CodecResult {
  return encodeDomain(CODEC_DOMAIN_VALUE, value, walkOptions);
}

/** Encode a positional argument tuple under the tuple domain. */
export function encodeTransportTuple(
  args: readonly unknown[],
  walkOptions?: TransportWalkOptions,
): CodecResult {
  const shape = walkTransportTupleShape(args, walkOptions);
  if (!shape.ok) return fail(walkReasonToValidationReason(shape.reason), shape.path);
  if (
    args.some(
      (value) =>
        value === undefined || value instanceof FormData || value instanceof URLSearchParams,
    )
  ) {
    try {
      const projected = args.map((value, index) => {
        if (value === undefined) return { kind: "undefined" };
        if (value instanceof FormData) {
          const entries: string[][] = [];
          for (const [name, entry] of value) {
            if (typeof entry !== "string") {
              throw Object.assign(new Error("unsupported native form entry"), { index });
            }
            entries.push([name, entry]);
          }
          return { kind: "form-data", entries };
        }
        if (value instanceof URLSearchParams) {
          return { kind: "url-search-params", entries: [...value] };
        }
        return { kind: "json", value };
      });
      return encodeDomain(CODEC_DOMAIN_NATIVE_TUPLE, projected, walkOptions);
    } catch (error) {
      const index =
        typeof error === "object" &&
        error !== null &&
        typeof (error as { index?: unknown }).index === "number"
          ? (error as { index: number }).index
          : undefined;
      return fail("unsupported-value", index === undefined ? undefined : [String(index)]);
    }
  }
  return encodeDomain(CODEC_DOMAIN_TUPLE, args, walkOptions);
}

export function decodeTransportValue(
  encoded: string,
  walkOptions?: TransportWalkOptions,
): DecodeResult {
  return decodeDomain(CODEC_DOMAIN_VALUE, encoded, { walkOptions });
}

/**
 * Encode an operation result. Top-level `undefined` is the unit result; any
 * other value, including optional record fields, takes the value domain.
 */
export function encodeOperationResult(
  value: unknown,
  walkOptions?: TransportWalkOptions,
): CodecResult {
  return value === undefined
    ? { ok: true, encoded: ENCODED_UNIT_RESULT }
    : encodeTransportValue(value, walkOptions);
}

function decodeInnerResult(encoded: string, walkOptions?: TransportWalkOptions): DecodeResult {
  return encoded === ENCODED_UNIT_RESULT
    ? { ok: true, value: undefined }
    : decodeTransportValue(encoded, walkOptions);
}

/**
 * Encode an operation result with optional response metadata. Absent metadata
 * is exactly {@link encodeOperationResult}. A redirect carries no value.
 */
export function encodeOperationResponse(
  value: unknown,
  response: OperationResponseMetadata | undefined,
  walkOptions?: TransportWalkOptions,
): CodecResult {
  const inner = encodeOperationResult(value, walkOptions);
  const revalidate = response?.revalidate;
  const redirect = response?.redirect;
  if (!inner.ok || (revalidate === undefined && redirect === undefined)) return inner;
  if (revalidate !== undefined && !emittableSelection(revalidate))
    return fail("revalidate-selection");
  if (redirect !== undefined && (!admittedRedirect(redirect) || value !== undefined)) {
    return fail("redirect-response");
  }
  return encodeDomain(
    CODEC_DOMAIN_RESPONSE,
    {
      result: inner.encoded,
      ...(revalidate === undefined ? {} : { revalidate }),
      ...(redirect === undefined
        ? {}
        : {
            redirect: { status: redirect.status, location: redirect.location },
          }),
    },
    walkOptions,
  );
}

const RESPONSE_KEY_SETS = new Set([
  "result,revalidate",
  "redirect,result",
  "redirect,result,revalidate",
]);

/**
 * Decode an operation result and its response metadata. A plain unit/value
 * encoding has none; the response domain wraps exactly one of them.
 */
export function decodeOperationResponse(
  encoded: string,
  walkOptions?: TransportWalkOptions,
): OperationResponseDecodeResult {
  if (typeof encoded !== "string" || !encoded.startsWith(`${CODEC_DOMAIN_RESPONSE}\n`)) {
    return decodeInnerResult(encoded, walkOptions);
  }
  const decoded = decodeDomain(CODEC_DOMAIN_RESPONSE, encoded, { walkOptions });
  if (!decoded.ok) return decoded;
  const record = decoded.value as Record<string, unknown>;
  if (
    record === null ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    !RESPONSE_KEY_SETS.has(Object.keys(record).sort().join(",")) ||
    typeof record["result"] !== "string" ||
    (Object.hasOwn(record, "revalidate") && !emittableSelection(record["revalidate"])) ||
    (Object.hasOwn(record, "redirect") &&
      (!admittedRedirect(record["redirect"]) || record["result"] !== ENCODED_UNIT_RESULT)) ||
    record["result"].startsWith(`${CODEC_DOMAIN_RESPONSE}\n`)
  ) {
    return failDecode("response-shape");
  }
  const inner = decodeInnerResult(record["result"], walkOptions);
  if (!inner.ok) return inner;
  const redirect = record["redirect"] as OperationRedirect | undefined;
  return {
    ok: true,
    value: inner.value,
    ...(Object.hasOwn(record, "revalidate") ? { revalidate: record["revalidate"] as string } : {}),
    ...(redirect === undefined
      ? {}
      : {
          redirect: Object.freeze({ status: redirect.status, location: redirect.location }),
        }),
  };
}

/**
 * Decode an operation result: the exact unit encoding yields `undefined`;
 * every other string must be a canonical value-domain encoding, or a response
 * encoding whose inner result is returned without its selection.
 */
export function decodeOperationResult(
  encoded: string,
  walkOptions?: TransportWalkOptions,
): DecodeResult {
  const decoded = decodeOperationResponse(encoded, walkOptions);
  return decoded.ok ? { ok: true, value: decoded.value } : decoded;
}

export function decodeTransportTuple(
  encoded: string,
  walkOptions?: TransportWalkOptions,
): DecodeResult {
  if (
    encoded.startsWith(`${CODEC_DOMAIN_NATIVE_TUPLE}\n`) ||
    encoded.startsWith(`${CODEC_DOMAIN_NATIVE_TUPLE}${DATED_DOMAIN_SUFFIX}\n`) ||
    encoded.startsWith(`${CODEC_DOMAIN_NATIVE_TUPLE}${OPTIONAL_DOMAIN_SUFFIX}\n`)
  ) {
    const decoded = decodeDomain(CODEC_DOMAIN_NATIVE_TUPLE, encoded, {
      requireArray: true,
      walkOptions,
    });
    if (!decoded.ok) return decoded;
    try {
      const values: unknown[] = [];
      for (const [index, item] of (decoded.value as readonly unknown[]).entries()) {
        if (
          item === null ||
          typeof item !== "object" ||
          Array.isArray(item) ||
          Object.getPrototypeOf(item) !== null
        )
          return failDecode("native-tuple-shape", [String(index)]);
        const row = item as Record<string, unknown>;
        const keys = Object.keys(row).sort();
        if (row["kind"] === "undefined" && keys.join(",") === "kind") {
          values.push(undefined);
          continue;
        }
        if (row["kind"] === "json" && keys.join(",") === "kind,value") {
          values.push(row["value"]);
          continue;
        }
        if (
          (row["kind"] === "form-data" || row["kind"] === "url-search-params") &&
          keys.join(",") === "entries,kind" &&
          Array.isArray(row["entries"]) &&
          row["entries"].every(
            (entry) =>
              Array.isArray(entry) &&
              entry.length === 2 &&
              typeof entry[0] === "string" &&
              typeof entry[1] === "string",
          )
        ) {
          const entries = row["entries"] as string[][];
          if (row["kind"] === "form-data") {
            const form = new FormData();
            for (const [name, value] of entries) form.append(name!, value!);
            values.push(Object.freeze(form));
          } else {
            values.push(Object.freeze(new URLSearchParams(entries as [string, string][])));
          }
          continue;
        }
        return failDecode("native-tuple-shape", [String(index)]);
      }
      const canonical = encodeTransportTuple(values, walkOptions);
      if (!canonical.ok || canonical.encoded !== encoded)
        return failDecode("non-canonical-encoding");
      return { ok: true, value: Object.freeze(values) };
    } catch {
      return failDecode("native-tuple-shape");
    }
  }
  return decodeDomain(CODEC_DOMAIN_TUPLE, encoded, {
    requireArray: true,
    walkOptions,
  });
}

export type TransportJsonResult =
  | { readonly ok: true; readonly body: string; readonly codec?: typeof TRANSPORT_CODEC_REVISION }
  | Extract<CodecResult, { readonly ok: false }>;

function projectJson(encoded: CodecResult, ordinaryBody?: string): TransportJsonResult {
  if (!encoded.ok) return encoded;
  const newline = encoded.encoded.indexOf("\n");
  const domain = encoded.encoded.slice(0, newline);
  return domain !== CODEC_DOMAIN_VALUE && domain !== CODEC_DOMAIN_TUPLE
    ? { ok: true, body: encoded.encoded, codec: TRANSPORT_CODEC_REVISION }
    : { ok: true, body: ordinaryBody ?? encoded.encoded.slice(newline + 1) };
}

/** Preserve ordinary Solid JSON; typed bodies carry an explicit codec marker. */
export function encodeTransportJson(
  value: unknown,
  walkOptions?: TransportWalkOptions,
): TransportJsonResult {
  const encoded = encodeTransportValue(value, walkOptions);
  if (!encoded.ok) return encoded;
  // Never stringify typed payloads: Date and undefined would lose identity.
  if (!encoded.encoded.startsWith(`${CODEC_DOMAIN_VALUE}\n`)) return projectJson(encoded);
  try {
    return projectJson(encoded, JSON.stringify(value));
  } catch {
    return fail("encode-failed");
  }
}

export function encodeTransportTupleJson(
  args: readonly unknown[],
  walkOptions?: TransportWalkOptions,
): TransportJsonResult {
  return projectJson(encodeTransportTuple(args, walkOptions));
}

function decodeJson(
  body: string,
  codec: string | null | undefined,
  tuple: boolean,
  walkOptions?: TransportWalkOptions,
): DecodeResult {
  if (codec !== undefined && codec !== null) {
    if (codec !== TRANSPORT_CODEC_REVISION) return failDecode("domain-mismatch");
    return tuple
      ? decodeTransportTuple(body, walkOptions)
      : decodeTransportValue(body, walkOptions);
  }
  try {
    const value: unknown = JSON.parse(body);
    return tuple && !Array.isArray(value) ? failDecode("tuple-not-array") : { ok: true, value };
  } catch {
    return failDecode("json-parse-failed");
  }
}

export function decodeTransportJson(
  body: string,
  codec?: string | null,
  walkOptions?: TransportWalkOptions,
): DecodeResult {
  return decodeJson(body, codec, false, walkOptions);
}

export function decodeTransportTupleJson(
  body: string,
  codec?: string | null,
  walkOptions?: TransportWalkOptions,
): DecodeResult {
  return decodeJson(body, codec, true, walkOptions);
}

/**
 * Decode the durable full-contract binding snapshot. This is intentionally an
 * internal module export: journal/coordinator boundaries use it to prove that
 * binding bytes are a validated callable contract rather than an opaque value.
 */
export function decodeCallableBinding(
  encoded: string,
  walkOptions?: TransportWalkOptions,
): ServerCallableContract | undefined {
  const decoded = decodeTransportValue(encoded, walkOptions);
  if (!decoded.ok) return undefined;
  const checked = validateCallableContract(decoded.value, walkOptions);
  if (!checked.ok) return undefined;
  const reencoded = encodeTransportValue(checked.contract, walkOptions);
  return reencoded.ok && reencoded.encoded === encoded ? checked.contract : undefined;
}

/**
 * Validate against contract, then canonically encode. Validation failures are
 * typed values, not diagnostics emitted by this package.
 */
export function encodeValidatedValue(
  value: unknown,
  contract: TransportValueContract,
  walkOptions?: TransportWalkOptions,
): CodecResult {
  const v = validateTransportValue(value, contract, [], walkOptions);
  if (!v.ok) return { ok: false, failure: v.failure };
  return encodeTransportValue(v.value, walkOptions);
}

export function encodeValidatedTuple(
  args: readonly unknown[],
  contract: readonly TransportValueContract[] | TransportTupleContract,
  walkOptions?: TransportWalkOptions,
): CodecResult {
  const v = validateTransportTuple(
    args,
    Array.isArray(contract) ? { elements: contract } : (contract as TransportTupleContract),
    walkOptions,
  );
  if (!v.ok) return { ok: false, failure: v.failure };
  return encodeTransportTuple(v.value as readonly unknown[], walkOptions);
}
