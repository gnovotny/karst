/**
 * Expression-slot enumeration.
 *
 * Properties: every enumerated candidate and every assembled factored selection is accepted by the
 * grammar checker for its slot and is the normalizer's own NF for its printed source (so a fill
 * stays covered); bounds hold; an over-bound slot is factored or uncovered with a code.
 */
import { describe, expect, test } from "vitest";
import {
  checkTemplateExpression,
  classifyTemplateExpression,
  type ExpressionSlotFact,
  type NormNode,
  type ScopeBindingFact,
  type TypeFact,
} from "@karst/nf-core";

import { lowerTemplateExpressionSourceV1 } from "../src/template/fill";
import {
  assembleConjunction,
  enumerateExpressionSlot,
  EXPRESSION_ENUMERATION_DEFAULT_BOUNDS,
  type ConjunctionFactoring,
  type ConjunctionSelection,
  type ExpressionCandidate,
  type ExpressionEnumerationBounds,
} from "../src/template/expression-enumeration";

const STRING: TypeFact = { kind: "string" };
const NUMBER: TypeFact = { kind: "number" };
const BOOLEAN: TypeFact = { kind: "boolean" };
const DATE: TypeFact = { kind: "date" };
const lit = (...values: (string | number)[]): TypeFact => ({ kind: "literal-union", values });
const nullable = (inner: TypeFact): TypeFact => ({ kind: "nullable", inner });
const optional = (inner: TypeFact): TypeFact => ({ kind: "optional", inner });
const object = (members: Record<string, TypeFact>): TypeFact => ({ kind: "object", members });
const predicate = (row: TypeFact): ExpressionSlotFact => ({
  params: [{ name: "row", type: row }],
  result: BOOLEAN,
});

/** A small, non-null row. */
const PROJECT = object({ status: lit("active", "archived"), done: BOOLEAN, ownerId: STRING });

/** Shaped like a schema row (`rowTypeFactV1`): every application column nullable, plus a `_`-prefixed system member. */
const TASK = object({
  id: STRING,
  _internal: NUMBER,
  title: nullable(STRING),
  status: nullable(lit("todo", "doing", "done")),
  priority: nullable(lit(1, 2, 3)),
  done: nullable(BOOLEAN),
  due: nullable(DATE),
  estimate: nullable(NUMBER),
  ownerId: nullable(STRING),
  note: optional(STRING),
  owner: nullable(object({ id: STRING, name: STRING })),
  meta: { kind: "opaque", text: 'import("karst/db").StoredResult<"tasks">["meta"]' },
});

/** Optional(nullable) leaves and an optional nested object. */
const NESTED = object({
  owner: optional(object({ id: STRING, tier: lit("free", "pro") })),
  score: optional(nullable(NUMBER)),
  label: optional(nullable(STRING)),
  flag: optional(BOOLEAN),
  _internal: NUMBER,
});

const SCOPE: readonly ScopeBindingFact[] = [
  { name: "currentUser", type: object({ id: STRING, name: STRING }) },
  { name: "today", type: DATE },
  { name: "limit", type: NUMBER },
  { name: "search", type: nullable(STRING) },
];

const LITERALS = ["archived", "Smith", 5, -3, 2.5];

/** Scope paths offered as operands (`search` is nullable, so it never qualifies). */
const OPERANDS = ["currentUser.id", "currentUser.name", "today", "limit", "search"];

/** RecordList's `filter` slot scope as shipped (`packages/catalog/src/templates/tables.gen.ts`). */
const RECORD_LIST_FILTER_SCOPE: readonly ScopeBindingFact[] = [
  { name: "descending", type: BOOLEAN },
  { name: "detailField", type: STRING },
  { name: "refresh", type: { kind: "opaque", text: "() => void" } },
  { name: "sortField", type: STRING },
  { name: "titleField", type: STRING },
];

const strip = (node: NormNode): unknown => [node.kind, ...node.atoms, ...node.children.map(strip)];

/** The checker accepts the fill and the normalizer lowers its source to the same NF. */
function expectCovered(
  candidate: ExpressionCandidate,
  slot: ExpressionSlotFact,
  scope: readonly ScopeBindingFact[],
): void {
  const nf = candidate.fill.nf;
  expect(classifyTemplateExpression(nf, slot, scope), candidate.source).toEqual({
    inGrammar: true,
  });
  expect(checkTemplateExpression(nf, slot, scope), candidate.source).toEqual({ ok: true });
  const lowered = lowerTemplateExpressionSourceV1(candidate.source);
  expect(lowered.ok, candidate.source).toBe(true);
  if (lowered.ok) expect(strip(lowered.nf), candidate.source).toEqual(strip(nf));
}

/** A valid literal for an option, cycling through the pool. */
function literalFor(
  factoring: ConjunctionFactoring,
  part: number,
  option: number,
  turn: number,
): ConjunctionSelection {
  const chosen = factoring.parts[part]!.options[option]!;
  if (chosen.kind !== "literal-condition") return { option };
  const pool: readonly (string | number)[] = factoring.literals[chosen.literal];
  return { option, literal: pool[turn % pool.length]! };
}

/** Deterministic selections: each option of each part once, plus a fixed pseudo-random sample. */
function* selections(
  factoring: ConjunctionFactoring,
  samples: number,
): Generator<ConjunctionSelection[]> {
  const parts = factoring.parts;
  yield parts.map(() => ({ option: 0 }));
  for (const [index, part] of parts.entries()) {
    for (let option = 1; option < part.options.length; option++) {
      yield parts.map((_, at) =>
        at === index ? literalFor(factoring, at, option, option) : { option: 0 },
      );
    }
  }
  let seed = 7;
  const next = (bound: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % bound;
  };
  for (let sample = 0; sample < samples; sample++) {
    yield parts.map((part, at) => literalFor(factoring, at, next(part.options.length), next(7)));
  }
}

const FIXTURES: readonly {
  readonly name: string;
  readonly row: TypeFact;
  readonly scope: readonly ScopeBindingFact[];
}[] = [
  { name: "project", row: PROJECT, scope: SCOPE },
  { name: "task", row: TASK, scope: SCOPE },
  { name: "task without scope", row: TASK, scope: [] },
  { name: "nested", row: NESTED, scope: SCOPE },
];

const BOUNDS: readonly Partial<ExpressionEnumerationBounds>[] = [
  {},
  { maxDepth: 1 },
  { maxDepth: 3, maxCandidates: 400 },
  { maxCandidates: 1000, maxParts: 20, maxOptionsPerPart: 60 },
];

describe("enumerateExpressionSlot: complete candidates", () => {
  test("a small row lists every record, single conditions and pairs, including an archived-and-mine pair", () => {
    const slot = predicate(PROJECT);
    const result = enumerateExpressionSlot({
      slot,
      scope: SCOPE,
      operands: OPERANDS,
      literals: ["archived"],
      bounds: { maxCandidates: 200 },
    });
    expect(result.kind).toBe("complete");
    if (result.kind !== "complete") return;
    expect(result.candidates[0]).toMatchObject({
      source: "(row) => true",
      description: "every record",
      fields: [],
    });
    const example = result.candidates.find(
      (candidate) =>
        candidate.source ===
        '(row) => (row.status === "archived") && (row.ownerId === currentUser.id)',
    );
    expect(example).toMatchObject({
      description: 'status is "archived" and ownerId is currentUser.id',
      fields: ["status", "ownerId"],
    });
    expect(result.candidates.map((candidate) => candidate.description)).toEqual(
      expect.arrayContaining([
        "done is true",
        "done is false",
        'status is not "active"',
        "ownerId is not currentUser.name",
        'ownerId contains "archived" (ignoring case)',
        'status is "active" or done is true',
      ]),
    );
    expect(result.candidates.length).toBeLessThanOrEqual(200);
    expect(new Set(result.candidates.map((candidate) => candidate.source)).size).toBe(
      result.candidates.length,
    );
    for (const candidate of result.candidates) expectCovered(candidate, slot, SCOPE);
    // At the default count bound the same slot factors instead.
    expect(
      enumerateExpressionSlot({ slot, scope: SCOPE, operands: OPERANDS, literals: ["archived"] })
        .kind,
    ).toBe("factored");
  });

  test("nullable reads carry their guards inside one condition, and descriptions say how empty values count", () => {
    const slot = predicate(TASK);
    const result = enumerateExpressionSlot({
      slot,
      scope: SCOPE,
      operands: OPERANDS,
      literals: LITERALS,
      bounds: { maxDepth: 1, maxCandidates: 1000 },
    });
    expect(result.kind).toBe("complete");
    if (result.kind !== "complete") return;
    const described = Object.fromEntries(
      result.candidates.map((candidate) => [candidate.source, candidate.description]),
    );
    expect(described).toMatchObject({
      "(row) => (row.due !== null) && (row.due < today)": "due is before today",
      "(row) => (row.owner !== null) && (row.owner.id === currentUser.id)":
        "owner has a value and owner.id is currentUser.id",
      '(row) => (row.owner !== null) && (row.owner.id !== "Smith")':
        'owner has a value and owner.id is not "Smith"',
      '(row) => (row.title !== null) && row.title.toLowerCase().includes("smith")':
        'title contains "Smith" (ignoring case)',
      "(row) => (row.estimate !== null) && (row.estimate >= 5)": "estimate is at least 5",
      "(row) => (row.estimate !== null) && (row.estimate >= (-3))": "estimate is at least -3",
      "(row) => (row.estimate !== null) && (row.estimate < limit)": "estimate is less than limit",
      "(row) => row.estimate === 2.5": "estimate is 2.5",
      '(row) => row.status !== "todo"': 'status is not "todo" (rows with no status included)',
      '(row) => row.title !== "Smith"': 'title is not "Smith" (rows with no title included)',
      "(row) => row.done === true": "done is true",
      "(row) => row.done === false": "done is false (rows with no done excluded)",
      "(row) => row.done !== true": "done is not true (rows with no done included)",
      "(row) => row.done !== false": "done is not false (rows with no done included)",
      "(row) => row.owner === null": "owner has no value",
      "(row) => row.note !== undefined": "note has a value",
    });
    const sources = Object.keys(described);
    // Opaque, id and system fields are never read; a nullable scope binding is never an operand.
    expect(sources.some((source) => /meta|_internal|search|row\.id\b/u.test(source))).toBe(false);
  });

  test("every candidate passes the grammar checker for its slot, across fixtures and bounds", () => {
    for (const fixture of FIXTURES) {
      for (const bounds of BOUNDS) {
        const slot = predicate(fixture.row);
        const result = enumerateExpressionSlot({
          slot,
          scope: fixture.scope,
          operands: OPERANDS,
          literals: LITERALS,
          bounds,
        });
        const limits = { ...EXPRESSION_ENUMERATION_DEFAULT_BOUNDS, ...bounds };
        if (result.kind === "complete") {
          expect(result.candidates.length, fixture.name).toBeLessThanOrEqual(limits.maxCandidates);
          for (const candidate of result.candidates) {
            expect(
              checkTemplateExpression(candidate.fill.nf, slot, fixture.scope),
              `${fixture.name}: ${candidate.source}`,
            ).toEqual({ ok: true });
            expect(candidate.fields.length, candidate.source).toBeLessThanOrEqual(limits.maxDepth);
            expect(new Set(candidate.fields).size, candidate.source).toBe(candidate.fields.length);
          }
        } else if (result.kind === "factored") {
          expect(result.factoring.parts.length).toBeLessThanOrEqual(limits.maxParts);
          for (const part of result.factoring.parts) {
            expect(part.options.length).toBeLessThanOrEqual(limits.maxOptionsPerPart);
            expect(part.options[0]).toEqual({
              kind: "unconstrained",
              description: `${part.subject} is not constrained`,
            });
          }
        } else {
          expect(result.code, fixture.name).toBe("factor-bound-exceeded");
        }
      }
    }
  });

  test("candidates are canonical NF: their source lowers to the same tree", () => {
    for (const fixture of FIXTURES.slice(0, 2)) {
      const slot = predicate(fixture.row);
      const result = enumerateExpressionSlot({
        slot,
        scope: fixture.scope,
        operands: OPERANDS,
        literals: LITERALS,
        bounds: { maxDepth: 1, maxCandidates: 1000 },
      });
      expect(result.kind).toBe("complete");
      if (result.kind === "complete")
        for (const candidate of result.candidates) expectCovered(candidate, slot, fixture.scope);
    }
  });

  test("depth-2 candidates over optional(nullable) leaves round-trip", () => {
    const slot = predicate(NESTED);
    const result = enumerateExpressionSlot({
      slot,
      scope: [],
      literals: ["Pro", 4],
      bounds: { maxCandidates: 2000 },
    });
    expect(result.kind).toBe("complete");
    if (result.kind !== "complete") return;
    expect(result.candidates.some((candidate) => candidate.fields.length === 2)).toBe(true);
    const described = Object.fromEntries(
      result.candidates.map((candidate) => [candidate.source, candidate.description]),
    );
    expect(described).toMatchObject({
      "(row) => row.score === null": "score is null",
      "(row) => row.score !== undefined": "score is present",
      "(row) => ((row.score !== null) && (row.score !== undefined)) && (row.score > 4)":
        "score is greater than 4",
      '(row) => (row.owner !== undefined) && (row.owner.tier === "pro")':
        'owner has a value and owner.tier is "pro"',
    });
    // The checker sees every candidate; the normalizer round trip takes every single condition and
    // every fifth pair (each round trip normalizes a module).
    const pairs = result.candidates.filter((candidate) => candidate.fields.length === 2);
    expect(pairs.length).toBeGreaterThan(100);
    for (const candidate of result.candidates)
      expect(checkTemplateExpression(candidate.fill.nf, slot, [])).toEqual({ ok: true });
    for (const candidate of [
      ...result.candidates.filter((candidate) => candidate.fields.length < 2),
      ...pairs.filter((_, index) => index % 5 === 0),
    ]) {
      expectCovered(candidate, slot, []);
    }
  });
});

describe("operands and fields", () => {
  test("scope is for the checker only: no scope operand unless named, id only when listed", () => {
    const slot = predicate(TASK);
    const bounds = { maxDepth: 1, maxCandidates: 1000 };
    const sourcesOf = (result: ReturnType<typeof enumerateExpressionSlot>): string[] =>
      result.kind === "complete" ? result.candidates.map((candidate) => candidate.source) : [];
    const shipped = sourcesOf(
      enumerateExpressionSlot({
        slot,
        scope: RECORD_LIST_FILTER_SCOPE,
        literals: ["Smith"],
        bounds,
      }),
    );
    expect(shipped.length).toBeGreaterThan(0);
    expect(
      shipped.some((source) => /titleField|detailField|sortField|descending|refresh/u.test(source)),
    ).toBe(false);
    const unnamed = sourcesOf(enumerateExpressionSlot({ slot, scope: SCOPE, bounds }));
    expect(unnamed.some((source) => /currentUser|today|limit/u.test(source))).toBe(false);
    const named = sourcesOf(
      enumerateExpressionSlot({ slot, scope: SCOPE, operands: ["currentUser.id"], bounds }),
    );
    expect(named).toContain("(row) => row.ownerId === currentUser.id");
    expect(named.some((source) => /currentUser\.name|today|limit/u.test(source))).toBe(false);
    const withId = sourcesOf(
      enumerateExpressionSlot({
        slot,
        scope: SCOPE,
        literals: ["Smith"],
        fields: ["id", "status"],
        bounds,
      }),
    );
    expect(withId).toContain('(row) => row.id === "Smith"');
    expect(
      withId.every((source) => /row\.(id|status)\b/u.test(source) || source === "(row) => true"),
    ).toBe(true);
  });
});

describe("caller literals", () => {
  test("appear only in comparisons against type-compatible members", () => {
    const slot = predicate(TASK);
    const result = enumerateExpressionSlot({
      slot,
      scope: [],
      literals: ["Smith", 5, "todo", "nope"],
      bounds: { maxDepth: 1, maxCandidates: 1000 },
    });
    expect(result.kind).toBe("complete");
    if (result.kind !== "complete") return;
    const sources = result.candidates.map((candidate) => candidate.source);
    const using = (text: string): string[] => sources.filter((source) => source.includes(text));
    // Strings: string members only, never number or union members.
    for (const source of [...using('"Smith"'), ...using('"smith"'), ...using('"nope"')]) {
      expect(source, source).toMatch(/row\.(title|ownerId|note|owner\.id|owner\.name)[ .]/u);
    }
    // A string outside the union is never compared with the union member.
    expect(using('"nope"').some((source) => source.includes("row.status"))).toBe(false);
    // Numbers: number members only (estimate), never priority (1 | 2 | 3) or the system field _internal.
    for (const source of using(" 5")) expect(source, source).toMatch(/row\.estimate\b/u);
    for (const candidate of result.candidates)
      expect(checkTemplateExpression(candidate.fill.nf, slot, [])).toEqual({ ok: true });
  });

  test("a factored part's size does not grow with the literal pool", () => {
    const slot = predicate(TASK);
    const spans = Array.from({ length: 150 }, (_, index) =>
      index % 3 === 0 ? index : `span ${index}`,
    );
    const one = enumerateExpressionSlot({
      slot,
      scope: SCOPE,
      operands: OPERANDS,
      literals: ["Smith", 5],
    });
    const many = enumerateExpressionSlot({
      slot,
      scope: SCOPE,
      operands: OPERANDS,
      literals: spans,
    });
    if (one.kind !== "factored" || many.kind !== "factored")
      throw new Error(`${one.kind} / ${many.kind}`);
    const sizes = (factoring: ConjunctionFactoring) =>
      factoring.parts.map((part) => [part.subject, part.options.length]);
    expect(sizes(many.factoring)).toEqual(sizes(one.factoring));
    expect(many.factoring.literals.string).toHaveLength(100);
    expect(many.factoring.literals.number).toHaveLength(50);
    const estimate = one.factoring.parts.find((part) => part.subject === "estimate")!;
    expect(
      estimate.options
        .filter((option) => option.kind === "literal-condition")
        .map((option) => option.description),
    ).toEqual([
      "estimate is ‹value›",
      "estimate is not ‹value› (rows with no estimate included)",
      "estimate is less than ‹value›",
      "estimate is at most ‹value›",
      "estimate is greater than ‹value›",
      "estimate is at least ‹value›",
    ]);
    // Without a literal of a kind, its shapes are not offered.
    const none = enumerateExpressionSlot({
      slot,
      scope: SCOPE,
      operands: OPERANDS,
      bounds: { maxCandidates: 4 },
    });
    if (none.kind !== "factored") throw new Error(none.kind);
    expect(
      none.factoring.parts
        .flatMap((part) => part.options)
        .some((option) => option.kind === "literal-condition"),
    ).toBe(false);
  });
});

describe("over-bound slots", () => {
  test("a predicate over the count bound factors into per-field conjunction parts", () => {
    const slot = predicate(TASK);
    const result = enumerateExpressionSlot({
      slot,
      scope: SCOPE,
      operands: OPERANDS,
      literals: ["Smith", 5],
    });
    expect(result.kind).toBe("factored");
    if (result.kind !== "factored") return;
    expect(result.factoring.shape).toBe("conjunction");
    expect(result.factoring.parts.map((part) => part.subject)).toEqual([
      "title",
      "status",
      "priority",
      "done",
      "due",
      "estimate",
      "ownerId",
      "note",
      "owner",
    ]);
    const status = result.factoring.parts.find((part) => part.subject === "status")!;
    expect(status.options.map((option) => option.description)).toEqual([
      "status is not constrained",
      'status is "todo"',
      'status is "doing"',
      'status is "done"',
      'status is not "todo" (rows with no status included)',
      'status is not "doing" (rows with no status included)',
      'status is not "done" (rows with no status included)',
      "status has no value",
      "status has a value",
    ]);
  });

  test("assembled selections are accepted by the checker with the slot type", () => {
    for (const fixture of FIXTURES) {
      const slot = predicate(fixture.row);
      const result = enumerateExpressionSlot({
        slot,
        scope: fixture.scope,
        operands: OPERANDS,
        literals: LITERALS,
        bounds: { maxCandidates: 4, maxParts: 20, maxOptionsPerPart: 60 },
      });
      expect(result.kind, fixture.name).toBe("factored");
      if (result.kind !== "factored") continue;
      for (const selection of selections(result.factoring, 40)) {
        const assembled = assembleConjunction(result.factoring, selection);
        expect(assembled.ok, JSON.stringify(assembled)).toBe(true);
        if (assembled.ok) expectCovered(assembled.value, slot, fixture.scope);
      }
    }
  });

  test("assembly joins chosen conditions with && and refuses bad selections", () => {
    const slot = predicate(TASK);
    const result = enumerateExpressionSlot({
      slot,
      scope: SCOPE,
      operands: OPERANDS,
      literals: ["Smith", 5],
    });
    if (result.kind !== "factored") throw new Error(result.kind);
    const parts = result.factoring.parts;
    const pick = (subject: string, description: string): number =>
      parts
        .find((part) => part.subject === subject)!
        .options.findIndex((option) => option.description === description);
    const selection = (overrides: Record<string, ConjunctionSelection>): ConjunctionSelection[] =>
      parts.map((part) => overrides[part.subject] ?? { option: 0 });
    const assembled = assembleConjunction(
      result.factoring,
      selection({
        status: { option: pick("status", 'status is "done"') },
        owner: { option: pick("owner", "owner has a value and owner.id is currentUser.id") },
        estimate: { option: pick("estimate", "estimate is at least ‹value›"), literal: 5 },
      }),
    );
    expect(assembled).toMatchObject({
      ok: true,
      value: {
        source:
          '(row) => ((row.status === "done") && ((row.estimate !== null) && (row.estimate >= 5))) && ' +
          "((row.owner !== null) && (row.owner.id === currentUser.id))",
        description:
          'status is "done" and estimate is at least 5 and owner has a value and owner.id is currentUser.id',
        fields: ["status", "estimate", "owner"],
      },
    });
    expect(
      assembleConjunction(
        result.factoring,
        parts.map(() => ({ option: 0 })),
      ),
    ).toMatchObject({ ok: true, value: { source: "(row) => true", description: "every record" } });
    const atLeast = pick("estimate", "estimate is at least ‹value›");
    const titleIs = pick("title", "title is ‹value›");
    for (const bad of [
      [{ option: 0 }],
      parts.map(() => ({ option: 999 })),
      selection({ estimate: { option: atLeast } }),
      selection({ estimate: { option: atLeast, literal: "5" } }),
      selection({ estimate: { option: atLeast, literal: 6 } }),
      selection({ title: { option: titleIs, literal: 5 } }),
      selection({ status: { option: pick("status", 'status is "done"'), literal: "done" } }),
    ]) {
      expect(assembleConjunction(result.factoring, bad), JSON.stringify(bad)).toMatchObject({
        ok: false,
        code: "invalid-selection",
      });
    }
  });

  test("a slot over both bounds, or outside the supported shape, is uncovered with a code", () => {
    const slot = predicate(TASK);
    expect(
      enumerateExpressionSlot({
        slot,
        scope: SCOPE,
        operands: OPERANDS,
        bounds: { maxCandidates: 4, maxParts: 3 },
      }),
    ).toMatchObject({ kind: "uncovered", code: "factor-bound-exceeded" });
    expect(
      enumerateExpressionSlot({
        slot,
        scope: SCOPE,
        operands: OPERANDS,
        literals: LITERALS,
        bounds: { maxCandidates: 4, maxOptionsPerPart: 5 },
      }),
    ).toMatchObject({ kind: "uncovered", code: "factor-bound-exceeded" });
    expect(
      enumerateExpressionSlot({
        slot: { params: [{ name: "row", type: { kind: "opaque", text: "Row" } }], result: BOOLEAN },
        scope: SCOPE,
      }),
    ).toMatchObject({
      kind: "uncovered",
      code: "opaque-slot-type",
      reason: expect.stringContaining("checker-only"),
    });
    expect(
      enumerateExpressionSlot({
        slot: predicate(object({ data: { kind: "opaque", text: "unknown" }, _internal: NUMBER })),
        scope: [],
      }),
    ).toMatchObject({
      kind: "uncovered",
      code: "no-candidates",
      reason: expect.stringContaining("checker-only"),
    });
    for (const shape of [
      { params: [], result: BOOLEAN },
      {
        params: [
          { name: "a", type: PROJECT },
          { name: "b", type: PROJECT },
        ],
        result: BOOLEAN,
      },
      { params: [{ name: "row", type: PROJECT }], result: STRING },
      predicate(nullable(PROJECT)),
    ] satisfies ExpressionSlotFact[]) {
      expect(enumerateExpressionSlot({ slot: shape, scope: SCOPE })).toMatchObject({
        kind: "uncovered",
        code: "unsupported-slot-shape",
      });
    }
    expect(() =>
      enumerateExpressionSlot({ slot, scope: SCOPE, operands: OPERANDS, bounds: { maxDepth: 0 } }),
    ).toThrow(RangeError);
  });
});
