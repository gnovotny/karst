import { isDeepStrictEqual } from "node:util";
import { describe, expect, test } from "vitest";

import {
  analyzeClosureMemoizedV1,
  closureAnalysisPartV1,
  resetClosureAnalysisMemoV1,
  seedClosureAnalysisPartsV1,
} from "../src/closure-analysis-memo";
import {
  decodeClosurePartTable,
  encodeClosurePartTable,
  isClosurePartValue,
} from "../src/closure-analysis-part";
import {
  analyzeClosure,
  assignContentIds,
  buildDeclIndex,
  type ContentAddressable,
  closureAnalysisEnvironmentAt,
  type CanonicalClosureOccurrence,
  type ClosureAnalysisProjectFacts,
  type ClosureExecutorPlacement,
  type DeclNode,
  type NormKind,
} from "../src/index";

const PATH = "app/main.tsx";
const frozen = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly DeclNode[] = [],
) =>
  Object.freeze({ kind, atoms: Object.freeze([...atoms]), children: Object.freeze([...children]) });
const missing = frozen("Missing");
const ident = (name: string) => frozen("Ident", [name]);
const call = (name: string) => frozen("Call", [], [ident(name), missing]);
const statement = (value: DeclNode) => frozen("ExprStmt", [], [value]);
const fn = (name: string, statements: readonly DeclNode[], tier?: "server") =>
  frozen("FuncDecl", tier === undefined ? [name] : [name, tier], [
    frozen("ParamList"),
    missing,
    frozen("Block", [], statements),
    missing,
  ]);
const exported = (declaration: DeclNode): DeclNode =>
  Object.freeze({ ...declaration, exported: true });
const arrow = (body: DeclNode) =>
  frozen("Arrow", [], [frozen("ParamList"), missing, body, missing]);

// One set of nodes under every index: only what the index and facts answer differs.
const main = frozen(
  "Module",
  [],
  [
    fn("run", [statement(call("helper")), statement(call("ambient")), statement(ident("process"))]),
    fn(
      "serve",
      [
        statement(call("helper")),
        statement(call("process")),
        // A nested server callable is planned for capture (`planCaptures`).
        statement(arrow(call("helper"))),
      ],
      "server",
    ),
    frozen(
      "ComponentDecl",
      ["App"],
      [
        missing,
        missing,
        frozen(
          "Block",
          [],
          [
            frozen(
              "Return",
              [],
              [
                frozen(
                  "Element",
                  ["button"],
                  [
                    frozen("AttrList", [], [frozen("Attr", ["onClick"], [arrow(call("helper"))])]),
                    missing,
                    missing,
                  ],
                ),
              ],
            ),
          ],
        ),
        missing,
      ],
    ),
    // A server function in a component body plans prop, body and template captures.
    frozen(
      "ComponentDecl",
      ["Card"],
      [
        frozen("ComponentPropsParam", ["props"], [missing]),
        missing,
        frozen(
          "Block",
          [],
          [
            frozen("VarDecl", ["let"], [ident("ref"), missing, frozen("NumLit", ["1"])]),
            fn(
              "save",
              [
                statement(frozen("PropRead", ["title", "text"])),
                statement(ident("ref")),
                statement(ident("row")),
                statement(call("helper")),
              ],
              "server",
            ),
          ],
        ),
        missing,
      ],
    ),
  ],
);
const first = fn("first", []);
const second = fn("second", []);
const helpers = (callee: string) =>
  frozen("Module", [], [exported(fn("helper", [statement(call(callee))])), first, second]);
const helpersFirst = helpers("first");
const imports = (specifier: string) => [{ local: "helper", imported: "helper", specifier }];
const INDEXES = [
  buildDeclIndex([
    { path: PATH, module: main, imports: imports("./helpers") },
    { path: "app/helpers.ts", module: helpersFirst, imports: [] },
  ]),
  // The helper the closures reach has another body.
  buildDeclIndex([
    { path: PATH, module: main, imports: imports("./helpers") },
    { path: "app/helpers.ts", module: helpers("second"), imports: [] },
  ]),
  // The import names another module.
  buildDeclIndex([
    { path: PATH, module: main, imports: imports("./other") },
    { path: "app/helpers.ts", module: helpersFirst, imports: [] },
    {
      path: "app/other.ts",
      module: frozen("Module", [], [exported(fn("helper", []))]),
      imports: [],
    },
  ]),
  buildDeclIndex([{ path: PATH, module: main, imports: [] }]),
];
const isProcess = (name: string) => name === "process";
const FACTS: readonly ClosureAnalysisProjectFacts[] = [
  {},
  { isCapabilityNamespace: isProcess },
  { isCapabilityNamespace: isProcess, isProjectedAmbientName: isProcess },
  { retainedSourceReferenceDisposition: () => "semantic-owner" },
  {
    retainedSourceReferenceDisposition: (fact) =>
      fact.reference.name === "ambient" ? "external-import" : undefined,
  },
  { isResolvedImportLocalByModule: new Map([[PATH, (name: string) => name === "ambient"]]) },
  {
    isResolvedImportLocalByModule: new Map([[PATH, isProcess]]),
    retainedSourceReferenceDisposition: () => "semantic-owner",
  },
  {
    solidPrimitiveImportFactsByModule: new Map([
      [
        PATH,
        {
          namespaceLocals: new Set<string>(),
          exportOfLocal: new Map([["helper", "createSignal"]]),
        },
      ],
    ]),
  },
  { isProjectedAmbientName: isProcess, isNativeRouterActionTarget: () => true },
  // The same fields as the third set, answering differently.
  { isCapabilityNamespace: () => false, isProjectedAmbientName: () => false },
];
const OCCURRENCES: readonly CanonicalClosureOccurrence[] = [
  { owner: { modulePath: PATH, localName: "run" }, occurrencePath: [], role: "callable" },
  { owner: { modulePath: PATH, localName: "serve" }, occurrencePath: [], role: "callable" },
  // `serve`'s nested arrow: Block, third statement, value.
  { owner: { modulePath: PATH, localName: "serve" }, occurrencePath: [2, 2, 0], role: "callable" },
  // `App`'s onClick arrow: Block, Return, Element, AttrList, Attr, value.
  {
    owner: { modulePath: PATH, localName: "App" },
    occurrencePath: [2, 0, 0, 0, 0, 0],
    role: "callable",
  },
  // `Card`'s server function: Block, second statement.
  { owner: { modulePath: PATH, localName: "Card" }, occurrencePath: [2, 1], role: "callable" },
];
const PLACEMENTS: readonly ClosureExecutorPlacement[] = ["retained-source", "projected-runtime"];
const SITES: readonly Parameters<typeof closureAnalysisEnvironmentAt>[2][] = [
  {},
  { handlerSite: "jsx:App.onClick" },
  { templateBindings: [{ site: "t", names: ["row"] }] },
];

/** The path of the first object reachable from `value` that is not frozen. */
function unfrozenPath(value: unknown, path: string, seen: Set<object>): string | undefined {
  if (typeof value !== "object" || value === null || seen.has(value)) return undefined;
  seen.add(value);
  if (!Object.isFrozen(value)) return path;
  for (const [key, child] of Object.entries(value)) {
    const found = unfrozenPath(child, `${path}.${key}`, seen);
    if (found !== undefined) return found;
  }
  return undefined;
}

describe("closure analysis reuse", () => {
  test("returns what a fresh analysis returns for every index, fact set, occurrence and site", () => {
    const cases = INDEXES.flatMap((index) =>
      FACTS.flatMap((facts) =>
        OCCURRENCES.flatMap((occurrence) =>
          PLACEMENTS.flatMap((placement) =>
            SITES.map((site) => ({
              occurrence,
              placement,
              environment: closureAnalysisEnvironmentAt(index, PATH, site, facts),
            })),
          ),
        ),
      ),
    );
    let seed = 7;
    const shuffled = [...cases].sort(() => ((seed = (seed * 16807) % 2147483647) % 3) - 1);
    let reused = 0;
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "nf-core.closure-analysis.reused") reused += amount;
      },
      span: () => {},
      mark: () => {},
    };
    const mismatches: string[] = [];
    const unfrozen = new Set<string>();
    const targets = new Set<string>();
    let admitted = 0;
    let projected = 0;
    try {
      for (const order of [cases, [...cases].reverse(), shuffled]) {
        for (const input of order) {
          const memoized = analyzeClosureMemoizedV1(input);
          const fresh = analyzeClosure(input);
          if (JSON.stringify(memoized) !== JSON.stringify(fresh)) {
            mismatches.push(JSON.stringify([input.occurrence, input.placement, fresh, memoized]));
          }
          // A stored result is shared by every caller, so all of it must be frozen as built.
          const path = unfrozenPath(memoized, "result", new Set());
          if (path !== undefined) unfrozen.add(path);
          if (memoized.status === "admitted") {
            admitted += 1;
            if (memoized.disposition === "projected") {
              projected += 1;
              for (const capture of memoized.plan.captures)
                targets.add("kind" in capture.target ? capture.target.kind : "decl");
            }
          }
        }
      }
    } finally {
      delete sink.__karstWorkSinkV1;
    }
    expect(mismatches).toEqual([]);
    expect([...unfrozen]).toEqual([]);
    // Every capture target shape binding resolution and capture planning build is reached.
    expect([...targets].sort()).toEqual(["body-decl", "decl", "prop", "template"]);
    // Every order after the first reads only stored analyses; some cases admit, some refuse.
    expect(reused).toBeGreaterThanOrEqual(2 * cases.length);
    expect(admitted).toBeGreaterThan(projected);
    expect(projected).toBeGreaterThan(0);
    expect(admitted).toBeLessThan(3 * cases.length);
  });
});

/**
 * A restart decodes the accepted NF into new nodes with the same content ids. The memo's entries
 * are stored per module (`closureAnalysisPartV1`) and seeded at restore: a lookup reuses a stored
 * entry of the same owner content id and key only when every read replays against the current
 * index and facts, a `decl` read by the declaration's issued content id.
 */
describe("closure analyses restored after a restart", () => {
  const HELPERS_PATH = "app/helpers.ts";
  const issue = (node: DeclNode) => assignContentIds(node as ContentAddressable) as DeclNode;
  /** One process's view of the project: freshly issued nodes, as a restart decodes them. */
  const processOf = (helpersModule: DeclNode) => {
    const mainNode = issue(main);
    const helpersNode = issue(helpersModule);
    const index = buildDeclIndex([
      { path: PATH, module: mainNode, imports: imports("./helpers") },
      { path: HELPERS_PATH, module: helpersNode, imports: [] },
    ]);
    const cases = FACTS.flatMap((facts) =>
      OCCURRENCES.flatMap((occurrence) =>
        PLACEMENTS.flatMap((placement) =>
          SITES.map((site) => ({
            occurrence,
            placement,
            environment: closureAnalysisEnvironmentAt(index, PATH, site, facts),
          })),
        ),
      ),
    );
    const parts = () =>
      [
        closureAnalysisPartV1(PATH, mainNode),
        closureAnalysisPartV1(HELPERS_PATH, helpersNode),
      ].filter((part) => part !== undefined);
    return { cases, parts };
  };
  /** Each case's memoized result against a fresh analysis, with the work counters. */
  const run = (cases: ReturnType<typeof processOf>["cases"]) => {
    const counts: Record<string, number> = {};
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        counts[name] = (counts[name] ?? 0) + amount;
      },
      span: () => {},
      mark: () => {},
    };
    const mismatches: string[] = [];
    try {
      for (const input of cases) {
        const memoized = analyzeClosureMemoizedV1(input);
        if (!isDeepStrictEqual(memoized, analyzeClosure(input)))
          mismatches.push(JSON.stringify([input.occurrence, input.placement]));
        if (unfrozenPath(memoized, "result", new Set()) !== undefined)
          mismatches.push(`unfrozen ${JSON.stringify(input.occurrence)}`);
      }
    } finally {
      delete sink.__karstWorkSinkV1;
    }
    return { mismatches, counts };
  };

  test("a restart reuses every stored entry whose reads replay, with equal results", () => {
    resetClosureAnalysisMemoV1();
    const before = processOf(helpersFirst);
    const first = run(before.cases);
    expect(first.mismatches).toEqual([]);
    const parts = before.parts();
    // Only `main`'s declarations own analyses.
    expect(parts.map((part) => part.path)).toEqual([PATH]);
    resetClosureAnalysisMemoV1();
    const after = processOf(helpersFirst);
    seedClosureAnalysisPartsV1(parts);
    const { mismatches, counts } = run(after.cases);
    expect(mismatches).toEqual([]);
    const restored = counts["nf-core.closure-analysis.restored"] ?? 0;
    expect(counts["nf-core.closure-analysis.parts-read"]).toBe(1);
    // Every stored entry (four per key, the newest) is used once, then reused in-process.
    const [, , owners] = decodeClosurePartTable(new TextDecoder().decode(parts[0]!.bytes)) as [
      string,
      string,
      [string, string, [string, unknown[]][]][],
    ];
    expect(restored).toBe(owners.flatMap(([, , keys]) => keys.flatMap(([, rows]) => rows)).length);
    const analyzed = counts["nf-core.closure-analysis.analyzed"] ?? 0;
    expect(analyzed).toBeLessThan(first.counts["nf-core.closure-analysis.analyzed"]! / 2);
    expect(restored + analyzed + (counts["nf-core.closure-analysis.reused"] ?? 0)).toBe(
      after.cases.length,
    );
    // Restored entries became in-process ones, compared by identity again.
    const second = run(after.cases).counts;
    expect(second["nf-core.closure-analysis.restored"]).toBeUndefined();
    expect(second["nf-core.closure-analysis.reused"]).toBeGreaterThan(restored);
    // A part no lookup read is stored again as it is.
    resetClosureAnalysisMemoV1();
    const unread = processOf(helpersFirst);
    seedClosureAnalysisPartsV1(parts);
    expect(unread.parts()).toEqual(parts);
  });

  test("a stored entry of an equal key whose declaration read changed is analysed again", () => {
    resetClosureAnalysisMemoV1();
    const before = processOf(helpersFirst);
    const changed = processOf(helpers("second")).cases;
    // The helper's body decides some results: an entry reused across it would answer wrongly.
    expect(
      changed.some(
        (input, at) => !isDeepStrictEqual(analyzeClosure(input), analyzeClosure(before.cases[at]!)),
      ),
    ).toBe(true);
    run(before.cases);
    const parts = before.parts();
    resetClosureAnalysisMemoV1();
    seedClosureAnalysisPartsV1(parts);
    const { mismatches, counts } = run(changed);
    expect(mismatches).toEqual([]);
    expect(counts["nf-core.closure-analysis.analyzed"]).toBeGreaterThan(0);
  });

  test("a stored entry whose Router query target answer changed is analysed again", () => {
    // A server callable's nested arrow reads the module-local query `todos`; the query target
    // set answers an `argument` read, a declaration key the part stores as plain data.
    const queryProcess = (isQuery: boolean) => {
      const module = issue(
        frozen(
          "Module",
          [],
          [
            frozen("RouterClientQueryDecl", ["todos"], [call("query"), missing]),
            fn("serve", [statement(arrow(call("todos")))], "server"),
          ],
        ),
      );
      const index = buildDeclIndex([{ path: PATH, module, imports: [] }]);
      const cases = PLACEMENTS.map((placement) => ({
        occurrence: {
          owner: { modulePath: PATH, localName: "serve" },
          occurrencePath: [2, 0, 0],
          role: "callable" as const,
        },
        placement,
        environment: closureAnalysisEnvironmentAt(
          index,
          PATH,
          {},
          {
            isNativeRouterQueryTarget: () => isQuery,
          },
        ),
      }));
      return { module, cases };
    };
    resetClosureAnalysisMemoV1();
    const before = queryProcess(true);
    expect(run(before.cases).mismatches).toEqual([]);
    const part = closureAnalysisPartV1(PATH, before.module)!;
    expect(new TextDecoder().decode(part.bytes)).toContain('"argument"');
    // The answer decides the projected result: an entry reused across it would answer wrongly.
    const changed = queryProcess(false).cases;
    expect(isDeepStrictEqual(analyzeClosure(changed[1]!), analyzeClosure(before.cases[1]!))).toBe(
      false,
    );
    for (const [isQuery, restored] of [
      [true, before.cases.length],
      [false, 1],
    ] as const) {
      resetClosureAnalysisMemoV1();
      seedClosureAnalysisPartsV1([part]);
      const { mismatches, counts } = run(queryProcess(isQuery).cases);
      expect(mismatches).toEqual([]);
      // The retained placement reads no query answer and is reused either way.
      expect(counts["nf-core.closure-analysis.restored"]).toBe(restored);
    }
  });

  test("an analysis that read a declaration not issued is not stored", () => {
    // Frozen helpers are immutable, so the memo keeps the analyses that read them; a mutable
    // module taints them, so the memo never keeps them. A part stores neither.
    const mutable = { ...helpersFirst, children: [...helpersFirst.children] } as DeclNode;
    for (const helpersModule of [helpersFirst, mutable]) {
      resetClosureAnalysisMemoV1();
      const mainNode = issue(main);
      const index = buildDeclIndex([
        { path: PATH, module: mainNode, imports: imports("./helpers") },
        { path: HELPERS_PATH, module: helpersModule, imports: [] },
      ]);
      const cases = FACTS.flatMap((facts) =>
        OCCURRENCES.map((occurrence) => ({
          occurrence,
          placement: "retained-source" as const,
          environment: closureAnalysisEnvironmentAt(index, PATH, {}, facts),
        })),
      );
      run(cases);
      const part = closureAnalysisPartV1(PATH, mainNode)!;
      const text = new TextDecoder().decode(part.bytes);
      expect(text).not.toContain(HELPERS_PATH);
      resetClosureAnalysisMemoV1();
      seedClosureAnalysisPartsV1([part]);
      const { mismatches, counts } = run(cases);
      expect(mismatches).toEqual([]);
      expect(counts["nf-core.closure-analysis.restored"]).toBeGreaterThan(0);
      expect(counts["nf-core.closure-analysis.analyzed"]).toBeGreaterThan(0);
    }
  });

  test("a part that cannot be read or decoded is a miss, not an error", () => {
    resetClosureAnalysisMemoV1();
    const before = processOf(helpersFirst);
    run(before.cases);
    const [part] = before.parts();
    const text = new TextDecoder().decode(part!.bytes);
    const damaged = [
      {
        ...part!,
        get bytes(): Uint8Array {
          throw new TypeError("analysis snapshot closure part bytes do not match their content id");
        },
      },
      { ...part!, bytes: part!.bytes.slice(0, -3) },
      // Bytes that name another module.
      { ...part!, bytes: new TextEncoder().encode(text.replace(PATH, HELPERS_PATH)) },
    ];
    for (const stored of damaged) {
      resetClosureAnalysisMemoV1();
      const after = processOf(helpersFirst);
      seedClosureAnalysisPartsV1([stored]);
      const { mismatches, counts } = run(after.cases);
      expect(mismatches).toEqual([]);
      expect(counts["nf-core.closure-analysis.parts-rejected"]).toBe(1);
      expect(counts["nf-core.closure-analysis.restored"] ?? 0).toBe(0);
    }
  });

  test("the part table decodes to frozen values equal to what it encoded", () => {
    const value = [
      "a",
      0,
      7,
      true,
      false,
      null,
      undefined,
      { kind: "decl", key: { modulePath: "a", localName: "b" }, id: undefined },
      [[], {}, [1, [1]], { x: [1] }],
    ];
    expect(isClosurePartValue(value)).toBe(true);
    const decoded = decodeClosurePartTable(encodeClosurePartTable(value));
    expect(isDeepStrictEqual(decoded, value)).toBe(true);
    expect(unfrozenPath(decoded, "value", new Set())).toBeUndefined();
    for (const rejected of [-1, 0.5, -0, new Map(), () => 0, Symbol("s"), main, [{ a: 1n }]])
      expect(isClosurePartValue(rejected)).toBe(false);
  });
});
