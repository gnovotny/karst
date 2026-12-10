/**
 * Service error-boundary adapter for canonical artifact identity primitives.
 * Not a second normalization: every framed field is an NF
 * content id or already-reified contract data through `encodeTransportValue`.
 */
import { hashCanonicalFieldTuple } from "@karst/crypto";
import { encodeTransportValue } from "@karst/server-operation";

import { PublishError } from "./publish-error";

/**
 * Encode ONE contract field through the owned canonical contract codec.
 *
 * `encodeTransportValue` returns a discriminated union with NO `encoded` field on
 * the failure arm (`packages/server-operation/src/canonical-codec.ts`). `ok:false`
 * is a HARD refusal of the whole derivation: it may never fall through to `""`,
 * `undefined`, `String(result)`, or any other default. Two unencodable values
 * collapsing onto one default string would give two semantically DIFFERENT
 * declarations the SAME version — silent success, wrong, in the exact rule that
 * has already been falsified once. The refusal is a code-less {@link PublishError}
 * per plan Constraint 3 (the project service publish boundary mints no registered diagnostic).
 */
export function encodedContractField(value: unknown, field: string): string {
  const result = encodeTransportValue(value);
  if (!result.ok) {
    throw new PublishError(
      `artifact version derivation refused: ${field} is not encodable by the ` +
        `canonical contract codec (${result.failure.reason})`,
    );
  }
  return result.encoded;
}

/**
 * Domain-separated fingerprint over an ORDERED field list. Framing is
 * `hash(len(domain) ++ domain ++ uvarint(n) ++ (len(f) ++ f)*)`, following
 * `declarationContractFingerprint()` (`rederive-declarations.ts:657-678`).
 *
 * Length prefixes plus the field count are what make the framing injective:
 * neither field boundaries nor field ORDER can be forged by concatenation, so
 * reordering the tuple (or an effect list inside a field) changes the digest.
 */
export async function artifactFingerprint(
  domain: string,
  fields: readonly string[],
): Promise<string> {
  return hashCanonicalFieldTuple(domain, fields);
}
