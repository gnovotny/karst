/**
 * Template expression grammar and its bounded type checker.
 *
 * Three exports carry the contract:
 *
 * - `classifyTemplateExpression` decides, from syntax and the names visible at the slot, whether
 *   a fill is inside the fixed grammar. Coverage follows this decision alone:
 *   it says what the code can reach, whatever types the
 *   receivers or operands have.
 * - `checkTemplateExpression` types a grammar fill against the slot's recorded `TypeFact`s,
 *   mirroring TypeScript strict-mode semantics for the constructs the grammar admits. It answers
 *   `checker` when the answer depends on a type outside the closed language (an opaque fact) or on a
 *   relation this checker does not model; the host then asks the installed checker.
 * - `enumerateGrammarCases` yields the bounded case set the CI differential feeds to both this
 *   checker and the installed checker.
 *
 * The module depends on no TypeScript compiler package so it can run in a browser.
 *
 * Grammar (syntax only):
 *
 *   Fill   := Arrow(params = slot.params by count, no annotations, expression body) | Expr
 *   Expr   := Chain | StrLit | NumLit | -NumLit | BoolLit | NullLit | undefined | new Date(DateLit)
 *           | Expr (=== | !== | < | <= | > | >=) Expr | Expr (&& | ||) Expr | !Expr
 *   Chain  := Name | Chain.name | Chain.helper(Expr...)
 *
 * `Name` is a fill parameter or a scope binding; any other identifier (a global or a
 * misspelling) is outside the grammar, so the checker checks it. `new Date(DateLit)`, typed `Date`, is
 * the one constructor call: `Date` must be the global (no fill parameter or scope binding of that
 * name; the filler refuses a target module that binds it), and `DateLit` a string literal that
 * `parseTemplateDateLiteral` accepts. Runtime limits on the text (a strict module or a server
 * site) are the filler's to check. The arrow form is required exactly
 * when the slot has parameters. Helpers are the fixed methods in `TEMPLATE_GRAMMAR_HELPERS`
 * with exact arity; `toFixed` takes an integer literal from 0 to 100, and the locale helpers take
 * `undefined` and an options object literal and need `TemplateGrammarOptions.runtime`
 * `relaxed-client`. Everything else (other
 * calls, assignment, optional chaining, template literals, conditional expressions, `as`, `??`,
 * arithmetic, other unary operators, index access) is outside the grammar.
 */
import {
  Arrow,
  Binary,
  BoolLit,
  Call,
  CollectionDecl,
  Ident,
  Logical,
  Member,
  New,
  NumLit,
  ObjectLit,
  Param,
  ParamList,
  Prop,
  StrLit,
  Unary,
  type SplitNodeOf,
} from "./generated/nodes.gen";
import type { NormNodeOf } from "./generated/kinds.gen";
import { localShapeRefusal } from "./generated/shape.gen";
import type { NormNode } from "./node";
import { nodeOf } from "./schema/build";
import { childAt, childCount, isRuntimeChild, mapChildren } from "./schema/walk";
import type { ExpressionSlotFact, ScopeBindingFact, TypeFact } from "./template-type-facts";

type HelperReceiver = "string" | "number" | "date";

/**
 * One helper: a method of a `receivers` value with exactly `params.length` arguments.
 * - `string`: any string expression.
 * - `fraction-digits`: an integer numeric literal from 0 to 100, the range
 *   `Number.prototype.toFixed` accepts without throwing.
 * - `locale`: the literal `undefined`, which selects the viewer's locale.
 * - `format-options`: an object literal of literal values whose keys the helper's `locale` row
 *   allows for the receiver (see `formatOptionsFault`).
 *
 * A helper with a `locale` row is a locale helper: its output depends on the realm's locale,
 * time zone and ICU data, and only the relaxed interpreter implements it
 * (`relaxed/v10`). It is in the grammar only when the caller says the fill runs in a relaxed
 * client program (`TemplateGrammarOptions.runtime`).
 */
export interface TemplateGrammarHelperSpec {
  readonly receivers: readonly HelperReceiver[];
  readonly params: readonly ("string" | "fraction-digits" | "locale" | "format-options")[];
  readonly result: "boolean" | "string";
  /** Locale helpers: the option keys allowed per receiver kind. */
  readonly locale?: Readonly<Partial<Record<"number" | "date", readonly string[]>>>;
}

const helperSpec = (
  receivers: readonly HelperReceiver[],
  params: TemplateGrammarHelperSpec["params"],
  result: TemplateGrammarHelperSpec["result"],
  locale?: TemplateGrammarHelperSpec["locale"],
): TemplateGrammarHelperSpec =>
  Object.freeze({
    receivers: Object.freeze([...receivers]),
    params: Object.freeze([...params]),
    result,
    ...(locale === undefined ? {} : { locale: Object.freeze({ ...locale }) }),
  });

const NUMBER_FORMAT_KEYS = Object.freeze([
  "style",
  "currency",
  "minimumFractionDigits",
  "maximumFractionDigits",
]);
const LOCALE_PARAMS = ["locale", "format-options"] as const;

/**
 * The fixed helper set: string containment and case, and formatting.
 *
 * `number.toFixed(digits)` and `date.toISOString()` are locale-free: ECMAScript specifies both
 * outputs exactly, the strict and relaxed interpreters implement both (`@karst/nf-interpreter/evaluator`
 * `NUMBER_METHODS`, `DATE_METHODS`; a relaxed host `Date` is live), and they are in the grammar for
 * every runtime.
 *
 * `number.toLocaleString`, `date.toLocaleString`, `date.toLocaleDateString` and
 * `date.toLocaleTimeString` are locale helpers, always called as `(undefined, { ...options })`:
 * the viewer's locale and, unless `timeZone` is given, the viewer's time zone. The strict
 * interpreter has neither `Intl` nor these methods.
 */
export const TEMPLATE_GRAMMAR_HELPERS = Object.freeze({
  includes: helperSpec(["string"], ["string"], "boolean"),
  startsWith: helperSpec(["string"], ["string"], "boolean"),
  endsWith: helperSpec(["string"], ["string"], "boolean"),
  toLowerCase: helperSpec(["string"], [], "string"),
  toUpperCase: helperSpec(["string"], [], "string"),
  toFixed: helperSpec(["number"], ["fraction-digits"], "string"),
  toISOString: helperSpec(["date"], [], "string"),
  toLocaleString: helperSpec(["number", "date"], LOCALE_PARAMS, "string", {
    number: NUMBER_FORMAT_KEYS,
    date: ["dateStyle", "timeStyle", "timeZone"],
  }),
  // `timeStyle` here and `dateStyle` below would throw `TypeError`, so they are not offered.
  toLocaleDateString: helperSpec(["date"], LOCALE_PARAMS, "string", {
    date: ["dateStyle", "timeZone"],
  }),
  toLocaleTimeString: helperSpec(["date"], LOCALE_PARAMS, "string", {
    date: ["timeStyle", "timeZone"],
  }),
});
export type TemplateGrammarHelper = keyof typeof TEMPLATE_GRAMMAR_HELPERS;

/** What the caller knows about where the fill runs. */
export interface TemplateGrammarOptions {
  /**
   * `relaxed-client`: the fill runs in the client projection of a relaxed program, in the
   * viewer's browser. Locale helpers are in the grammar only then; otherwise a fill using one is
   * outside the grammar (uncovered).
   */
  readonly runtime?: "relaxed-client";
}

/** `toFixed` digits as an integer literal in 0..100; a larger count throws `RangeError`. */
const isFractionDigitsLiteral = (node: NormNode): boolean =>
  integerLiteral(node, 100) !== undefined;

/**
 * The node's local shape (atom and child arity) is refused. Admitted NF always passes; the
 * grammar refuses a malformed fill instead of reading absent fields.
 */
const malformed = (node: NormNode): boolean => localShapeRefusal(node, "ordinary") !== null;

/** The value of an integer numeric literal in `0..max`, else undefined. */
function integerLiteral(node: NormNode, max: number): number | undefined {
  if (!NumLit.is(node) || malformed(node)) return undefined;
  const value = Number(NumLit.value(node));
  return Number.isInteger(value) && value >= 0 && value <= max ? value : undefined;
}

const stringLiteral = (node: NormNode): string | undefined =>
  StrLit.is(node) && !malformed(node) ? StrLit.value(node) : undefined;

const isUndefinedLiteral = (node: NormNode): boolean =>
  Ident.is(node) && !malformed(node) && Ident.name(node) === "undefined";

/**
 * A date literal's text, read as strict ISO 8601: a date (`2026-01-01`) or a date-time with
 * minutes, optional seconds with optional milliseconds (exactly three digits), and an optional `Z`
 * or `±HH:MM` offset (`2026-01-01T09:30`, `2026-01-01T09:30:00.000Z`). A calendar date that does
 * not exist (`2026-02-30`) and any other spelling (`March 7, 2026`) are refused. `time` tells a
 * date-time from a date; `zone` tells whether the text fixes its instant (`Z` or an offset) rather
 * than reading the runtime's time zone; `utc` tells whether it is the one form the strict
 * interpreter constructs, `YYYY-MM-DDTHH:mm:ss[.sss]Z` (`@karst/nf-interpreter/evaluator` stdlib).
 */
export type TemplateDateLiteral =
  | { readonly ok: true; readonly time: boolean; readonly zone: boolean; readonly utc: boolean }
  | { readonly ok: false; readonly reason: string };

const ISO_DATE_LITERAL =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d{3})?)?(Z|[+-](\d{2}):(\d{2}))?)?$/u;

export function parseTemplateDateLiteral(text: string): TemplateDateLiteral {
  const match = ISO_DATE_LITERAL.exec(text);
  const refused = {
    ok: false as const,
    reason: `${JSON.stringify(text)} is not an ISO date (YYYY-MM-DD) or date-time (YYYY-MM-DDTHH:MM[:SS[.sss]][Z|±HH:MM])`,
  };
  if (match === null) return refused;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // `setUTCFullYear` reads every year literally; `Date.UTC` maps 0..99 to 1900..1999.
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { ok: false, reason: `${JSON.stringify(text)} names no calendar date` };
  }
  const time = match[4] !== undefined;
  const outOfRange = (value: string | undefined, max: number): boolean =>
    value !== undefined && Number(value) > max;
  if (
    outOfRange(match[4], 23) ||
    outOfRange(match[5], 59) ||
    outOfRange(match[6], 59) ||
    outOfRange(match[9], 23) ||
    outOfRange(match[10], 59)
  )
    return refused;
  return {
    ok: true,
    time,
    zone: match[8] !== undefined,
    utc: match[6] !== undefined && match[8] === "Z",
  };
}

/** `new Date(<string literal>)` with no type arguments: its text, else undefined. */
function newDateText(node: NormNode): string | undefined {
  if (
    !New.is(node) ||
    malformed(node) ||
    New.typeArgList(node) !== undefined ||
    New.argCount(node) !== 1
  )
    return undefined;
  const callee = New.callee(node);
  if (!Ident.is(callee) || malformed(callee) || Ident.name(callee) !== "Date") return undefined;
  return stringLiteral(New.arg(node, 0));
}

/**
 * Runtime-analysis walker: every `new Date(...)` in `expr` whose callee is the identifier `Date`,
 * whatever its arguments, in document order, with the text of a single string-literal argument.
 * The filler refuses such a fill when the target module binds `Date` itself, since the grammar
 * types it as the global constructor, and checks each literal text as it checks a date literal
 * fill: the grammar's text check alone leaves an invalid date outside it, where the checker types it
 * `Date` anyway.
 */
export function templateDateConstructions(
  expr: NormNode,
): readonly { readonly at: string; readonly text?: string }[] {
  const found: { readonly at: string; readonly text?: string }[] = [];
  const visit = (node: NormNode): void => {
    if (New.is(node)) {
      const callee = New.callee(node);
      if (Ident.is(callee) && Ident.name(callee) === "Date") {
        const only = New.argCount(node) === 1 ? stringLiteral(New.arg(node, 0)) : undefined;
        found.push({ at: node.id, ...(only === undefined ? {} : { text: only }) });
      }
    }
    for (let i = 0; i < childCount(node); i += 1)
      if (isRuntimeChild(node, i)) visit(childAt(node, i));
  };
  visit(expr);
  return found;
}

const NUMBER_STYLES: ReadonlySet<string> = new Set(["decimal", "currency", "percent"]);
const DATE_TIME_STYLES: ReadonlySet<string> = new Set(["full", "long", "medium", "short"]);

let intlValues:
  | { readonly currency: ReadonlySet<string>; readonly timeZone: ReadonlySet<string> }
  | undefined;

/**
 * Currencies and time zones this realm's `Intl` supports. A currency outside the list would render
 * its bare code, and an unknown time zone throws `RangeError`, so only listed values are in the
 * grammar. `UTC` is always supported (ECMA-402) but not listed by every engine.
 */
function supportedIntlValues(): NonNullable<typeof intlValues> {
  if (intlValues === undefined) {
    const list = (key: "currency" | "timeZone"): readonly string[] => {
      try {
        return Intl.supportedValuesOf(key);
      } catch {
        return [];
      }
    };
    intlValues = {
      currency: new Set(list("currency")),
      timeZone: new Set([...list("timeZone"), "UTC"]),
    };
  }
  return intlValues;
}

/** Fraction digits for `Intl.NumberFormat`: 0..20 is accepted by every engine. */
const MAX_INTL_FRACTION_DIGITS = 20;

/**
 * Why an options argument of a locale helper is outside the grammar, or undefined when it is in.
 * The literal must not throw and must not be silently ignored: `currency` is given exactly with
 * `style: "currency"`, `maximumFractionDigits` only with `minimumFractionDigits` (an engine may
 * throw when the maximum is below the style's default minimum), and its keys all belong to one
 * receiver kind's row.
 */
function formatOptionsFault(node: NormNode, helper: TemplateGrammarHelper): string | undefined {
  if (!ObjectLit.is(node)) return "options must be an object literal";
  const values = new Map<string, NormNode>();
  for (const prop of ObjectLit.properties(node)) {
    // Methods, computed members and spreads are not plain properties.
    if (!Prop.is(prop)) return "options are plain key: literal properties";
    const key = Prop.key(prop);
    if (values.has(key)) return `duplicate option ${key}`;
    values.set(key, Prop.value(prop));
  }
  const rows = Object.values(TEMPLATE_GRAMMAR_HELPERS[helper].locale ?? {});
  const keys = [...values.keys()];
  if (!rows.some((row) => keys.every((key) => row.includes(key)))) {
    const allowed = [...new Set(rows.flat())].join(", ");
    return `options of ${helper} are one receiver's set of ${allowed}`;
  }
  const supported = supportedIntlValues();
  for (const [key, value] of values) {
    const text = stringLiteral(value);
    const valid =
      key === "style"
        ? text !== undefined && NUMBER_STYLES.has(text)
        : key === "currency"
          ? text !== undefined && supported.currency.has(text)
          : key === "dateStyle" || key === "timeStyle"
            ? text !== undefined && DATE_TIME_STYLES.has(text)
            : key === "timeZone"
              ? text !== undefined && supported.timeZone.has(text)
              : integerLiteral(value, MAX_INTL_FRACTION_DIGITS) !== undefined;
    if (!valid) return `option ${key} has no admitted literal value`;
  }
  const style = values.has("style") ? stringLiteral(values.get("style")!) : undefined;
  if (values.has("currency") !== (style === "currency"))
    return 'currency is given exactly with style "currency"';
  const max = values.get("maximumFractionDigits");
  if (max !== undefined) {
    const min = values.get("minimumFractionDigits");
    // Both are integer literals: `integerLiteral` admitted them above.
    if (
      min === undefined ||
      !NumLit.is(min) ||
      !NumLit.is(max) ||
      Number(NumLit.value(min)) > Number(NumLit.value(max))
    ) {
      return "maximumFractionDigits needs a minimumFractionDigits no greater than it";
    }
  }
  return undefined;
}

export const TEMPLATE_GRAMMAR_BINARY_OPS: ReadonlySet<string> = new Set([
  "===",
  "!==",
  "<",
  "<=",
  ">",
  ">=",
]);
export const TEMPLATE_GRAMMAR_LOGICAL_OPS: ReadonlySet<string> = new Set(["&&", "||"]);
export const TEMPLATE_GRAMMAR_UNARY_OPS: ReadonlySet<string> = new Set(["!"]);

export type TemplateExpressionClassification =
  | { readonly inGrammar: true }
  | { readonly inGrammar: false; readonly at: string; readonly reason: string };

export type TemplateExpressionCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** Unresolved names are outside the grammar, so the checker path reports KST_TEMPLATE_FILL_SCOPE_MISMATCH. */
      readonly code: "KST_TEMPLATE_FILL_TYPE_MISMATCH";
      readonly at: string;
      readonly reason: string;
      readonly expected?: string;
      readonly actual?: string;
    }
  | { readonly ok: "checker"; readonly reason: string };

// ---------------------------------------------------------------------------
// Classification

const isHelperName = (name: string | undefined): name is TemplateGrammarHelper =>
  name !== undefined && Object.prototype.hasOwnProperty.call(TEMPLATE_GRAMMAR_HELPERS, name);

class OutsideGrammar {
  constructor(
    readonly at: string,
    readonly reason: string,
  ) {}
}

function helperCallParts(node: NormNode):
  | {
      readonly receiver: NormNode;
      readonly helper: TemplateGrammarHelper;
      readonly args: readonly NormNode[];
    }
  | undefined {
  // A collection declaration (`CollectionDecl`) is not a helper call.
  if (!Call.is(node) || Call.typeArgCount(node) > 0) return undefined;
  const callee = Call.callee(node);
  if (!Member.is(callee)) return undefined;
  const helper = Member.name(callee);
  if (!isHelperName(helper)) return undefined;
  return { receiver: Member.object(callee), helper, args: Call.args(node) };
}

/** The `undefined` identifier, which the grammar reads as a unit literal like `null`. */
const UNDEFINED_IDENT = "undefined";

/**
 * The digits of a negative numeric literal, else undefined: the normalizer keeps `-1` as
 * `Unary["-"](NumLit["1"])`.
 */
function negatedNumber(node: NormNode): string | undefined {
  if (!Unary.is(node) || malformed(node) || Unary.op(node) !== "-") return undefined;
  const operand = Unary.operand(node);
  return NumLit.is(operand) && !malformed(operand) ? NumLit.value(operand) : undefined;
}

const isNegativeNumber = (node: NormNode): boolean => negatedNumber(node) !== undefined;

/** Syntax-only walk; `visible` holds the fill's parameter names and the slot's scope names. */
class Classifier {
  constructor(
    private readonly visible: ReadonlySet<string>,
    private readonly options: TemplateGrammarOptions,
  ) {}

  chain(node: NormNode): void {
    // Both `Call` forms: a collection declaration has no helper parts and refuses below.
    if (Call.is(node) || CollectionDecl.is(node)) {
      this.helperChain(node);
      return;
    }
    switch (node.kind) {
      case "Ident": {
        if (malformed(node)) throw new OutsideGrammar(node.id, "malformed Ident");
        const name = Ident.name(node);
        if (name !== UNDEFINED_IDENT && !this.visible.has(name)) {
          throw new OutsideGrammar(
            node.id,
            `'${name}' is neither a fill parameter nor a scope binding`,
          );
        }
        return;
      }
      case "Member":
        if (malformed(node)) throw new OutsideGrammar(node.id, "malformed Member");
        this.chainOwner(Member.object(node));
        return;
      default:
        throw new OutsideGrammar(node.id, `${node.kind} is outside the template grammar`);
    }
  }

  private helperChain(node: NormNode): void {
    const parts = helperCallParts(node);
    if (parts === undefined) {
      throw new OutsideGrammar(node.id, "only the fixed helper methods may be called");
    }
    const spec = TEMPLATE_GRAMMAR_HELPERS[parts.helper];
    const params = spec.params;
    if (parts.args.length !== params.length) {
      throw new OutsideGrammar(
        node.id,
        `helper ${parts.helper} takes exactly ${params.length} argument(s)`,
      );
    }
    if (spec.locale !== undefined && this.options.runtime !== "relaxed-client") {
      throw new OutsideGrammar(
        node.id,
        `locale helper ${parts.helper} is in the grammar only for relaxed client code`,
      );
    }
    this.chainOwner(parts.receiver);
    parts.args.forEach((arg, index) => {
      switch (params[index]!) {
        case "string":
          this.expr(arg);
          return;
        case "fraction-digits":
          if (!isFractionDigitsLiteral(arg)) {
            throw new OutsideGrammar(
              arg.id,
              `helper ${parts.helper} takes an integer literal from 0 to 100`,
            );
          }
          return;
        case "locale":
          if (!isUndefinedLiteral(arg)) {
            throw new OutsideGrammar(
              arg.id,
              `helper ${parts.helper} takes undefined (the viewer's locale) as its locale`,
            );
          }
          return;
        case "format-options": {
          const fault = formatOptionsFault(arg, parts.helper);
          if (fault !== undefined) throw new OutsideGrammar(arg.id, fault);
          return;
        }
      }
    });
  }

  private chainOwner(node: NormNode): void {
    const call = Call.is(node) || CollectionDecl.is(node);
    if (
      (node.kind !== "Ident" && node.kind !== "Member" && !call) ||
      (Ident.is(node) && Ident.name(node) === UNDEFINED_IDENT)
    ) {
      throw new OutsideGrammar(
        node.id,
        "member access and helper calls apply only to a binding chain",
      );
    }
    this.chain(node);
  }

  expr(node: NormNode): void {
    if (Call.is(node) || CollectionDecl.is(node)) {
      this.chain(node);
      return;
    }
    switch (node.kind) {
      case "Ident":
      case "Member":
        this.chain(node);
        return;
      case "StrLit":
      case "NumLit":
      case "BoolLit":
      case "NullLit":
        if (malformed(node)) throw new OutsideGrammar(node.id, `malformed ${node.kind}`);
        return;
      case "New": {
        const text = newDateText(node);
        if (text === undefined)
          throw new OutsideGrammar(
            node.id,
            "the only constructor call is new Date(<string literal>)",
          );
        if (this.visible.has("Date"))
          throw new OutsideGrammar(node.id, "Date names a fill parameter or scope binding here");
        const date = parseTemplateDateLiteral(text);
        if (!date.ok) throw new OutsideGrammar(node.id, date.reason);
        return;
      }
      case "Binary": {
        const op = malformed(node) ? undefined : Binary.op(node);
        if (op === undefined || !TEMPLATE_GRAMMAR_BINARY_OPS.has(op)) {
          throw new OutsideGrammar(
            node.id,
            `binary operator ${op ?? "?"} is outside the template grammar`,
          );
        }
        this.expr(Binary.left(node));
        this.expr(Binary.right(node));
        return;
      }
      case "Logical": {
        const op = malformed(node) ? undefined : Logical.op(node);
        if (op === undefined || !TEMPLATE_GRAMMAR_LOGICAL_OPS.has(op)) {
          throw new OutsideGrammar(
            node.id,
            `logical operator ${op ?? "?"} is outside the template grammar`,
          );
        }
        this.expr(Logical.left(node));
        this.expr(Logical.right(node));
        return;
      }
      case "Unary": {
        if (isNegativeNumber(node)) return;
        const op = malformed(node) ? undefined : Unary.op(node);
        if (op === undefined || !TEMPLATE_GRAMMAR_UNARY_OPS.has(op)) {
          throw new OutsideGrammar(
            node.id,
            `unary operator ${op ?? "?"} is outside the template grammar`,
          );
        }
        this.expr(Unary.operand(node));
        return;
      }
      default:
        throw new OutsideGrammar(node.id, `${node.kind} is outside the template grammar`);
    }
  }
}

/** Arrow fill parameters and body, or the refusal. Requires `slot.params.length > 0`. */
function classifyArrow(
  expr: NormNode,
  slot: ExpressionSlotFact,
): { readonly params: readonly string[]; readonly body: NormNode } {
  if (!Arrow.is(expr)) {
    throw new OutsideGrammar(
      expr.id,
      `slot takes ${slot.params.length} parameter(s); the fill must be an arrow function`,
    );
  }
  if (Arrow.async(expr))
    throw new OutsideGrammar(expr.id, "async arrows are outside the template grammar");
  if (Arrow.returnType(expr) !== undefined || Arrow.typeParams(expr) !== undefined) {
    throw new OutsideGrammar(
      expr.id,
      "the fill arrow takes no return annotation or type parameters",
    );
  }
  const paramList = Arrow.params(expr);
  const body = Arrow.body(expr);
  const params = ParamList.params(paramList);
  if (params.length !== slot.params.length) {
    throw new OutsideGrammar(
      paramList.id,
      `the fill arrow must declare exactly ${slot.params.length} parameter(s), found ${params.length}`,
    );
  }
  const names: string[] = [];
  for (const param of params) {
    // A `PatternParam` (pattern or rest) is not a bare name.
    if (
      !Param.is(param) ||
      Param.optional(param) ||
      Param.type(param) !== undefined ||
      Param.default(param) !== undefined
    ) {
      throw new OutsideGrammar(
        param.id,
        "fill parameters are bare names without annotation, default or pattern",
      );
    }
    const name = Param.name(param);
    if (name === UNDEFINED_IDENT)
      throw new OutsideGrammar(param.id, "a fill parameter may not be named undefined");
    if (names.includes(name)) throw new OutsideGrammar(param.id, `duplicate parameter ${name}`);
    names.push(name);
  }
  if (body.kind === "Block")
    throw new OutsideGrammar(body.id, "the fill arrow body must be an expression");
  return { params: names, body };
}

function classifyFill(
  expr: NormNode,
  slot: ExpressionSlotFact,
  scope: readonly ScopeBindingFact[],
  options: TemplateGrammarOptions,
): { readonly params: readonly string[]; readonly body: NormNode } {
  const fill = slot.params.length > 0 ? classifyArrow(expr, slot) : { params: [], body: expr };
  new Classifier(new Set([...fill.params, ...scope.map((binding) => binding.name)]), options).expr(
    fill.body,
  );
  return fill;
}

/**
 * Grammar membership of a fill, from syntax and visible names only (no types). An identifier
 * that is neither a fill parameter nor a scope binding (a global such as `Math`, `NaN` or
 * `document`, or a misspelling) is outside the grammar; `undefined` is read as a literal. A
 * locale helper is in the grammar only with `options.runtime` `relaxed-client`.
 */
export function classifyTemplateExpression(
  expr: NormNode,
  slot: ExpressionSlotFact,
  scope: readonly ScopeBindingFact[],
  options: TemplateGrammarOptions = {},
): TemplateExpressionClassification {
  try {
    classifyFill(expr, slot, scope, options);
    return { inGrammar: true };
  } catch (error) {
    if (error instanceof OutsideGrammar)
      return { inGrammar: false, at: error.at, reason: error.reason };
    throw error;
  }
}

/**
 * Runtime-analysis walker: a call below a type edge never runs.
 *
 * The first method call in `expr` named after a locale helper (`receiver.toLocaleString(...)`,
 * ...), whatever its receiver and arguments, or undefined. A runtime without a viewer locale
 * (the strict interpreter, which has neither `Intl` nor these methods, or a server site) cannot
 * render it, so the filler refuses such a fill there instead of classifying it (KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED).
 */
export function templateLocaleHelperCall(
  expr: NormNode,
): { readonly at: string; readonly helper: TemplateGrammarHelper } | undefined {
  const parts = helperCallParts(expr);
  if (parts !== undefined && TEMPLATE_GRAMMAR_HELPERS[parts.helper].locale !== undefined) {
    return { at: expr.id, helper: parts.helper };
  }
  for (let i = 0; i < childCount(expr); i += 1) {
    if (!isRuntimeChild(expr, i)) continue;
    const found = templateLocaleHelperCall(childAt(expr, i));
    if (found !== undefined) return found;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// TypeScript-shaped type model over the closed fact language.
//
// A type is a normalized union of atoms. `boolean` is `true | false`; the empty union is
// `never`. Literal reduction drops string/number literals beside their base type, as TypeScript
// does for every union. Object atoms keep their member facts and are compared structurally.
// `opaque` atoms stand for anything this checker cannot decide; any relation that consults one
// answers "unknown", which surfaces as a `checker` verdict unless a definite error exists.

type Atom =
  | { readonly k: "string" }
  | { readonly k: "number" }
  | { readonly k: "true" }
  | { readonly k: "false" }
  | { readonly k: "strlit"; readonly v: string }
  | { readonly k: "numlit"; readonly v: number }
  | { readonly k: "null" }
  | { readonly k: "undefined" }
  | { readonly k: "date" }
  | {
      readonly k: "object";
      readonly members: Readonly<Record<string, TypeFact>>;
      readonly key: string;
    }
  | { readonly k: "opaque"; readonly text: string };

type Ty = readonly Atom[];
type Tri = boolean | "unknown";

const STRING: Atom = { k: "string" };
const NUMBER: Atom = { k: "number" };
const TRUE: Atom = { k: "true" };
const FALSE: Atom = { k: "false" };
const NULL: Atom = { k: "null" };
const UNDEFINED: Atom = { k: "undefined" };
const DATE: Atom = { k: "date" };
const BOOLEAN_TY: Ty = [TRUE, FALSE];

const opaqueTy = (text: string): Ty => [{ k: "opaque", text }];

function factKey(fact: TypeFact): string {
  switch (fact.kind) {
    case "literal-union":
      return `lit(${fact.values.map((v) => (typeof v === "string" ? JSON.stringify(v) : `n${v}`)).join(",")})`;
    case "nullable":
    case "optional":
      return `${fact.kind}(${factKey(fact.inner)})`;
    case "object":
      return `obj{${Object.keys(fact.members)
        .sort()
        .map((name) => `${JSON.stringify(name)}:${factKey(fact.members[name]!)}`)
        .join(",")}}`;
    case "opaque":
      return `opaque(${JSON.stringify(fact.text)})`;
    default:
      return fact.kind;
  }
}

function atomKey(atom: Atom): string {
  switch (atom.k) {
    case "strlit":
      return `s${JSON.stringify(atom.v)}`;
    case "numlit":
      return `n${atom.v}`;
    case "object":
      return atom.key;
    case "opaque":
      return `opaque(${JSON.stringify(atom.text)})`;
    default:
      return atom.k;
  }
}

function union(...types: readonly Ty[]): Ty {
  const seen = new Set<string>();
  const atoms: Atom[] = [];
  for (const type of types) {
    for (const atom of type) {
      const key = atomKey(atom);
      if (seen.has(key)) continue;
      seen.add(key);
      atoms.push(atom);
    }
  }
  const hasString = seen.has("string");
  const hasNumber = seen.has("number");
  return atoms.filter(
    (atom) => !(hasString && atom.k === "strlit") && !(hasNumber && atom.k === "numlit"),
  );
}

function fromFact(fact: TypeFact): Ty {
  switch (fact.kind) {
    case "string":
      return [STRING];
    case "number":
      return [NUMBER];
    case "boolean":
      return BOOLEAN_TY;
    case "date":
      return [DATE];
    case "literal-union":
      return union(
        fact.values.map((v): Atom =>
          typeof v === "string" ? { k: "strlit", v } : { k: "numlit", v },
        ),
      );
    case "nullable":
      return union(fromFact(fact.inner), [NULL]);
    case "optional":
      return union(fromFact(fact.inner), [UNDEFINED]);
    case "object":
      // `{}` is TypeScript's empty object type, with relations unlike any object fact here.
      if (Object.keys(fact.members).length === 0) return opaqueTy("{}");
      return [{ k: "object", members: fact.members, key: factKey(fact) }];
    case "opaque":
      return opaqueTy(fact.text);
  }
}

const isNullish = (atom: Atom): boolean => atom.k === "null" || atom.k === "undefined";
/** The atom has the helper's receiver type: its apparent type declares the method. */
const receiverKindOf = (atom: Atom): HelperReceiver | undefined =>
  atom.k === "string" || atom.k === "strlit"
    ? "string"
    : atom.k === "number" || atom.k === "numlit"
      ? "number"
      : atom.k === "date"
        ? "date"
        : undefined;
const isLiteralOrPrimitive = (atom: Atom): boolean =>
  atom.k === "string" ||
  atom.k === "number" ||
  atom.k === "true" ||
  atom.k === "false" ||
  atom.k === "strlit" ||
  atom.k === "numlit";
const isUnit = (atom: Atom): boolean =>
  atom.k === "strlit" ||
  atom.k === "numlit" ||
  atom.k === "true" ||
  atom.k === "false" ||
  isNullish(atom);

function some<T>(items: readonly T[], test: (item: T) => Tri): Tri {
  let unknown = false;
  for (const item of items) {
    const result = test(item);
    if (result === true) return true;
    if (result === "unknown") unknown = true;
  }
  return unknown ? "unknown" : false;
}

function every<T>(items: readonly T[], test: (item: T) => Tri): Tri {
  let unknown = false;
  for (const item of items) {
    const result = test(item);
    if (result === false) return false;
    if (result === "unknown") unknown = true;
  }
  return unknown ? "unknown" : true;
}

function or(a: Tri, b: () => Tri): Tri {
  if (a === true) return true;
  const second = b();
  if (second === true) return true;
  return a === "unknown" || second === "unknown" ? "unknown" : false;
}

/** TypeScript's simple (flag-level) relation for primitive, literal and nullish atoms. */
function simpleRelated(source: Atom, target: Atom): boolean {
  if (atomKey(source) === atomKey(target)) return true;
  return (
    (source.k === "strlit" && target.k === "string") ||
    (source.k === "numlit" && target.k === "number")
  );
}

const isOptionalMember = (fact: TypeFact): boolean => fact.kind === "optional";

/** Assignability of one atom to another (TypeScript `assignableRelation`, strict). */
function atomAssignable(source: Atom, target: Atom): Tri {
  if (atomKey(source) === atomKey(target)) return true;
  if (source.k === "opaque" || target.k === "opaque") return "unknown";
  if (source.k === "object") {
    if (target.k === "object") return objectAssignable(source, target);
    return target.k === "date" ? "unknown" : false;
  }
  if (source.k === "date") return target.k === "object" ? "unknown" : false;
  if (target.k === "object") {
    // A primitive is related through its apparent type (`String` has `length`, ...).
    return isLiteralOrPrimitive(source) ? "unknown" : false;
  }
  if (target.k === "date") return false;
  return simpleRelated(source, target);
}

function tyAssignable(source: Ty, target: Ty): Tri {
  return every(source, (s) => some(target, (t) => atomAssignable(s, t)));
}

function objectAssignable(
  source: Extract<Atom, { k: "object" }>,
  target: Extract<Atom, { k: "object" }>,
): Tri {
  const targetNames = Object.keys(target.members);
  // Weak-type detection: an all-optional target needs at least one shared property.
  if (
    targetNames.every((name) => isOptionalMember(target.members[name]!)) &&
    !targetNames.some((name) => Object.prototype.hasOwnProperty.call(source.members, name))
  ) {
    return false;
  }
  return every(targetNames, (name) => {
    const targetMember = target.members[name]!;
    const sourceMember = Object.prototype.hasOwnProperty.call(source.members, name)
      ? source.members[name]
      : undefined;
    if (sourceMember === undefined) return isOptionalMember(targetMember);
    if (isOptionalMember(sourceMember) && !isOptionalMember(targetMember)) return false;
    return tyAssignable(fromFact(sourceMember), fromFact(targetMember));
  });
}

/** One-directional comparability (TypeScript `comparableRelation`). */
function atomComparable(source: Atom, target: Atom): Tri {
  if (atomKey(source) === atomKey(target)) return true;
  if (source.k === "opaque" || target.k === "opaque") return "unknown";
  if (source.k === "object") {
    if (target.k === "object") return objectComparable(source, target);
    return target.k === "date" ? "unknown" : false;
  }
  if (source.k === "date") return target.k === "object" ? "unknown" : false;
  if (target.k === "object") return isLiteralOrPrimitive(source) ? "unknown" : false;
  if (target.k === "date") return false;
  return simpleRelated(source, target) || simpleRelated(target, source);
}

function tyComparable(source: Ty, target: Ty): Tri {
  if (source.length === 0) return true;
  if (target.length === 0) return false;
  return some(source, (s) => some(target, (t) => atomComparable(s, t)));
}

function objectComparable(
  source: Extract<Atom, { k: "object" }>,
  target: Extract<Atom, { k: "object" }>,
): Tri {
  return every(Object.keys(target.members), (name) => {
    const targetMember = target.members[name]!;
    const sourceMember = Object.prototype.hasOwnProperty.call(source.members, name)
      ? source.members[name]
      : undefined;
    if (sourceMember === undefined) return isOptionalMember(targetMember);
    return tyComparable(fromFact(sourceMember), fromFact(targetMember));
  });
}

const areComparable = (a: Ty, b: Ty): Tri => or(tyComparable(a, b), () => tyComparable(b, a));

const isExactly = (type: Ty, k: "null" | "undefined"): boolean =>
  type.length === 1 && type[0]!.k === k;

/** `===`/`!==` operand check (TypeScript `isTypeEqualityComparableTo` both ways). */
function equalityComparable(left: Ty, right: Ty): Tri {
  if (
    isExactly(left, "null") ||
    isExactly(left, "undefined") ||
    isExactly(right, "null") ||
    isExactly(right, "undefined")
  ) {
    return true;
  }
  return areComparable(left, right);
}

function baseForComparison(type: Ty): Ty {
  return union(
    ...type.map((atom): Ty =>
      atom.k === "strlit"
        ? [STRING]
        : atom.k === "numlit"
          ? [NUMBER]
          : atom.k === "true" || atom.k === "false"
            ? BOOLEAN_TY
            : [atom],
    ),
  );
}

const assignableToNumber = (type: Ty): Tri => tyAssignable(type, [NUMBER]);

/** Truthiness facts per atom; `unknown` only for opaque atoms. */
function possiblyTruthy(atom: Atom): Tri {
  switch (atom.k) {
    case "strlit":
      return atom.v !== "";
    case "numlit":
      return atom.v !== 0 && !Number.isNaN(atom.v);
    case "false":
    case "null":
    case "undefined":
      return false;
    case "opaque":
      return "unknown";
    default:
      return true;
  }
}

function possiblyFalsy(atom: Atom): Tri {
  switch (atom.k) {
    case "string":
    case "number":
    case "false":
    case "null":
    case "undefined":
      return true;
    case "strlit":
      return atom.v === "";
    case "numlit":
      return atom.v === 0 || Number.isNaN(atom.v);
    case "opaque":
      return "unknown";
    default:
      return false;
  }
}

function definitelyFalsyPart(atom: Atom): Ty {
  switch (atom.k) {
    case "string":
      return [{ k: "strlit", v: "" }];
    case "number":
      return [{ k: "numlit", v: 0 }];
    case "opaque":
      return [atom];
    default:
      return possiblyTruthy(atom) === false ? [atom] : [];
  }
}

function printAtom(atom: Atom): string {
  switch (atom.k) {
    case "strlit":
      return JSON.stringify(atom.v);
    case "numlit":
      return String(atom.v);
    case "date":
      return "Date";
    case "object":
      return printObjectMembers(atom.members);
    case "opaque":
      return atom.text;
    default:
      return atom.k;
  }
}

function printTy(type: Ty): string {
  if (type.length === 0) return "never";
  const parts: string[] = [];
  const hasTrue = type.some((atom) => atom.k === "true");
  const hasFalse = type.some((atom) => atom.k === "false");
  for (const atom of type) {
    if (hasTrue && hasFalse && (atom.k === "true" || atom.k === "false")) {
      if (atom.k === "true") parts.push("boolean");
      continue;
    }
    parts.push(atom.k === "opaque" ? `(${atom.text})` : printAtom(atom));
  }
  return parts.join(" | ");
}

const IDENTIFIER_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

function printObjectMembers(members: Readonly<Record<string, TypeFact>>): string {
  const names = Object.keys(members);
  if (names.length === 0) return "{}";
  const parts = names.map((name) => {
    const fact = members[name]!;
    const key = IDENTIFIER_NAME.test(name) ? name : JSON.stringify(name);
    return fact.kind === "optional"
      ? `${key}?: ${printTypeFact(fact.inner)}`
      : `${key}: ${printTypeFact(fact)}`;
  });
  return `{ ${parts.join("; ")} }`;
}

/**
 * TypeScript source text for a fact, for diagnostics and for the checker snippet that declares
 * scope bindings at their recorded types. `optional` outside a member position prints as
 * `T | undefined`.
 */
export function printTypeFact(fact: TypeFact): string {
  switch (fact.kind) {
    case "date":
      return "Date";
    case "literal-union":
      return fact.values
        .map((v) => (typeof v === "string" ? JSON.stringify(v) : String(v)))
        .join(" | ");
    case "nullable":
      return `${printUnionMember(fact.inner)} | null`;
    case "optional":
      return `${printUnionMember(fact.inner)} | undefined`;
    case "object":
      return printObjectMembers(fact.members);
    case "opaque":
      return fact.text;
    default:
      return fact.kind;
  }
}

const printUnionMember = (fact: TypeFact): string =>
  fact.kind === "opaque" ? `(${fact.text})` : printTypeFact(fact);

// ---------------------------------------------------------------------------
// Checker

/** Members every object has through `Object.prototype`; their types are outside the language. */
const OBJECT_PROTOTYPE_MEMBERS: ReadonlySet<string> = new Set([
  "constructor",
  "toString",
  "toLocaleString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
]);

interface Finding {
  readonly code: "KST_TEMPLATE_FILL_TYPE_MISMATCH";
  readonly at: string;
  readonly reason: string;
  readonly expected?: string;
  readonly actual?: string;
}

/** Narrowed reference types keyed by member path (`["row", "owner"]`). */
type Env = ReadonlyMap<string, Ty>;

const pathKey = (path: readonly string[]): string => JSON.stringify(path);

function referencePath(node: NormNode): readonly string[] | undefined {
  if (Ident.is(node)) return Ident.name(node) === UNDEFINED_IDENT ? undefined : [Ident.name(node)];
  if (Member.is(node)) {
    const owner = referencePath(Member.object(node));
    return owner === undefined ? undefined : [...owner, Member.name(node)];
  }
  return undefined;
}

class Checker {
  readonly findings: Finding[] = [];
  readonly unknowns: string[] = [];
  private recording = true;

  constructor(private readonly bindings: ReadonlyMap<string, Ty>) {}

  private error(finding: Finding): void {
    if (this.recording) this.findings.push(finding);
  }

  private unknown(reason: string): void {
    if (this.recording) this.unknowns.push(reason);
  }

  /** Type of `node` without recording findings (used while narrowing). */
  private quietType(node: NormNode, env: Env): Ty {
    const previous = this.recording;
    this.recording = false;
    try {
      return this.type(node, env);
    } finally {
      this.recording = previous;
    }
  }

  /** Type of a reference path under `env`, without recording findings; undefined if unresolvable. */
  private pathType(path: readonly string[], env: Env): Ty | undefined {
    const narrowed = env.get(pathKey(path));
    if (narrowed !== undefined) return narrowed;
    if (path.length === 1) return this.bindings.get(path[0]!);
    const owner = this.pathType(path.slice(0, -1), env);
    if (owner === undefined) return undefined;
    return this.memberType(owner, path[path.length - 1]!, undefined);
  }

  /**
   * Property read `owner.name`. With `at`, records findings for nullish, `never` or missing
   * members; without it, returns the best-effort type of the readable part.
   */
  private memberType(owner: Ty, name: string, at: string | undefined): Ty {
    if (at !== undefined) {
      if (owner.length === 0) {
        this.error({
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          at,
          reason: `property '${name}' does not exist on type 'never'`,
        });
      } else if (owner.some(isNullish)) {
        const which = owner
          .filter(isNullish)
          .map((atom) => atom.k)
          .join("' or '");
        this.error({
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          at,
          reason: `object is possibly '${which}' when reading '${name}'`,
        });
      }
    }
    const parts: Ty[] = [];
    for (const atom of owner) {
      switch (atom.k) {
        case "null":
        case "undefined":
          break;
        case "object": {
          const fact = Object.prototype.hasOwnProperty.call(atom.members, name)
            ? atom.members[name]
            : undefined;
          if (fact !== undefined) {
            parts.push(fromFact(fact));
          } else if (OBJECT_PROTOTYPE_MEMBERS.has(name)) {
            if (at !== undefined) this.unknown(`'${name}' resolves through Object.prototype`);
            parts.push(opaqueTy(`Object['${name}']`));
          } else if (at !== undefined) {
            this.error({
              code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
              at,
              reason: `property '${name}' does not exist on type '${printAtom(atom)}'`,
            });
          }
          break;
        }
        case "string":
        case "strlit":
          if (name === "length") {
            parts.push([NUMBER]);
          } else {
            if (at !== undefined)
              this.unknown(`'${name}' on a string is outside the type language`);
            parts.push(opaqueTy(`String['${name}']`));
          }
          break;
        case "opaque":
          if (at !== undefined) this.unknown(`member '${name}' of opaque type ${atom.text}`);
          parts.push(opaqueTy(`(${atom.text})['${name}']`));
          break;
        default:
          if (at !== undefined)
            this.unknown(`'${name}' on ${printAtom(atom)} is outside the type language`);
          parts.push(opaqueTy(`${printAtom(atom)}['${name}']`));
      }
    }
    return union(...parts);
  }

  type(node: NormNode, env: Env): Ty {
    // Split kind: CollectionDecl cannot reach here (module-level declarations only; this types classified fills).
    if (Call.is(node)) return this.helperCall(node, env);
    switch (node.kind) {
      case "Ident": {
        const name = Ident.name(node);
        if (name === UNDEFINED_IDENT) return [UNDEFINED];
        const declared = this.bindings.get(name);
        if (declared === undefined) {
          // Unreachable for classified input: unresolved names are outside the grammar.
          this.unknown(`'${name}' is not visible at the slot`);
          return opaqueTy(`unresolved ${name}`);
        }
        this.noteOpaque(declared, `binding '${name}'`);
        return env.get(pathKey([name])) ?? declared;
      }
      case "Member": {
        const owner = this.type(Member.object(node), env);
        const declared = this.memberType(owner, Member.name(node), node.id);
        const path = referencePath(node);
        const narrowed = path === undefined ? undefined : env.get(pathKey(path));
        const result = narrowed ?? declared;
        if (owner.every((atom) => atom.k !== "opaque"))
          this.noteOpaque(result, `member '${Member.name(node)}'`);
        return result;
      }
      case "StrLit":
        return [{ k: "strlit", v: StrLit.value(node) }];
      case "NumLit":
        return [{ k: "numlit", v: Number(NumLit.value(node)) }];
      case "BoolLit":
        return [BoolLit.value(node) === "true" ? TRUE : FALSE];
      case "NullLit":
        return [NULL];
      case "New":
        // Classification admitted only `new Date(<date literal>)` with the global `Date`.
        return [DATE];
      case "Unary": {
        const negated = negatedNumber(node);
        if (negated !== undefined) return [{ k: "numlit", v: -Number(negated) }];
        const operandNode = Unary.operand(node);
        this.syntacticTruthiness(operandNode);
        const operand = this.type(operandNode, env);
        const truthy = some(operand, possiblyTruthy);
        const falsy = some(operand, possiblyFalsy);
        if (truthy === true && falsy === true) return BOOLEAN_TY;
        if (truthy === "unknown" || falsy === "unknown") return opaqueTy("!unknown");
        if (truthy === true) return [FALSE];
        if (falsy === true) return [TRUE];
        return BOOLEAN_TY;
      }
      case "Binary":
        return this.binary(node, env);
      case "Logical":
        return this.logical(node, env);
      default:
        // Unreachable for classified input.
        this.unknown(`${node.kind} is outside the template grammar`);
        return opaqueTy(node.kind);
    }
  }

  private noteOpaque(type: Ty, what: string): void {
    for (const atom of type) {
      if (atom.k === "opaque") this.unknown(`${what} has opaque type ${atom.text}`);
    }
  }

  /** TypeScript 5.6+ syntactic always-truthy / always-falsy check on a tested operand. */
  private syntacticTruthiness(node: NormNode): void {
    let verdict: "truthy" | "falsy" | undefined;
    if (NumLit.is(node))
      verdict = NumLit.value(node) === "0" || NumLit.value(node) === "1" ? undefined : "truthy";
    else if (StrLit.is(node)) verdict = StrLit.value(node) === "" ? "falsy" : "truthy";
    else if (node.kind === "NullLit") verdict = "falsy";
    else if (Ident.is(node) && Ident.name(node) === UNDEFINED_IDENT) verdict = "falsy";
    if (verdict !== undefined) {
      this.error({
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        at: node.id,
        reason: `this kind of expression is always ${verdict}`,
      });
    }
  }

  private helperCall(node: SplitNodeOf<"Call">, env: Env): Ty {
    const parts = helperCallParts(node)!;
    const callee = Call.callee(node);
    const receiver = this.type(parts.receiver, env);
    const helper = TEMPLATE_GRAMMAR_HELPERS[parts.helper];
    if (receiver.length === 0) {
      this.error({
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        at: callee.id,
        reason: `property '${parts.helper}' does not exist on type 'never'`,
      });
    } else if (receiver.some(isNullish)) {
      const which = receiver
        .filter(isNullish)
        .map((atom) => atom.k)
        .join("' or '");
      this.error({
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        at: callee.id,
        reason: `object is possibly '${which}' when calling '${parts.helper}'`,
      });
    }
    for (const atom of receiver) {
      if (isNullish(atom)) continue;
      const kind = receiverKindOf(atom);
      if (kind !== undefined && helper.receivers.includes(kind)) {
        this.formatOptionsFit(parts.helper, kind, parts.args);
        continue;
      }
      // TypeScript resolves a call on `string | number` through one union signature: the
      // string's parameterless `Object.prototype.toLocaleString` takes the number's arguments.
      if (
        kind === "string" &&
        parts.helper === "toLocaleString" &&
        receiver.some((other) => receiverKindOf(other) === "number")
      ) {
        continue;
      }
      if (atom.k === "opaque") {
        this.unknown(`helper '${parts.helper}' on opaque type ${atom.text}`);
        continue;
      }
      const hasMember =
        atom.k === "object" && Object.prototype.hasOwnProperty.call(atom.members, parts.helper);
      this.error({
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        at: callee.id,
        reason: hasMember
          ? `member '${parts.helper}' of type '${printAtom(atom)}' is not callable`
          : `property '${parts.helper}' does not exist on type '${printAtom(atom)}'`,
      });
    }
    // Other arguments are literals that classification admitted, so only strings are typed.
    for (const [index, arg] of parts.args.entries()) {
      if (helper.params[index] !== "string") continue;
      const argType = this.type(arg, env);
      const ok = tyAssignable(argType, [STRING]);
      if (ok === false) {
        this.error({
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          at: arg.id,
          reason: `argument of '${parts.helper}' must be a string`,
          expected: "string",
          actual: printTy(argType),
        });
      } else if (ok === "unknown") {
        this.unknown(`argument of '${parts.helper}' has type ${printTy(argType)}`);
      }
    }
    return helper.result === "boolean" ? BOOLEAN_TY : [STRING];
  }

  /**
   * A locale helper's options object must use only the keys of the receiver's kind: TypeScript
   * checks the literal against `Intl.NumberFormatOptions` or `Intl.DateTimeFormatOptions`.
   */
  private formatOptionsFit(
    helper: TemplateGrammarHelper,
    kind: HelperReceiver,
    args: readonly NormNode[],
  ): void {
    const row = TEMPLATE_GRAMMAR_HELPERS[helper].locale;
    const options = args[1];
    if (row === undefined || options === undefined) return;
    const allowed = kind === "number" || kind === "date" ? (row[kind] ?? []) : [];
    // Classification admitted an object literal of plain properties (`formatOptionsFault`).
    if (!ObjectLit.is(options)) return;
    for (const prop of ObjectLit.properties(options)) {
      if (!Prop.is(prop) || allowed.includes(Prop.key(prop))) continue;
      this.error({
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        at: prop.id,
        reason: `option '${Prop.key(prop)}' does not apply to '${helper}' on a ${kind === "number" ? "number" : "Date"}`,
      });
      return;
    }
  }

  private binary(node: NormNodeOf<"Binary">, env: Env): Ty {
    const op = Binary.op(node);
    const left = this.type(Binary.left(node), env);
    const right = this.type(Binary.right(node), env);
    if (op === "===" || op === "!==") {
      const comparable = equalityComparable(left, right);
      if (comparable === false) {
        this.error({
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          at: node.id,
          reason: `comparison has no overlap between '${printTy(left)}' and '${printTy(right)}'`,
          expected: printTy(left),
          actual: printTy(right),
        });
      } else if (comparable === "unknown") {
        this.unknown(`comparability of '${printTy(left)}' and '${printTy(right)}'`);
      }
      return BOOLEAN_TY;
    }
    let nullish = false;
    for (const [side, type] of [
      [Binary.left(node), left],
      [Binary.right(node), right],
    ] as const) {
      if (type.some(isNullish)) {
        nullish = true;
        this.error({
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          at: side.id,
          reason: `operand of '${op}' is possibly null or undefined`,
          actual: printTy(type),
        });
      }
    }
    if (nullish) return BOOLEAN_TY;
    const l = baseForComparison(left);
    const r = baseForComparison(right);
    const leftNumber = assignableToNumber(l);
    const rightNumber = assignableToNumber(r);
    let ok: Tri;
    if (leftNumber === "unknown" || rightNumber === "unknown") ok = "unknown";
    else if (leftNumber && rightNumber) ok = true;
    else if (!leftNumber && !rightNumber) ok = areComparable(l, r);
    else ok = false;
    if (ok === false) {
      this.error({
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        at: node.id,
        reason: `operator '${op}' cannot be applied to '${printTy(left)}' and '${printTy(right)}'`,
        expected: printTy(left),
        actual: printTy(right),
      });
    } else if (ok === "unknown") {
      this.unknown(`ordering of '${printTy(left)}' and '${printTy(right)}'`);
    }
    return BOOLEAN_TY;
  }

  private logical(node: NormNodeOf<"Logical">, env: Env): Ty {
    const op = Logical.op(node);
    const leftNode = Logical.left(node);
    this.syntacticTruthiness(leftNode);
    const left = this.type(leftNode, env);
    const right = this.type(Logical.right(node), this.narrow(leftNode, env, op === "&&"));
    if (op === "&&") {
      const truthy = some(left, possiblyTruthy);
      if (truthy === "unknown") return opaqueTy("&& over unknown truthiness");
      return truthy ? union(...left.map(definitelyFalsyPart), right) : left;
    }
    const falsy = some(left, possiblyFalsy);
    if (falsy === "unknown") return opaqueTy("|| over unknown truthiness");
    return falsy
      ? union(
          left.filter((atom) => possiblyTruthy(atom) !== false && atom.k !== "undefined"),
          right,
        )
      : left;
  }

  // -- Control-flow narrowing (TypeScript `narrowType` for the grammar's conditions) --------

  private narrow(node: NormNode, env: Env, assumeTrue: boolean): Env {
    switch (node.kind) {
      case "Logical": {
        const [left, right] = [Logical.left(node), Logical.right(node)];
        const and = Logical.op(node) === "&&";
        if (and === assumeTrue) {
          // `a && b` true, or `a || b` false: both operands hold the same outcome.
          return this.narrow(right, this.narrow(left, env, assumeTrue), assumeTrue);
        }
        // `a && b` false: `a` false, or `a` true and `b` false (dually for `||`).
        return this.merge(
          this.narrow(left, env, assumeTrue),
          this.narrow(right, this.narrow(left, env, !assumeTrue), assumeTrue),
        );
      }
      case "Unary":
        return this.narrow(Unary.operand(node), env, !assumeTrue);
      case "Binary":
        return this.narrowEquality(node, env, assumeTrue);
      case "Ident":
      case "Member": {
        const path = referencePath(node);
        if (path === undefined) return env;
        const type = this.pathType(path, env);
        if (type === undefined) return env;
        const fact = assumeTrue ? possiblyTruthy : possiblyFalsy;
        return this.with(
          env,
          path,
          type.filter((atom) => fact(atom) !== false),
        );
      }
      default:
        return env;
    }
  }

  private narrowEquality(node: NormNodeOf<"Binary">, env: Env, assumeTrue: boolean): Env {
    const op = Binary.op(node);
    if (op !== "===" && op !== "!==") return env;
    const truth = op === "===" ? assumeTrue : !assumeTrue;
    const [leftNode, rightNode] = [Binary.left(node), Binary.right(node)];
    const leftPath = referencePath(leftNode);
    const rightPath = referencePath(rightNode);
    // `(cond) === true` narrows as `cond`, and `(cond) !== true` as `!cond`, when the other side
    // is not a reference (a reference compared with a boolean literal narrows by equality).
    if (BoolLit.is(rightNode) && leftPath === undefined) {
      return this.narrow(leftNode, env, truth === (BoolLit.value(rightNode) === "true"));
    }
    if (BoolLit.is(leftNode) && rightPath === undefined) {
      return this.narrow(rightNode, env, truth === (BoolLit.value(leftNode) === "true"));
    }
    const leftValue = this.quietType(leftNode, env);
    const rightValue = this.quietType(rightNode, env);
    let next: Map<string, Ty> = new Map(env);
    if (leftPath !== undefined) {
      const type = this.pathType(leftPath, env);
      if (type !== undefined)
        next = this.with(next, leftPath, narrowByEquality(type, rightValue, truth));
    }
    if (
      rightPath !== undefined &&
      (leftPath === undefined || pathKey(leftPath) !== pathKey(rightPath))
    ) {
      const type = this.pathType(rightPath, env);
      if (type !== undefined)
        next = this.with(next, rightPath, narrowByEquality(type, leftValue, truth));
    }
    return next;
  }

  private with(env: Env, path: readonly string[], type: Ty): Map<string, Ty> {
    const next = new Map(env);
    next.set(pathKey(path), type);
    return next;
  }

  private merge(a: Env, b: Env): Env {
    const next = new Map<string, Ty>();
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      const path = JSON.parse(key) as string[];
      const left = this.pathType(path, a);
      const right = this.pathType(path, b);
      if (left !== undefined && right !== undefined) next.set(key, union(left, right));
    }
    return next;
  }
}

/** TypeScript `narrowTypeByEquality` for `===` (`assumeTrue`) and `!==` (`!assumeTrue`). */
function narrowByEquality(type: Ty, value: Ty, assumeTrue: boolean): Ty {
  if (isExactly(value, "null") || isExactly(value, "undefined")) {
    const k = value[0]!.k;
    return type.filter((atom) => atom.k === "opaque" || (assumeTrue ? atom.k === k : atom.k !== k));
  }
  if (assumeTrue) {
    const kept: Atom[] = [];
    for (const atom of type) {
      const comparable = areComparable([atom], value);
      if (comparable === "unknown") return opaqueTy("narrowed by an undecided comparison");
      if (comparable) kept.push(atom);
    }
    return replacePrimitivesWithLiterals(kept, value);
  }
  if (value.length === 1 && isUnit(value[0]!)) {
    const unit = atomKey(value[0]!);
    return type.filter((atom) => !(isUnit(atom) && atomKey(atom) === unit));
  }
  return type;
}

function replacePrimitivesWithLiterals(type: Ty, literals: Ty): Ty {
  const hasPrimitive = type.some((atom) => atom.k === "string" || atom.k === "number");
  const hasLiteral = literals.some((atom) => atom.k === "strlit" || atom.k === "numlit");
  if (!hasPrimitive || !hasLiteral) return type;
  return union(
    ...type.map((atom): Ty =>
      atom.k === "string"
        ? literals.filter((l) => l.k === "string" || l.k === "strlit")
        : atom.k === "number"
          ? literals.filter((l) => l.k === "number" || l.k === "numlit")
          : [atom],
    ),
  );
}

/**
 * Type-check a fill against its slot using recorded facts only.
 *
 * `{ ok: false }` is a definite TypeScript error (KST_TEMPLATE_FILL_TYPE_MISMATCH). `{ ok: "checker" }` means the fill is
 * outside the grammar (including any name that is not a parameter or scope binding) or its verdict
 * depends on a type this checker does not decide (an opaque fact, a member resolved through a
 * primitive's or `Object`'s apparent type, a primitive related to an object fact); the checker owns
 * that verdict. A definite error wins over an undecided part.
 */
export function checkTemplateExpression(
  expr: NormNode,
  slot: ExpressionSlotFact,
  scope: readonly ScopeBindingFact[],
  options: TemplateGrammarOptions = {},
): TemplateExpressionCheck {
  let fill: { readonly params: readonly string[]; readonly body: NormNode };
  try {
    fill = classifyFill(expr, slot, scope, options);
  } catch (error) {
    if (error instanceof OutsideGrammar)
      return { ok: "checker", reason: `outside the template grammar: ${error.reason}` };
    throw error;
  }
  const bindings = new Map<string, Ty>();
  for (const binding of scope) bindings.set(binding.name, fromFact(binding.type));
  fill.params.forEach((name, index) => bindings.set(name, fromFact(slot.params[index]!.type)));

  const checker = new Checker(bindings);
  const body = checker.type(fill.body, new Map());
  if (checker.findings.length === 0) {
    const result = fromFact(slot.result);
    const assignable = tyAssignable(body, result);
    if (assignable === false) {
      return {
        ok: false,
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        at: fill.body.id,
        reason: `fill type '${printTy(body)}' is not assignable to slot type '${printTypeFact(slot.result)}'`,
        expected: printTypeFact(slot.result),
        actual: printTy(body),
      };
    }
    if (assignable === "unknown") {
      checker.unknowns.push(
        `assignability of '${printTy(body)}' to '${printTypeFact(slot.result)}'`,
      );
    }
  }
  const first = checker.findings[0];
  if (first !== undefined) return { ok: false, ...first };
  if (checker.unknowns.length > 0) return { ok: "checker", reason: checker.unknowns[0]! };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Differential case enumeration

/** Highest supported `maxDepth`; the case space is fixed at this nesting depth. */
export const TEMPLATE_GRAMMAR_CASE_MAX_DEPTH = 2;

/** Bindings an enumeration draws its references from. */
export interface GrammarCaseFacts {
  /** Arrow-slot parameters, bound positionally. */
  readonly params: readonly ScopeBindingFact[];
  /** Other bindings visible at the slot. */
  readonly scope: readonly ScopeBindingFact[];
}

const STRING_F: TypeFact = { kind: "string" };
const NUMBER_F: TypeFact = { kind: "number" };
const BOOLEAN_F: TypeFact = { kind: "boolean" };
const DATE_F: TypeFact = { kind: "date" };
const objectFact = (members: Record<string, TypeFact>): TypeFact => ({ kind: "object", members });
const nullableFact = (inner: TypeFact): TypeFact => ({ kind: "nullable", inner });
const optionalFact = (inner: TypeFact): TypeFact => ({ kind: "optional", inner });
const literalsFact = (...values: (string | number)[]): TypeFact => ({
  kind: "literal-union",
  values,
});

/**
 * Default fixture: one row parameter and scope bindings covering every fact kind, including
 * nullable and optional primitives and objects, literal unions containing `""`, `0`, mixed
 * kinds and negative numbers, a weak (all-optional) object, members named like
 * `Object.prototype` members, an opaque fact and the empty object `{}`.
 */
export const GRAMMAR_CASE_FACTS: GrammarCaseFacts = Object.freeze({
  params: [
    {
      name: "row",
      type: objectFact({
        name: STRING_F,
        count: NUMBER_F,
        done: BOOLEAN_F,
        due: DATE_F,
        status: literalsFact("active", "archived"),
        priority: literalsFact(1, 2, 3),
        owner: nullableFact(objectFact({ id: STRING_F, name: STRING_F })),
        note: optionalFact(STRING_F),
        archivedAt: nullableFact(DATE_F),
        flag: optionalFact(BOOLEAN_F),
        reviewed: nullableFact(BOOLEAN_F),
        score: nullableFact(NUMBER_F),
        kind: literalsFact("", "x"),
        rank: literalsFact(0, 1),
        mixed: literalsFact("a", -1),
        meta: optionalFact(objectFact({ tag: optionalFact(STRING_F) })),
      }),
    },
  ],
  scope: [
    { name: "currentUser", type: objectFact({ id: STRING_F, name: STRING_F }) },
    { name: "query", type: STRING_F },
    { name: "limit", type: NUMBER_F },
    { name: "today", type: DATE_F },
    { name: "search", type: nullableFact(STRING_F) },
    {
      name: "filters",
      type: objectFact({ age: optionalFact(NUMBER_F), tag: optionalFact(STRING_F) }),
    },
    { name: "labels", type: objectFact({ toString: STRING_F, valueOf: NUMBER_F }) },
    { name: "tags", type: { kind: "opaque", text: "string[]" } },
    { name: "empty", type: objectFact({}) },
  ],
} satisfies GrammarCaseFacts);

export interface GrammarCase {
  /** Stable within one fixture and depth: `d<depth>:<index>`. */
  readonly id: string;
  readonly depth: number;
  readonly slot: ExpressionSlotFact;
  readonly scope: readonly ScopeBindingFact[];
  /** Grammar NF with synthetic `grammar-case:<n>` ids (not content ids). */
  readonly expression: NormNode;
  /** The same fill as TSX source, fully parenthesized, for the checker. */
  readonly expressionSource: string;
  /** Every case is classified and checked as a relaxed client fill, the widest grammar. */
  readonly options: TemplateGrammarOptions;
  readonly expected: TemplateExpressionCheck;
}

const RELAXED_CLIENT: TemplateGrammarOptions = Object.freeze({ runtime: "relaxed-client" });

interface Proto {
  readonly kind: NormNode["kind"];
  readonly atoms: readonly string[];
  readonly children: readonly Proto[];
}

type LiteralValue = string | number | boolean | null | undefined;

const proto = (
  kind: NormNode["kind"],
  atoms: readonly string[] = [],
  children: readonly Proto[] = [],
): Proto => ({ kind, atoms, children });
const ident = (name: string): Proto => proto("Ident", [name]);
const member = (owner: Proto, name: string): Proto => proto("Member", [name], [owner]);
const helper = (receiver: Proto, name: TemplateGrammarHelper, args: readonly Proto[]): Proto =>
  proto("Call", [], [member(receiver, name), proto("Missing"), ...args]);
const binary = (op: string, left: Proto, right: Proto): Proto =>
  proto("Binary", [op], [left, right]);
const logical = (op: string, left: Proto, right: Proto): Proto =>
  proto("Logical", [op], [left, right]);
const not = (operand: Proto): Proto => proto("Unary", ["!"], [operand]);
/** `new Date(text)` as the normalizer builds it. */
const newDate = (text: string): Proto =>
  proto("New", [], [ident("Date"), proto("Missing"), proto("StrLit", [text])]);
/** The date literal the enumeration constructs. */
const DATE_CONSTRUCTION: Proto = newDate("2026-03-01");
/** Literal NF as the normalizer builds it: `-1` is `Unary["-"](NumLit["1"])`, `undefined` an Ident. */
function literal(value: LiteralValue): Proto {
  if (value === null) return proto("NullLit");
  if (value === undefined) return ident(UNDEFINED_IDENT);
  if (typeof value === "string") return proto("StrLit", [value]);
  if (typeof value === "boolean") return proto("BoolLit", [String(value)]);
  return value < 0 || Object.is(value, -0)
    ? proto("Unary", ["-"], [proto("NumLit", [String(-value)])])
    : proto("NumLit", [String(value)]);
}
/** The `toFixed` argument the enumeration uses. */
const FRACTION_DIGITS: Proto = proto("NumLit", ["2"]);
const objectLit = (entries: readonly (readonly [string, Proto])[]): Proto =>
  proto(
    "ObjectLit",
    [],
    entries.map(([key, value]) => proto("Prop", [key], [value])),
  );
/** `receiver.helper(undefined, options)`. */
const localeCall = (
  receiver: Proto,
  name: TemplateGrammarHelper,
  entries: readonly (readonly [string, Proto])[],
): Proto => helper(receiver, name, [ident(UNDEFINED_IDENT), objectLit(entries)]);
/** Option sets the enumeration uses: viewer defaults, number styles, and date and time styles. */
const LOCALE_FORMS: readonly (readonly [
  TemplateGrammarHelper,
  readonly (readonly [string, Proto])[],
])[] = [
  ["toLocaleString", []],
  [
    "toLocaleString",
    [
      ["style", proto("StrLit", ["currency"])],
      ["currency", proto("StrLit", ["USD"])],
      ["minimumFractionDigits", proto("NumLit", ["2"])],
      ["maximumFractionDigits", proto("NumLit", ["2"])],
    ],
  ],
  ["toLocaleString", [["style", proto("StrLit", ["percent"])]]],
  [
    "toLocaleString",
    [
      ["dateStyle", proto("StrLit", ["medium"])],
      ["timeStyle", proto("StrLit", ["short"])],
      ["timeZone", proto("StrLit", ["UTC"])],
    ],
  ],
  ["toLocaleDateString", [["dateStyle", proto("StrLit", ["long"])]]],
  [
    "toLocaleTimeString",
    [
      ["timeStyle", proto("StrLit", ["short"])],
      ["timeZone", proto("StrLit", ["UTC"])],
    ],
  ],
];
const arrow = (params: readonly string[], body: Proto): Proto =>
  proto(
    "Arrow",
    [],
    [
      proto(
        "ParamList",
        [],
        params.map((name) => proto("Param", [name], [proto("Missing"), proto("Missing")])),
      ),
      proto("Missing"),
      body,
      proto("Missing"),
    ],
  );

/** Structural copy: every child, type edges included, keeps its atoms verbatim. */
function finalize(root: Proto, idPrefix = "grammar-case"): NormNode {
  let counter = 0;
  const visit = (node: Proto): NormNode => {
    const children = mapChildren(node, visit);
    return nodeOf({ ...node, children, id: `${idPrefix}:${counter++}` });
  };
  return visit(root);
}

const isCompound = (node: Proto): boolean =>
  node.kind === "Binary" || node.kind === "Logical" || node.kind === "Unary";

/**
 * TSX for grammar NF. Every compound operand is parenthesized, so a relational operand is never
 * itself an unparenthesized relational expression: `a < (b > c)` cannot print as the generic
 * call `a < b > (c)`.
 */
function printProto(node: Proto): string {
  const operand = (child: Proto): string =>
    isCompound(child) ? `(${printProto(child)})` : printProto(child);
  if (Call.is(node))
    return `${printProto(Call.callee(node))}(${Call.args(node).map(printProto).join(", ")})`;
  if (New.is(node))
    return `new ${printProto(New.callee(node))}(${New.args(node).map(printProto).join(", ")})`;
  if (Arrow.is(node)) {
    const names = ParamList.params(Arrow.params(node)).map((param) => {
      if (!Param.is(param)) throw new Error("printProto: grammar arrows take named parameters");
      return Param.name(param);
    });
    return `(${names.join(", ")}) => ${printProto(Arrow.body(node))}`;
  }
  if (ObjectLit.is(node)) {
    const entries = ObjectLit.properties(node).map((prop) => {
      if (!Prop.is(prop)) throw new Error("printProto: grammar objects take plain properties");
      return `${Prop.key(prop)}: ${printProto(Prop.value(prop))}`;
    });
    return entries.length === 0 ? "{}" : `{ ${entries.join(", ")} }`;
  }
  if (Ident.is(node)) return Ident.name(node);
  if (Member.is(node)) return `${printProto(Member.object(node))}.${Member.name(node)}`;
  if (StrLit.is(node)) return JSON.stringify(StrLit.value(node));
  if (NumLit.is(node)) return NumLit.value(node);
  if (BoolLit.is(node)) return BoolLit.value(node);
  if (node.kind === "NullLit") return "null";
  if (Binary.is(node))
    return `${operand(Binary.left(node))} ${Binary.op(node)} ${operand(Binary.right(node))}`;
  if (Logical.is(node))
    return `${operand(Logical.left(node))} ${Logical.op(node)} ${operand(Logical.right(node))}`;
  if (Unary.is(node)) return `${Unary.op(node)}${operand(Unary.operand(node))}`;
  throw new Error(`printProto: unexpected ${node.kind}`);
}

/** Grammar-form NF before ids, as the builders in `templateGrammarNf` produce it. */
export type TemplateGrammarProto = Proto;

/**
 * Builders for grammar-form NF in the shapes the normalizer produces (`-1` is
 * `Unary["-"](NumLit["1"])`, `undefined` an `Ident`). Shared by the differential case enumerator
 * and by template expression enumeration (`@karst/nf-transform`).
 */
export const templateGrammarNf = Object.freeze({
  ident,
  member,
  helper,
  binary,
  logical,
  not,
  literal,
  newDate,
  arrow,
});

/** Grammar NF with synthetic `<idPrefix>:<n>` ids (not content ids; fills recompute them). */
export const finalizeTemplateGrammarNf = (root: TemplateGrammarProto, idPrefix: string): NormNode =>
  finalize(root, idPrefix);

/** Fully parenthesized TSX for grammar NF (see `printProto`). */
export const printTemplateGrammarNf = (root: TemplateGrammarProto): string => printProto(root);

/** A deterministic near-miss spelling (`name` → `nmae`) that differs from `taken`. */
function misspell(text: string, taken: ReadonlySet<string>): string {
  let candidate = text.length >= 3 ? `${text[0]}${text[2]}${text[1]}${text.slice(3)}` : `${text}x`;
  while (candidate === text || taken.has(candidate)) candidate = `${candidate}x`;
  return candidate;
}

const unwrapNullish = (fact: TypeFact): TypeFact =>
  fact.kind === "nullable" || fact.kind === "optional" ? unwrapNullish(fact.inner) : fact;
const isNullishFact = (fact: TypeFact): boolean =>
  fact.kind === "nullable" || fact.kind === "optional";

interface PathOperand {
  readonly path: readonly string[];
  readonly fact: TypeFact;
  /** Some proper prefix is nullable or optional, so reading this path needs narrowing. */
  readonly guarded: boolean;
}

const pathProto = (path: readonly string[]): Proto =>
  path.slice(1).reduce<Proto>((owner, name) => member(owner, name), ident(path[0]!));

/** Every reference path to depth 3 (binding plus two members). */
function bindingPaths(bindings: readonly ScopeBindingFact[]): PathOperand[] {
  const out: PathOperand[] = [];
  const walk = (path: readonly string[], fact: TypeFact, guarded: boolean): void => {
    out.push({ path, fact, guarded });
    const inner = unwrapNullish(fact);
    if (path.length >= 3 || inner.kind !== "object") return;
    for (const name of Object.keys(inner.members)) {
      walk([...path, name], inner.members[name]!, guarded || isNullishFact(fact));
    }
  };
  for (const binding of bindings) walk([binding.name], binding.type, false);
  return out;
}

/** The kind of literal a fact compares against: its first literal value, or one per primitive. */
function sampleValue(fact: TypeFact, firstString: string): LiteralValue | typeof NO_VALUE {
  const inner = unwrapNullish(fact);
  switch (inner.kind) {
    case "literal-union":
      return inner.values[0]!;
    case "string":
      return firstString;
    case "number":
      return 0;
    case "boolean":
      return true;
    default:
      return NO_VALUE;
  }
}
const NO_VALUE = Symbol("no-value");

interface CaseSpace {
  readonly reps: readonly PathOperand[];
  readonly misspelled: Proto | undefined;
  readonly literals: readonly Proto[];
  readonly firstString: string;
  readonly results: readonly TypeFact[];
}

/**
 * Operands drawn from the fixture. References are deduplicated by (fact, guarded, whether the
 * last name is an `Object.prototype` member name): one representative per distinct type is
 * enough for every typing rule, which depends on types only. Literals: the first string
 * literal-union value and its misspelling, `""`, the first positive and first negative number
 * literal-union values, `0`, `7`, `true`, `null` and `undefined`.
 */
function caseSpace(bindings: readonly ScopeBindingFact[]): CaseSpace {
  const paths = bindingPaths(bindings);
  const seen = new Set<string>();
  const reps: PathOperand[] = [];
  for (const operand of paths) {
    const signature = `${factKey(operand.fact)}|${operand.guarded}|${OBJECT_PROTOTYPE_MEMBERS.has(operand.path[operand.path.length - 1]!)}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    reps.push(operand);
  }
  const names = new Set(paths.flatMap((operand) => operand.path));
  const objectOperand = paths.find((operand) => {
    const fact = operand.fact;
    return fact.kind === "object" && Object.keys(fact.members).length > 0;
  });
  const misspelled =
    objectOperand === undefined || objectOperand.fact.kind !== "object"
      ? undefined
      : member(
          pathProto(objectOperand.path),
          misspell(Object.keys(objectOperand.fact.members)[0]!, names),
        );

  const literalValues: (string | number)[] = [];
  const collect = (fact: TypeFact): void => {
    const inner = unwrapNullish(fact);
    if (inner.kind === "literal-union") literalValues.push(...inner.values);
    if (inner.kind === "object") Object.values(inner.members).forEach(collect);
  };
  bindings.forEach((binding) => collect(binding.type));
  const strings = literalValues.filter((v): v is string => typeof v === "string" && v !== "");
  const positive = literalValues.find(
    (v): v is number => typeof v === "number" && v > 0 && v !== 7,
  );
  const negative = literalValues.find((v): v is number => typeof v === "number" && v < 0);
  const firstString = strings[0] ?? "x";
  const values: LiteralValue[] = [
    firstString,
    misspell(firstString, new Set(strings)),
    "",
    ...(positive === undefined ? [] : [positive]),
    ...(negative === undefined ? [] : [negative]),
    0,
    7,
    true,
    null,
    undefined,
  ];
  const results: TypeFact[] = [];
  const resultKeys = new Set<string>();
  for (const fact of [
    BOOLEAN_F,
    STRING_F,
    NUMBER_F,
    DATE_F,
    ...paths.map((operand) => operand.fact),
  ]) {
    const key = factKey(fact);
    if (resultKeys.has(key)) continue;
    resultKeys.add(key);
    results.push(fact);
  }
  return { reps, misspelled, literals: values.map(literal), firstString, results };
}

/**
 * Enumerate differential cases over the fixture's type facts × the grammar.
 *
 * Bound (with `R` reference representatives, `C = R + 1` chain operands including one
 * misspelled member, `L` literals, `O = C + L` operands, `F` result facts):
 * - depth 0: every operand as an arrow fill against every result fact (`O·F`), as a bare fill
 *   against `boolean` and `string` (`2·O`), plus renamed and scope-shadowing arrow parameters
 *   (`2·O`), and the date construction `D` (`new Date("2026-03-01")`) against every result fact
 *   (`F`).
 * - depth 1: `===`, `<`, `&&` and `||` over `O×O` (`||` also against `string`); `!==`, `<=`,
 *   `>`, `>=` over `O×L`; `!` over `O`; `includes` over `C×O`; `startsWith` and `endsWith` over
 *   `C×L`; `toLowerCase()`, `toUpperCase()`, `.length` and `toLowerCase().length` over `C`;
 *   `toFixed(2)`, `toISOString()` and the six `LOCALE_FORMS` calls over `C` against `string`;
 *   `c === D`, `D !== c`, `c < D` and `D >= c` for each `c` of the chains and `D`.
 * - depth 2: for each narrowable representative `P` (not a non-null object), `&&` and `||` of
 *   each condition on `P` with each form over each use `u` of `P` or of a member path under it.
 *   Conditions: `P`, `!P`, `P === null`, `P !== null`, `P === undefined`, `P === v`, `P !== v`
 *   for a value `v` of `P`'s kind, `P === Q` for the next representative `Q` of the same kind,
 *   `(P !== null) && b`, `(P === null) || b` (so the right operand sees the merged false/true
 *   branch) and `(P !== null) === true`, `(P === null) !== true` (boolean-comparison
 *   narrowing), with `b` the first boolean representative. Forms: `u`, `!u`, `u === v`,
 *   `u === null`, `u === undefined`, `u < 0`, `u.includes(s)`, `u.length`. Plus, against
 *   `string`, the display-default forms `(c && P.f) || ""` for `f` each of `toFixed(2)`,
 *   `toISOString()` and `toLocaleString(undefined, {})` and each condition `c` on `P`, and nested helpers
 *   `a.toLowerCase().includes(b.toLowerCase())` over pairs of string-like representatives.
 * Depth-1 and depth-2 cases use arrow fills with result `boolean` unless stated. Every case is a
 * relaxed client fill (`GrammarCase.options`), so locale helpers are in the grammar. `maxDepth`
 * above `TEMPLATE_GRAMMAR_CASE_MAX_DEPTH` is refused.
 */
export function* enumerateGrammarCases(options: {
  readonly maxDepth: number;
  readonly facts?: GrammarCaseFacts;
}): Generator<GrammarCase> {
  const { maxDepth } = options;
  if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > TEMPLATE_GRAMMAR_CASE_MAX_DEPTH) {
    throw new RangeError(`maxDepth must be an integer in 0..${TEMPLATE_GRAMMAR_CASE_MAX_DEPTH}`);
  }
  const facts = options.facts ?? GRAMMAR_CASE_FACTS;
  const paramNames = facts.params.map((param) => param.name);
  const arrowSlot = (result: TypeFact): ExpressionSlotFact => ({ params: facts.params, result });
  const bareSlot = (result: TypeFact): ExpressionSlotFact => ({ params: [], result });
  const bareScope = [...facts.params, ...facts.scope.filter((b) => !paramNames.includes(b.name))];
  const space = caseSpace(bareScope);
  const repProtos = space.reps.map((rep) => pathProto(rep.path));
  const chains = space.misspelled === undefined ? repProtos : [...repProtos, space.misspelled];
  const operands = [...chains, ...space.literals];
  const stringLiteral = literal(space.firstString);
  const hasParams = paramNames.length > 0;
  const shape = hasParams ? "arrow" : "bare";

  const counters = [0, 0, 0];
  const make = (
    depth: number,
    body: Proto,
    result: TypeFact,
    caseShape: "arrow" | "bare" = shape,
    params: readonly string[] = paramNames,
  ): GrammarCase => {
    const slot = caseShape === "arrow" ? arrowSlot(result) : bareSlot(result);
    const scope = caseShape === "arrow" ? facts.scope : bareScope;
    const root = caseShape === "arrow" ? arrow(params, body) : body;
    const expression = finalize(root);
    return {
      id: `d${depth}:${counters[depth]!++}`,
      depth,
      slot,
      scope,
      expression,
      expressionSource: printProto(root),
      options: RELAXED_CLIENT,
      expected: checkTemplateExpression(expression, slot, scope, RELAXED_CLIENT),
    };
  };

  // Depth 0.
  for (const operand of operands) {
    for (const result of space.results) yield make(0, operand, result);
    if (hasParams) {
      yield make(0, operand, BOOLEAN_F, "bare");
      yield make(0, operand, STRING_F, "bare");
    }
  }
  for (const result of space.results) yield make(0, DATE_CONSTRUCTION, result);
  if (hasParams) {
    const renamed = paramNames.map((name, index) => `${name}${index === 0 ? "Item" : index}`);
    // Renames fill-parameter references; type-edge children map to themselves.
    const rename = (node: Proto, map: ReadonlyMap<string, string>): Proto =>
      Ident.is(node)
        ? ident(map.get(Ident.name(node)) ?? Ident.name(node))
        : {
            ...node,
            children: mapChildren(node, (child, i) =>
              isRuntimeChild(node, i) ? rename(child, map) : child,
            ),
          };
    const renameMap = new Map(paramNames.map((name, index) => [name, renamed[index]!]));
    const shadow = facts.scope[0]?.name;
    for (const operand of operands) {
      yield make(0, rename(operand, renameMap), BOOLEAN_F, "arrow", renamed);
      if (shadow !== undefined && !paramNames.includes(shadow)) {
        // The parameter shadows a scope binding: references to the row now use the scope name.
        const shadowMap = new Map([[paramNames[0]!, shadow]]);
        yield make(0, rename(operand, shadowMap), BOOLEAN_F, "arrow", [
          shadow,
          ...renamed.slice(1),
        ]);
      }
    }
  }
  if (maxDepth < 1) return;

  // Depth 1.
  for (const left of operands) {
    for (const right of operands) {
      yield make(1, binary("===", left, right), BOOLEAN_F);
      yield make(1, binary("<", left, right), BOOLEAN_F);
      yield make(1, logical("&&", left, right), BOOLEAN_F);
      yield make(1, logical("||", left, right), BOOLEAN_F);
      yield make(1, logical("||", left, right), STRING_F);
    }
    for (const right of space.literals) {
      for (const op of ["!==", "<=", ">", ">="]) yield make(1, binary(op, left, right), BOOLEAN_F);
    }
    yield make(1, not(left), BOOLEAN_F);
  }
  for (const receiver of chains) {
    for (const arg of operands) yield make(1, helper(receiver, "includes", [arg]), BOOLEAN_F);
    for (const arg of space.literals) {
      yield make(1, helper(receiver, "startsWith", [arg]), BOOLEAN_F);
      yield make(1, helper(receiver, "endsWith", [arg]), BOOLEAN_F);
    }
    yield make(1, helper(receiver, "toLowerCase", []), STRING_F);
    yield make(1, helper(receiver, "toUpperCase", []), STRING_F);
    yield make(1, member(receiver, "length"), NUMBER_F);
    yield make(1, member(helper(receiver, "toLowerCase", []), "length"), NUMBER_F);
    yield make(1, helper(receiver, "toFixed", [FRACTION_DIGITS]), STRING_F);
    yield make(1, helper(receiver, "toISOString", []), STRING_F);
    for (const [name, entries] of LOCALE_FORMS)
      yield make(1, localeCall(receiver, name, entries), STRING_F);
  }
  for (const other of [...chains, DATE_CONSTRUCTION]) {
    yield make(1, binary("===", other, DATE_CONSTRUCTION), BOOLEAN_F);
    yield make(1, binary("!==", DATE_CONSTRUCTION, other), BOOLEAN_F);
    yield make(1, binary("<", other, DATE_CONSTRUCTION), BOOLEAN_F);
    yield make(1, binary(">=", DATE_CONSTRUCTION, other), BOOLEAN_F);
  }
  if (maxDepth < 2) return;

  // Depth 2.
  const booleanRep = space.reps.find((rep) => rep.fact.kind === "boolean");
  const flag = booleanRep === undefined ? literal(true) : pathProto(booleanRep.path);
  const kindOf = (fact: TypeFact): string => {
    const inner = unwrapNullish(fact);
    return inner.kind === "literal-union" ? `lit:${typeof inner.values[0]}` : inner.kind;
  };
  const narrowable = space.reps.filter((rep) => {
    const inner = unwrapNullish(rep.fact);
    return !(inner.kind === "object" && !isNullishFact(rep.fact)) && inner.kind !== "opaque";
  });
  for (const [index, rep] of narrowable.entries()) {
    const target = pathProto(rep.path);
    const nonNull = binary("!==", target, literal(null));
    const isNull = binary("===", target, literal(null));
    const conditions: Proto[] = [
      target,
      not(target),
      isNull,
      nonNull,
      binary("===", target, literal(undefined)),
    ];
    const value = sampleValue(rep.fact, space.firstString);
    if (value !== NO_VALUE) {
      conditions.push(binary("===", target, literal(value)), binary("!==", target, literal(value)));
    }
    const other = [...narrowable.slice(index + 1), ...narrowable.slice(0, index)].find(
      (candidate) => kindOf(candidate.fact) === kindOf(rep.fact),
    );
    if (other !== undefined) conditions.push(binary("===", target, pathProto(other.path)));
    conditions.push(
      logical("&&", nonNull, flag),
      logical("||", isNull, flag),
      binary("===", nonNull, literal(true)),
      binary("!==", isNull, literal(true)),
    );
    const uses = bindingPaths([{ name: "_", type: rep.fact }]).map((operand) => ({
      node: pathProto([...rep.path, ...operand.path.slice(1)]),
      fact: operand.fact,
    }));
    for (const condition of conditions) {
      for (const use of uses) {
        const useValue = sampleValue(use.fact, space.firstString);
        const forms: Proto[] = [
          use.node,
          not(use.node),
          binary("===", use.node, useValue === NO_VALUE ? stringLiteral : literal(useValue)),
          binary("===", use.node, literal(null)),
          binary("===", use.node, literal(undefined)),
          binary("<", use.node, literal(0)),
          helper(use.node, "includes", [stringLiteral]),
          member(use.node, "length"),
        ];
        for (const form of forms) {
          for (const op of ["&&", "||"]) yield make(2, logical(op, condition, form), BOOLEAN_F);
        }
      }
      const formattedForms = [
        helper(target, "toFixed", [FRACTION_DIGITS]),
        helper(target, "toISOString", []),
        localeCall(target, "toLocaleString", []),
      ];
      for (const formatted of formattedForms) {
        yield make(2, logical("||", logical("&&", condition, formatted), literal("")), STRING_F);
      }
    }
  }
  const stringLike = space.reps.filter((rep) => {
    const inner = unwrapNullish(rep.fact);
    return (
      inner.kind === "string" ||
      (inner.kind === "literal-union" && inner.values.some((v) => typeof v === "string"))
    );
  });
  for (const a of stringLike) {
    for (const b of stringLike) {
      yield make(
        2,
        helper(helper(pathProto(a.path), "toLowerCase", []), "includes", [
          helper(pathProto(b.path), "toLowerCase", []),
        ]),
        BOOLEAN_F,
      );
    }
  }
}
