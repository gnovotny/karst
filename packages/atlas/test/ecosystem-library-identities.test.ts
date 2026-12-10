import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";
import {
  ECOSYSTEM_LIBRARY_IDS_EXPORT,
  ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT,
  ecosystemLibraryNamespacesFromNamespace,
} from "../src/ecosystem-library-identities";

describe("exact library root namespaces", () => {
  it("preserves each specifier's default, colliding names and live values", () => {
    let live = 1;
    const left = {
      default: () => "left",
      same: "left",
      get value() {
        return live;
      },
    };
    const right = { default: () => "right", same: "right" };
    const leftId = `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const rightId = `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const namespaces = ecosystemLibraryNamespacesFromNamespace({
      [ECOSYSTEM_LIBRARY_IDS_EXPORT]: { left: leftId, right: rightId },
      [ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT]: { left, right },
    });
    expect(namespaces.get(leftId)).toBe(left);
    expect(namespaces.get(rightId)).toBe(right);
    expect(namespaces.get(leftId)?.default).toBe(left.default);
    expect(namespaces.get(rightId)?.same).toBe("right");
    live = 2;
    expect(namespaces.get(leftId)?.value).toBe(2);
    expect(() =>
      ecosystemLibraryNamespacesFromNamespace({
        [ECOSYSTEM_LIBRARY_IDS_EXPORT]: { left: leftId },
      }),
    ).toThrow("exact root namespaces");
  });
});
