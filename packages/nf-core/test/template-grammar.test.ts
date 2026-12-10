import { describe, expect, it } from "vitest";
import {
  GRAMMAR_CASE_FACTS,
  TEMPLATE_GRAMMAR_CASE_MAX_DEPTH,
  TEMPLATE_GRAMMAR_HELPERS,
  checkTemplateExpression,
  classifyTemplateExpression,
  enumerateGrammarCases,
  parseTemplateDateLiteral,
  printTypeFact,
  templateDateConstructions,
  templateLocaleHelperCall,
  type ExpressionSlotFact,
  type GrammarCase,
  type NormNode,
  type ScopeBindingFact,
  type TemplateExpressionCheck,
  type TemplateGrammarOptions,
  type TypeFact,
} from "../src/index";
import { n, tree, type ProtoNode } from "./helpers";
import { typeAnnFrom } from "./type-text";

// NF builders mirroring the normalizer's expression shapes.
const id = (name: string): ProtoNode => n("Ident", [name]);
const mem = (owner: ProtoNode, name: string): ProtoNode => n("Member", [name], [owner]);
const path = (text: string): ProtoNode => {
  const [head, ...rest] = text.split(".");
  return rest.reduce((owner, name) => mem(owner, name), id(head!));
};
const str = (value: string): ProtoNode => n("StrLit", [value]);
const num = (value: number): ProtoNode => n("NumLit", [String(value)]);
const bool = (value: boolean): ProtoNode => n("BoolLit", [String(value)]);
const nil = (): ProtoNode => n("NullLit");
const bin = (op: string, left: ProtoNode, right: ProtoNode): ProtoNode =>
  n("Binary", [op], [left, right]);
const log = (op: string, left: ProtoNode, right: ProtoNode): ProtoNode =>
  n("Logical", [op], [left, right]);
const not = (operand: ProtoNode): ProtoNode => n("Unary", ["!"], [operand]);
const call = (receiver: ProtoNode, method: string, ...args: ProtoNode[]): ProtoNode =>
  n("Call", [], [mem(receiver, method), n("Missing"), ...args]);
const newDate = (...args: ProtoNode[]): ProtoNode =>
  n("New", [], [id("Date"), n("Missing"), ...args]);
const param = (name: string): ProtoNode => n("Param", [name], [n("Missing"), n("Missing")]);
const arrow = (params: readonly string[], body: ProtoNode): ProtoNode =>
  n("Arrow", [], [n("ParamList", [], params.map(param)), n("Missing"), body, n("Missing")]);

const ROW: TypeFact = GRAMMAR_CASE_FACTS.params[0]!.type;
const SCOPE: readonly ScopeBindingFact[] = GRAMMAR_CASE_FACTS.scope;
const predicate: ExpressionSlotFact = {
  params: GRAMMAR_CASE_FACTS.params,
  result: { kind: "boolean" },
};
const slotOf = (result: TypeFact): ExpressionSlotFact => ({
  params: GRAMMAR_CASE_FACTS.params,
  result,
});

/** Check `(row) => body` against a slot, returning the verdict and the built NF. */
function checkFill(
  body: ProtoNode,
  slot: ExpressionSlotFact = predicate,
  scope = SCOPE,
  options: TemplateGrammarOptions = {},
): {
  readonly verdict: TemplateExpressionCheck;
  readonly fill: NormNode;
} {
  const fill = tree(
    arrow(
      slot.params.map((p) => p.name),
      body,
    ),
  );
  return { verdict: checkTemplateExpression(fill, slot, scope, options), fill };
}

const fillBody = (fill: NormNode): NormNode => fill.children[2]!;
const RELAXED = { runtime: "relaxed-client" } as const;
const localeCall = (
  receiver: ProtoNode,
  method: string,
  options: readonly (readonly [string, ProtoNode])[],
): ProtoNode =>
  call(
    receiver,
    method,
    id("undefined"),
    n(
      "ObjectLit",
      [],
      options.map(([key, value]) => n("Prop", [key], [value])),
    ),
  );

describe("classifyTemplateExpression", () => {
  it("admits the grammar's productions", () => {
    const body = log(
      "&&",
      bin("===", path("row.status"), str("archived")),
      log(
        "||",
        not(path("row.done")),
        call(call(path("row.name"), "toLowerCase"), "includes", call(path("query"), "toLowerCase")),
      ),
    );
    expect(classifyTemplateExpression(tree(arrow(["row"], body)), predicate, SCOPE)).toEqual({
      inGrammar: true,
    });
    expect(
      classifyTemplateExpression(
        tree(bin(">=", path("limit"), nil())),
        { params: [], result: { kind: "boolean" } },
        SCOPE,
      ),
    ).toEqual({ inGrammar: true });
  });

  it("keeps the helper set to the string methods and the formatting methods", () => {
    expect(Object.keys(TEMPLATE_GRAMMAR_HELPERS).sort()).toEqual([
      "endsWith",
      "includes",
      "startsWith",
      "toFixed",
      "toISOString",
      "toLocaleDateString",
      "toLocaleString",
      "toLocaleTimeString",
      "toLowerCase",
      "toUpperCase",
    ]);
    const locale = Object.entries(TEMPLATE_GRAMMAR_HELPERS)
      .filter(([, spec]) => spec.locale !== undefined)
      .map(([name]) => name);
    expect(locale.sort()).toEqual(["toLocaleDateString", "toLocaleString", "toLocaleTimeString"]);
  });

  it("admits locale helpers only for relaxed client code", () => {
    const fill = tree(arrow(["row"], localeCall(path("row.count"), "toLocaleString", [])));
    const slot = slotOf({ kind: "string" });
    expect(classifyTemplateExpression(fill, slot, SCOPE)).toMatchObject({
      inGrammar: false,
      at: fillBody(fill).id,
      reason: expect.stringContaining("relaxed client"),
    });
    expect(checkTemplateExpression(fill, slot, SCOPE).ok).toBe("checker");
    expect(classifyTemplateExpression(fill, slot, SCOPE, RELAXED)).toEqual({ inGrammar: true });
    expect(checkTemplateExpression(fill, slot, SCOPE, RELAXED)).toEqual({ ok: true });
    // The locale-free helpers do not depend on the runtime.
    expect(
      classifyTemplateExpression(
        tree(arrow(["row"], call(path("row.count"), "toFixed", num(2)))),
        slot,
        SCOPE,
      ),
    ).toEqual({ inGrammar: true });
  });

  it("finds a locale helper call at any depth and whatever its arguments, for the filler's KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED", () => {
    const nested = tree(
      arrow(
        ["row"],
        log(
          "||",
          path("row.done"),
          bin("===", call(path("row.due"), "toLocaleTimeString"), str("")),
        ),
      ),
    );
    const inner = fillBody(nested).children[1]!.children[0]!;
    expect(templateLocaleHelperCall(nested)).toEqual({
      at: inner.id,
      helper: "toLocaleTimeString",
    });
    expect(
      templateLocaleHelperCall(tree(localeCall(path("row.count"), "toLocaleString", []))),
    ).toMatchObject({ helper: "toLocaleString" });
    for (const body of [
      call(path("row.count"), "toFixed", num(2)),
      call(path("row.due"), "toISOString"),
      path("row.toLocaleString"),
    ]) {
      expect(templateLocaleHelperCall(tree(arrow(["row"], body)))).toBeUndefined();
    }
  });

  it("admits locale helper options only as literals that cannot throw or be ignored", () => {
    const slot = slotOf({ kind: "string" });
    const inGrammar = (
      receiver: string,
      helper: string,
      options: readonly (readonly [string, ProtoNode])[],
    ): boolean =>
      classifyTemplateExpression(
        tree(arrow(["row"], localeCall(path(receiver), helper, options))),
        slot,
        SCOPE,
        RELAXED,
      ).inGrammar;
    const admitted: readonly [string, string, readonly (readonly [string, ProtoNode])[]][] = [
      [
        "row.count",
        "toLocaleString",
        [
          ["style", str("currency")],
          ["currency", str("EUR")],
        ],
      ],
      [
        "row.count",
        "toLocaleString",
        [
          ["style", str("percent")],
          ["minimumFractionDigits", num(1)],
        ],
      ],
      [
        "row.count",
        "toLocaleString",
        [
          ["minimumFractionDigits", num(0)],
          ["maximumFractionDigits", num(0)],
        ],
      ],
      [
        "row.due",
        "toLocaleString",
        [
          ["dateStyle", str("short")],
          ["timeStyle", str("short")],
          ["timeZone", str("Europe/Zurich")],
        ],
      ],
      [
        "row.due",
        "toLocaleDateString",
        [
          ["dateStyle", str("full")],
          ["timeZone", str("UTC")],
        ],
      ],
      ["row.due", "toLocaleTimeString", [["timeStyle", str("medium")]]],
    ];
    for (const [receiver, helper, options] of admitted)
      expect(inGrammar(receiver, helper, options)).toBe(true);
    const refused: readonly [string, string, readonly (readonly [string, ProtoNode])[]][] = [
      // Would throw: no currency, an unsupported currency or time zone, max without min, min above max.
      ["row.count", "toLocaleString", [["style", str("currency")]]],
      [
        "row.count",
        "toLocaleString",
        [
          ["style", str("currency")],
          ["currency", str("EUX")],
        ],
      ],
      [
        "row.count",
        "toLocaleString",
        [
          ["minimumFractionDigits", num(3)],
          ["maximumFractionDigits", num(2)],
        ],
      ],
      ["row.count", "toLocaleString", [["maximumFractionDigits", num(2)]]],
      ["row.count", "toLocaleString", [["minimumFractionDigits", num(21)]]],
      ["row.due", "toLocaleString", [["timeZone", str("Mars/Olympus")]]],
      ["row.due", "toLocaleDateString", [["timeStyle", str("short")]]],
      ["row.due", "toLocaleTimeString", [["dateStyle", str("short")]]],
      // Would be ignored, mixes number and date options, or is not a literal.
      ["row.count", "toLocaleString", [["currency", str("EUR")]]],
      [
        "row.count",
        "toLocaleString",
        [
          ["style", str("percent")],
          ["dateStyle", str("short")],
        ],
      ],
      ["row.count", "toLocaleString", [["style", str("unit")]]],
      ["row.count", "toLocaleString", [["useGrouping", bool(false)]]],
      ["row.count", "toLocaleString", [["minimumFractionDigits", path("limit")]]],
      [
        "row.due",
        "toLocaleString",
        [
          ["dateStyle", str("short")],
          ["dateStyle", str("long")],
        ],
      ],
    ];
    for (const [receiver, helper, options] of refused)
      expect([helper, options, inGrammar(receiver, helper, options)]).toEqual([
        helper,
        options,
        false,
      ]);
    // The locale is the viewer's: an explicit locale, no arguments or one argument are outside.
    for (const args of [[str("en-US"), n("ObjectLit")], [], [id("undefined")]]) {
      const fill = tree(arrow(["row"], call(path("row.count"), "toLocaleString", ...args)));
      expect(classifyTemplateExpression(fill, slot, SCOPE, RELAXED).inGrammar).toBe(false);
    }
  });

  it("admits toFixed only with an integer literal from 0 to 100", () => {
    const amount = (digits: ProtoNode): NormNode =>
      tree(arrow(["row"], call(path("row.count"), "toFixed", digits)));
    const slot = slotOf({ kind: "string" });
    for (const digits of [num(0), num(2), num(100)]) {
      expect(classifyTemplateExpression(amount(digits), slot, SCOPE)).toEqual({ inGrammar: true });
    }
    for (const digits of [
      num(101),
      n("NumLit", ["1.5"]),
      n("Unary", ["-"], [num(1)]),
      path("limit"),
      str("2"),
    ]) {
      const fill = amount(digits);
      const result = classifyTemplateExpression(fill, slot, SCOPE);
      // Call [callee, TypeArgs|Missing, ...args]: argument 0 is child 2.
      expect(result).toMatchObject({ inGrammar: false, at: fillBody(fill).children[2]!.id });
      expect(checkTemplateExpression(fill, slot, SCOPE).ok).toBe("checker");
    }
    const bare = tree(arrow(["row"], call(path("row.count"), "toFixed")));
    expect(classifyTemplateExpression(bare, slot, SCOPE)).toMatchObject({
      inGrammar: false,
      at: fillBody(bare).id,
    });
    const extra = tree(arrow(["row"], call(path("row.due"), "toISOString", str("x"))));
    expect(classifyTemplateExpression(extra, slot, SCOPE)).toMatchObject({
      inGrammar: false,
      at: fillBody(extra).id,
    });
  });

  const refusals: readonly [string, ProtoNode, string][] = [
    ["a call outside the helper set", call(path("row.name"), "trim"), "Call"],
    ["a global callee", n("Call", [], [id("String"), n("Missing"), path("row.name")]), "Call"],
    ["a helper with the wrong arity", call(path("row.name"), "includes"), "Call"],
    ["a helper on a literal receiver", call(str("abc"), "includes", str("a")), "StrLit"],
    ["a ternary", n("Cond", [], [path("row.done"), bool(true), bool(false)]), "Cond"],
    [
      "optional chaining",
      n("OptionalChain", [], [path("row.owner"), n("ChainMember", ["optional", "name"])]),
      "OptionalChain",
    ],
    ["a template literal", n("TemplateLit", ["a", "b"], [path("row.name")]), "TemplateLit"],
    ["assignment", n("Assign", ["="], [path("row.name"), str("x")]), "Assign"],
    ["nullish coalescing", log("??", path("row.note"), str("x")), "Logical"],
    ["arithmetic", bin("+", path("row.count"), num(1)), "Binary"],
    ["loose equality", bin("==", path("row.count"), num(1)), "Binary"],
    ["unary minus", n("Unary", ["-"], [path("row.count")]), "Unary"],
    ["index access", n("Index", [], [path("row"), str("name")]), "Index"],
  ];
  for (const [label, body, kind] of refusals) {
    it(`refuses ${label} at the offending node`, () => {
      const fill = tree(arrow(["row"], body));
      const result = classifyTemplateExpression(fill, predicate, SCOPE);
      expect(result.inGrammar).toBe(false);
      if (result.inGrammar) return;
      const offending = [
        fillBody(fill),
        ...fillBody(fill).children,
        ...fillBody(fill).children.flatMap((c) => c.children),
      ].find((node) => node.id === result.at);
      expect(offending?.kind).toBe(kind);
    });
  }

  it("requires an arrow exactly when the slot has parameters, with matching count and bare names", () => {
    const bare = tree(bin("===", path("row.status"), str("active")));
    expect(classifyTemplateExpression(bare, predicate, SCOPE)).toMatchObject({
      inGrammar: false,
      at: bare.id,
    });
    const extra = tree(arrow(["row", "index"], path("row.done")));
    expect(classifyTemplateExpression(extra, predicate, SCOPE)).toMatchObject({ inGrammar: false });
    const annotated = tree(
      n(
        "Arrow",
        [],
        [
          n("ParamList", [], [n("Param", ["row"], [typeAnnFrom("Row", n), n("Missing")])]),
          n("Missing"),
          path("row.done"),
          n("Missing"),
        ],
      ),
    );
    expect(classifyTemplateExpression(annotated, predicate, SCOPE)).toMatchObject({
      inGrammar: false,
    });
    const asArrow = tree(arrow([], bool(true)));
    expect(
      classifyTemplateExpression(asArrow, { params: [], result: { kind: "boolean" } }, SCOPE),
    ).toMatchObject({ inGrammar: false, at: asArrow.id });
  });
});

describe("date literals", () => {
  it("reads strict ISO dates and date-times, with or without a zone", () => {
    expect(parseTemplateDateLiteral("2026-01-01")).toEqual({
      ok: true,
      time: false,
      zone: false,
      utc: false,
    });
    expect(parseTemplateDateLiteral("2024-02-29")).toEqual({
      ok: true,
      time: false,
      zone: false,
      utc: false,
    });
    expect(parseTemplateDateLiteral("2026-01-01T09:30")).toEqual({
      ok: true,
      time: true,
      zone: false,
      utc: false,
    });
    expect(parseTemplateDateLiteral("2026-01-01T23:59:59")).toEqual({
      ok: true,
      time: true,
      zone: false,
      utc: false,
    });
    expect(parseTemplateDateLiteral("2026-01-01T09:30Z")).toEqual({
      ok: true,
      time: true,
      zone: true,
      utc: false,
    });
    expect(parseTemplateDateLiteral("2026-01-01T09:30:00+02:00")).toEqual({
      ok: true,
      time: true,
      zone: true,
      utc: false,
    });
    // The strict interpreter's one form, with or without milliseconds (`toISOString()` output).
    expect(parseTemplateDateLiteral("2026-01-01T09:30:00Z")).toEqual({
      ok: true,
      time: true,
      zone: true,
      utc: true,
    });
    expect(parseTemplateDateLiteral("2026-01-01T09:30:00.000Z")).toEqual({
      ok: true,
      time: true,
      zone: true,
      utc: true,
    });
    expect(parseTemplateDateLiteral("2026-01-01T09:30:00.250")).toEqual({
      ok: true,
      time: true,
      zone: false,
      utc: false,
    });
    expect(parseTemplateDateLiteral("0099-01-01")).toEqual({
      ok: true,
      time: false,
      zone: false,
      utc: false,
    });
  });

  it("refuses dates that do not exist and every other spelling", () => {
    for (const text of ["2026-02-30", "2025-02-29", "2026-13-01", "2026-00-10", "2026-04-31"]) {
      expect(parseTemplateDateLiteral(text), text).toMatchObject({
        ok: false,
        reason: expect.stringContaining("no calendar date"),
      });
    }
    for (const text of [
      "March 7, 2026",
      "2026-1-1",
      "2026-01-01T24:00",
      "2026-01-01T09:60",
      "2026-01-01T09",
      "2026-01-01 09:30",
      "2026-01-01T09:30:00.0Z",
      "2026-01-01T09:30:00.0000Z",
      "2026-01-01T09:30.000Z",
      "2026-01-01Z",
      "2026-01-01T09:30+2:00",
      "today",
      "",
    ]) {
      expect(parseTemplateDateLiteral(text).ok, text).toBe(false);
    }
  });

  it("admits new Date(<date literal>) typed Date, with the global Date only", () => {
    const fill = tree(arrow(["row"], bin("<", path("row.due"), newDate(str("2026-03-01")))));
    expect(classifyTemplateExpression(fill, predicate, SCOPE)).toEqual({ inGrammar: true });
    expect(checkTemplateExpression(fill, predicate, SCOPE)).toEqual({ ok: true });
    const bareDate: ExpressionSlotFact = { params: [], result: { kind: "date" } };
    expect(checkTemplateExpression(tree(newDate(str("2026-03-01T09:30Z"))), bareDate, [])).toEqual({
      ok: true,
    });
    expect(
      checkTemplateExpression(
        tree(newDate(str("2026-03-01"))),
        { params: [], result: { kind: "nullable", inner: { kind: "date" } } },
        [],
      ),
    ).toEqual({ ok: true });
    expect(
      checkTemplateExpression(
        tree(newDate(str("2026-03-01"))),
        { params: [], result: { kind: "string" } },
        [],
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      expected: "string",
      actual: "Date",
    });
    expect(
      checkFill(bin("===", path("row.name"), newDate(str("2026-03-01")))).verdict,
    ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_TYPE_MISMATCH" });
    expect(
      checkFill(bin("<", path("row.archivedAt"), newDate(str("2026-03-01")))).verdict,
    ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_TYPE_MISMATCH" });
    // A Date scope binding shadows the constructor; other shapes and invalid text are outside the grammar.
    const shadowed: ScopeBindingFact[] = [...SCOPE, { name: "Date", type: { kind: "string" } }];
    for (const [body, scope] of [
      [newDate(str("2026-03-01")), shadowed],
      [newDate(str("2026-02-30")), SCOPE],
      [newDate(str("March 7, 2026")), SCOPE],
      [newDate(), SCOPE],
      [newDate(str("2026-03-01"), num(1)), SCOPE],
      [newDate(path("query")), SCOPE],
      [n("New", [], [id("Map"), n("Missing")]), SCOPE],
    ] as const) {
      const outside = tree(arrow(["row"], bin("<", path("row.due"), body)));
      expect(classifyTemplateExpression(outside, predicate, scope).inGrammar).toBe(false);
      expect(checkTemplateExpression(outside, predicate, scope).ok).toBe("checker");
    }
  });

  it("lists Date constructions at any depth with their literal text, for the filler's checks", () => {
    const fill = tree(
      arrow(
        ["row"],
        log(
          "&&",
          bin("<", path("row.due"), newDate(str("x"))),
          bin("<", newDate(path("query")), path("row.due")),
        ),
      ),
    );
    expect(templateDateConstructions(fill)).toEqual([
      { at: fillBody(fill).children[0]!.children[1]!.id, text: "x" },
      { at: fillBody(fill).children[1]!.children[0]!.id },
    ]);
    expect(templateDateConstructions(tree(arrow(["row"], path("row.due"))))).toEqual([]);
  });
});

describe("checkTemplateExpression", () => {
  it("accepts a literal from the field's union", () => {
    expect(checkFill(bin("===", path("row.status"), str("archived"))).verdict).toEqual({
      ok: true,
    });
  });

  it("refuses a misspelled literal with KST_TEMPLATE_FILL_TYPE_MISMATCH at the comparison", () => {
    const { verdict, fill } = checkFill(bin("===", path("row.status"), str("archvied")));
    expect(verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      at: fillBody(fill).id,
    });
    expect(verdict).toMatchObject({ expected: '"active" | "archived"', actual: '"archvied"' });
  });

  it("refuses a misspelled member with KST_TEMPLATE_FILL_TYPE_MISMATCH at the member", () => {
    const { verdict, fill } = checkFill(bin("===", path("row.nmae"), str("x")));
    expect(verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      at: fillBody(fill).children[0]!.id,
    });
  });

  it("hands names that are neither parameters nor scope bindings to the checker", () => {
    const { verdict, fill } = checkFill(bin("===", path("row.name"), path("currentUsr.id")));
    const ident = fillBody(fill).children[1]!.children[0]!;
    expect(classifyTemplateExpression(fill, predicate, SCOPE)).toMatchObject({
      inGrammar: false,
      at: ident.id,
    });
    expect(verdict.ok).toBe("checker");
    for (const global of [path("Math.PI"), id("NaN"), path("document.title")]) {
      const fill = tree(arrow(["row"], bin("===", path("row.count"), global)));
      expect(classifyTemplateExpression(fill, predicate, SCOPE).inGrammar).toBe(false);
      expect(checkTemplateExpression(fill, predicate, SCOPE).ok).toBe("checker");
    }
  });

  it("reads undefined as a unit literal", () => {
    expect(checkFill(bin("===", path("row.note"), id("undefined"))).verdict).toEqual({ ok: true });
    expect(
      checkFill(
        log(
          "||",
          bin("===", path("row.note"), id("undefined")),
          bin(">", mem(path("row.note"), "length"), num(0)),
        ),
      ).verdict,
    ).toEqual({ ok: true });
    expect(checkFill(bin("===", path("row.done"), id("undefined"))).verdict).toEqual({ ok: true });
    expect(checkFill(not(id("undefined"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: expect.stringContaining("always falsy"),
    });
    expect(checkFill(log("&&", id("undefined"), path("row.done"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    const asReceiver = tree(arrow(["row"], call(id("undefined"), "includes", str("a"))));
    expect(classifyTemplateExpression(asReceiver, predicate, SCOPE).inGrammar).toBe(false);
    const asParam = tree(arrow(["undefined"], bool(true)));
    expect(classifyTemplateExpression(asParam, predicate, SCOPE).inGrammar).toBe(false);
  });

  it("reads a negated numeric literal as a negative literal type", () => {
    const minusOne = n("Unary", ["-"], [num(1)]);
    expect(checkFill(bin("===", path("row.mixed"), minusOne)).verdict).toEqual({ ok: true });
    expect(checkFill(bin("===", path("row.rank"), minusOne)).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    // Prefix minus is not a numeric literal for TypeScript's syntactic truthiness check.
    expect(checkFill(log("&&", minusOne, path("row.done"))).verdict).toEqual({ ok: true });
    const minusName = tree(
      arrow(["row"], bin("<", n("Unary", ["-"], [path("row.count")]), num(0))),
    );
    expect(classifyTemplateExpression(minusName, predicate, SCOPE).inGrammar).toBe(false);
  });

  it("hands opaque types to the checker, and keeps untouched opaque members decidable", () => {
    const scope: ScopeBindingFact[] = [
      ...SCOPE,
      { name: "tags", type: { kind: "opaque", text: "Set<string>" } },
    ];
    expect(checkFill(bin("===", path("tags"), str("x")), predicate, scope).verdict.ok).toBe(
      "checker",
    );
    const rowWithOpaque: TypeFact = {
      kind: "object",
      members: { name: { kind: "string" }, meta: { kind: "opaque", text: "Map<string, unknown>" } },
    };
    const slot: ExpressionSlotFact = {
      params: [{ name: "row", type: rowWithOpaque }],
      result: { kind: "boolean" },
    };
    expect(checkFill(bin("===", path("row.name"), str("x")), slot).verdict).toEqual({ ok: true });
    expect(checkFill(bin("===", path("row.meta"), str("x")), slot).verdict.ok).toBe("checker");
    expect(
      checkFill(path("row.name"), slotOf({ kind: "opaque", text: "Brand<string>" })).verdict.ok,
    ).toBe("checker");
    // A definite error elsewhere still refuses.
    expect(
      checkFill(log("&&", bin("===", path("row.meta"), str("x")), path("row.nmae")), slot).verdict,
    ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_TYPE_MISMATCH" });
  });

  it("returns installedChecker for fills outside the grammar", () => {
    expect(checkFill(call(path("row.name"), "trim")).verdict).toMatchObject({ ok: "checker" });
  });

  it("refuses member access through a nullable or optional value until narrowed", () => {
    expect(checkFill(bin("===", path("row.owner.name"), str("x"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(checkFill(call(path("row.note"), "includes", str("x"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(
      checkFill(
        log(
          "&&",
          bin("!==", path("row.owner"), nil()),
          bin("===", path("row.owner.name"), str("x")),
        ),
      ).verdict,
    ).toEqual({ ok: true });
    expect(
      checkFill(
        log(
          "||",
          bin("===", path("row.owner"), nil()),
          bin("===", path("row.owner.id"), path("currentUser.id")),
        ),
      ).verdict,
    ).toEqual({ ok: true });
    // `row.owner && ...` yields `null | boolean`, which a boolean slot refuses; `!== null` does not.
    expect(
      checkFill(log("&&", path("row.owner"), bin("===", path("row.owner.name"), str("x")))).verdict,
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      actual: "null | boolean",
    });
  });

  it("narrows literal unions and strings by equality as TypeScript does", () => {
    const contradiction = log(
      "&&",
      bin("!==", path("row.status"), str("active")),
      bin("===", path("row.status"), str("active")),
    );
    expect(checkFill(contradiction).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    const exhaustive = log(
      "||",
      bin("===", path("row.status"), str("active")),
      bin("===", path("row.status"), str("archived")),
    );
    expect(checkFill(exhaustive).verdict).toEqual({ ok: true });
    expect(
      checkFill(
        log("&&", bin("===", path("row.name"), str("a")), bin("===", path("row.name"), str("b"))),
      ).verdict,
    ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_TYPE_MISMATCH" });
  });

  it("merges narrowings where && is false or || is true", () => {
    // `(owner !== null && done) || ...`: the right operand sees owner narrowed only on one path.
    const andFalse = log(
      "||",
      log("&&", bin("!==", path("row.owner"), nil()), path("row.done")),
      bin("===", path("row.owner.name"), str("x")),
    );
    expect(checkFill(andFalse).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    // `(owner === null || done) && ...`: the right operand still may see null.
    const orTrue = log(
      "&&",
      log("||", bin("===", path("row.owner"), nil()), path("row.done")),
      bin("===", path("row.owner.name"), str("x")),
    );
    expect(checkFill(orTrue).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    // Both paths of the merge narrow the same way, so the read is safe.
    const bothNarrow = log(
      "&&",
      log(
        "||",
        log("&&", bin("!==", path("row.owner"), nil()), path("row.done")),
        bin("!==", path("row.owner"), nil()),
      ),
      bin("===", path("row.owner.name"), str("x")),
    );
    expect(checkFill(bothNarrow).verdict).toEqual({ ok: true });
  });

  it("narrows through a comparison of a condition with a boolean literal", () => {
    const viaTrue = log(
      "&&",
      bin("===", bin("!==", path("row.owner"), nil()), bool(true)),
      bin("===", path("row.owner.name"), str("x")),
    );
    expect(checkFill(viaTrue).verdict).toEqual({ ok: true });
    const viaNotFalse = log(
      "&&",
      bin("!==", bin("===", path("row.owner"), nil()), bool(true)),
      bin("===", path("row.owner.name"), str("x")),
    );
    expect(checkFill(viaNotFalse).verdict).toEqual({ ok: true });
    // A reference compared with a boolean literal narrows by equality: `reviewed !== false`
    // leaves `true | null`, so comparing with `null` stays valid.
    const reference = log(
      "&&",
      bin("!==", path("row.reviewed"), bool(false)),
      bin("===", path("row.reviewed"), nil()),
    );
    expect(checkFill(reference).verdict).toEqual({ ok: true });
  });

  it("keeps a narrowing of a longer path across a comparison on its prefix", () => {
    const body = log(
      "&&",
      log(
        "&&",
        bin("!==", path("row.owner"), nil()),
        bin("===", path("row.owner"), path("row.owner")),
      ),
      bin("===", path("row.owner.name"), str("x")),
    );
    expect(checkFill(body).verdict).toEqual({ ok: true });
  });

  it("refuses a member read on never", () => {
    const body = log(
      "||",
      log(
        "||",
        bin("===", path("row.status"), str("active")),
        bin("===", path("row.status"), str("archived")),
      ),
      bin(">", mem(path("row.status"), "length"), num(0)),
    );
    expect(checkFill(body).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: expect.stringContaining("never"),
    });
  });

  it("hands Object.prototype members and {} to the checker, but reads own members of those names", () => {
    expect(checkFill(bin("===", path("currentUser.toString"), str("x"))).verdict.ok).toBe(
      "checker",
    );
    expect(checkFill(bin("===", path("labels.toString"), str("x"))).verdict).toEqual({ ok: true });
    expect(checkFill(bin("===", path("labels.valueOf"), str("x"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(checkFill(bin("===", path("empty"), path("currentUser"))).verdict.ok).toBe("checker");
    expect(checkFill(path("currentUser"), slotOf({ kind: "object", members: {} })).verdict.ok).toBe(
      "checker",
    );
  });

  it("applies weak-type and optional-member assignability", () => {
    const optionalAge: TypeFact = {
      kind: "object",
      members: { age: { kind: "optional", inner: { kind: "number" } } },
    };
    expect(checkFill(path("filters"), slotOf(optionalAge)).verdict).toEqual({ ok: true });
    const requiredAge: TypeFact = { kind: "object", members: { age: { kind: "number" } } };
    expect(checkFill(path("filters"), slotOf(requiredAge)).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    const weak: TypeFact = {
      kind: "object",
      members: { zz: { kind: "optional", inner: { kind: "string" } } },
    };
    expect(checkFill(path("currentUser"), slotOf(weak)).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    const weakShared: TypeFact = {
      kind: "object",
      members: { id: { kind: "optional", inner: { kind: "string" } } },
    };
    expect(checkFill(path("currentUser"), slotOf(weakShared)).verdict).toEqual({ ok: true });
  });

  it("keeps opaque receivers and owners in the grammar and leaves their types to the checker", () => {
    // Grammar syntax alone decides coverage.
    const opaqueScope: ScopeBindingFact[] = [
      ...SCOPE,
      { name: "store", type: { kind: "opaque", text: "Store" } },
    ];
    const fills = [
      call(id("store"), "includes", str("x")),
      bin("<", id("store"), path("limit")),
      bin("===", path("store.size"), num(0)),
    ];
    for (const body of fills) {
      const fill = tree(arrow(["row"], body));
      expect(classifyTemplateExpression(fill, predicate, opaqueScope)).toEqual({ inGrammar: true });
      expect(checkTemplateExpression(fill, predicate, opaqueScope).ok).toBe("checker");
    }
  });

  it("types the string helpers", () => {
    const search = call(
      call(path("row.name"), "toLowerCase"),
      "includes",
      call(path("query"), "toLowerCase"),
    );
    expect(checkFill(search).verdict).toEqual({ ok: true });
    expect(checkFill(call(path("row.status"), "startsWith", str("a"))).verdict).toEqual({
      ok: true,
    });
    expect(
      checkFill(call(path("row.name"), "toUpperCase"), slotOf({ kind: "string" })).verdict,
    ).toEqual({ ok: true });
    expect(checkFill(bin(">", mem(path("row.name"), "length"), num(0))).verdict).toEqual({
      ok: true,
    });
    expect(checkFill(call(path("row.count"), "includes", str("x"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(checkFill(call(path("row.name"), "endsWith", path("row.count"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      expected: "string",
      actual: "number",
    });
    expect(checkFill(call(path("row.name"), "toLowerCase")).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      expected: "boolean",
      actual: "string",
    });
  });

  it("types the formatting helpers by receiver", () => {
    const text = slotOf({ kind: "string" });
    expect(checkFill(call(path("row.count"), "toFixed", num(2)), text).verdict).toEqual({
      ok: true,
    });
    expect(checkFill(call(path("row.priority"), "toFixed", num(0)), text).verdict).toEqual({
      ok: true,
    });
    expect(checkFill(call(path("row.due"), "toISOString"), text).verdict).toEqual({ ok: true });
    expect(
      checkFill(bin(">", mem(call(path("today"), "toISOString"), "length"), num(0))).verdict,
    ).toEqual({ ok: true });
    expect(
      checkFill(call(call(path("row.due"), "toISOString"), "startsWith", str("2026"))).verdict,
    ).toEqual({ ok: true });

    // Wrong receiver: the method does not exist on its apparent type.
    expect(checkFill(call(path("row.name"), "toFixed", num(2)), text).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "property 'toFixed' does not exist on type 'string'",
    });
    expect(checkFill(call(path("row.mixed"), "toFixed", num(2)), text).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: `property 'toFixed' does not exist on type '"a"'`,
    });
    expect(checkFill(call(path("row.count"), "toISOString"), text).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "property 'toISOString' does not exist on type 'number'",
    });
    expect(checkFill(call(path("row.due"), "toFixed", num(2)), text).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "property 'toFixed' does not exist on type 'Date'",
    });
    expect(checkFill(call(path("row.due"), "includes", str("x"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    // Wrong slot type: the result is a string.
    expect(checkFill(call(path("row.count"), "toFixed", num(2))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      expected: "boolean",
      actual: "string",
    });
    expect(
      checkFill(call(path("row.due"), "toISOString"), slotOf({ kind: "date" })).verdict,
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      expected: "Date",
      actual: "string",
    });
    // Opaque receivers stay in the grammar and go to the checker.
    const opaque = [
      ...SCOPE,
      { name: "amount", type: { kind: "opaque", text: "bigint" } } as const,
    ];
    expect(checkFill(call(path("amount"), "toFixed", num(2)), text, opaque).verdict.ok).toBe(
      "checker",
    );
  });

  it("types the locale helpers by receiver and option set", () => {
    const text = slotOf({ kind: "string" });
    const check = (body: ProtoNode, slot = text) => checkFill(body, slot, SCOPE, RELAXED).verdict;
    const currency = [
      ["style", str("currency")],
      ["currency", str("USD")],
    ] as const;
    expect(check(localeCall(path("row.count"), "toLocaleString", currency))).toEqual({ ok: true });
    expect(check(localeCall(path("row.priority"), "toLocaleString", []))).toEqual({ ok: true });
    expect(
      check(localeCall(path("row.due"), "toLocaleString", [["timeZone", str("UTC")]])),
    ).toEqual({ ok: true });
    expect(
      check(localeCall(path("today"), "toLocaleDateString", [["dateStyle", str("long")]])),
    ).toEqual({ ok: true });
    // TypeScript calls `string | number` through one union signature.
    expect(check(localeCall(path("row.mixed"), "toLocaleString", currency))).toEqual({ ok: true });

    // Options of the other receiver kind are excess properties.
    expect(
      check(localeCall(path("row.count"), "toLocaleString", [["dateStyle", str("short")]])),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "option 'dateStyle' does not apply to 'toLocaleString' on a number",
    });
    expect(check(localeCall(path("row.due"), "toLocaleString", currency))).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "option 'style' does not apply to 'toLocaleString' on a Date",
    });
    // Wrong receivers: a string's `toLocaleString` takes no arguments; dates only have the date forms.
    expect(check(localeCall(path("row.name"), "toLocaleString", []))).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(check(localeCall(path("row.done"), "toLocaleString", []))).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(check(localeCall(path("row.count"), "toLocaleDateString", []))).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(check(localeCall(path("row.score"), "toLocaleString", []))).toMatchObject({
      ok: false,
      reason: expect.stringContaining("possibly 'null'"),
    });
    expect(
      check(localeCall(path("row.count"), "toLocaleString", []), slotOf({ kind: "number" })),
    ).toMatchObject({ ok: false, expected: "number", actual: "string" });
    const fallback = log(
      "||",
      log(
        "&&",
        bin("!==", path("row.archivedAt"), nil()),
        localeCall(path("row.archivedAt"), "toLocaleDateString", [["dateStyle", str("medium")]]),
      ),
      str(""),
    );
    expect(check(fallback)).toEqual({ ok: true });
  });

  it("requires a nullable receiver to be narrowed before formatting", () => {
    const text = slotOf({ kind: "string" });
    expect(checkFill(call(path("row.score"), "toFixed", num(1)), text).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "object is possibly 'null' when calling 'toFixed'",
    });
    expect(checkFill(call(path("row.archivedAt"), "toISOString"), text).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "object is possibly 'null' when calling 'toISOString'",
    });
    // The display default: `(x !== null && x.format()) || ""` is a string.
    const fallback = (receiver: string, format: ProtoNode): ProtoNode =>
      log("||", log("&&", bin("!==", path(receiver), nil()), format), str(""));
    expect(
      checkFill(fallback("row.score", call(path("row.score"), "toFixed", num(1))), text).verdict,
    ).toEqual({ ok: true });
    expect(
      checkFill(fallback("row.archivedAt", call(path("row.archivedAt"), "toISOString")), text)
        .verdict,
    ).toEqual({ ok: true });
    // Without the fallback the result is `false | string`.
    const bare = log(
      "&&",
      bin("!==", path("row.archivedAt"), nil()),
      call(path("row.archivedAt"), "toISOString"),
    );
    expect(checkFill(bare, text).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      actual: "false | string",
    });
  });

  it("applies TypeScript's ordering rules", () => {
    expect(checkFill(bin("<", path("row.due"), path("today"))).verdict).toEqual({ ok: true });
    expect(checkFill(bin("<", path("row.priority"), path("limit"))).verdict).toEqual({ ok: true });
    expect(checkFill(bin("<", path("row.status"), str("b"))).verdict).toEqual({ ok: true });
    expect(checkFill(bin("<", path("row.archivedAt"), path("today"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(checkFill(bin("<", path("row.status"), num(1))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(checkFill(bin("<", path("row.due"), path("limit"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(
      checkFill(
        log(
          "&&",
          bin("!==", path("row.archivedAt"), nil()),
          bin("<", path("row.archivedAt"), path("today")),
        ),
      ).verdict,
    ).toEqual({ ok: true });
  });

  it("types && and || results and the syntactic truthiness checks", () => {
    expect(
      checkFill(log("||", path("row.note"), str("none")), slotOf({ kind: "string" })).verdict,
    ).toEqual({ ok: true });
    expect(checkFill(log("&&", path("row.note"), path("row.done"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      actual: '"" | undefined | boolean',
    });
    expect(checkFill(log("&&", str("abc"), path("row.done"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(checkFill(log("||", nil(), path("row.done"))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    expect(checkFill(log("&&", num(1), path("row.done"))).verdict).toEqual({ ok: true });
    expect(checkFill(not(num(7))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    // `!row.due` is `false`, which has no overlap with `true`.
    expect(checkFill(bin("===", not(path("row.due")), bool(true))).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
  });

  it("checks the slot result type", () => {
    expect(checkFill(path("row.status"), slotOf({ kind: "string" })).verdict).toEqual({ ok: true });
    expect(
      checkFill(path("row.name"), slotOf({ kind: "literal-union", values: ["active", "archived"] }))
        .verdict,
    ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_TYPE_MISMATCH" });
    expect(
      checkFill(
        path("row.owner"),
        slotOf({
          kind: "nullable",
          inner: { kind: "object", members: { id: { kind: "string" } } },
        }),
      ).verdict,
    ).toEqual({ ok: true });
    expect(checkFill(path("row.archivedAt"), slotOf({ kind: "date" })).verdict).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
  });

  it("binds arrow parameters positionally, shadowing scope bindings", () => {
    const renamed = tree(arrow(["item"], path("item.done")));
    expect(checkTemplateExpression(renamed, predicate, SCOPE)).toEqual({ ok: true });
    // `currentUser` names the row inside the fill, so `done` resolves.
    const shadowing = tree(arrow(["currentUser"], path("currentUser.done")));
    expect(checkTemplateExpression(shadowing, predicate, SCOPE)).toEqual({ ok: true });
    const stale = tree(arrow(["item"], path("row.done")));
    expect(classifyTemplateExpression(stale, predicate, SCOPE).inGrammar).toBe(false);
    expect(checkTemplateExpression(stale, predicate, SCOPE).ok).toBe("checker");
  });
});

describe("printTypeFact", () => {
  it("prints TypeScript source for the fact language", () => {
    expect(printTypeFact(ROW)).toBe(
      '{ name: string; count: number; done: boolean; due: Date; status: "active" | "archived"; ' +
        "priority: 1 | 2 | 3; owner: { id: string; name: string } | null; note?: string; archivedAt: Date | null; " +
        'flag?: boolean; reviewed: boolean | null; score: number | null; kind: "" | "x"; rank: 0 | 1; mixed: "a" | -1; ' +
        "meta?: { tag?: string } }",
    );
    expect(printTypeFact({ kind: "optional", inner: { kind: "opaque", text: "() => void" } })).toBe(
      "(() => void) | undefined",
    );
  });
});

describe("enumerateGrammarCases", () => {
  const cases = [...enumerateGrammarCases({ maxDepth: TEMPLATE_GRAMMAR_CASE_MAX_DEPTH })];
  const summary = (list: readonly GrammarCase[]) =>
    list.map((c) => [c.id, c.expressionSource, c.expected] as const);

  it("is deterministic", () => {
    expect(summary([...enumerateGrammarCases({ maxDepth: 2 })])).toEqual(summary(cases));
  });

  it("stays within the documented bound and refuses deeper enumeration", () => {
    const counts = [0, 1, 2].map((depth) => cases.filter((c) => c.depth === depth).length);
    expect(counts).toEqual([1116, 11383, 5425]);
    expect([...enumerateGrammarCases({ maxDepth: 0 })].length).toBe(counts[0]);
    expect(TEMPLATE_GRAMMAR_CASE_MAX_DEPTH).toBe(2);
    expect(() => [...enumerateGrammarCases({ maxDepth: 3 })]).toThrow(RangeError);
  });

  it("yields grammar fills with valid and invalid verdicts at every depth", () => {
    for (const depth of [0, 1, 2]) {
      const atDepth = cases.filter((c) => c.depth === depth);
      expect(atDepth.some((c) => c.expected.ok === true)).toBe(true);
      expect(atDepth.some((c) => c.expected.ok === false)).toBe(true);
    }
    for (const c of cases) {
      expect(classifyTemplateExpression(c.expression, c.slot, c.scope, c.options)).toEqual({
        inGrammar: true,
      });
    }
    const misspelled = cases.find((c) => c.expressionSource === '(row) => row.status === "atcive"');
    expect(misspelled?.expected).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    const nested = cases.find(
      (c) =>
        c.expressionSource === "(row) => row.name.toLowerCase().includes(row.status.toLowerCase())",
    );
    expect(nested?.expected).toEqual({ ok: true });
    const negative = cases.find((c) => c.expressionSource === "(row) => row.mixed === (-1)");
    expect(negative?.expected).toEqual({ ok: true });
    const amount = cases.find((c) => c.expressionSource === "(row) => row.count.toFixed(2)");
    expect(amount?.expected).toEqual({ ok: true });
    const due = cases.find(
      (c) =>
        c.expressionSource ===
        '(row) => ((row.archivedAt !== null) && row.archivedAt.toISOString()) || ""',
    );
    expect(due?.expected).toEqual({ ok: true });
    const money = cases.find(
      (c) =>
        c.expressionSource ===
        '(row) => row.count.toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 })',
    );
    expect(money?.expected).toEqual({ ok: true });
    const dateOnNumber = cases.find(
      (c) =>
        c.expressionSource ===
        '(row) => row.count.toLocaleDateString(undefined, { dateStyle: "long" })',
    );
    expect(dateOnNumber?.expected).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    const wrongReceiver = cases.find(
      (c) => c.expressionSource === "(row) => row.name.toISOString()",
    );
    expect(wrongReceiver?.expected).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
    const before = cases.find(
      (c) => c.expressionSource === '(row) => row.due < new Date("2026-03-01")',
    );
    expect(before?.expected).toEqual({ ok: true });
    const dateOnText = cases.find(
      (c) => c.expressionSource === '(row) => row.name === new Date("2026-03-01")',
    );
    expect(dateOnText?.expected).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    });
  });
});
