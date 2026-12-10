import { describe, expect, it } from "vitest";
import { encodeTransportValue } from "@karst/server-operation";

import {
  decodeQueryCoverageRequest,
  encodeQueryCoverageRequest,
  validateInvocationCoverage,
  type QueryCoverageRequestV1,
} from "../../src/query/coverage";

const A = "0123456789abcdef0123456789abcdef";
const B = "fedcba9876543210fedcba9876543210";

function header(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

describe("query coverage roster carrier", () => {
  it("round-trips one ordered complete roster and freezes its checked tokens", () => {
    const request: QueryCoverageRequestV1 = { revision: 1, rosterRevision: 4, tokens: [B, A] };
    const encoded = encodeQueryCoverageRequest(request);
    expect(encoded).toBeDefined();
    const decoded = decodeQueryCoverageRequest(encoded);
    expect(decoded).toEqual({ ok: true, request });
    if (decoded.ok) {
      expect(Object.isFrozen(decoded.request)).toBe(true);
      expect(Object.isFrozen(decoded.request.tokens)).toBe(true);
    }
    expect(
      decodeQueryCoverageRequest(
        encodeQueryCoverageRequest({
          revision: 1,
          rosterRevision: 5,
          tokens: [],
        }),
      ),
    ).toMatchObject({ ok: true, request: { tokens: [] } });
  });

  it("refuses a missing, duplicate, malformed or noncanonical roster", () => {
    expect(
      encodeQueryCoverageRequest({ revision: 1, rosterRevision: 0, tokens: [A] }),
    ).toBeUndefined();
    expect(
      decodeQueryCoverageRequest(header({ revision: 1, rosterRevision: 1, tokens: [A, A] })),
    ).toEqual({ ok: false, reason: "duplicate-token" });
    expect(
      decodeQueryCoverageRequest(
        header({ revision: 1, rosterRevision: 1, tokens: [A.toUpperCase()] }),
      ),
    ).toEqual({ ok: false, reason: "malformed-request" });
    expect(
      decodeQueryCoverageRequest(header({ tokens: [A], rosterRevision: 1, revision: 1 })),
    ).toEqual({ ok: false, reason: "noncanonical-request" });
    expect(
      decodeQueryCoverageRequest(
        header({ revision: 1, rosterRevision: 1, tokens: [A], extra: true }),
      ),
    ).toEqual({ ok: false, reason: "malformed-request" });
  });

  it("refuses a roster or wire header above its existing bounds", () => {
    const tokens = Array.from({ length: 257 }, (_, index) => index.toString(16).padStart(32, "0"));
    expect(decodeQueryCoverageRequest(header({ revision: 1, rosterRevision: 1, tokens }))).toEqual({
      ok: false,
      reason: "too-many-tokens",
    });
    expect(decodeQueryCoverageRequest("x".repeat(12 * 1024 + 1))).toEqual({
      ok: false,
      reason: "request-too-large",
    });
  });
});

describe("paired invocation coverage", () => {
  const request: QueryCoverageRequestV1 = { revision: 1, rosterRevision: 8, tokens: [A, B] };
  const encoded = encodeTransportValue({ id: 3, title: "server corrected" });
  if (!encoded.ok) throw new Error("coverage fixture result");
  const valid = {
    revision: 1,
    rosterRevision: 8,
    rows: [
      { token: A, status: "covered", committedFence: 1, encodedResult: encoded.encoded },
      { token: B, status: "uncovered" },
    ],
  } as const;

  it("accepts and freezes only the complete ordered result-bearing roster", () => {
    const checked = validateInvocationCoverage(request, valid);
    expect(checked).toEqual({ ok: true, coverage: valid });
    if (checked.ok) {
      expect(Object.isFrozen(checked.coverage)).toBe(true);
      expect(Object.isFrozen(checked.coverage.rows)).toBe(true);
    }
  });

  it("refuses omitted, reordered, stale and malformed commit evidence", () => {
    expect(validateInvocationCoverage(request, { ...valid, rows: valid.rows.slice(0, 1) })).toEqual(
      { ok: false, reason: "roster-mismatch" },
    );
    expect(
      validateInvocationCoverage(request, { ...valid, rows: [...valid.rows].reverse() }),
    ).toEqual({ ok: false, reason: "roster-mismatch" });
    expect(validateInvocationCoverage(request, { ...valid, rosterRevision: 7 })).toEqual({
      ok: false,
      reason: "roster-mismatch",
    });
    expect(
      validateInvocationCoverage(request, {
        ...valid,
        rows: [{ ...valid.rows[0], encodedResult: "not a transport result" }, valid.rows[1]],
      }),
    ).toEqual({ ok: false, reason: "invalid-result" });
    expect(
      validateInvocationCoverage(request, {
        ...valid,
        rows: [{ ...valid.rows[0], committedFence: 0 }, valid.rows[1]],
      }),
    ).toEqual({ ok: false, reason: "malformed-evidence" });
  });
});
