import { decodeTransportTuple } from "../index";

import { QUERY_WIRE_MAX_ARGUMENT_BYTES } from "./limits";
import {
  decodeQueryCoverageRequest,
  encodeQueryCoverageRequest,
  type QueryCoverageRequestV1,
} from "./coverage";

export const ACTIVE_QUERY_KEYS_HEADER = "X-Karst-Active-Query-Keys" as const;
export const ACTIVE_QUERY_KEYS_REVISION = 3 as const;

/**
 * The action body remains Solid-owned. This bounded header carries the client's Router match and
 * canonical argument keys; opaque query scopes never cross the wire. All of it is client material:
 * the host validates it against the selected artifact.
 */
export const ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES = 12 * 1024;
export const ACTIVE_QUERY_KEYS_MAX_ROWS = 256;

export interface ActiveQueryKeyRequestRow {
  readonly queryUseSiteId: string;
  readonly queryVersion: string;
  readonly encodedArguments: string;
  readonly coverage?: QueryCoverageRequestV1;
}

/** One level of the client's Router match, root to leaf, with the params Router gave that level. */
export interface ActiveQueryRouteMatch {
  readonly routeId: string;
  readonly params: Readonly<Record<string, string>>;
}

export interface ActiveQueryKeyRequest {
  readonly revision: typeof ACTIVE_QUERY_KEYS_REVISION;
  readonly leafRouteId: string;
  readonly matches: readonly ActiveQueryRouteMatch[];
  readonly keys: readonly ActiveQueryKeyRequestRow[];
}

export interface DecodedActiveQueryKeyRequestRow extends ActiveQueryKeyRequestRow {
  readonly arguments: readonly unknown[];
}

export interface DecodedActiveQueryKeyRequest {
  readonly revision: typeof ACTIVE_QUERY_KEYS_REVISION;
  readonly leafRouteId: string;
  readonly matches: readonly ActiveQueryRouteMatch[];
  readonly keys: readonly DecodedActiveQueryKeyRequestRow[];
}

export type ActiveQueryKeyRequestRefusalReason =
  | "malformed-request"
  | "request-too-large"
  | "too-many-keys"
  | "duplicate-key"
  | "noncanonical-request"
  | "invalid-arguments";

export type ActiveQueryKeyRequestResult =
  | { readonly ok: true; readonly request: DecodedActiveQueryKeyRequest }
  | { readonly ok: false; readonly reason: ActiveQueryKeyRequestRefusalReason };

const UTF8 = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function refuse(reason: ActiveQueryKeyRequestRefusalReason): ActiveQueryKeyRequestResult {
  return Object.freeze({ ok: false as const, reason });
}

function compareRows(left: ActiveQueryKeyRequestRow, right: ActiveQueryKeyRequestRow): number {
  return left.queryUseSiteId < right.queryUseSiteId
    ? -1
    : left.queryUseSiteId > right.queryUseSiteId
      ? 1
      : left.encodedArguments < right.encodedArguments
        ? -1
        : left.encodedArguments > right.encodedArguments
          ? 1
          : 0;
}

/** @internal Shared canonical header codec for active keys and coverage rosters. */
export function base64urlEncode(bytes: Uint8Array): string {
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const word = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    encoded += BASE64URL[(word >>> 18) & 63]!;
    encoded += BASE64URL[(word >>> 12) & 63]!;
    if (second !== undefined) encoded += BASE64URL[(word >>> 6) & 63]!;
    if (third !== undefined) encoded += BASE64URL[word & 63]!;
  }
  return encoded;
}

/** @internal Canonicality is checked by each owning request decoder. */
export function base64urlDecode(value: string): Uint8Array | undefined {
  if (value.length === 0 || value.length % 4 === 1) return undefined;
  const output = new Uint8Array(Math.floor((value.length * 3) / 4));
  let offset = 0;
  for (let index = 0; index < value.length; index += 4) {
    const chunkLength = Math.min(4, value.length - index);
    let word = 0;
    for (let digit = 0; digit < 4; digit += 1) {
      const character = digit < chunkLength ? value[index + digit]! : "A";
      const sixBits = BASE64URL.indexOf(character);
      if (sixBits < 0) return undefined;
      word = (word << 6) | sixBits;
    }
    output[offset++] = (word >>> 16) & 255;
    if (chunkLength > 2) output[offset++] = (word >>> 8) & 255;
    if (chunkLength > 3) output[offset++] = word & 255;
  }
  return output.slice(0, offset);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

/** A match row with its params in canonical order; undefined when it is malformed. */
function normalizedMatch(value: unknown): ActiveQueryRouteMatch | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const params = row["params"];
  if (
    !exactKeys(row, ["routeId", "params"]) ||
    typeof row["routeId"] !== "string" ||
    row["routeId"].length === 0 ||
    params === null ||
    typeof params !== "object" ||
    Array.isArray(params)
  )
    return undefined;
  const entries = Object.entries(params).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  if (entries.some(([, param]) => typeof param !== "string")) return undefined;
  return Object.freeze({
    routeId: row["routeId"],
    params: Object.freeze(Object.fromEntries(entries) as Record<string, string>),
  });
}

function normalizedRequest(value: unknown): ActiveQueryKeyRequestResult {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return refuse("malformed-request");
  }
  const request = value as Record<string, unknown>;
  if (
    !exactKeys(request, ["revision", "leafRouteId", "matches", "keys"]) ||
    request["revision"] !== ACTIVE_QUERY_KEYS_REVISION ||
    typeof request["leafRouteId"] !== "string" ||
    request["leafRouteId"].length === 0 ||
    !Array.isArray(request["matches"]) ||
    request["matches"].length === 0 ||
    !Array.isArray(request["keys"])
  ) {
    return refuse("malformed-request");
  }
  if (request["keys"].length > ACTIVE_QUERY_KEYS_MAX_ROWS) {
    return refuse("too-many-keys");
  }
  const matches: ActiveQueryRouteMatch[] = [];
  for (const value of request["matches"]) {
    const match = normalizedMatch(value);
    if (match === undefined) return refuse("malformed-request");
    matches.push(match);
  }

  const seen = new Set<string>();
  const rows: DecodedActiveQueryKeyRequestRow[] = [];
  for (const value of request["keys"]) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return refuse("malformed-request");
    }
    const row = value as Record<string, unknown>;
    if (
      !exactKeys(
        row,
        row["coverage"] === undefined
          ? ["queryUseSiteId", "queryVersion", "encodedArguments"]
          : ["queryUseSiteId", "queryVersion", "encodedArguments", "coverage"],
      ) ||
      typeof row["queryUseSiteId"] !== "string" ||
      row["queryUseSiteId"].length === 0 ||
      typeof row["queryVersion"] !== "string" ||
      row["queryVersion"].length === 0 ||
      typeof row["encodedArguments"] !== "string" ||
      UTF8.encode(row["encodedArguments"]).length > QUERY_WIRE_MAX_ARGUMENT_BYTES
    ) {
      return refuse("malformed-request");
    }
    const decoded = decodeTransportTuple(row["encodedArguments"]);
    if (!decoded.ok || !Array.isArray(decoded.value)) {
      return refuse("invalid-arguments");
    }
    let coverage: QueryCoverageRequestV1 | undefined;
    if (row["coverage"] !== undefined) {
      const encodedCoverage = encodeQueryCoverageRequest(row["coverage"] as QueryCoverageRequestV1);
      if (encodedCoverage === undefined) return refuse("malformed-request");
      const checkedCoverage = decodeQueryCoverageRequest(encodedCoverage);
      if (!checkedCoverage.ok) return refuse("malformed-request");
      coverage = checkedCoverage.request;
    }
    const identity = `${row["queryUseSiteId"]}\0${row["encodedArguments"]}`;
    if (seen.has(identity)) return refuse("duplicate-key");
    seen.add(identity);
    rows.push(
      Object.freeze({
        queryUseSiteId: row["queryUseSiteId"],
        queryVersion: row["queryVersion"],
        encodedArguments: row["encodedArguments"],
        arguments: decoded.value,
        ...(coverage === undefined ? {} : { coverage }),
      }),
    );
  }
  rows.sort(compareRows);
  return Object.freeze({
    ok: true as const,
    request: Object.freeze({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: request["leafRouteId"],
      matches: Object.freeze(matches),
      keys: Object.freeze(rows),
    }),
  });
}

function serializableRequest(request: DecodedActiveQueryKeyRequest): ActiveQueryKeyRequest {
  return Object.freeze({
    revision: ACTIVE_QUERY_KEYS_REVISION,
    leafRouteId: request.leafRouteId,
    matches: request.matches,
    keys: Object.freeze(
      request.keys.map((row) =>
        Object.freeze({
          queryUseSiteId: row.queryUseSiteId,
          queryVersion: row.queryVersion,
          encodedArguments: row.encodedArguments,
          ...(row.coverage === undefined ? {} : { coverage: row.coverage }),
        }),
      ),
    ),
  });
}

export function encodeActiveQueryKeyRequest(input: ActiveQueryKeyRequest): string | undefined {
  let checked: ActiveQueryKeyRequestResult;
  try {
    checked = normalizedRequest(input);
  } catch {
    return undefined;
  }
  if (!checked.ok) return undefined;
  const body = UTF8.encode(JSON.stringify(serializableRequest(checked.request)));
  const encoded = base64urlEncode(body);
  return encoded.length <= ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES ? encoded : undefined;
}

export function decodeActiveQueryKeyRequest(header: unknown): ActiveQueryKeyRequestResult {
  if (typeof header !== "string" || header.length > ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES) {
    return refuse(typeof header === "string" ? "request-too-large" : "malformed-request");
  }
  const bytes = base64urlDecode(header);
  if (bytes === undefined) return refuse("malformed-request");
  let parsed: unknown;
  try {
    parsed = JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    return refuse("malformed-request");
  }
  let checked: ActiveQueryKeyRequestResult;
  try {
    checked = normalizedRequest(parsed);
  } catch {
    return refuse("malformed-request");
  }
  if (!checked.ok) return checked;
  const canonical = encodeActiveQueryKeyRequest(serializableRequest(checked.request));
  if (canonical !== header) return refuse("noncanonical-request");
  return checked;
}
