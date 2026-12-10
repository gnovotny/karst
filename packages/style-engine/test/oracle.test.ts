import { describe, expect, test } from "vitest";

import { semanticCssHasDeclaration } from "../src/oracle";

describe("semantic CSS declaration lookup", () => {
  test("finds an exact selector inside an optimizer-combined selector list", () => {
    const css = ".bg-background,.bg-background\\/80{background-color:var(--color-background)}";

    expect(
      semanticCssHasDeclaration(
        css,
        ".bg-background",
        "background-color",
        "var(--color-background)",
      ),
    ).toBe(true);
    expect(semanticCssHasDeclaration(css, ".bg", "background-color")).toBe(false);
  });
});
