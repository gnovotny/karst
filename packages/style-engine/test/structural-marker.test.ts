/** The pinned-Tailwind structural-marker grammar (`group`, `peer` and their named forms). */
import { describe, expect, test } from "vitest";

import { isPinnedTailwindStructuralMarker, TAILWIND_STRUCTURAL_MARKER_BASES } from "../src/index";

describe("pinned structural-marker grammar", () => {
  test("keeps the structural-marker base vocabulary closed", () => {
    expect(TAILWIND_STRUCTURAL_MARKER_BASES).toEqual(["group", "peer"]);
    expect(isPinnedTailwindStructuralMarker("bogusmarker")).toBe(false);
    expect(isPinnedTailwindStructuralMarker("bogusmarker/name")).toBe(false);
  });

  test.each(["group", "group/card", "group/x.y", "peer", "peer/field", "peer/x%y"])(
    "recognizes structural marker %s",
    (candidate) => {
      expect(isPinnedTailwindStructuralMarker(candidate)).toBe(true);
    },
  );

  test.each([
    "group/",
    "group/x:y",
    "group/x/y",
    "group/x@y",
    "group/é",
    "peer/[field]",
    "group-hover:block",
  ])("keeps near miss %s outside the grammar", (candidate) => {
    expect(isPinnedTailwindStructuralMarker(candidate)).toBe(false);
  });
});
