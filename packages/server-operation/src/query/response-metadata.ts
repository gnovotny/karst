import { sha256 } from "@karst/crypto";
import { encodeTransportValue } from "../index";
import type { ChangeCursor } from "./change-stream";

import {
  INVOCATION_COVERAGE_MAX_BYTES,
  validateInvocationCoverage,
  type InvocationCoverageV1,
  type QueryCoverageRequestV1,
} from "./coverage";

const encoder = new TextEncoder();
const DIGEST_DOMAIN = "query-response-value-v1\0";
const HEX = "0123456789abcdef";

/** This record is paired with the value in one response body. */
export interface QueryResponseMetadataV3 {
  readonly revision: 3;
  readonly queryKey: string;
  readonly sourceServerReferenceId: string;
  readonly encodedArguments: string;
  readonly binding: string;
  readonly head: ChangeCursor;
  readonly valueDigest: string;
  readonly coverage: InvocationCoverageV1 | null;
  readonly coverageFault?: Readonly<{
    readonly axis: "coverage-bytes" | "coverage-tokens" | "request-header-bytes";
    readonly actual: number;
    readonly limit: number;
  }>;
}

export interface QueryResponseMetadataInput {
  readonly queryKey: string;
  readonly sourceServerReferenceId: string;
  readonly encodedArguments: string;
  readonly binding: string;
  readonly head: ChangeCursor;
  readonly value: unknown;
  readonly coverage: InvocationCoverageV1 | null;
  readonly coverageRequest?: QueryCoverageRequestV1;
  readonly coverageCapacity?: QueryResponseMetadataV3["coverageFault"];
}

export function queryResponseValueDigest(value: unknown): string | undefined {
  const encoded = encodeTransportValue(value);
  if (!encoded.ok) return undefined;
  const digest = sha256(encoder.encode(DIGEST_DOMAIN + encoded.encoded));
  let result = "";
  for (const byte of digest) result += HEX[byte >> 4]! + HEX[byte & 15]!;
  return result;
}

export function createQueryResponseMetadataV3(
  input: QueryResponseMetadataInput,
): QueryResponseMetadataV3 | undefined {
  if (
    typeof input.queryKey !== "string" ||
    input.queryKey.length === 0 ||
    typeof input.sourceServerReferenceId !== "string" ||
    input.sourceServerReferenceId.length === 0 ||
    typeof input.encodedArguments !== "string" ||
    typeof input.binding !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(input.binding) ||
    typeof input.head?.streamId !== "string" ||
    input.head.streamId.length === 0 ||
    typeof input.head.position !== "string" ||
    !/^(0|[1-9][0-9]*)$/.test(input.head.position)
  )
    return undefined;
  const valueDigest = queryResponseValueDigest(input.value);
  if (valueDigest === undefined) return undefined;
  let coverage: InvocationCoverageV1 | null = null;
  if (input.coverage !== null && input.coverageRequest !== undefined) {
    const checked = validateInvocationCoverage(input.coverageRequest, input.coverage);
    if (checked.ok) coverage = checked.coverage;
  }
  const metadata = Object.freeze({
    revision: 3 as const,
    queryKey: input.queryKey,
    sourceServerReferenceId: input.sourceServerReferenceId,
    encodedArguments: input.encodedArguments,
    binding: input.binding,
    head: Object.freeze({ ...input.head }),
    valueDigest,
    coverage,
    ...(input.coverageCapacity === undefined ? {} : { coverageFault: input.coverageCapacity }),
  });
  if (encoder.encode(JSON.stringify(metadata)).byteLength <= INVOCATION_COVERAGE_MAX_BYTES) {
    return metadata;
  }
  const withoutCoverage = Object.freeze({
    ...metadata,
    coverage: null,
    coverageFault: Object.freeze({
      axis: "coverage-bytes" as const,
      actual: encoder.encode(JSON.stringify(metadata)).byteLength,
      limit: INVOCATION_COVERAGE_MAX_BYTES,
    }),
  });
  return encoder.encode(JSON.stringify(withoutCoverage)).byteLength <= INVOCATION_COVERAGE_MAX_BYTES
    ? withoutCoverage
    : undefined;
}

export function validateQueryResponseMetadataV3(
  value: unknown,
  expected: {
    readonly queryKey: string;
    readonly sourceServerReferenceId: string;
    readonly encodedArguments: string;
    readonly payload: unknown;
    readonly coverageRequest?: QueryCoverageRequestV1;
  },
): QueryResponseMetadataV3 | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const required = [
    "revision",
    "queryKey",
    "sourceServerReferenceId",
    "encodedArguments",
    "binding",
    "head",
    "valueDigest",
    "coverage",
  ];
  const keys = Object.keys(record);
  if (
    keys.length !== (record["coverageFault"] === undefined ? 8 : 9) ||
    required.some((key) => !Object.hasOwn(record, key)) ||
    keys.some((key) => !required.includes(key) && key !== "coverageFault") ||
    record["revision"] !== 3 ||
    record["queryKey"] !== expected.queryKey ||
    record["sourceServerReferenceId"] !== expected.sourceServerReferenceId ||
    record["encodedArguments"] !== expected.encodedArguments ||
    typeof record["binding"] !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(record["binding"]) ||
    typeof record["valueDigest"] !== "string" ||
    record["valueDigest"] !== queryResponseValueDigest(expected.payload)
  )
    return undefined;
  const head = record["head"];
  if (
    head === null ||
    typeof head !== "object" ||
    Array.isArray(head) ||
    Object.keys(head).length !== 2 ||
    typeof (head as ChangeCursor).streamId !== "string" ||
    typeof (head as ChangeCursor).position !== "string" ||
    !/^(0|[1-9][0-9]*)$/.test((head as ChangeCursor).position)
  )
    return undefined;
  if (record["coverage"] !== null) {
    if (expected.coverageRequest === undefined) return undefined;
    if (!validateInvocationCoverage(expected.coverageRequest, record["coverage"]).ok)
      return undefined;
  }
  if (record["coverageFault"] !== undefined) {
    const fault = record["coverageFault"];
    if (
      record["coverage"] !== null ||
      fault === null ||
      typeof fault !== "object" ||
      Array.isArray(fault) ||
      Object.keys(fault).length !== 3 ||
      !["coverage-bytes", "coverage-tokens", "request-header-bytes"].includes(
        (fault as { axis?: string }).axis ?? "",
      ) ||
      typeof (fault as { actual?: unknown }).actual !== "number" ||
      !Number.isSafeInteger((fault as { actual: number }).actual) ||
      (fault as { actual: number }).actual < 0 ||
      typeof (fault as { limit?: unknown }).limit !== "number" ||
      !Number.isSafeInteger((fault as { limit: number }).limit) ||
      (fault as { limit: number }).limit < 1
    )
      return undefined;
  }
  try {
    if (encoder.encode(JSON.stringify(value)).byteLength > INVOCATION_COVERAGE_MAX_BYTES) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return value as QueryResponseMetadataV3;
}
