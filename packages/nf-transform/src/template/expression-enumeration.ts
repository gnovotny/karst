/**
 * Expression-slot enumeration for selector-only authoring.
 *
 * A selector model cannot write code, so the controller offers it complete, type-correct fills to
 * choose from. The one expression slot the catalog has is a row predicate, RecordList's `filter`:
 * `(row) => boolean`. `enumerateExpressionSlot` answers one of:
 *
 * - `complete`: every candidate up to the depth and count bounds, each with grammar-form NF for
 *   `{ kind: "expression", nf }`, its TSX and a short description;
 * - `factored`: the space is over the count bound but splits into one part per row field, each a
 *   short option list, with `assembleConjunction` joining one option per part by `&&`;
 * - `uncovered`: neither bound can be met, with a plain reason code the controller maps to its
 *   outcome. Lists are never truncated.
 *
 * Inputs. Callers pass the template slot's own scope (`TemplateSlot.scope`; `fillTemplate` checks
 * an expression fill against `slot.scope`, not against outer bindings) and the specialized
 * `ExpressionSlotFact` for the chosen collection (the specialization's `expression` row, whose
 * parameter is the collection's row fact), plus the request's literal pool (spans: strings and
 * finite numbers).
 *
 * Candidates are type-directed over the grammar of `@karst/nf-core` `template-grammar.ts` and
 * kept only when `checkTemplateExpression` answers `ok: true` for the slot. Conditions on one row
 * field `p` (or a member path under it):
 *
 * - boolean: `p` / `!p`; when nullish `p === true`, `p === false`, `p !== true`, `p !== false`;
 * - literal union: `p === v` and `p !== v` for each member `v`;
 * - string: `===` / `!==` against operand paths; literal shapes `p === ‹s›`, `p !== ‹s›`
 *   and case-insensitive `p.toLowerCase().includes(‹s lowercased›)`;
 * - number: `===`, `!==`, `<`, `<=`, `>`, `>=` against operand paths, and the same six as
 *   literal shapes `p op ‹n›`;
 * - Date: `<` / `>` against operand paths;
 * - nullable / optional: `p === null`, `p !== null` (`undefined` likewise).
 *
 * A literal shape has its operand chosen from the caller's literal pool, so a factored part's size
 * does not grow with the pool ("compared to? currentUser.id | <request span>"); it is
 * offered only when the pool holds a literal of its kind. A complete list expands each shape over
 * the pool and is used only when that total stays within `maxCandidates`.
 *
 * Reads through a nullable or optional prefix, and ordering or containment on a nullish field,
 * carry their non-null guards inside the one condition (`row.due !== null && row.due < today`).
 * Scope is for the checker only: a scope path is a comparison operand only when the caller names it
 * in `operands` (RecordList's filter scope holds `titleField`, `sortField`, ..., which would give
 * meaningless `title is titleField`), and only if no step of it is nullish. Opaque fields are
 * never constrained; `id` and `_`-prefixed system fields only when the caller lists them
 * in `fields`.
 *
 * Depth counts conditions joined by one connective: depth 1 offers single conditions, depth `d`
 * also offers `&&` and `||` over 2..d conditions on distinct fields. A field's nested members belong
 * to its part: `owner === null` excludes `owner.id === x`. Mixed connectives, negated compounds,
 * other helpers and row-to-row comparisons are not enumerated.
 *
 * All functions are pure and import only `@karst/nf-core`, so they run in a browser.
 */
import {
  checkTemplateExpression,
  finalizeTemplateGrammarNf,
  printTemplateGrammarNf,
  templateGrammarNf as nf,
  type ExpressionSlotFact,
  type NormNode,
  type ScopeBindingFact,
  type TemplateGrammarProto as Proto,
  type TypeFact,
} from "@karst/nf-core";

// ---------------------------------------------------------------------------
// Bounds

export interface ExpressionEnumerationBounds {
  /** Conditions joined by one connective in a complete candidate; 1 = single conditions. */
  readonly maxDepth: number;
  /** Most candidates a `complete` answer lists. */
  readonly maxCandidates: number;
  /** Most parts a `factored` answer asks about. */
  readonly maxParts: number;
  /** Most options in one factored part, including "not constrained". */
  readonly maxOptionsPerPart: number;
  /** Longest member path, counting the binding: 3 reads `row.owner.id`. */
  readonly maxPathLength: number;
}

/**
 * The one place enumeration defaults live (configuration overrides them later). Depth 2 is the
 * two-condition example (`a && b`); 40 candidates is "a few dozen" options for one `Choice`. A
 * factored part is one `Choice` (its options include "not constrained"), plus one span `Choice`
 * when its options include a literal shape, so 12 parts ask at most 24 questions.
 */
export const EXPRESSION_ENUMERATION_DEFAULT_BOUNDS: ExpressionEnumerationBounds = Object.freeze({
  maxDepth: 2,
  maxCandidates: 40,
  maxParts: 12,
  maxOptionsPerPart: 24,
  maxPathLength: 3,
});

const boundsOf = (
  bounds: Partial<ExpressionEnumerationBounds> | undefined,
): ExpressionEnumerationBounds => {
  const merged = { ...EXPRESSION_ENUMERATION_DEFAULT_BOUNDS, ...bounds };
  for (const [name, value] of Object.entries(merged)) {
    if (!Number.isInteger(value) || value < 1)
      throw new RangeError(`${name} must be a positive integer`);
  }
  return merged;
};

// ---------------------------------------------------------------------------
// Results

/**
 * Plain reasons a slot is uncovered (the controller maps them to its outcome):
 * - `unsupported-slot-shape`: not a one-parameter `(row: <object>) => boolean` slot;
 * - `opaque-slot-type`: the row type is outside the closed type language (checker-only);
 * - `no-candidates`: no row field has a type the grammar compares;
 * - `factor-bound-exceeded`: over `maxCandidates`, and the factored form exceeds `maxParts` or
 *   `maxOptionsPerPart`.
 */
export type ExpressionEnumerationUncoveredCode =
  | "unsupported-slot-shape"
  | "opaque-slot-type"
  | "no-candidates"
  | "factor-bound-exceeded";

export interface ExpressionEnumerationUncovered {
  readonly kind: "uncovered";
  readonly code: ExpressionEnumerationUncoveredCode;
  readonly reason: string;
}

export type SlotEnumeration<Candidate, Factoring> =
  | { readonly kind: "complete"; readonly candidates: readonly Candidate[] }
  | { readonly kind: "factored"; readonly factoring: Factoring }
  | ExpressionEnumerationUncovered;

export interface ExpressionCandidate {
  readonly fill: { readonly kind: "expression"; readonly nf: NormNode };
  /** The fill as TSX (fully parenthesized). */
  readonly source: string;
  readonly description: string;
  /** The row fields the candidate constrains, in part order; empty for `true`. */
  readonly fields: readonly string[];
}

/** A condition with no free operand. */
export interface ConjunctionCondition {
  readonly kind: "condition";
  readonly description: string;
  /** The condition alone, as TSX over the slot's names. */
  readonly source: string;
  /** Grammar-form NF of the condition body (not a fill by itself). */
  readonly nf: NormNode;
}

export type NullishKind = "null" | "undefined";
export type LiteralOperator = "===" | "!==" | "<" | "<=" | ">" | ">=" | "contains";

/** Data `assembleConjunction` rebuilds a literal condition from. */
export interface LiteralShape {
  readonly path: readonly string[];
  readonly op: LiteralOperator;
  /** Non-null guards before the comparison, outermost first. */
  readonly guards: readonly { readonly path: readonly string[]; readonly kind: NullishKind }[];
}

/** A condition whose operand is one literal from the factoring's pool, chosen separately. */
export interface ConjunctionLiteralCondition {
  readonly kind: "literal-condition";
  readonly literal: "string" | "number";
  /** The description with `‹value›` where the chosen literal goes. */
  readonly description: string;
  readonly shape: LiteralShape;
}

export type ConjunctionOption =
  | { readonly kind: "unconstrained"; readonly description: string }
  | ConjunctionCondition
  | ConjunctionLiteralCondition;

export interface ConjunctionPart {
  /** The row field this part constrains, e.g. `status`, or `owner` for `owner` and `owner.id`. */
  readonly subject: string;
  /** `options[0]` is "not constrained". */
  readonly options: readonly ConjunctionOption[];
}

/** One `&&` over per-field conditions; `assembleConjunction` builds the fill. */
export interface ConjunctionFactoring {
  readonly shape: "conjunction";
  readonly slot: ExpressionSlotFact;
  readonly scope: readonly ScopeBindingFact[];
  readonly parts: readonly ConjunctionPart[];
  /** The literal pool a literal condition's operand is chosen from. */
  readonly literals: { readonly string: readonly string[]; readonly number: readonly number[] };
}

/** One choice per part: an option index, and the literal when the option is a literal condition. */
export interface ConjunctionSelection {
  readonly option: number;
  readonly literal?: string | number;
}

export type AssemblyResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: "invalid-selection" | "assembly-check-failed";
      readonly reason: string;
    };

export interface ExpressionEnumerationInput {
  /** The specialized slot fact for the chosen collection. */
  readonly slot: ExpressionSlotFact;
  /** The template slot's own scope. */
  readonly scope: readonly ScopeBindingFact[];
  /** Literal spans of the request; strings and finite numbers (others are ignored). */
  readonly literals?: readonly (string | number)[];
  /** Scope paths allowed as comparison operands, e.g. `currentUser.id`. Default none. */
  readonly operands?: readonly string[];
  /**
   * Top-level row fields that may be constrained. Default: every field except `id` and
   * `_`-prefixed system fields.
   */
  readonly fields?: readonly string[];
  readonly bounds?: Partial<ExpressionEnumerationBounds>;
}

// ---------------------------------------------------------------------------
// Facts and paths

const unwrap = (fact: TypeFact): TypeFact =>
  fact.kind === "nullable" || fact.kind === "optional" ? unwrap(fact.inner) : fact;

function nullishKinds(fact: TypeFact): NullishKind[] {
  if (fact.kind === "nullable")
    return ["null", ...nullishKinds(fact.inner).filter((kind) => kind !== "null")];
  if (fact.kind === "optional")
    return [...nullishKinds(fact.inner).filter((kind) => kind !== "undefined"), "undefined"];
  return [];
}

type Guard = LiteralShape["guards"][number];

interface RefPath {
  readonly path: readonly string[];
  readonly fact: TypeFact;
  /** Non-null guards every read of this path needs (nullish proper prefixes). */
  readonly prefixGuards: readonly Guard[];
}

function refPaths(bindings: readonly ScopeBindingFact[], maxLength: number): RefPath[] {
  const out: RefPath[] = [];
  const walk = (path: readonly string[], fact: TypeFact, prefixGuards: readonly Guard[]): void => {
    out.push({ path, fact, prefixGuards });
    const inner = unwrap(fact);
    if (inner.kind !== "object" || path.length >= maxLength) return;
    const guards = [...prefixGuards, ...nullishKinds(fact).map((kind) => ({ path, kind }))];
    for (const name of Object.keys(inner.members))
      walk([...path, name], inner.members[name]!, guards);
  };
  for (const binding of bindings) walk([binding.name], binding.type, []);
  return out;
}

const pathProto = (path: readonly string[]): Proto =>
  path.slice(1).reduce<Proto>((owner, name) => nf.member(owner, name), nf.ident(path[0]!));

const guardProto = (guard: Guard): Proto =>
  nf.binary("!==", pathProto(guard.path), nf.literal(guard.kind === "null" ? null : undefined));

const withGuards = (guards: readonly Guard[], body: Proto): Proto =>
  [...guards.map(guardProto), body].reduce((left, right) => nf.logical("&&", left, right));

const literalText = (value: string | number): string =>
  typeof value === "string" ? JSON.stringify(value) : String(value);

type Family = "string" | "number" | "boolean" | "date" | "other";

function family(fact: TypeFact): Family {
  const inner = unwrap(fact);
  switch (inner.kind) {
    case "string":
    case "number":
    case "boolean":
    case "date":
      return inner.kind;
    case "literal-union":
      return inner.values.every((value) => typeof value === "string")
        ? "string"
        : inner.values.every((value) => typeof value === "number")
          ? "number"
          : "other";
    default:
      return "other";
  }
}

const isSystemField = (name: string): boolean => name.startsWith("_");

function literalBody(shape: LiteralShape, value: string | number): Proto {
  const target = pathProto(shape.path);
  const body =
    shape.op === "contains"
      ? nf.helper(nf.helper(target, "toLowerCase", []), "includes", [
          nf.literal(String(value).toLowerCase()),
        ])
      : nf.binary(shape.op, target, nf.literal(value));
  return withGuards(shape.guards, body);
}

const PLACEHOLDER = "‹value›";

// ---------------------------------------------------------------------------
// Conditions

interface FixedCondition {
  readonly kind: "fixed";
  readonly proto: Proto;
  readonly description: string;
}

interface LiteralCondition {
  readonly kind: "literal";
  readonly literal: "string" | "number";
  readonly shape: LiteralShape;
  readonly description: string;
}

type Condition = FixedCondition | LiteralCondition;

/** A complete condition: a fixed one, or a literal shape with its operand. */
interface Concrete {
  readonly part: number;
  readonly proto: Proto;
  readonly description: string;
}

const ORDER_WORDS: Readonly<Record<string, string>> = {
  "<": "is less than",
  "<=": "is at most",
  ">": "is greater than",
  ">=": "is at least",
};
const DATE_WORDS: Readonly<Record<string, string>> = { "<": "is before", ">": "is after" };

interface Space {
  /** Field names, one per part. */
  readonly parts: readonly string[];
  /** Conditions per part. */
  readonly conditions: readonly (readonly Condition[])[];
  readonly strings: readonly string[];
  readonly numbers: readonly number[];
}

function buildSpace(input: ExpressionEnumerationInput, bounds: ExpressionEnumerationBounds): Space {
  const { slot, scope } = input;
  const row = slot.params[0]!;
  const fill = (body: Proto): NormNode =>
    finalizeTemplateGrammarNf(nf.arrow([row.name], body), "enumerated");
  const accepted = (body: Proto): boolean =>
    checkTemplateExpression(fill(body), slot, scope).ok === true;
  const allowed = new Set(input.operands ?? []);
  const operands = refPaths(
    scope.filter((binding) => binding.name !== row.name),
    bounds.maxPathLength,
  ).filter(
    (ref) =>
      allowed.has(ref.path.join(".")) &&
      ref.prefixGuards.length === 0 &&
      nullishKinds(ref.fact).length === 0,
  );
  const constrained = (field: string): boolean =>
    input.fields === undefined
      ? field !== "id" && !isSystemField(field)
      : input.fields.includes(field);
  const strings = [
    ...new Set(
      (input.literals ?? []).filter((value): value is string => typeof value === "string"),
    ),
  ];
  const numbers = [
    ...new Set(
      (input.literals ?? []).filter(
        (value): value is number => typeof value === "number" && Number.isFinite(value),
      ),
    ),
  ];
  const label = (path: readonly string[]): string => path.slice(1).join(".");

  const parts: string[] = [];
  const conditions: Condition[][] = [];
  const keys = new Set<string>();
  const partIndex = (name: string): number => {
    const found = parts.indexOf(name);
    if (found >= 0) return found;
    parts.push(name);
    conditions.push([]);
    return parts.length - 1;
  };

  for (const ref of refPaths([row], bounds.maxPathLength)) {
    if (ref.path.length < 2 || !constrained(ref.path[1]!)) continue;
    const inner = unwrap(ref.fact);
    const leafKinds = nullishKinds(ref.fact);
    if (inner.kind === "opaque" || (inner.kind === "object" && leafKinds.length === 0)) continue;
    // One part per top-level field (see the module comment).
    const field = ref.path[1]!;
    const name = label(ref.path);
    const target = pathProto(ref.path);
    const leaf = leafKinds.map((kind) => ({ path: ref.path, kind }));
    const prefixText = [...new Set(ref.prefixGuards.map((guard) => label(guard.path)))]
      .map((prefix) => `${prefix} has a value and `)
      .join("");
    // `!==` is true for a row with no value; say so unless a guard already excludes such rows.
    const notSuffix = leaf.length > 0 ? ` (rows with no ${name} included)` : "";

    const fixed = (
      body: Proto,
      text: string,
      guards: readonly Guard[] = ref.prefixGuards,
    ): void => {
      const proto = guards.length === 0 ? body : withGuards(guards, body);
      const key = printTemplateGrammarNf(proto);
      if (keys.has(key) || !accepted(proto)) return;
      keys.add(key);
      conditions[partIndex(field)]!.push({
        kind: "fixed",
        proto,
        description: `${prefixText}${name} ${text}`,
      });
    };
    const shaped = (op: LiteralOperator, literal: "string" | "number", text: string): void => {
      const pool = literal === "string" ? strings : numbers;
      if (pool.length === 0) return;
      const guarded =
        op === "===" || op === "!==" ? ref.prefixGuards : [...ref.prefixGuards, ...leaf];
      const shape: LiteralShape = { path: ref.path, op, guards: guarded };
      if (!accepted(literalBody(shape, pool[0]!))) return;
      conditions[partIndex(field)]!.push({
        kind: "literal",
        literal,
        shape,
        description: `${prefixText}${name} ${text}`,
      });
    };
    const sameFamily = (fam: Family): RefPath[] =>
      operands.filter((operand) => family(operand.fact) === fam);
    const leafGuarded = [...ref.prefixGuards, ...leaf];

    switch (inner.kind) {
      case "boolean":
        if (leaf.length === 0) {
          fixed(target, "is true");
          fixed(nf.not(target), "is false");
        } else {
          // `!p` would also hold for a row with no value; spell each case out instead.
          fixed(nf.binary("===", target, nf.literal(true)), "is true");
          fixed(
            nf.binary("===", target, nf.literal(false)),
            `is false (rows with no ${name} excluded)`,
          );
          fixed(nf.binary("!==", target, nf.literal(true)), `is not true${notSuffix}`);
          fixed(nf.binary("!==", target, nf.literal(false)), `is not false${notSuffix}`);
        }
        break;
      case "literal-union":
        for (const value of inner.values)
          fixed(nf.binary("===", target, nf.literal(value)), `is ${literalText(value)}`);
        for (const value of inner.values)
          fixed(
            nf.binary("!==", target, nf.literal(value)),
            `is not ${literalText(value)}${notSuffix}`,
          );
        break;
      case "string":
        shaped("===", "string", `is ${PLACEHOLDER}`);
        shaped("!==", "string", `is not ${PLACEHOLDER}${notSuffix}`);
        shaped("contains", "string", `contains ${PLACEHOLDER} (ignoring case)`);
        for (const operand of sameFamily("string")) {
          fixed(nf.binary("===", target, pathProto(operand.path)), `is ${operand.path.join(".")}`);
          fixed(
            nf.binary("!==", target, pathProto(operand.path)),
            `is not ${operand.path.join(".")}${notSuffix}`,
          );
        }
        break;
      case "number":
        shaped("===", "number", `is ${PLACEHOLDER}`);
        shaped("!==", "number", `is not ${PLACEHOLDER}${notSuffix}`);
        for (const op of ["<", "<=", ">", ">="] as const)
          shaped(op, "number", `${ORDER_WORDS[op]!} ${PLACEHOLDER}`);
        for (const operand of sameFamily("number")) {
          const right = pathProto(operand.path);
          const text = operand.path.join(".");
          fixed(nf.binary("===", target, right), `is ${text}`);
          fixed(nf.binary("!==", target, right), `is not ${text}${notSuffix}`);
          for (const op of ["<", "<=", ">", ">="])
            fixed(nf.binary(op, target, right), `${ORDER_WORDS[op]!} ${text}`, leafGuarded);
        }
        break;
      case "date":
        for (const operand of sameFamily("date")) {
          for (const op of ["<", ">"]) {
            fixed(
              nf.binary(op, target, pathProto(operand.path)),
              `${DATE_WORDS[op]!} ${operand.path.join(".")}`,
              leafGuarded,
            );
          }
        }
        break;
      default:
        break;
    }
    const both = leafKinds.length > 1;
    for (const kind of leafKinds) {
      const value = nf.literal(kind === "null" ? null : undefined);
      fixed(
        nf.binary("===", target, value),
        !both ? "has no value" : kind === "null" ? "is null" : "is missing",
      );
      fixed(
        nf.binary("!==", target, value),
        !both ? "has a value" : kind === "null" ? "is not null" : "is present",
      );
    }
  }
  return { parts, conditions, strings, numbers };
}

/** Each condition of a part, with literal shapes expanded over the pool. */
function concrete(space: Space, part: number): Concrete[] {
  return space.conditions[part]!.flatMap((condition): Concrete[] => {
    if (condition.kind === "fixed")
      return [{ part, proto: condition.proto, description: condition.description }];
    const pool: readonly (string | number)[] =
      condition.literal === "string" ? space.strings : space.numbers;
    return pool.map((value) => ({
      part,
      proto: literalBody(condition.shape, value),
      description: condition.description.replace(PLACEHOLDER, literalText(value)),
    }));
  });
}

// ---------------------------------------------------------------------------
// Expression slots

const candidateOf = (
  root: Proto,
  description: string,
  fields: readonly string[],
): ExpressionCandidate => ({
  fill: { kind: "expression", nf: finalizeTemplateGrammarNf(root, "enumerated") },
  source: printTemplateGrammarNf(root),
  description,
  fields,
});

/** Elementary symmetric sums e_0..e_d of `counts`: the number of ways to pick k distinct parts. */
function symmetricSums(counts: readonly number[], depth: number): number[] {
  const sums = [1, ...Array<number>(depth).fill(0)];
  for (const count of counts) {
    for (let k = depth; k >= 1; k--) sums[k] = sums[k]! + sums[k - 1]! * count;
  }
  return sums;
}

function* partCombinations(
  groups: readonly (readonly Concrete[])[],
  size: number,
  from = 0,
): Generator<Concrete[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let index = from; index <= groups.length - size; index++) {
    for (const rest of partCombinations(groups, size - 1, index + 1)) {
      for (const condition of groups[index]!) yield [condition, ...rest];
    }
  }
}

/** Enumerate a row-predicate slot (see the module comment). */
export function enumerateExpressionSlot(
  input: ExpressionEnumerationInput,
): SlotEnumeration<ExpressionCandidate, ConjunctionFactoring> {
  const bounds = boundsOf(input.bounds);
  const { slot, scope } = input;
  const row = slot.params.length === 1 ? slot.params[0]! : undefined;
  if (row === undefined || slot.result.kind !== "boolean") {
    return {
      kind: "uncovered",
      code: "unsupported-slot-shape",
      reason: "only one-parameter row predicates `(row) => boolean` are enumerated",
    };
  }
  const rowType = unwrap(row.type);
  if (rowType.kind === "opaque") {
    return {
      kind: "uncovered",
      code: "opaque-slot-type",
      reason: `the row type ${rowType.text} is outside the closed type language (checker-only)`,
    };
  }
  if (rowType.kind !== "object" || nullishKinds(row.type).length > 0) {
    return {
      kind: "uncovered",
      code: "unsupported-slot-shape",
      reason: "the row parameter is not a non-null object",
    };
  }

  const space = buildSpace(input, bounds);
  if (space.parts.length === 0) {
    return {
      kind: "uncovered",
      code: "no-candidates",
      reason:
        "no constrainable row field has a type the grammar compares (opaque fields such as json are checker-only; id and system fields need `fields`)",
    };
  }
  const groups = space.parts.map((_, part) => concrete(space, part));
  const depth = Math.min(bounds.maxDepth, groups.length);
  const sums = symmetricSums(
    groups.map((group) => group.length),
    depth,
  );
  const total = 1 + sums[1]! + 2 * sums.slice(2).reduce((sum, count) => sum + count, 0);
  const fill = (body: Proto): Proto => nf.arrow([row.name], body);
  const accepted = (candidate: ExpressionCandidate): boolean =>
    checkTemplateExpression(candidate.fill.nf, slot, scope).ok === true;

  if (total <= bounds.maxCandidates) {
    const candidates: ExpressionCandidate[] = [
      candidateOf(fill(nf.literal(true)), "every record", []),
    ];
    for (let size = 1; size <= depth; size++) {
      for (const combination of partCombinations(groups, size)) {
        const fields = combination.map((condition) => space.parts[condition.part]!);
        const connectives =
          size === 1
            ? ([["&&", ""]] as const)
            : ([
                ["&&", " and "],
                ["||", " or "],
              ] as const);
        for (const [op, word] of connectives) {
          const body = combination
            .map((condition) => condition.proto)
            .reduce((left, right) => nf.logical(op, left, right));
          const candidate = candidateOf(
            fill(body),
            combination.map((condition) => condition.description).join(word),
            fields,
          );
          if (accepted(candidate)) candidates.push(candidate);
        }
      }
    }
    return { kind: "complete", candidates };
  }

  const widest = Math.max(...space.conditions.map((group) => group.length + 1));
  if (space.parts.length > bounds.maxParts || widest > bounds.maxOptionsPerPart) {
    return {
      kind: "uncovered",
      code: "factor-bound-exceeded",
      reason:
        `${total} candidates exceed ${bounds.maxCandidates}; factoring needs ${space.parts.length} part(s) ` +
        `(max ${bounds.maxParts}) with up to ${widest} option(s) (max ${bounds.maxOptionsPerPart})`,
    };
  }
  return {
    kind: "factored",
    factoring: {
      shape: "conjunction",
      slot,
      scope,
      literals: { string: space.strings, number: space.numbers },
      parts: space.parts.map((subject, part) => ({
        subject,
        options: [
          { kind: "unconstrained", description: `${subject} is not constrained` },
          ...space.conditions[part]!.map((condition): ConjunctionOption =>
            condition.kind === "fixed"
              ? {
                  kind: "condition",
                  description: condition.description,
                  source: printTemplateGrammarNf(condition.proto),
                  nf: finalizeTemplateGrammarNf(condition.proto, "enumerated"),
                }
              : {
                  kind: "literal-condition",
                  literal: condition.literal,
                  description: condition.description,
                  shape: condition.shape,
                },
          ),
        ],
      })),
    },
  };
}

/**
 * Join the selected conditions (one selection per part, in part order) with `&&`. A literal
 * condition takes a literal of its kind from the factoring's pool; other options take none. All
 * parts unconstrained gives `true`. The result is re-checked against the slot.
 */
export function assembleConjunction(
  factoring: ConjunctionFactoring,
  selection: readonly ConjunctionSelection[],
): AssemblyResult<ExpressionCandidate> {
  const refuse = (reason: string): AssemblyResult<ExpressionCandidate> => ({
    ok: false,
    code: "invalid-selection",
    reason,
  });
  if (selection.length !== factoring.parts.length) {
    return refuse(`expected ${factoring.parts.length} selection(s), got ${selection.length}`);
  }
  const chosen: { readonly proto: Proto; readonly description: string; readonly field: string }[] =
    [];
  for (const [index, part] of factoring.parts.entries()) {
    const { option: at, literal } = selection[index]!;
    const option = part.options[at];
    if (option === undefined) return refuse(`part ${part.subject} has no option ${at}`);
    if (option.kind !== "literal-condition") {
      if (literal !== undefined)
        return refuse(`option ${at} of part ${part.subject} takes no literal`);
      if (option.kind === "condition")
        chosen.push({ proto: option.nf, description: option.description, field: part.subject });
      continue;
    }
    const pool: readonly (string | number)[] = factoring.literals[option.literal];
    if (typeof literal !== option.literal || !pool.includes(literal!)) {
      return refuse(
        `option ${at} of part ${part.subject} takes a ${option.literal} from the literal pool`,
      );
    }
    chosen.push({
      proto: literalBody(option.shape, literal!),
      description: option.description.replace(PLACEHOLDER, literalText(literal!)),
      field: part.subject,
    });
  }
  const body: Proto =
    chosen.length === 0
      ? nf.literal(true)
      : chosen.map((item) => item.proto).reduce((left, right) => nf.logical("&&", left, right));
  const candidate = candidateOf(
    nf.arrow(
      factoring.slot.params.map((param) => param.name),
      body,
    ),
    chosen.length === 0 ? "every record" : chosen.map((item) => item.description).join(" and "),
    chosen.map((item) => item.field),
  );
  const check = checkTemplateExpression(candidate.fill.nf, factoring.slot, factoring.scope);
  if (check.ok !== true) {
    return {
      ok: false,
      code: "assembly-check-failed",
      reason: check.ok === false ? check.reason : `needs the checker: ${check.reason}`,
    };
  }
  return { ok: true, value: candidate };
}
