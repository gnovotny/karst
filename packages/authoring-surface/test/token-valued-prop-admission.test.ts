import { describe, expect, test } from "vitest";

import { normalizeGuidanceModule } from "./normalize-guidance";

// Pinned-Tailwind cutover regression: the removed `token()` form is an unbound name, so a
// declaration that calls it refuses as an unresolved reference (KST_UNRESOLVED_IDENTIFIER) at admission.
//
// The retired catalog contract and the styling and catalog specs all showed the authoring surface as
// `padding={space.gutter}`. It refuses **KST_UNRESOLVED_IDENTIFIER**, and not incidentally: the ambient
// top-level heads are `entity`, `fn`, `scaffold`, `bind`, `child`, and `seed`,
// `ref` (`packages/graph/src/dts.ts`) — there is no `space` namespace, so
// the member expression remains an unresolved Ident when no retired declaration is present.

const moduleWith = (body: string) => `// file: app/main.tsx\n${body}`;

const DECLARED_TOKEN = `const space_gutter = token("space.gutter", ref("spacing.4"));`;

/**
 * The code lives at `result.diagnostic.code`, not at `result.code`. Reading the wrong
 * field yields `undefined` for every entry, which is a predicate that cannot
 * discriminate — it reports "refused" identically for every input, including admitted
 * ones. This helper exists so the shape is read once, correctly.
 */
async function admits(body: string): Promise<{ ok: boolean; codes: string[] }> {
  const result = await normalizeGuidanceModule(moduleWith(body));
  return {
    ok: result.ok === true,
    codes: result.ok ? [] : [result.diagnostic.code],
  };
}

describe("the removed token() form is an unresolved name", () => {
  test.each([
    ["Stack padding", `<Stack padding={space_gutter} />`],
    ["Stack gap", `<Stack gap={space_gutter} />`],
    ["Card padding", `<Card padding={space_gutter} />`],
  ])("%s over a token declaration refuses KST_UNRESOLVED_IDENTIFIER", async (_name, element) => {
    const verdict = await admits(
      `${DECLARED_TOKEN}\nexport function L(props: {}) {\n  return ${element};\n}\n`,
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.codes).toContain("KST_UNRESOLVED_IDENTIFIER");
  });

  test("the documented-but-impossible member expression refuses KST_UNRESOLVED_IDENTIFIER", async () => {
    // `unresolved element attribute identifier space`, repair
    // `declare-element-reference {name: "space"}` — the gate names the head it cannot
    // resolve, which is exactly the thing the three doc sites implied was ambient.
    const verdict = await admits(
      `export function L(props: {}) {\n  return <Stack padding={space.gutter} />;\n}\n`,
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.codes).toContain("KST_UNRESOLVED_IDENTIFIER");
  });

  test("the raw numeric scale step remains independently admitted", async () => {
    const verdict = await admits(
      `export function L(props: {}) {\n  return <Stack padding={4} />;\n}\n`,
    );
    expect(verdict.ok).toBe(true);
  });
});
