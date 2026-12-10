/** Style-revision identity: a branded `b3:` content id and its coded KST_STYLE_TRANSFER_INVARIANT_BROKEN refusal. */

import { CANONICAL_DIGEST_HEX_LENGTH, isCanonicalId } from "@karst/crypto";

declare const styleRevisionIdBrand: unique symbol;

/**
 * A validated `b3:`-prefixed style revision id. Branded so an unvalidated wire
 * string cannot reach a cache key or an activation comparison by accident;
 * `asStyleRevisionId` is the only way in.
 */
export type StyleRevisionId = string & { readonly [styleRevisionIdBrand]: true };

/** Whether a value is a canonical BLAKE3-backed style revision id. */
export function isStyleRevisionId(value: unknown): value is StyleRevisionId {
  return typeof value === "string" && isCanonicalId("b3:", value);
}

/** Client KST_STYLE_TRANSFER_INVARIANT_BROKEN diagnostic for a wire style id that is not a `b3:` content id. */
export interface StyleTransferFault {
  readonly code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly category: "transfer-coherence";
  readonly reason: "invalid-style-id";
  readonly message: string;
}

const INVALID_STYLE_ID_MESSAGE = `style id is not b3: plus ${CANONICAL_DIGEST_HEX_LENGTH} lowercase hex digits`;

/** Thrown form of the KST_STYLE_TRANSFER_INVARIANT_BROKEN diagnostic. */
export class StyleRevisionError extends Error {
  readonly code = "KST_STYLE_TRANSFER_INVARIANT_BROKEN" as const;
  readonly fault = "system" as const;
  readonly category = "transfer-coherence" as const;
  readonly reason = "invalid-style-id" as const;
  readonly diagnostic: StyleTransferFault;

  constructor(detail: string) {
    const message = `${INVALID_STYLE_ID_MESSAGE}: ${detail}`;
    super(`KST_STYLE_TRANSFER_INVARIANT_BROKEN invalid-style-id: ${message}`);
    this.name = "StyleRevisionError";
    this.diagnostic = Object.freeze({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN" as const,
      fault: "system" as const,
      category: "transfer-coherence" as const,
      reason: "invalid-style-id" as const,
      message,
    });
  }
}

/** Validate a wire style id or refuse with the coded fault. */
export function asStyleRevisionId(value: unknown): StyleRevisionId {
  if (!isStyleRevisionId(value)) throw new StyleRevisionError(typeof value);
  return value;
}
