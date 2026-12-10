import { describe, expect, test } from "vitest";

import { normalizeGuidanceModule } from "./normalize-guidance";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

// Conformance family: dynamic className at normalization.
//
// WHAT WAS WRONG. `className` was the ONLY attribute excluded from the
// lift-iff-reactive slice — one line at `packages/graph/src/normalize.ts`
// refused any non-`StrLit` value KST_INVALID_JSX_ATTRIBUTE_OR_CHILD. The identical expression shapes
// admitted on every other attribute (`title`, `padding`), measured. Meanwhile
// KST_CLASS_STRING_NOT_STATIC `dynamic-class-degraded` was minted precisely to PRICE the dynamic
// case, and the profile registry recorded the consequence: the degrade was
// "not reachable from an authored module at normalization" because the jail fired first.
// The platform designed a price and then made it unreachable.
//
// Every dynamic fixture uses an ordinary local callable so this lane exercises
// class candidate/degrade admission, not native Solid primitive semantics.
//
// READ THE CODE AT `result.diagnostic.code`, never `result.code` — the latter
// is `undefined` for every entry, which is a predicate that reports "refused"
// identically for everything, admissions included.

const moduleWith = (body: string) =>
  `// file: app/main.tsx\nimport { cn } from "karst/catalog";\n${body}`;

/** Admits the `cn` import from `karst/catalog`. */
const CATALOG_CN = {
  catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: (specifier: string) => specifier === "karst/catalog",
  authorImportableMembership: new Map([["karst/catalog", new Set(["cn"])]]),
};

/** A component body whose dynamic cases use an ordinary callable, not a const. */
const inComponent = (returned: string) =>
  `export function L(props: {}) {\n  const open = () => false;\n  return ${returned};\n}\n`;

async function admits(body: string): Promise<{ ok: boolean; codes: string[] }> {
  const result = await normalizeGuidanceModule(moduleWith(body), CATALOG_CN);
  return {
    ok: result.ok === true,
    codes: result.ok ? [] : [result.diagnostic.code],
  };
}

describe("a reactive className admits and is priced, not jailed", () => {
  test.each([
    ["ternary over a signal", `<Box className={open() ? "block" : "hidden"} />`],
    ["reactive template literal", '<Box className={`p-4 ${open() ? "block" : "hidden"}`} />'],
    ["cn() variadic", `<Box className={cn("p-4", open() && "block")} />`],
    ["cn() object form", `<Box className={cn({ block: open(), hidden: !open() })} />`],
    ["cn() array form", `<Box className={cn("p-4", ["flex", open() && "gap-2"])} />`],
  ])("%s admits", async (_name, element) => {
    const verdict = await admits(inComponent(element));
    expect(verdict.codes).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  test("a static className literal still admits unchanged", async () => {
    const verdict = await admits(inComponent(`<Box className="p-4 flex" />`));
    expect(verdict.codes).toEqual([]);
    expect(verdict.ok).toBe(true);
  });
});

describe("related className boundaries", () => {
  // A template whose only interpolation is a constant is an ordinary computed value.
  test("a constant-only template admits", async () => {
    const verdict = await admits(inComponent('<Box className={`p-4 ${"x"}`} />'));
    expect(verdict.codes).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  test("an ordinary Solid body-local const admits", async () => {
    const verdict = await admits(
      `export function L(props: {}) {\n  const open = true;\n  return <Box className={open ? "block" : "hidden"} />;\n}\n`,
    );
    expect(verdict.codes).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  // An unresolved identifier is still unresolved. `cn` resolves because it is
  // imported; an undeclared helper must not ride in behind it.
  test("an undeclared class helper still refuses KST_UNRESOLVED_IDENTIFIER", async () => {
    const verdict = await admits(inComponent(`<Box className={clsx("p-4", open())} />`));
    expect(verdict.codes).toEqual(["KST_UNRESOLVED_IDENTIFIER"]);
    expect(verdict.ok).toBe(false);
  });
});

describe("the degrade is EMITTED, which is what makes it a price", () => {
  async function degradesOf(body: string): Promise<readonly { code: string }[]> {
    const result = await normalizeGuidanceModule(moduleWith(body), CATALOG_CN);
    if (result.ok !== true) throw new Error(`expected admission, got ${JSON.stringify(result)}`);
    return result.classDegrades;
  }

  // The whole point of 's degrade half. Before it, KST_CLASS_STRING_NOT_STATIC was minted,
  // documented, taught by the served corpus — and emitted by nothing on this
  // lane, because the jail refused before any class-string parse ran.
  test.each([
    ["ternary over a signal", `<Box className={open() ? "block" : "hidden"} />`],
    ["cn() call", `<Box className={cn("p-4", open() && "block")} />`],
  ])("%s emits exactly one KST_CLASS_STRING_NOT_STATIC", async (_name, element) => {
    const degrades = await degradesOf(inComponent(element));
    expect(degrades.map((d) => d.code)).toEqual(["KST_CLASS_STRING_NOT_STATIC"]);
  });

  // The discriminating half, and the one that would catch a degrade collector
  // that simply fired on every className: a STATIC class is fully knowable and
  // must be priced at nothing. Without this the suite would pass with a
  // collector that returns KST_CLASS_STRING_NOT_STATIC unconditionally.
  test("a static className emits no degrade at all", async () => {
    expect(await degradesOf(inComponent(`<Box className="p-4 flex" />`))).toEqual([]);
  });

  test("a module with no className at all emits no degrade", async () => {
    expect(await degradesOf(inComponent(`<Box />`))).toEqual([]);
  });

  // Per-site, not per-module: two dynamic classNames are two prices. A
  // collector that stopped at the first would report one.
  test("two dynamic classNames emit two degrades", async () => {
    const degrades = await degradesOf(
      `export function L(props: {}) {\n  const open = () => false;\n` +
        `  return <Stack className={open() ? "block" : "hidden"}>` +
        `<Box className={cn("p-4", open() && "flex")} /></Stack>;\n}\n`,
    );
    expect(degrades.map((d) => d.code)).toEqual([
      "KST_CLASS_STRING_NOT_STATIC",
      "KST_CLASS_STRING_NOT_STATIC",
    ]);
  });

  // The repair is the agent's next move, so it has to be there and be right.
  test("the degrade carries the lift-dynamic-class repair and a user fault", async () => {
    const [degrade] = await degradesOf(inComponent(`<Box className={cn("p-4", open())} />`));
    expect(degrade).toMatchObject({
      code: "KST_CLASS_STRING_NOT_STATIC",
      diagnosticClass: "dynamic-class-degraded",
      repair: "lift-dynamic-class",
      fault: "user",
    });
  });
});
