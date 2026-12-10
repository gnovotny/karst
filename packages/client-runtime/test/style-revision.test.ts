import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
/** Style-revision identity: the branded id and its coded KST_STYLE_TRANSFER_INVARIANT_BROKEN refusal. */
import { describe, expect, test } from "vitest";

import { StyleRevisionError, asStyleRevisionId, isStyleRevisionId } from "../src/style-revision";

describe("style-revision identity", () => {
  test("admits a b3: content id and refuses anything else with the coded thrown form", () => {
    const valid = `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    expect(asStyleRevisionId(valid)).toBe(valid);
    expect(() => asStyleRevisionId("b3:nope")).toThrow(StyleRevisionError);
    expect(() => asStyleRevisionId(7)).toThrowError(
      expect.objectContaining({
        code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
        reason: "invalid-style-id",
        diagnostic: expect.objectContaining({
          code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
          reason: "invalid-style-id",
        }),
      }),
    );
    expect(isStyleRevisionId(valid)).toBe(true);
    expect(isStyleRevisionId(`b3:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`)).toBe(false);
  });
});
