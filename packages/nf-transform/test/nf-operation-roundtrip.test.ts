/**
 * Round-trip property test of NF operations (design `nf-operations-without-renormalization.md` §7):
 * every batch the executor applies equals cold normalization of the texts it wrote, in each changed
 * module's NF ids and content ids, import manifests, unresolved imports and issued sidecar
 * (source-map occurrences included), and in every module's NF id (`src/nf-operations/parity.ts`
 * defines the comparison). An outcome whose NF the gate keeps (`trusted` or `checked`) and
 * `checkKeptProjectNfV1` admits while cold normalization refuses is a false admit. Seeded batches
 * over committed fixtures (`roundtrip-generator.ts`): the splice test's hand-formatted modules, the
 * extract test's app with a flat routes table, a `"use server"` module with a tagged template, a
 * collection and a module holding comments, area records and an inline server function, and the
 * catalog-heavy page.
 *
 * The default lane runs a fixed seed set. `KARST_NF_ROUNDTRIP_SEEDS=<n>` runs seeds 1..n over every
 * fixture instead; `--silent=false` shows the per-operation table. A sweep of thousands of cases
 * runs faster outside Vitest through `runRoundTrip` under `tsx`.
 */
import { describe, expect, test } from "vitest";
import type { NormNode } from "@karst/nf-core";

import {
  applyNfOperationsV1,
  nfOutcomeParityV1,
  nfOutcomeWrittenSourcesV1,
  type NfNodeHandleV1,
  type NfOperationV1,
} from "../src/nf-operations";
import { CHECKED_OPERATIONS } from "../src/nf-operations/apply";
import { normalizeProjectModulesSync, type ProjectSource } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";
import {
  appliedRate,
  formatRefusals,
  formatRoundTripTable,
  OPERATION_KINDS,
  roundTripFixtures,
  runRoundTrip,
} from "./support/roundtrip-generator";
import { knownMismatch } from "./support/roundtrip-known";

const SWEEP = Number(process.env.KARST_NF_ROUNDTRIP_SEEDS ?? 0);
/** Seeds 1..150 per small fixture and 1..8 on the heavy page. */
const TIMEOUT = SWEEP > 0 ? 24 * 60 * 60 * 1000 : 30_000;
const range = (from: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => from + index);

/** No unknown mismatch and no false admit; the report's rows. */
function expectClean(report: Awaited<ReturnType<typeof runRoundTrip>>) {
  console.log(`${formatRoundTripTable(report)}\n\nExecutor refusals:\n${formatRefusals(report)}\n`);
  const unknown = report.mismatches.filter((mismatch) => knownMismatch(mismatch) === undefined);
  expect(
    unknown.map(({ fixture, seed, prefix, operations, field, path, at, verification }) => ({
      fixture,
      seed,
      prefix: prefix.length,
      operations,
      field,
      path,
      at,
      verification,
    })),
  ).toEqual([]);
  const rows = [...report.rows.values()];
  expect(rows.reduce((sum, row) => sum + row.falseAdmits, 0)).toBe(0);
  return rows;
}

const CHECKED_KINDS = OPERATION_KINDS.filter((kind) => CHECKED_OPERATIONS.has(kind));

describe("NF operation round trip", () => {
  test(
    "applied batches equal cold normalization of their written texts",
    async () => {
      // A heavy-page case costs about twenty small-fixture cases.
      const report = await runRoundTrip({
        fixtures: roundTripFixtures(),
        seeds: (fixture) =>
          SWEEP > 0 ? range(1, SWEEP) : fixture === "heavy" ? range(1, 8) : range(1, 150),
      });
      const rows = expectClean(report);
      // Not vacuous: every operation kind applies and equals cold normalization at least once, and
      // the executor applies at least half of the batches it does not refuse for another step.
      expect(
        OPERATION_KINDS.filter((kind) => report.rows.get(kind)!.equal === 0),
        "kinds never applied with cold parity",
      ).toEqual([]);
      const applied = rows.reduce((sum, row) => sum + row.applied, 0);
      const refused = rows.reduce((sum, row) => sum + row.refused, 0);
      expect(applied / (applied + refused)).toBeGreaterThanOrEqual(0.5);
      expect(rows.filter((row) => appliedRate(row) > 0).length).toBe(OPERATION_KINDS.length);
    },
    TIMEOUT,
  );

  // Batches of the checked set alone: each applied one is `checked`, its NF kept, and the gate
  // (`checkKeptProjectNfV1`) refuses whatever cold normalization of its written text refuses.
  test(
    "batches of the checked set are kept with cold normalization's verdict",
    async () => {
      // An operation outside the set (an assembly record) makes the batch `direct`; the executor
      // also falls back to `direct` where it cannot rule out a refusal (a spread left without
      // content).
      const misjudged: string[] = [];
      const counts = { checked: 0, direct: 0 };
      const report = await runRoundTrip({
        fixtures: roundTripFixtures(),
        only: CHECKED_KINDS,
        seeds: (fixture) =>
          SWEEP > 0 ? range(1, SWEEP) : fixture === "heavy" ? range(1, 4) : range(1, 60),
        onBatch: ({ fixture, seed, operations, result }) => {
          if (result.kind === "refused" || result.kind === "unchanged") return;
          const outside = operations.some(
            (operation) =>
              operation.kind === "module.assembly.set" && operation.record !== undefined,
          );
          if (result.verification === "checked") counts.checked++;
          if (result.verification === "direct") counts.direct++;
          if (result.verification === "trusted" || (outside && result.verification !== "direct"))
            misjudged.push(`${fixture} ${seed}: ${result.verification}`);
        },
      });
      const rows = expectClean(report);
      console.log(`checked ${counts.checked}, direct ${counts.direct}`);
      expect(misjudged).toEqual([]);
      expect(
        CHECKED_KINDS.filter((kind) => report.rows.get(kind)!.kept === 0),
        "checked kinds never kept",
      ).toEqual([]);
      expect(rows.reduce((sum, row) => sum + row.overRefused, 0)).toBe(0);
    },
    TIMEOUT,
  );
});

describe("round-trip reproductions", () => {
  const OPTIONS = { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true };
  const parityOf = (sources: ProjectSource, operations: readonly NfOperationV1[]): string => {
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: normalizeProjectModulesSync(sources, OPTIONS).files,
      operations,
      typeOf: () => ({ kind: "type", text: "unknown", imports: [] }),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    const result = nfOutcomeParityV1(outcome, nfOutcomeWrittenSourcesV1(outcome, sources), OPTIONS);
    return result.kind === "mismatch" ? `${result.path} ${result.field}` : result.kind;
  };
  /** The handle of the first node, in preorder, of `source` that `pick` accepts, or of its child at `below`. */
  const handleOf = (
    source: { readonly path: string; readonly source: string },
    pick: (node: NormNode) => boolean,
    below: readonly number[] = [],
  ): NfNodeHandleV1 => {
    const root = normalizeProjectModulesSync([source], OPTIONS).files[0]!.nf;
    const visit = (node: NormNode, occurrence: number[]): NfNodeHandleV1 | undefined => {
      if (!pick(node))
        return node.children.reduce<NfNodeHandleV1 | undefined>(
          (found, child, index) => found ?? visit(child, [...occurrence, index]),
          undefined,
        );
      const target = below.reduce((parent, index) => parent.children[index]!, node);
      return {
        kind: "node",
        path: source.path,
        id: target.id,
        occurrence: [...occurrence, ...below],
      };
    };
    return visit(root, [])!;
  };
  const UTIL = {
    path: "app/util.ts",
    source: "export function helper(n: number): string {\n  return String(n);\n}\n",
  };

  // Known mismatch (`roundtrip-known.ts`): the comment row of `{/* note */}` is `printJsxSide`
  // "after" in the executor's sidecar and "before" in cold normalization's. The batch is `direct`.
  test.fails("jsx.content.set of a space beside a JSX comment", () => {
    const page = {
      path: "app/page.tsx",
      source:
        "export function App() {\n  return (\n    <main>\n      <p>old{/* note */}</p>\n" +
        "    </main>\n  );\n}\n",
    };
    const target = handleOf(page, (node) => node.kind === "Element" && node.atoms[0] === "p");
    expect(
      parityOf([page], [{ kind: "jsx.content.set", target, content: { kind: "text", text: " " } }]),
    ).toBe("equal");
  });

  test('a created `"use server"` function\'s body block has its printed occurrence', () => {
    // The printer recorded no span for the body of a server-tier function declaration, so the
    // authored occurrences (and the authored-site roster's block row) lacked it.
    expect(
      parityOf(
        [UTIL],
        [
          {
            kind: "declaration.create",
            owner: { kind: "module", path: UTIL.path },
            placement: { kind: "start" },
            source: 'export async function act() {\n  "use server";\n  return 1;\n}',
          },
        ],
      ),
    ).toBe("equal");
  });

  describe("a batch settles each import binding's mode as cold normalization does", () => {
    const MAIN = "app/main.ts";
    /** The parity verdict and the written import line of `app/main.ts`. */
    const settled = (source: string, operations: readonly NfOperationV1[]) => {
      const sources = [UTIL, { path: MAIN, source }];
      const outcome = applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: normalizeProjectModulesSync(sources, OPTIONS).files,
        operations,
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
      const parity = nfOutcomeParityV1(
        outcome,
        nfOutcomeWrittenSourcesV1(outcome, sources),
        OPTIONS,
      );
      const text = outcome.changed.find((file) => file.path === MAIN)!.text;
      return {
        parity: parity.kind === "mismatch" ? `${parity.path} ${parity.field}` : parity.kind,
        line: text.split("\n").find((line) => line.startsWith("import")),
        imports: outcome.files.find((file) => file.path === MAIN)!.imports.map((row) => row.local),
      };
    };
    const typeRead = 'import { helper } from "./util";\nexport type H = typeof helper;\n';
    const create = (source: string): NfOperationV1 => ({
      kind: "declaration.create",
      owner: { kind: "module", path: MAIN },
      placement: { kind: "start" },
      source,
    });
    const ensure: NfOperationV1 = {
      kind: "module.import.ensure",
      module: { kind: "module", path: MAIN },
      binding: {
        kind: "project",
        declaration: { kind: "declaration", scope: "module", path: UTIL.path, name: "helper" },
      },
    };

    test("the first value read of a type binding makes it a value binding", () => {
      expect(settled(typeRead, [create("export const s = helper(1);")])).toEqual({
        parity: "equal",
        line: 'import { helper } from "./util";',
        imports: ["helper"],
      });
    });

    test("module.import.ensure reuses a type binding and a value read upgrades it", () => {
      expect(settled(typeRead, [ensure, create("export const s = helper(1);")])).toEqual({
        parity: "equal",
        line: 'import { helper } from "./util";',
        imports: ["helper"],
      });
    });

    test("removing the last value read of a binding still read as a type makes it a type binding", () => {
      expect(
        settled(`${typeRead}export const s = helper(1);\n`, [
          {
            kind: "declaration.remove",
            target: { kind: "declaration", scope: "module", path: MAIN, name: "s" },
          },
        ]),
      ).toEqual({ parity: "equal", line: 'import { type helper } from "./util";', imports: [] });
    });

    test("an ensured binding nothing reads is a type binding", () => {
      expect(settled("export const one = 1;\n", [ensure])).toEqual({
        parity: "equal",
        line: 'import { type helper } from "./util";',
        imports: [],
      });
    });
  });

  test("a reserved word cannot name an ensured import's local", () => {
    // `import { helper as class }` was written, which does not parse.
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: normalizeProjectModulesSync(
        [UTIL, { path: "app/main.ts", source: "export const one = 1;\n" }],
        OPTIONS,
      ).files,
      operations: [
        {
          kind: "module.import.ensure",
          module: { kind: "module", path: "app/main.ts" },
          binding: {
            kind: "project",
            declaration: { kind: "declaration", scope: "module", path: UTIL.path, name: "helper" },
            localName: "class",
          },
        },
      ],
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { reason: "invalid-identifier" } },
      },
    });
  });

  // The executor gave the moved read `record()?.label` the chain head `PropRead(record)`;
  // normalization of the written `props.record()?.label` gives `Ident(props)` and
  // `ChainMember(record)`.
  test("component.extract of a capture read at the head of an optional chain", () => {
    const main = {
      path: "app/main.tsx",
      source:
        "export function App() {\n" +
        '  const record = () => ({ label: "a" });\n' +
        "  return (\n" +
        "    <div>\n" +
        "      <p>{record()?.label}</p>\n" +
        "    </div>\n" +
        "  );\n" +
        "}\n",
    };
    expect(
      parityOf(
        [main],
        [
          {
            kind: "component.extract",
            target: handleOf(main, (node) => node.kind === "Element" && node.atoms[0] === "p"),
            name: "Label",
            destination: { kind: "new-module", path: "app/label.tsx" },
          },
        ],
      ),
    ).toBe("equal");
  });

  // `return String(n)` with the callee replaced by `<b>e</b>` was written as an unparenthesized
  // multi-line element followed by `(n)`, which does not parse: TypeScript reads JSX as an update
  // expression, not a callee or member object.
  test("expression.replace of a callee by a JSX element", () => {
    const util = { path: "app/util.tsx", source: UTIL.source };
    expect(
      parityOf(
        [util],
        [
          {
            kind: "expression.replace",
            target: handleOf(util, (node) => node.kind === "Ident" && node.atoms[0] === "String"),
            source: "<b>e</b>",
          },
        ],
      ),
    ).toBe("equal");
  });

  // Replacing a server query's inline server function by a client function left the statement a
  // `RouterServerQueryDecl`; normalization of the written text classifies it
  // `RouterClientQueryDecl`. The executor now classifies each changed module's data declarations.
  test("expression.replace that changes a query declaration's class", () => {
    const load = {
      path: "app/load.ts",
      source:
        'import { query } from "@solidjs/router";\n\n' +
        'export const load = query(async (id: string) => {\n  "use server";\n  return id;\n}, "load");\n',
    };
    expect(
      parityOf(
        [load],
        [
          {
            kind: "expression.replace",
            target: handleOf(load, (node) => node.kind === "InlineServerFunction"),
            source: "async (id: string) => id",
          },
        ],
      ),
    ).toBe("equal");
  });

  // Replacing the object `x` of `x.key` by `props.title` gave `Member(key, PropRead(title))`;
  // normalization of the written `props.title.key` gives the prop read path `PropRead(title, key)`.
  test("expression.replace of a member object by a prop read", () => {
    const card = {
      path: "app/card.tsx",
      source:
        "export function Card(props: { title: { key: string } }) {\n" +
        '  const x = { key: "k" };\n' +
        "  return <p>{x.key}</p>;\n" +
        "}\n",
    };
    expect(
      parityOf(
        [card],
        [
          {
            kind: "expression.replace",
            target: handleOf(
              card,
              (node) =>
                node.kind === "Member" &&
                node.children[0]?.kind === "Ident" &&
                node.children[0].atoms[0] === "x",
              [0],
            ),
            source: "props.title",
          },
        ],
      ),
    ).toBe("equal");
  });

  // The query's callee replaced by another function makes it an ordinary declaration, and a
  // created query declaration classifies as normalization classifies it.
  test("a changed or created data declaration takes its classified kind", () => {
    const load = {
      path: "app/load.ts",
      source:
        'import { query } from "@solidjs/router";\n\n' +
        'export const load = query(async (id: string) => {\n  "use server";\n  return id;\n}, "load");\n',
    };
    expect(
      parityOf(
        [load],
        [
          {
            kind: "expression.replace",
            target: handleOf(load, (node) => node.kind === "Ident" && node.atoms[0] === "query"),
            source: "Number",
          },
        ],
      ),
    ).toBe("equal");
    for (const source of [
      'export const other = query(async (id: string) => {\n  "use server";\n  return id;\n}, "other");',
      'export const other = query(async (id: string) => id, "other");',
    ]) {
      expect(
        parityOf(
          [load],
          [
            {
              kind: "declaration.create",
              owner: { kind: "module", path: load.path },
              placement: { kind: "start" },
              source,
            },
          ],
        ),
        source,
      ).toBe("equal");
    }
  });

  // An unchanged module classifies through a changed one's exports: removing `"use server"` from
  // the function a query passes makes that query a client query, and the batch rewrites the
  // importer, with its text as it was, as normalization of that text classifies it.
  test("a change that reclassifies an unchanged importer's data declaration rewrites it", () => {
    const server = {
      path: "app/server.ts",
      source: 'export async function fetchX(id: string) {\n  "use server";\n  return id;\n}\n',
    };
    const load = {
      path: "app/load.ts",
      source:
        'import { query } from "@solidjs/router";\nimport { fetchX } from "./server";\n\n' +
        'export const load = query(fetchX, "load");\n',
    };
    const operations: NfOperationV1[] = [
      {
        kind: "declaration.replace",
        target: handleOf(server, (node) => node.kind === "FuncDecl"),
        source: "export async function fetchX(id: string) {\n  return id;\n}",
      },
    ];
    expect(parityOf([server, load], operations)).toBe("equal");
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: normalizeProjectModulesSync([server, load], OPTIONS).files,
      operations,
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    const rewritten = outcome.changed.find((row) => row.path === load.path)!;
    expect(rewritten.text).toBe(load.source);
    expect(rewritten.file.nf.children.map((node) => node.kind)).toContain("RouterClientQueryDecl");
  });

  // A base that normalization would absorb into the chain prints grouped: a prop read spelled as a
  // member access (`props.title?.key`) and an asserted member (`a.b!?.key`).
  test("expression.replace of an optional chain's base", () => {
    const card = {
      path: "app/card.tsx",
      source:
        "const a = { b: { key: 1 } };\n" +
        "export function Card(props: { title: { key: string } }) {\n" +
        '  const x = { key: "k" };\n' +
        "  return <p>{x?.key}</p>;\n" +
        "}\n",
    };
    for (const source of ["props.title", "a.b!"]) {
      expect(
        parityOf(
          [card],
          [
            {
              kind: "expression.replace",
              target: handleOf(card, (node) => node.kind === "OptionalChain", [0]),
              source,
            },
          ],
        ),
        source,
      ).toBe("equal");
    }
  });

  // A replaced tag or substitution reprints the tagged template (`tag`select ${id + 1}``), and the
  // printer recorded a source-map occurrence for its template literal, which normalization records
  // none for.
  test('expression.replace of a tagged template\'s tag or substitution in a "use server" module', () => {
    const server = {
      path: "app/server.ts",
      source:
        '"use server";\n\n' +
        "const tag = (parts: TemplateStringsArray, ...values: unknown[]) => parts.join(String(values));\n" +
        "const other = tag;\n\n" +
        "export async function read(id: string) {\n" +
        "  return tag`select ${id} from t`;\n" +
        "}\n",
    };
    const tagged = (node: NormNode) => node.kind === "TaggedTemplate";
    const tag = handleOf(server, tagged, [0]);
    const value = handleOf(server, tagged, [2, 0]);
    for (const [target, source] of [
      [tag, "other"],
      [tag, "other!"],
      [tag, "other.bind(null)"],
      [value, "id + 1"],
      [value, "String(id)"],
      [value, "other`x`"],
    ] as const) {
      expect(parityOf([server], [{ kind: "expression.replace", target, source }]), source).toBe(
        "equal",
      );
    }
  });

  // A `<` after JSX or an `as` type continues it: `<b /> < 1` was written, which parses a second
  // element, and `x as Box < 1`, which parses type arguments of `Box`. The left operand of `<`
  // prints grouped when it ends in either, also through a binary's right operand (`2 + <b /> < 3`).
  test("expression.replace of a `<` left operand by JSX or an `as` expression", () => {
    const less = {
      path: "app/less.tsx",
      source:
        "type Box = { n: number };\n" +
        "export function less(x: number) {\n" +
        "  return [x < 1, 2 + 3 < 4];\n" +
        "}\n",
    };
    const x = handleOf(less, (node) => node.kind === "Ident" && node.atoms[0] === "x");
    const three = handleOf(less, (node) => node.kind === "NumLit" && node.atoms[0] === "3");
    for (const [target, source] of [
      [x, "<b>e</b>"],
      [x, "<>e</>"],
      [x, "x as Box"],
      [three, "<b />"],
    ] as const) {
      expect(parityOf([less], [{ kind: "expression.replace", target, source }]), source).toBe(
        "equal",
      );
    }
  });
});
