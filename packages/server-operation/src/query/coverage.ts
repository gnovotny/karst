import {
  ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES,
  ACTIVE_QUERY_KEYS_MAX_ROWS,
  base64urlDecode,
  base64urlEncode,
} from "./active-key";
import { decodeOperationResult } from "../index";

export const QUERY_COVERAGE_HEADER = "x-karst-query-coverage" as const;
export const QUERY_COVERAGE_REVISION = 1 as const;

/** One exact roster captured before a query begins. Token order is submission order. */
export interface QueryCoverageRequestV1 {
  readonly revision: typeof QUERY_COVERAGE_REVISION;
  readonly rosterRevision: number;
  readonly tokens: readonly string[];
}

export type QueryCoverageRequestRefusal =
  | "malformed-request"
  | "too-many-tokens"
  | "duplicate-token"
  | "request-too-large"
  | "noncanonical-request";

export type QueryCoverageRequestResult =
  | { readonly ok: true; readonly request: QueryCoverageRequestV1 }
  | { readonly ok: false; readonly reason: QueryCoverageRequestRefusal };

export type InvocationCoverageRowV1 =
  | {
      readonly token: string;
      readonly status: "covered";
      readonly committedFence: number;
      readonly encodedResult: string;
    }
  | { readonly token: string; readonly status: "uncovered" | "unknown" };

/** Paired evidence for exactly the captured roster, never a query-cache inference. */
export interface InvocationCoverageV1 {
  readonly revision: 1;
  readonly rosterRevision: number;
  readonly rows: readonly InvocationCoverageRowV1[];
}

export type InvocationCoverageRefusal =
  | "malformed-evidence"
  | "roster-mismatch"
  | "evidence-too-large"
  | "invalid-result";

export type InvocationCoverageResult =
  | { readonly ok: true; readonly coverage: InvocationCoverageV1 }
  | { readonly ok: false; readonly reason: InvocationCoverageRefusal };

export const INVOCATION_COVERAGE_MAX_BYTES = 256 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function refuse(reason: QueryCoverageRequestRefusal): QueryCoverageRequestResult {
  return Object.freeze({ ok: false as const, reason });
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function ownRequest(value: unknown): QueryCoverageRequestResult {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return refuse("malformed-request");
  }
  const record = value as Record<string, unknown>;
  if (
    !exactKeys(record, ["revision", "rosterRevision", "tokens"]) ||
    record["revision"] !== QUERY_COVERAGE_REVISION ||
    typeof record["rosterRevision"] !== "number" ||
    !Number.isSafeInteger(record["rosterRevision"]) ||
    record["rosterRevision"] < 1 ||
    !Array.isArray(record["tokens"])
  )
    return refuse("malformed-request");
  if (record["tokens"].length > ACTIVE_QUERY_KEYS_MAX_ROWS) return refuse("too-many-tokens");
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const token of record["tokens"]) {
    if (typeof token !== "string" || !/^[0-9a-f]{32}$/.test(token)) {
      return refuse("malformed-request");
    }
    if (seen.has(token)) return refuse("duplicate-token");
    seen.add(token);
    tokens.push(token);
  }
  return Object.freeze({
    ok: true as const,
    request: Object.freeze({
      revision: QUERY_COVERAGE_REVISION,
      rosterRevision: record["rosterRevision"],
      tokens: Object.freeze(tokens),
    }),
  });
}

/** Canonical JSON/base64url header; no partial roster is representable. */
export function encodeQueryCoverageRequest(input: QueryCoverageRequestV1): string | undefined {
  const checked = ownRequest(input);
  if (!checked.ok) return undefined;
  const encoded = base64urlEncode(encoder.encode(JSON.stringify(checked.request)));
  return encoded.length <= ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES ? encoded : undefined;
}

export function decodeQueryCoverageRequest(header: unknown): QueryCoverageRequestResult {
  if (typeof header !== "string") return refuse("malformed-request");
  if (header.length > ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES) return refuse("request-too-large");
  const bytes = base64urlDecode(header);
  if (bytes === undefined) return refuse("malformed-request");
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(bytes));
  } catch {
    return refuse("malformed-request");
  }
  const checked = ownRequest(value);
  if (!checked.ok) return checked;
  return encodeQueryCoverageRequest(checked.request) === header
    ? checked
    : refuse("noncanonical-request");
}

/** Refuses partial, cross-roster and malformed evidence before any prediction can retire. */
export function validateInvocationCoverage(
  request: QueryCoverageRequestV1,
  value: unknown,
): InvocationCoverageResult {
  const expected = ownRequest(request);
  if (!expected.ok) return Object.freeze({ ok: false, reason: "malformed-evidence" });
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return Object.freeze({ ok: false, reason: "malformed-evidence" });
  }
  const record = value as Record<string, unknown>;
  if (
    !exactKeys(record, ["revision", "rosterRevision", "rows"]) ||
    record["revision"] !== 1 ||
    !Array.isArray(record["rows"])
  ) {
    return Object.freeze({ ok: false, reason: "malformed-evidence" });
  }
  if (
    record["rosterRevision"] !== expected.request.rosterRevision ||
    record["rows"].length !== expected.request.tokens.length
  ) {
    return Object.freeze({ ok: false, reason: "roster-mismatch" });
  }
  try {
    if (encoder.encode(JSON.stringify(value)).byteLength > INVOCATION_COVERAGE_MAX_BYTES) {
      return Object.freeze({ ok: false, reason: "evidence-too-large" });
    }
  } catch {
    return Object.freeze({ ok: false, reason: "malformed-evidence" });
  }
  const rows: InvocationCoverageRowV1[] = [];
  for (let index = 0; index < record["rows"].length; index += 1) {
    const raw: unknown = record["rows"][index];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return Object.freeze({ ok: false, reason: "malformed-evidence" });
    }
    const row = raw as Record<string, unknown>;
    if (row["token"] !== expected.request.tokens[index]) {
      return Object.freeze({ ok: false, reason: "roster-mismatch" });
    }
    if (row["status"] === "covered") {
      if (
        !exactKeys(row, ["token", "status", "committedFence", "encodedResult"]) ||
        typeof row["committedFence"] !== "number" ||
        !Number.isSafeInteger(row["committedFence"]) ||
        row["committedFence"] < 1 ||
        typeof row["encodedResult"] !== "string"
      ) {
        return Object.freeze({ ok: false, reason: "malformed-evidence" });
      }
      if (!decodeOperationResult(row["encodedResult"]).ok) {
        return Object.freeze({ ok: false, reason: "invalid-result" });
      }
      rows.push(
        Object.freeze({
          token: row["token"] as string,
          status: "covered",
          committedFence: row["committedFence"],
          encodedResult: row["encodedResult"],
        }),
      );
    } else if (row["status"] === "uncovered" || row["status"] === "unknown") {
      if (!exactKeys(row, ["token", "status"])) {
        return Object.freeze({ ok: false, reason: "malformed-evidence" });
      }
      rows.push(Object.freeze({ token: row["token"] as string, status: row["status"] }));
    } else {
      return Object.freeze({ ok: false, reason: "malformed-evidence" });
    }
  }
  return Object.freeze({
    ok: true,
    coverage: Object.freeze({
      revision: 1,
      rosterRevision: expected.request.rosterRevision,
      rows: Object.freeze(rows),
    }),
  });
}
