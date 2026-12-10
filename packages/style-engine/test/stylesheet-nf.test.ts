import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import { stylesheetIdOf } from "../src/import-resolver";
import { decodeRetainedStylesheet, encodeRetainedStylesheet } from "../src/stylesheet-identity";
import { normalizeStylesheetSyntax, printStylesheetNF } from "../src/stylesheet-nf";
import { PINNED_TAILWIND_ASSETS, TAILWIND_ASSET_PATHS } from "../src/tailwind-assets.gen";

const REQUIRED_SOURCE = `@import "tailwindcss";

@theme {
  --spacing-gutter: calc(var(--spacing) * 4);
}
`;

/** Live syntax normalization, with the identity production derives from it (no resolved imports). */
function normalize(source: string) {
  const result = normalizeStylesheetSyntax(source);
  if (!result.ok) return result;
  return {
    ...result,
    value: { ...result.value, stylesheetId: stylesheetIdOf(result.value.nf, []) },
  };
}

describe("restricted stylesheet normal form", () => {
  test("retained stylesheet material reproduces the existing normalized stylesheet identity", () => {
    const result = normalize(REQUIRED_SOURCE);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("normalization failed");
    const material = { canonicalCss: printStylesheetNF(result.value.nf), imports: [] };
    const bytes = encodeRetainedStylesheet(material);
    expect(hashCanonicalId("b3:", bytes)).toBe(result.value.stylesheetId);
    const recovered = decodeRetainedStylesheet(bytes, result.value.stylesheetId);
    expect(recovered.canonicalCss).toBe(material.canonicalCss);
    expect(recovered.imports).toEqual([]);
    expect(Object.isFrozen(recovered.imports)).toBe(true);
  });

  test("retained stylesheet refuses changed bytes and noncanonical framing", () => {
    const bytes = encodeRetainedStylesheet({ canonicalCss: ".a { color: red }", imports: [] });
    const id = hashCanonicalId("b3:", bytes);
    const changed = bytes.slice();
    changed[changed.length - 2]! ^= 1;
    expect(() => decodeRetainedStylesheet(changed, id)).toThrow(/identity mismatch/);
    const trailing = Uint8Array.from([...bytes, 0]);
    expect(() => decodeRetainedStylesheet(trailing, hashCanonicalId("b3:", trailing))).toThrow(
      /trailing/,
    );
    const truncated = bytes.slice(0, bytes.length - 1);
    expect(() => decodeRetainedStylesheet(truncated, hashCanonicalId("b3:", truncated))).toThrow(
      /truncated/,
    );
  });

  test("retained stylesheet pins the existing big-endian framing and import order", () => {
    const empty = encodeRetainedStylesheet({ canonicalCss: "", imports: [] });
    expect(Buffer.from(empty).toString("hex")).toBe(
      "000000107374796c6573686565742d6e662d7631000000000000000130",
    );
    const imports = [1, 2].map((n) => ({
      specifier: `./${n}.css`,
      virtualPath: `${n}.css`,
      contentId: `b3:${String(n).repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
    }));
    const ordered = encodeRetainedStylesheet({ canonicalCss: "", imports });
    const reversed = encodeRetainedStylesheet({
      canonicalCss: "",
      imports: [...imports].reverse(),
    });
    expect(ordered).not.toEqual(reversed);
    expect(decodeRetainedStylesheet(ordered, hashCanonicalId("b3:", ordered)).imports).toEqual(
      imports,
    );
  });

  test("normalizes the required stylesheet and its ordered declarations", () => {
    const result = normalize(REQUIRED_SOURCE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stylesheetId).toMatch(
      new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
    );
    expect(result.value.nf.nodes.map((node) => node.kind)).toEqual(["import", "at-rule"]);
    expect(result.value.nf.nodes[1]).toMatchObject({
      kind: "at-rule",
      name: "theme",
      params: [],
      nodes: [
        {
          kind: "declaration",
          property: "--spacing-gutter",
          value: "calc(var(--spacing) * 4)",
        },
      ],
    });
  });

  test("removes comments and layout trivia from identity", () => {
    const formatted = `/* project theme */
@import "tailwindcss";

@theme
{
  /* semantic name */
  --spacing-gutter : calc(var(--spacing) /* unit */ * 4) ;
}
`;
    const a = normalize(REQUIRED_SOURCE);
    const b = normalize(formatted);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.value.nf).toEqual(a.value.nf);
    expect(b.value.stylesheetId).toBe(a.value.stylesheetId);
    expect(b.value.provenance).not.toEqual(a.value.provenance);
  });

  test("preserves declaration order and duplicates as semantic identity", () => {
    const source = `@import "tailwindcss";
@theme {
  --color-accent: red;
  --color-accent: blue;
  --spacing-gutter: 1rem;
}
`;
    const reordered = source.replace(
      "  --color-accent: blue;\n  --spacing-gutter: 1rem;",
      "  --spacing-gutter: 1rem;\n  --color-accent: blue;",
    );
    const a = normalize(source);
    const b = normalize(reordered);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.stylesheetId).not.toBe(b.value.stylesheetId);
    const theme = a.value.nf.nodes[1];
    expect(theme.kind === "at-rule" ? theme.nodes : []).toHaveLength(3);
  });

  test.each([
    "default",
    "reference",
    "inline",
    "static",
    "default inline reference",
    "static reference",
  ])("admits pinned @theme modifier form %s", (modifiers) => {
    const source = `@import "tailwindcss";\n` + `@theme ${modifiers} { --color-accent: red; }`;
    const result = normalize(source);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nf.nodes[1]).toMatchObject({
      kind: "at-rule",
      name: "theme",
      params: modifiers.split(" "),
    });
  });

  test("admits namespace resets and ordered keyframes", () => {
    const source = `@import "tailwindcss";
@theme {
  --color-*: initial;
  --animate-wiggle: wiggle 1s ease-in-out infinite;
  @keyframes wiggle {
    0%, 100% { transform: rotate(-3deg); }
    50% { transform: rotate(3deg); }
  }
}
`;
    const result = normalize(source);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const printed = printStylesheetNF(result.value.nf);
    const again = normalize(printed);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.value.nf).toEqual(result.value.nf);
    expect(again.value.stylesheetId).toBe(result.value.stylesheetId);
  });

  test("canonical parse and print are a fixpoint for every pinned stylesheet asset", () => {
    for (const path of TAILWIND_ASSET_PATHS) {
      const first = normalizeStylesheetSyntax(PINNED_TAILWIND_ASSETS[path].bytes);
      expect(first.ok, path).toBe(true);
      if (!first.ok) continue;
      const second = normalizeStylesheetSyntax(printStylesheetNF(first.value.nf));
      expect(second.ok, path).toBe(true);
      if (!second.ok) continue;
      expect(second.value.nf, path).toEqual(first.value.nf);
      expect(printStylesheetNF(second.value.nf), path).toBe(printStylesheetNF(first.value.nf));
      expect(stylesheetIdOf(second.value.nf, []), path).toBe(stylesheetIdOf(first.value.nf, []));
    }
  });

  test.each([
    ["authored selector", "body { color: red; }"],
    ["source directive", '@source "./src";'],
    ["utility directive", "@utility tab-4 { tab-size: 4; }"],
    ["plugin directive", '@plugin "some-plugin";'],
    ["config directive", '@config "tailwind.config.js";'],
    ["tailwind directive", "@tailwind utilities;"],
  ])("normalizes selected top-level %s for the format-5 compile boundary", (_name, construct) => {
    const source = `@import "tailwindcss";\n${construct}`;
    const result = normalize(source);
    expect(result.ok).toBe(true);
  });

  test("codes malformed stylesheet syntax", () => {
    const result = normalize(`${REQUIRED_SOURCE}\n@theme { --x: red;`);
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_STYLESHEET_SYNTAX_INVALID",
          fault: "user",
          category: "stylesheet-syntax",
          repair: { id: "fix-stylesheet-syntax" },
        },
      ],
    });
  });

  test.each([
    ["ordinary declaration", REQUIRED_SOURCE.replace("--spacing-gutter", "color")],
    ["unknown modifier", REQUIRED_SOURCE.replace("@theme {", "@theme banana {")],
    ["duplicate modifier", REQUIRED_SOURCE.replace("@theme {", "@theme inline inline {")],
  ])("leaves selected compile semantics to the format-5 boundary: %s", (_name, source) => {
    const result = normalize(source);
    expect(result.ok).toBe(true);
  });
});
