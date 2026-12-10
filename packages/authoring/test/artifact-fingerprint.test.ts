/**
 * The version-fingerprint framing chokepoint.
 *
 * Both artifact versions are digests over a length-prefixed, domain-separated
 * field list, and every contract-shaped field passes through ONE codec call.
 * Production gets this right today; nothing defended it, which is why the
 * fallthrough mutant below (`result.ok ? result.encoded : ""`) survived an earlier
 * mutation pass with the whole suite green.
 */
import { describe, expect, it } from "vitest";

import { artifactFingerprint, encodedContractField } from "../src/artifact-fingerprint";
import { PublishError } from "../src/publish-error";

const OPERATION_DOMAIN = "server-operation-version-v1";
const QUERY_DOMAIN = "server-query-version-v1";

/** What a caller would observe from the codec seam, refusal included. */
function encodeOutcome(
  value: unknown,
):
  | { readonly ok: true; readonly encoded: string }
  | { readonly ok: false; readonly error: unknown } {
  try {
    return { ok: true, encoded: encodedContractField(value, "result contract") };
  } catch (error) {
    return { ok: false, error };
  }
}

describe("artifact fingerprint — the codec failure arm is a hard refusal", () => {
  // The highest-consequence gap on this surface: `encodeTransportValue` returns a
  // discriminated union with NO `encoded` on the failure arm, so any default
  // ("" / undefined / String(result)) gives two DIFFERENT declarations the SAME
  // version.
  it("refuses every unencodable contract field instead of defaulting", () => {
    for (const value of [undefined, 1n, Symbol("scope"), () => 1, new Map()]) {
      const outcome = encodeOutcome(value);
      // oxlint-disable-next-line typescript/no-base-to-string -- labels a non-JSON value; JSON.stringify throws on bigint
      expect(outcome.ok, `${String(value)} must not encode`).toBe(false);
      expect(outcome.ok === false && outcome.error).toBeInstanceOf(PublishError);
      expect(outcome.ok === false && (outcome.error as PublishError).fault).toBe("system");
      expect(outcome.ok === false && (outcome.error as Error).message).toContain("result contract");
    }
  });
});

describe("artifact fingerprint — framing is injective", () => {
  it("commits field ORDER, so a reversed effect list is a different version", async () => {
    const reads = "reads todo (exact)";
    const writes = "writes user (exact)";
    const ascending = encodedContractField(
      { direct: [reads, writes], transitive: [] },
      "operation effects",
    );
    const reversed = encodedContractField(
      { direct: [writes, reads], transitive: [] },
      "operation effects",
    );
    expect(ascending).not.toBe(reversed);
    expect(await artifactFingerprint(OPERATION_DOMAIN, ["decl", ascending])).not.toBe(
      await artifactFingerprint(OPERATION_DOMAIN, ["decl", reversed]),
    );
  });

  it("commits field boundaries and the field count", async () => {
    const split = await artifactFingerprint(QUERY_DOMAIN, ["a", "b"]);
    expect(split).not.toBe(await artifactFingerprint(QUERY_DOMAIN, ["b", "a"]));
    expect(split).not.toBe(await artifactFingerprint(QUERY_DOMAIN, ["ab"]));
    expect(split).not.toBe(await artifactFingerprint(QUERY_DOMAIN, ["a", "b", ""]));
  });

  it("separates the two version domains", async () => {
    const fields = ["b3:same", "same-contract"];
    expect(await artifactFingerprint(OPERATION_DOMAIN, fields)).not.toBe(
      await artifactFingerprint(QUERY_DOMAIN, fields),
    );
  });

  it("is a pure function of domain and fields", async () => {
    const fields = ["b3:decl", "contract", "program:todo", "activation:1"];
    expect(await artifactFingerprint(OPERATION_DOMAIN, fields)).toBe(
      await artifactFingerprint(OPERATION_DOMAIN, [...fields]),
    );
  });
});
