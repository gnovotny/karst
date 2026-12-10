/**
 * Ordinary value attributes and expression children both admit ordinary
 * helper calls. Specialized platform read slots retain their declaration-kind
 * fence.
 *
 * This file originally pinned an attribute/child asymmetry. The native class/style work resolved the
 * ordinary attribute side by preserving the native call as a computed lift;
 * child-position policy remains separate.
 *
 * That asymmetry was invisible until #567: while `propsFromElement` silently
 * DROPPED every expression child, a value nothing projects cannot resolve to
 * nothing. Making the child project is what exposed it.
 *
 * A call in expression-child position is admitted whether it names a
 * component-body function or a top-level producer (`<Text>{revenue()}</Text>` is the taught
 * read); the installed checker types the result. No readable-kind fence applies there.
 *
 * The rows below pin the accepted ordinary-attribute behavior and the child-position
 * measurements.
 *
 * Spec: `docs/specs/diagnostics.md` KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
 */
import { describe, expect, test } from "vitest";
import { normalizeSource } from "./solid-source";
import { NormalizeError } from "../src/proto";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** Component body with `n` (signal) and `helper` (a body function). */
const inComponent = (jsx: string): string =>
  [
    'import { createSignal } from "solid-js";',
    "export function L(props: { x: string }) {",
    "  const [n, setN] = createSignal(1);",
    "  function helper() { return 1; }",
    `  return ${jsx};`,
    "}",
    "",
  ].join("\n");

const thrownBy = async (source: string): Promise<NormalizeError | undefined> =>
  normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
    () => undefined,
    (e: unknown) => (e instanceof NormalizeError ? e : undefined),
  );

// ── ordinary helper values ────────────────────────────────────────────────

describe("#567: ordinary helper calls are value expressions", () => {
  test("`label={helper()}` admits as an ordinary value attribute", async () => {
    await expect(
      normalizeSource(inComponent("<Text label={helper()}>x</Text>"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });

  test("`{helper()}` in CHILD position admits — the gap, pinned", async () => {
    await expect(
      normalizeSource(inComponent("<Text>{helper()}</Text>"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });

  test("so does the bare spelling `{helper}`", async () => {
    await expect(
      normalizeSource(inComponent("<Text>{helper}</Text>"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });
});

// ── the measurements that block the obvious fix ───────────────────────────

describe("#567: why a readable-kind fence cannot simply be extended", () => {
  /**
   * The taught canonical producer read. If a readable-kind fence were extended
   * to child position, THIS would refuse — `revenue` is a `FuncDecl`. Landing
   * that would refuse a served example, which is the one thing this leg's plan
   * puts out of scope.
   */
  test("the TAUGHT producer read `<Text>{revenue()}</Text>` admits, and must keep admitting", async () => {
    const taught = "function revenue() { return 1; }\nconst total = <Text>{revenue()}</Text>;\n";
    await expect(
      normalizeSource(taught, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
  });

  test("a plain constant is legitimate content, so `not readable` is the wrong rule", async () => {
    // `attribute-grammar.test.ts:146` pins this. A `VarDecl` is not readable and
    // IS content, so the complement of READABLE_DECL_KINDS over-refuses.
    await expect(
      normalizeSource("const value = null; const root = <Stack>{value}</Stack>;\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });

  test("a top-level function as a bare child is pinned admitted elsewhere too", async () => {
    // `depth-annotation-knownnames-6b2f.test.ts:161` pins this shape as OK, so
    // "a callable declaration is not content" over-refuses as well.
    await expect(
      normalizeSource(
        "function listCompanies() { return 0; }\nconst roster = <Text>{listCompanies}</Text>;\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
  });

  test("an unresolved child name is KST_UNRESOLVED_IDENTIFIER, and the fence must not re-code it", async () => {
    // Measured while implementing: making the child position claim unresolved
    // names re-coded `{foo}`/`{foo()}` from KST_UNRESOLVED_IDENTIFIER to KST_INVALID_JSX_ATTRIBUTE_OR_CHILD and refused a
    // legitimate cross-file import outright (`expression-lift-nf.test.ts:2534`,
    // `:2608`, `statement-termination.test.ts` same-name export/import).
    const error = await thrownBy("const root = <Stack>{foo}</Stack>;\n");
    expect(error?.code).toBe("KST_UNRESOLVED_IDENTIFIER");
  });
});
