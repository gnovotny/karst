/**
 * Type corpus. Every fixture module normalizes, prints
 * back node-equal, and lowers its types to type nodes. `fixtures/type-corpus/type-text-atoms.json`
 * is the frozen capture (`S00_TYPE_TEXT`) of the type text each node held before type-node
 * lowering: every captured text lowers to the type nodes now at that position, so lowering
 * changed representation, not meaning.
 * `checker-refused.ts` holds forms normalization admits but the checker refuses (codes recorded there).
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { deepEqualNode, nodeAtPath, type NormNode } from "@karst/nf-core";
import { ImportDecl } from "@karst/nf-core/nodes";

import { printModule } from "../src/print";
import { NormalizeError, type ProtoNode } from "../src/proto";
import { typeAnnFromText } from "./support/type-text";
import { normalizeSource } from "./solid-source";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const CORPUS = new URL("./fixtures/type-corpus/", import.meta.url);
const corpusFiles = readdirSync(CORPUS)
  .filter((name) => /\.tsx?$/u.test(name))
  .sort();

/** One node that carried type text in the capture, addressed by its child-index path from the module. */
interface TypeTextAtom {
  readonly path: string;
  readonly parent: string;
  readonly kind: string;
  readonly text: readonly string[];
}

const S00_TYPE_TEXT: Readonly<Record<string, readonly TypeTextAtom[]>> = JSON.parse(
  readFileSync(new URL("type-text-atoms.json", CORPUS), "utf8"),
);

/** Kind, atoms and children, without ids or source spans. */
const shape = (node: NormNode | ProtoNode): unknown => ({
  kind: node.kind,
  atoms: [...node.atoms],
  children: node.children.map(shape),
});

const pathOf = (path: string): number[] =>
  path === "." ? [] : path.slice(1).split(".").map(Number);

/**
 * The type nodes a captured text atom became: a `TypeAnn` holds its type, an `as` type moved to the
 * `AsExpr`'s `TypeAnn` child, an interface member is a member node and a heritage name a `TypeRef`.
 */
function lowered(
  module: NormNode,
  atom: TypeTextAtom,
): { readonly now: unknown; readonly then: unknown } {
  const node = nodeAtPath(module, pathOf(atom.path))!;
  const text = atom.text[0]!;
  switch (atom.kind) {
    case "TypeAnn":
      // A heritage type argument was a `TypeAnn`; it is now the type node itself.
      return atom.parent === "InterfaceHeritage"
        ? { now: shape(node), then: shape(typeAnnFromText(text).children[0]!) }
        : { now: shape(node), then: shape(typeAnnFromText(text)) };
    case "AsExpr": {
      const type = node.children[1]!;
      // `as const` is TypeScript's own `const` reference, legal only in an assertion.
      if (text === "const")
        return {
          now: shape(type),
          then: shape({
            kind: "TypeAnn",
            atoms: [],
            children: [{ kind: "TypeRef", atoms: ["const"], children: [] }],
          } as ProtoNode),
        };
      return { now: shape(type), then: shape(typeAnnFromText(text)) };
    }
    case "InterfaceMember":
      return {
        now: shape(node),
        then: shape(typeAnnFromText(`{ ${text} }`).children[0]!.children[0]!),
      };
    case "InterfaceHeritage":
      // Its type arguments are captured as their own `TypeAnn` rows.
      return {
        now: { kind: node.kind, atoms: node.atoms },
        then: { kind: "TypeRef", atoms: text.split(".") },
      };
    default:
      throw new Error(`unexpected S00 type text holder ${atom.kind}`);
  }
}

describe("type corpus admitted by current lowering", () => {
  test("the corpus covers the fixture families", () => {
    expect(corpusFiles).toEqual([
      "checker-refused.ts",
      "composites.ts",
      "conditional-mapped.ts",
      "keywords-literals.ts",
      "operators.ts",
      "parenthesization.ts",
      "predicates.ts",
      "references.ts",
      "server-transport.ts",
      "signatures.ts",
      "type-literals.ts",
      "type-queries.ts",
      "value-slots.tsx",
    ]);
  });

  test.each(corpusFiles)("%s normalizes and prints back node-equal", async (name) => {
    const source = readFileSync(new URL(name, CORPUS), "utf8");
    const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(
      deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), g),
      printed,
    ).toBe(true);
  });

  // `checker-refused.ts` lost the forms lowering now refuses, so its captured paths no longer align.
  test.each(corpusFiles.filter((name) => name !== "checker-refused.ts"))(
    "%s: every captured type text lowers to the type nodes at its position",
    async (name) => {
      const normalized = await normalizeSource(readFileSync(new URL(name, CORPUS), "utf8"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      // At capture time only type-referenced imports had nodes; runtime value imports (`sql`, `createSignal`)
      // gained theirs when imports became NF nodes, after the capture, so its paths address the
      // module without them.
      const valueOnlyImport = (node: NormNode): boolean =>
        ImportDecl.is(node) &&
        Array.from({ length: ImportDecl.bindingCount(node) }, (_, i) =>
          ImportDecl.bindingMode(node, i),
        ).every((mode) => mode === "value");
      const module = {
        ...normalized,
        children: normalized.children.filter((node) => !valueOnlyImport(node)),
      };
      const atoms = S00_TYPE_TEXT[name]!;
      expect(atoms.length).toBeGreaterThan(0);
      for (const atom of atoms) {
        // Lowering refuses `dynamicKey()` keys (KST_COMPUTED_TYPE_KEY_UNSUPPORTED); the fixtures now name `KEY` there.
        if (atom.text[0]!.includes("dynamicKey()")) continue;
        const { now, then } = lowered(module, atom);
        expect(now, `${name} ${atom.path}: ${atom.text[0]}`).toEqual(then);
      }
    },
  );

  test("redundant type parentheses and literal spelling share one id", async () => {
    const id = async (source: string) =>
      (await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS })).id;
    expect(await id("export type P = (string);")).toBe(await id("export type P = string;"));
    expect(await id("export type L = 'a';")).toBe(await id('export type L = "a";'));
    expect(await id("export type U = | A | B;")).toBe(await id("export type U = A | B;"));
    expect(await id("export type N = -0x10 | 1_000 | -0;")).toBe(
      await id("export type N = -16 | 1000 | 0;"),
    );
    expect(await id("export type B = 0x10n;")).toBe(await id("export type B = 16n;"));
    expect(await id('export type K = { ["a"]: 1; [2]: 3 };')).toBe(
      await id('export type K = { a: 1; "2": 3 };'),
    );
  });

  test("a mapped type without a template (TypeScript TS7039) refuses at normalization", async () => {
    await expect(
      normalizeSource('export type M = { [K in "a"] };', { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
    });
  });

  test("a catch-clause annotation is identity-bearing (`Try.catchType`)", async () => {
    const withAnnotation = await normalizeSource(
      "export function f(): void { try { f(); } catch (e: any) { f(); } }",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const without = await normalizeSource(
      "export function f(): void { try { f(); } catch (e) { f(); } }",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(withAnnotation.id).not.toBe(without.id);
    expect(printModule(withAnnotation, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "catch (e: any)",
    );
  });
});

/**
 * Type syntax normalization refuses. Lowering kept each earlier refusal and refuses the checker-refused forms
 * type nodes cannot represent. `typeof` in a declared type left this table when it was admitted
 * (`declared-type-queries.test.ts`).
 */
const REFUSED_TODAY: ReadonlyArray<readonly [name: string, source: string, code: string]> = [
  [
    "in/out variance modifiers",
    "export interface Box<in out T> { v: T }",
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
  [
    "const type parameter on a type alias",
    "export type C<const T> = T;",
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
  [
    "satisfies",
    "export const x = { a: 1 } satisfies { a: number };",
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
  [
    "instantiation expression",
    "export function idf<T>(x: T): T { return x; }\nexport const i = idf<string>;",
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
  [
    "value-side reserved-prefix parameter",
    "export function q(__h_x: number): void {}",
    "KST_RESERVED_BINDING_NAME",
  ],
  ["reserved-prefix type alias name", "export type __h_A = string;", "KST_RESERVED_BINDING_NAME"],
  [
    "reserved-prefix value type parameter",
    "export function f<__h_T>(x: __h_T): __h_T { return x; }",
    "KST_RESERVED_BINDING_NAME",
  ],
  ["JSDoc unknown type", "export type A = ?;", "KST_PARSE_ERROR"],
  ["angle-bracket assertion in TSX", "export const y = <number>(1 as unknown);", "KST_PARSE_ERROR"],
  [
    "defaulted signature parameter (TS2371)",
    "export type F = (a = 1) => void;",
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
  [
    "defaulted signature pattern (TS2371)",
    "export type F = ({ a = 1 }: { a?: number }) => void;",
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
  [
    "call binding key (TS2842)",
    'export function f(): "k" { return "k"; }\nexport type F = ({ [f()]: y }: { k: number }) => void;',
    "KST_COMPUTED_TYPE_KEY_UNSUPPORTED",
  ],
  [
    "call computed member name (TS1170)",
    'export function f(): "k" { return "k"; }\nexport type C = { [f()]: string };',
    "KST_COMPUTED_TYPE_KEY_UNSUPPORTED",
  ],
  [
    "call computed getter name",
    'export function f(): "k" { return "k"; }\nexport type C = { get [f()](): string };',
    "KST_COMPUTED_TYPE_KEY_UNSUPPORTED",
  ],
  ["JSDoc nullable prefix (TS17020)", "export type A = ?string;", "KST_UNSUPPORTED_SOURCE_FORM"],
  ["JSDoc nullable postfix (TS17019)", "export type A = string?;", "KST_UNSUPPORTED_SOURCE_FORM"],
  ["JSDoc non-nullable (TS17020)", "export type A = !string;", "KST_UNSUPPORTED_SOURCE_FORM"],
  ["JSDoc all (TS8020)", "export type A = *;", "KST_UNSUPPORTED_SOURCE_FORM"],
  ["intrinsic (TS2795)", "export type A = intrinsic;", "KST_UNSUPPORTED_SOURCE_FORM"],
  [
    "member modifier (TS1070)",
    "export type A = { public a: string };",
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
  ["private member (TS18016)", "export type A = { #a: string };", "KST_UNSUPPORTED_SOURCE_FORM"],
  [
    "member initializer (TS1247)",
    "export type A = { a: number = 1 };",
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
  [
    "import assertion (TS2880)",
    'export type A = import("./rows", { assert: { "resolution-mode": "import" } }).Row<string>;',
    "KST_UNSUPPORTED_SOURCE_FORM",
  ],
];

describe("type syntax refused by current lowering", () => {
  test.each(REFUSED_TODAY)("%s", async (_name, source, code) => {
    const error = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(NormalizeError);
    expect((error as NormalizeError).code).toBe(code);
  });
});
