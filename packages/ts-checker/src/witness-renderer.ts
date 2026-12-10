/**
 * Span-mapped witness renderer for the retained checker pass.
 *
 * One document is rendered by inserting compiler-only text into the exact
 * authored source; authored text never moves relative to itself. Every
 * insertion is recorded against original coordinates, so authored
 * diagnostics map back to their original line/column and every generated
 * range maps to exactly one target and check. Callers describe checks as
 * closed data; this module owns every generated TypeScript fragment.
 *
 * Placement: component-result checks are appended at the end of the file.
 * Optimistic checks are unused local witnesses inserted at the end of the
 * physical line holding the innermost statement (in a source file, block,
 * module block or case clause) that contains the target site and its value
 * references, or inside a compiler-only projection of the innermost
 * concise-arrow body, written on that body's own physical line. Either way no
 * authored character changes line, so authored `@ts-ignore`/`@ts-expect-error`
 * governance is unchanged. Where that cannot be guaranteed — non-trivia after
 * the statement on its line, a directive keyed to a line the insertion writes
 * into, a directive inside a captured expression, or any other placement — the
 * target is refused (KST_OPTIMISTIC_MAPPING_UNSUPPORTED `unsupported-template`).
 */
import { sha256Hex } from "@karst/crypto";
import { posix } from "node:path";
import ts from "@typescript/typescript6";
import type {
  OptimisticCheckReasonV1,
  OptimisticCheckTargetV1,
  OptimisticDeclaredContractV1,
  OptimisticDiagnosticContextV1,
  OptimisticLiteralV1,
  OptimisticPredictionV1,
  OptimisticSourceSpanV1,
  OptimisticTermV1,
  OptimisticTransportTypeV1,
  OptimisticValueReferenceV1,
  OptimisticViewShapeV1,
} from "./optimistic-check-targets";
import type { ComponentResultTarget, VerdictDiagnostic, VerdictPreparationEvent } from "./verdict";

/** Renderer and helper revision; bound into derivation authority by the project service. */
export const WITNESS_RENDERER_REVISION = 4 as const;

/** Expected compiler code for a failed generated assertion (`Type 'false' does not satisfy ...`). */
const ASSERTION_FAILURE_CODE = 2344;
const TERM_DEPTH_LIMIT = 16;
const TRANSPORT_DEPTH_LIMIT = 32;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

interface WitnessCheckIdV1 {
  readonly reason: OptimisticCheckReasonV1;
  readonly field?: string;
}

type WitnessRangeOwnerV1 =
  | Readonly<{ kind: "scaffold" }>
  | Readonly<{ kind: "component"; target: number }>
  | Readonly<{ kind: "check"; target: number; check: WitnessCheckIdV1 }>
  | Readonly<{ kind: "capture"; target: number; span: OptimisticSourceSpanV1 }>;

/** One generated range in rendered coordinates. */
interface WitnessRangeV1 {
  readonly start: number;
  readonly end: number;
  readonly owner: WitnessRangeOwnerV1;
}

/** One insertion: `originalOffset` in authored coordinates, the rest in rendered coordinates. */
interface WitnessInsertionV1 {
  readonly originalOffset: number;
  readonly renderedStart: number;
  readonly renderedEnd: number;
}

export interface WitnessRenderInputV1 {
  readonly path: string;
  readonly source: string;
  readonly componentTargets: readonly ComponentResultTarget[];
  readonly optimisticTargets: readonly OptimisticCheckTargetV1[];
  /** POSIX directory, relative to the compiler source root, that holds the generated helper module. */
  readonly helperDirectory: string;
  /** Other authored texts generated names must not collide with (shared script scope). */
  readonly reservedTexts?: readonly string[];
}

export interface RenderedWitnessDocumentV1 {
  readonly path: string;
  readonly source: string;
  readonly renderedSource: string;
  readonly token?: string;
  /** Present exactly when the document carries at least one target. */
  readonly helper?: Readonly<{ path: string; source: string }>;
  readonly componentTargets: readonly ComponentResultTarget[];
  readonly optimisticTargets: readonly OptimisticCheckTargetV1[];
  /** Deterministic edit map applied against original source coordinates. */
  readonly insertions: readonly WitnessInsertionV1[];
  /** Attribution table: every generated character belongs to exactly one range. */
  readonly ranges: readonly WitnessRangeV1[];
  /** Placement refusals known before the compiler runs. */
  readonly refusals: readonly VerdictDiagnostic[];
}

type Observe = (event: VerdictPreparationEvent) => void;

// ---------------------------------------------------------------------------
// Closed target validation.

type Fields = Readonly<Record<string, unknown>>;

/**
 * The component declared at `start`: `function Name() {…}` or its converged
 * arrow spelling `const Name = () => …` (one `ComponentDecl`). A single
 * declarator starts at its statement; a grouped one at its own declarator.
 */
function componentDeclarationNameAt(file: ts.SourceFile, start: number): string | undefined {
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement)) {
      if (statement.getStart(file) === start && statement.body !== undefined)
        return statement.name?.text;
      continue;
    }
    if (!ts.isVariableStatement(statement)) continue;
    const declarations = statement.declarationList.declarations;
    for (const declaration of declarations) {
      const declaredAt =
        declarations.length === 1 ? statement.getStart(file) : declaration.getStart(file);
      if (declaredAt !== start || !ts.isIdentifier(declaration.name)) continue;
      let initializer = declaration.initializer;
      while (initializer !== undefined && ts.isParenthesizedExpression(initializer)) {
        initializer = initializer.expression;
      }
      return initializer !== undefined && ts.isArrowFunction(initializer)
        ? declaration.name.text
        : undefined;
    }
  }
  return undefined;
}

function malformed(detail: string): never {
  throw new Error(`verdict: optimistic check target is malformed: ${detail}`);
}

function plainObject(value: unknown, label: string): Fields {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    malformed(`${label} is not an object`);
  return value as Fields;
}

function closed(
  value: Fields,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key))
      malformed(`${label} has unknown field ${key}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key) || value[key] === undefined) malformed(`${label} omits ${key}`);
  }
  for (const key of optional) {
    if (Object.hasOwn(value, key) && value[key] === undefined)
      malformed(`${label} has undefined ${key}`);
  }
}

function list(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) malformed(`${label} is not an array`);
  return value;
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    malformed(`${label} is not a non-empty string`);
  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string") malformed(`${label} is not a string`);
  return value;
}

function validSpan(value: unknown, sourceLength: number, label: string): OptimisticSourceSpanV1 {
  const span = plainObject(value, label);
  closed(span, ["start", "end"], [], label);
  const { start, end } = span;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > sourceLength
  )
    malformed(`${label} is not a span within the source`);
  return Object.freeze({ start, end });
}

function validLiteral(value: unknown, label: string): OptimisticLiteralV1 {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return malformed(`${label} is not a closed literal`);
}

function validPath(value: unknown, label: string): readonly string[] {
  const path = list(value, label);
  if (path.length > TERM_DEPTH_LIMIT) malformed(`${label} exceeds the depth limit`);
  return Object.freeze(path.map((segment, index) => nonEmptyString(segment, `${label}[${index}]`)));
}

function validRecord<T>(
  value: unknown,
  label: string,
  member: (entry: unknown, label: string) => T,
): Readonly<Record<string, T>> {
  const record = plainObject(value, label);
  const output: Record<string, T> = Object.create(null) as Record<string, T>;
  for (const [key, entry] of Object.entries(record)) {
    output[nonEmptyString(key, `${label} key`)] = member(entry, `${label}.${key}`);
  }
  return Object.freeze(output);
}

function validTerm(value: unknown, label: string, depth = 0): OptimisticTermV1 {
  if (depth > TERM_DEPTH_LIMIT) malformed(`${label} exceeds the depth limit`);
  const term = plainObject(value, label);
  switch (term.kind) {
    case "literal":
      closed(term, ["kind", "value"], [], label);
      if (!Object.hasOwn(term, "value")) malformed(`${label} omits value`);
      return Object.freeze({ kind: "literal", value: validLiteral(term.value, `${label}.value`) });
    case "argument": {
      closed(term, ["kind", "index", "path"], [], label);
      const index = term.index;
      if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || index > 1023) {
        malformed(`${label}.index is not an argument index`);
      }
      return Object.freeze({
        kind: "argument",
        index,
        path: validPath(term.path, `${label}.path`),
      });
    }
    case "array":
      closed(term, ["kind", "items"], [], label);
      return Object.freeze({
        kind: "array",
        items: Object.freeze(
          list(term.items, `${label}.items`).map((item, index) =>
            validTerm(item, `${label}.items[${index}]`, depth + 1),
          ),
        ),
      });
    case "record":
      closed(term, ["kind", "fields"], [], label);
      return Object.freeze({
        kind: "record",
        fields: validRecord(term.fields, `${label}.fields`, (entry, entryLabel) =>
          validTerm(entry, entryLabel, depth + 1),
        ),
      });
    default:
      return malformed(`${label} has an unknown term kind`);
  }
}

function validShape(value: unknown, label: string): OptimisticViewShapeV1 {
  const shape = plainObject(value, label);
  if (shape.kind === "number") {
    closed(shape, ["kind"], [], label);
    return Object.freeze({ kind: "number" });
  }
  if (shape.kind === "list") {
    closed(shape, ["kind", "key"], [], label);
    return Object.freeze({ kind: "list", key: nonEmptyString(shape.key, `${label}.key`) });
  }
  return malformed(`${label} has an unknown shape`);
}

function validTransport(value: unknown, label: string, depth = 0): OptimisticTransportTypeV1 {
  if (depth > TRANSPORT_DEPTH_LIMIT) malformed(`${label} exceeds the depth limit`);
  const type = plainObject(value, label);
  switch (type.kind) {
    case "null":
    case "boolean":
    case "number":
    case "string":
      closed(type, ["kind"], [], label);
      return Object.freeze({ kind: type.kind });
    case "literal":
      closed(type, ["kind", "value"], [], label);
      return Object.freeze({ kind: "literal", value: validLiteral(type.value, `${label}.value`) });
    case "array":
      closed(type, ["kind", "element"], [], label);
      return Object.freeze({
        kind: "array",
        element: validTransport(type.element, `${label}.element`, depth + 1),
      });
    case "tuple":
      closed(type, ["kind", "elements"], [], label);
      return Object.freeze({
        kind: "tuple",
        elements: Object.freeze(
          list(type.elements, `${label}.elements`).map((element, index) =>
            validTransport(element, `${label}.elements[${index}]`, depth + 1),
          ),
        ),
      });
    case "object": {
      closed(type, ["kind", "fields"], ["optional"], label);
      const fields = validRecord(type.fields, `${label}.fields`, (entry, entryLabel) =>
        validTransport(entry, entryLabel, depth + 1),
      );
      if (type.optional === undefined) return Object.freeze({ kind: "object", fields });
      const optional = list(type.optional, `${label}.optional`).map((name, index) =>
        nonEmptyString(name, `${label}.optional[${index}]`),
      );
      if (
        new Set(optional).size !== optional.length ||
        optional.some((name) => !Object.hasOwn(fields, name))
      ) {
        malformed(`${label}.optional does not name unique declared fields`);
      }
      return Object.freeze({ kind: "object", fields, optional: Object.freeze(optional) });
    }
    case "union": {
      closed(type, ["kind", "variants"], [], label);
      const variants = list(type.variants, `${label}.variants`);
      if (variants.length === 0) malformed(`${label} has no variants`);
      return Object.freeze({
        kind: "union",
        variants: Object.freeze(
          variants.map((variant, index) =>
            validTransport(variant, `${label}.variants[${index}]`, depth + 1),
          ),
        ),
      });
    }
    default:
      return malformed(`${label} has an unknown transport kind`);
  }
}

function validContract(value: unknown, label: string): OptimisticDeclaredContractV1 {
  const contract = plainObject(value, label);
  closed(contract, ["args", "result"], [], label);
  return Object.freeze({
    args: Object.freeze(
      list(contract.args, `${label}.args`).map((arg, index) =>
        validTransport(arg, `${label}.args[${index}]`),
      ),
    ),
    result: validTransport(contract.result, `${label}.result`),
  });
}

function validPrediction(
  value: unknown,
  shape: OptimisticViewShapeV1,
  label: string,
): OptimisticPredictionV1 {
  const prediction = plainObject(value, label);
  const keyed = shape.kind === "list";
  switch (prediction.op) {
    case "set":
      closed(prediction, ["op", "key", "fields"], [], label);
      if (!keyed) malformed(`${label} sets fields on a scalar view`);
      return Object.freeze({
        op: "set",
        key: validTerm(prediction.key, `${label}.key`),
        fields: validRecord(prediction.fields, `${label}.fields`, (entry, entryLabel) =>
          validTerm(entry, entryLabel),
        ),
      });
    case "add": {
      closed(prediction, ["op", "by"], ["key", "field"], label);
      const by = validTerm(prediction.by, `${label}.by`);
      const targeted = prediction.key !== undefined;
      if (targeted !== (prediction.field !== undefined))
        malformed(`${label} names only one of key and field`);
      if (targeted !== keyed) malformed(`${label} does not match its view shape`);
      if (!targeted) return Object.freeze({ op: "add", by });
      return Object.freeze({
        op: "add",
        by,
        key: validTerm(prediction.key, `${label}.key`),
        field: nonEmptyString(prediction.field, `${label}.field`),
      });
    }
    case "remove":
      closed(prediction, ["op", "key"], [], label);
      if (!keyed) malformed(`${label} removes from a scalar view`);
      return Object.freeze({ op: "remove", key: validTerm(prediction.key, `${label}.key`) });
    case "insert": {
      closed(prediction, ["op", "row", "resultKey"], [], label);
      if (!keyed) malformed(`${label} inserts into a scalar view`);
      const resultKey = plainObject(prediction.resultKey, `${label}.resultKey`);
      closed(resultKey, ["path", "optional"], [], `${label}.resultKey`);
      if (typeof resultKey.optional !== "boolean")
        malformed(`${label}.resultKey.optional is not boolean`);
      return Object.freeze({
        op: "insert",
        row: validRecord(prediction.row, `${label}.row`, (entry, entryLabel) =>
          validTerm(entry, entryLabel),
        ),
        resultKey: Object.freeze({
          path: validPath(resultKey.path, `${label}.resultKey.path`),
          optional: resultKey.optional,
        }),
      });
    }
    default:
      return malformed(`${label} has an unknown operation`);
  }
}

function validDiagnosticContext(
  value: unknown,
  path: string,
  sourceLength: number,
  label: string,
): OptimisticDiagnosticContextV1 {
  const context = plainObject(value, label);
  closed(context, ["path", "start", "end", "mapping", "action", "query"], [], label);
  if (context.path !== path) malformed(`${label}.path does not name the owning document`);
  const span = validSpan({ start: context.start, end: context.end }, sourceLength, label);
  return Object.freeze({
    path,
    start: span.start,
    end: span.end,
    mapping: text(context.mapping, `${label}.mapping`),
    action: text(context.action, `${label}.action`),
    query: text(context.query, `${label}.query`),
  });
}

function validReference(
  value: unknown,
  sourceLength: number,
  label: string,
): OptimisticValueReferenceV1 {
  const reference = plainObject(value, label);
  closed(reference, ["span"], [], label);
  const span = validSpan(reference.span, sourceLength, `${label}.span`);
  if (span.start === span.end) malformed(`${label}.span is empty`);
  return Object.freeze({ span });
}

/**
 * Validate one document's optimistic target roster as closed data and return
 * frozen copies. Order is `site.start`, then `targetId`; ids are unique.
 */
export function validateOptimisticCheckTargetsV1(
  path: string,
  source: string,
  input: readonly OptimisticCheckTargetV1[],
): readonly OptimisticCheckTargetV1[] {
  const ids = new Set<string>();
  let previous: OptimisticCheckTargetV1 | undefined;
  return Object.freeze(
    list(input, "optimistic targets").map((value, index) => {
      const label = `optimistic target ${index}`;
      const target = plainObject(value, label);
      const targetId = nonEmptyString(target.targetId, `${label}.targetId`);
      const site = validSpan(target.site, source.length, `${label}.site`);
      const diagnostic = validDiagnosticContext(
        target.diagnostic,
        path,
        source.length,
        `${label}.diagnostic`,
      );
      let validated: OptimisticCheckTargetV1;
      if (target.kind === "view") {
        closed(
          target,
          ["kind", "targetId", "site", "query", "shape", "diagnostic"],
          ["queryContract"],
          label,
        );
        validated = Object.freeze({
          kind: "view",
          targetId,
          site,
          query: validReference(target.query, source.length, `${label}.query`),
          shape: validShape(target.shape, `${label}.shape`),
          ...(target.queryContract === undefined
            ? {}
            : { queryContract: validContract(target.queryContract, `${label}.queryContract`) }),
          diagnostic,
        });
      } else if (target.kind === "mapping") {
        closed(
          target,
          [
            "kind",
            "targetId",
            "site",
            "action",
            "query",
            "shape",
            "queryArguments",
            "predictions",
            "diagnostic",
          ],
          ["actionContract", "queryContract"],
          label,
        );
        const shape = validShape(target.shape, `${label}.shape`);
        validated = Object.freeze({
          kind: "mapping",
          targetId,
          site,
          action: validReference(target.action, source.length, `${label}.action`),
          query: validReference(target.query, source.length, `${label}.query`),
          shape,
          queryArguments: Object.freeze(
            list(target.queryArguments, `${label}.queryArguments`).map((term, termIndex) =>
              validTerm(term, `${label}.queryArguments[${termIndex}]`),
            ),
          ),
          predictions: Object.freeze(
            list(target.predictions, `${label}.predictions`).map((prediction, predictionIndex) =>
              validPrediction(prediction, shape, `${label}.predictions[${predictionIndex}]`),
            ),
          ),
          ...(target.actionContract === undefined
            ? {}
            : { actionContract: validContract(target.actionContract, `${label}.actionContract`) }),
          ...(target.queryContract === undefined
            ? {}
            : { queryContract: validContract(target.queryContract, `${label}.queryContract`) }),
          diagnostic,
        });
      } else {
        return malformed(`${label} has an unknown kind`);
      }
      if (ids.has(targetId)) malformed(`${label} repeats target id ${targetId}`);
      ids.add(targetId);
      if (
        previous !== undefined &&
        (site.start < previous.site.start ||
          (site.start === previous.site.start && targetId <= previous.targetId))
      )
        malformed("targets are not sorted by site start and target id");
      previous = validated;
      return validated;
    }),
  );
}

/** Validate one document's component roster: owned by the path and strictly name-sorted. */
function validateComponentResultTargetsV1(
  path: string,
  source: string,
  input: readonly ComponentResultTarget[],
): readonly ComponentResultTarget[] {
  let previous = "";
  return Object.freeze(
    input.map((target) => {
      if (target.path !== path || target.name <= previous) {
        throw new Error("component targets must match their path and be unique and name-sorted");
      }
      if (!IDENTIFIER.test(target.name))
        throw new Error("verdict: component target name is invalid");
      if (
        !Number.isSafeInteger(target.declarationStart) ||
        target.declarationStart < 0 ||
        target.declarationStart >= source.length
      )
        throw new Error("verdict: component target declaration span is missing");
      previous = target.name;
      return Object.freeze({
        path: target.path,
        name: target.name,
        declarationStart: target.declarationStart,
      });
    }),
  );
}

// ---------------------------------------------------------------------------
// Source coordinates. The language server reports positions against CR, LF and
// CRLF only; `compilerLines` also counts U+2028 and U+2029, as the compiler's
// own line map does.

function lineStarts(text: string, compilerLines = false): readonly number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 13) {
      if (text.charCodeAt(index + 1) === 10) index += 1;
      starts.push(index + 1);
    } else if (code === 10 || (compilerLines && (code === 0x2028 || code === 0x2029))) {
      starts.push(index + 1);
    }
  }
  return starts;
}

function positionOf(
  starts: readonly number[],
  offset: number,
): { readonly line: number; readonly col: number } {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, col: offset - starts[low]! + 1 };
}

function offsetOf(starts: readonly number[], length: number, line: number, col: number): number {
  const start = starts[Math.min(Math.max(line, 1), starts.length) - 1]!;
  return Math.min(Math.max(start + col - 1, 0), length);
}

// ---------------------------------------------------------------------------
// Rendering.

interface Segment {
  readonly text: string;
  readonly owner: WitnessRangeOwnerV1;
}

interface PendingInsertion {
  readonly at: number;
  /** Lower first at equal offsets: deeper arrow closings, statement blocks, then end-of-file checks. */
  readonly priority: number;
  readonly order: number;
  readonly segments: readonly Segment[];
}

const SCAFFOLD: WitnessRangeOwnerV1 = Object.freeze({ kind: "scaffold" });

function neutralizeNoCheckDirectives(path: string, source: string, observe?: Observe): string {
  observe?.({ kind: "source-scan-started", path, purpose: "no-check-directive" });
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, source);
  let result = source;
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (
      token !== ts.SyntaxKind.SingleLineCommentTrivia &&
      token !== ts.SyntaxKind.MultiLineCommentTrivia
    )
      continue;
    const start = scanner.getTokenPos();
    const end = scanner.getTextPos();
    const comment = result.slice(start, end);
    // The compiler matches this directive without regard to case, so the
    // neutralization must too. Replacing only `@` keeps every offset exact.
    if (/@ts-nocheck/iu.test(comment)) {
      result =
        result.slice(0, start) + comment.replace(/@(?=ts-nocheck)/giu, "#") + result.slice(end);
    }
  }
  observe?.({ kind: "source-scan-completed", path, purpose: "no-check-directive" });
  return result;
}

/** Directives whose governance an insertion must never move. */
const DIRECTIVE_COMMENT = /@ts-(?:ignore|expect-error)/iu;
const ANY_DIRECTIVE = /@ts-(?:ignore|expect-error|nocheck)/iu;

/** 1-based compiler lines on which an `@ts-ignore`/`@ts-expect-error` comment ends. */
function directiveEndLines(source: string, starts: readonly number[]): ReadonlySet<number> {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, source);
  const lines = new Set<number>();
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (
      token !== ts.SyntaxKind.SingleLineCommentTrivia &&
      token !== ts.SyntaxKind.MultiLineCommentTrivia
    )
      continue;
    const end = scanner.getTextPos();
    if (!DIRECTIVE_COMMENT.test(source.slice(scanner.getTokenPos(), end))) continue;
    lines.add(positionOf(starts, Math.max(end - 1, 0)).line);
  }
  return lines;
}

/** True when `text` is whitespace and complete comments only. */
function triviaOnly(text: string): boolean {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, text);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token === ts.SyntaxKind.WhitespaceTrivia || token === ts.SyntaxKind.NewLineTrivia) continue;
    if (token === ts.SyntaxKind.SingleLineCommentTrivia) continue;
    // An unterminated block comment continues past this line, so its line has no insertable end.
    if (token === ts.SyntaxKind.MultiLineCommentTrivia) {
      if (!text.slice(scanner.getTokenPos(), scanner.getTextPos()).endsWith("*/")) return false;
      continue;
    }
    return false;
  }
  return true;
}

/** End of the physical line holding `offset`, excluding its terminator. */
function physicalLineEnd(source: string, offset: number): number {
  let end = offset;
  while (end < source.length && !/[\n\r\u2028\u2029]/u.test(source.charAt(end))) end += 1;
  return end;
}

function scriptKind(path: string): ts.ScriptKind {
  if (/\.[cm]?tsx$/u.test(path)) return ts.ScriptKind.TSX;
  if (/\.[cm]?jsx$/u.test(path)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/u.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Deepest node whose exact token span is `[start, end)`. */
function nodeWithSpan(root: ts.SourceFile, start: number, end: number): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    const nodeStart = node.getStart(root);
    if (nodeStart > start || node.end < end) return;
    if (nodeStart === start && node.end === end) found = node;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(root, visit);
  return found;
}

/**
 * A witness is placed after the authored statement, so a vehicle that is written
 * anywhere in this document cannot safely borrow that later flow type. Names are
 * deliberately conservative across scopes; a stable local alias is the repair.
 */
function writtenIdentifiers(root: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const record = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, record);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      record(node.left);
    else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      record(node.operand);
    } else if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    )
      record(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return names;
}

function refersToWrittenIdentifier(node: ts.Node, written: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(node) && written.has(node.text)) return true;
  return (
    ts.forEachChild(node, (child) => refersToWrittenIdentifier(child, written) || undefined) ===
    true
  );
}

function ancestors(node: ts.Node): readonly ts.Node[] {
  const chain: ts.Node[] = [];
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    chain.unshift(current);
  }
  return chain;
}

function commonAncestor(nodes: readonly ts.Node[]): ts.Node {
  const chains = nodes.map(ancestors);
  let depth = 0;
  while (chains.every((chain) => depth < chain.length && chain[depth] === chains[0]![depth]))
    depth += 1;
  return chains[0]![depth - 1]!;
}

function isStatementList(node: ts.Node): boolean {
  return (
    ts.isSourceFile(node) ||
    ts.isBlock(node) ||
    ts.isModuleBlock(node) ||
    ts.isCaseClause(node) ||
    ts.isDefaultClause(node)
  );
}

type Placement =
  | Readonly<{ kind: "statement"; statement: ts.Statement }>
  | Readonly<{ kind: "arrow"; arrow: ts.ArrowFunction; depth: number }>
  | Readonly<{ kind: "unsupported" }>;

/** Innermost authored lexical scope where every node of the target is visible. */
function placementOf(node: ts.Node): Placement {
  let current = node;
  for (;;) {
    const parent = current.parent;
    if (parent === undefined) return { kind: "unsupported" };
    if (isStatementList(parent) && ts.isStatement(current)) {
      return { kind: "statement", statement: current };
    }
    if (ts.isArrowFunction(parent) && parent.body === current && !ts.isBlock(current)) {
      return { kind: "arrow", arrow: parent, depth: ancestors(parent).length };
    }
    if (
      ts.isFunctionLike(parent) ||
      ts.isClassLike(parent) ||
      parent.kind === ts.SyntaxKind.WithStatement
    ) {
      return { kind: "unsupported" };
    }
    if (
      (ts.isForStatement(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent)) &&
      parent.initializer !== undefined &&
      ts.isVariableDeclarationList(parent.initializer) &&
      current !== parent.initializer &&
      !(
        (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) &&
        current === parent.expression
      )
    ) {
      return { kind: "unsupported" };
    }
    current = parent;
  }
}

function literalType(value: OptimisticLiteralV1): string {
  if (value === null) return "null";
  if (typeof value === "string") {
    return JSON.stringify(value)
      .replace(/\u2028/gu, "\\u2028")
      .replace(/\u2029/gu, "\\u2029");
  }
  if (typeof value === "number") return Object.is(value, -0) ? "0" : String(value);
  return value ? "true" : "false";
}

function stringType(value: string): string {
  return literalType(value);
}

function pathType(path: readonly string[]): string {
  return `[${path.map(stringType).join(", ")}]`;
}

function transportType(type: OptimisticTransportTypeV1): string {
  switch (type.kind) {
    case "null":
    case "boolean":
    case "number":
    case "string":
      return type.kind;
    case "literal":
      return literalType(type.value);
    case "array":
      return `readonly (${transportType(type.element)})[]`;
    case "tuple":
      return `readonly [${type.elements.map(transportType).join(", ")}]`;
    case "object": {
      const optional = new Set(type.optional ?? []);
      const fields = Object.entries(type.fields).map(
        ([name, field]) =>
          `readonly ${stringType(name)}${optional.has(name) ? "?" : ""}: ${transportType(field)}`,
      );
      return `{ ${fields.join("; ")} }`;
    }
    case "union":
      return `(${type.variants.map(transportType).join(" | ")})`;
  }
}

function contractArgs(contract: OptimisticDeclaredContractV1): string {
  return `readonly [${contract.args.map(transportType).join(", ")}]`;
}

class WitnessWriter {
  readonly segments: Segment[] = [];
  private pending = false;

  /**
   * `separator` is a newline for a block inserted at the end of an authored
   * line, and a space for an arrow-body projection, which must not move any
   * authored character onto another physical line.
   */
  constructor(private readonly separator: "\n" | " ") {}

  line(text: string, owner: WitnessRangeOwnerV1): void {
    if (this.pending) this.segments.push({ text: this.separator, owner: SCAFFOLD });
    this.segments.push({ text, owner });
    this.pending = true;
  }
}

function renderOptimisticWitness(
  writer: WitnessWriter,
  target: OptimisticCheckTargetV1,
  index: number,
  token: string,
  helperSpecifier: string,
  source: string,
  identifiers: ReadonlySet<string>,
): void {
  const h = (name: string): string => `import(${JSON.stringify(helperSpecifier)}).${name}`;
  const local = (suffix: string): string => `${token}_${index}${suffix}`;
  // Reassigned references are refused before placement; their later flow type
  // cannot stand in for the authored reference's type.
  const capture = (reference: OptimisticValueReferenceV1, suffix: string): string => {
    const alias = local(suffix);
    const copy = source.slice(reference.span.start, reference.span.end);
    const owner = Object.freeze({ kind: "capture" as const, target: index, span: reference.span });
    if (identifiers.has(`${reference.span.start}:${reference.span.end}`)) {
      writer.line(`type ${alias} = typeof ${copy};`, owner);
      return alias;
    }
    const value = local(`${suffix}_value`);
    writer.line(`const ${value} = ${copy};`, owner);
    writer.line(";", SCAFFOLD);
    writer.line(`type ${alias} = typeof ${value};`, SCAFFOLD);
    return alias;
  };
  const check = (id: WitnessCheckIdV1, pre: readonly string[], condition: string): void => {
    const asserted =
      pre.length === 0 ? condition : `${h("Check")}<[${pre.join(", ")}], ${condition}>`;
    writer.line(
      `0 as unknown as ${h("Assert")}<${asserted}>;`,
      Object.freeze({ kind: "check", target: index, check: Object.freeze({ ...id }) }),
    );
  };
  writer.line("void (async () => {", SCAFFOLD);
  const vehicle: WitnessCheckIdV1 = { reason: "unsupported-query-vehicle" };
  if (target.kind === "view") {
    const query = capture(target.query, "q");
    const queryVehicle = `${h("QueryVehicle")}<${query}, ${stringType(target.shape.kind)}>`;
    check(vehicle, [], queryVehicle);
    if (target.shape.kind === "list") {
      check(
        { reason: "invalid-view-key" },
        [queryVehicle],
        `${h("ViewKey")}<${query}, ${stringType(target.shape.key)}>`,
      );
    }
    if (target.queryContract !== undefined) {
      check(
        vehicle,
        [queryVehicle],
        `${h("QueryContract")}<${query}, ${contractArgs(target.queryContract)}, ${transportType(target.queryContract.result)}>`,
      );
    }
    writer.line("});", SCAFFOLD);
    return;
  }
  const action = capture(target.action, "a");
  const query = capture(target.query, "q");
  const needsResult = target.predictions.some((prediction) => prediction.op === "insert");
  const actionVehicle = `${h("ActionVehicle")}<${action}, ${needsResult ? "true" : "false"}>`;
  const queryVehicle = `${h("QueryVehicle")}<${query}, ${stringType(target.shape.kind)}>`;
  const key = target.shape.kind === "list" ? target.shape.key : undefined;
  const viewKey = key === undefined ? undefined : `${h("ViewKey")}<${query}, ${stringType(key)}>`;
  const rowPre = viewKey === undefined ? [queryVehicle] : [queryVehicle, viewKey];
  check(vehicle, [], actionVehicle);
  check(vehicle, [], queryVehicle);
  if (viewKey !== undefined) check({ reason: "invalid-view-key" }, [queryVehicle], viewKey);
  if (target.actionContract !== undefined) {
    check(
      vehicle,
      [actionVehicle],
      `${h("ActionContract")}<${action}, ${contractArgs(target.actionContract)}, ${transportType(target.actionContract.result)}>`,
    );
  }
  if (target.queryContract !== undefined) {
    check(
      vehicle,
      [queryVehicle],
      `${h("QueryContract")}<${query}, ${contractArgs(target.queryContract)}, ${transportType(target.queryContract.result)}>`,
    );
  }
  const projection = { reason: "invalid-argument-projection" } as const;
  const arity = `${h("QueryArity")}<${query}, ${target.queryArguments.length}>`;
  check(projection, [queryVehicle], arity);

  // Every argument projection is proven once; value checks depend on the projections they use.
  const projections = new Map<string, string>();
  const termType = (term: OptimisticTermV1, deps: Set<string>): string => {
    switch (term.kind) {
      case "literal":
        return literalType(term.value);
      case "argument": {
        const path = pathType(term.path);
        const proof = `${h("ArgPath")}<${action}, ${term.index}, ${path}>`;
        if (!projections.has(proof)) projections.set(proof, proof);
        deps.add(proof);
        return `${h("Arg")}<${action}, ${term.index}, ${path}>`;
      }
      case "array":
        return `[${term.items.map((item) => termType(item, deps)).join(", ")}]`;
      case "record":
        return `{ ${Object.entries(term.fields)
          .map(([name, field]) => `${stringType(name)}: ${termType(field, deps)}`)
          .join("; ")} }`;
    }
  };
  interface ValueCheck {
    readonly id: WitnessCheckIdV1;
    readonly pre: readonly string[];
    readonly condition: string;
  }
  const valueChecks: ValueCheck[] = [];
  const value = (
    id: WitnessCheckIdV1,
    pre: readonly string[],
    term: OptimisticTermV1,
    condition: (type: string) => string,
  ): void => {
    const deps = new Set<string>();
    const type = termType(term, deps);
    valueChecks.push({ id, pre: [actionVehicle, ...pre, ...deps], condition: condition(type) });
  };
  target.queryArguments.forEach((term, argument) => {
    value(
      { reason: "field-type" },
      [queryVehicle, arity],
      term,
      (type) => `${h("QueryArgFits")}<${query}, ${argument}, ${type}>`,
    );
  });
  const known = (name: string): string =>
    `${h("KnownField")}<${query}, ${stringType(key ?? "")}, ${stringType(name)}>`;
  const keyFits = (term: OptimisticTermV1): void => {
    value(
      { reason: "field-type", field: "key" },
      rowPre,
      term,
      (type) => `${h("KeyFits")}<${query}, ${stringType(key ?? "")}, ${type}>`,
    );
  };
  const fields = (entries: Readonly<Record<string, OptimisticTermV1>>): void => {
    for (const [name, term] of Object.entries(entries)) {
      const id = { reason: "field-type" as const, field: name };
      valueChecks.push({ id, pre: rowPre, condition: known(name) });
      value(
        id,
        [...rowPre, known(name)],
        term,
        (type) => `${h("FieldFits")}<${query}, ${stringType(name)}, ${type}>`,
      );
    }
  };
  for (const prediction of target.predictions) {
    switch (prediction.op) {
      case "set":
        keyFits(prediction.key);
        fields(prediction.fields);
        break;
      case "add":
        value(
          { reason: "field-type", field: "by" },
          [queryVehicle],
          prediction.by,
          (type) => `${h("Fits")}<${type}, number>`,
        );
        if (prediction.key !== undefined && prediction.field !== undefined) {
          valueChecks.push({
            id: { reason: "field-type", field: prediction.field },
            pre: rowPre,
            condition: `${h("NumericField")}<${query}, ${stringType(key ?? "")}, ${stringType(prediction.field)}>`,
          });
          keyFits(prediction.key);
        }
        break;
      case "remove":
        keyFits(prediction.key);
        break;
      case "insert": {
        fields(prediction.row);
        const provided = Object.keys(prediction.row).map(stringType).join(" | ") || "never";
        valueChecks.push({
          // No `field`: the missing column names exist only in the compiler's
          // English message for this failure, and message text is never parsed.
          id: { reason: "incomplete-insert" },
          pre: rowPre,
          condition: `${h("InsertComplete")}<${query}, ${stringType(key ?? "")}, ${provided}>`,
        });
        valueChecks.push({
          id: { reason: "invalid-result-key" },
          pre: [actionVehicle, ...rowPre],
          condition: `${h("ResultKey")}<${action}, ${query}, ${stringType(key ?? "")}, ${pathType(prediction.resultKey.path)}, ${prediction.resultKey.optional ? "true" : "false"}>`,
        });
        break;
      }
    }
  }
  for (const proof of projections.values()) check(projection, [actionVehicle], proof);
  for (const row of valueChecks) check(row.id, row.pre, row.condition);
  writer.line("});", SCAFFOLD);
}

function helperModule(component: boolean, optimistic: boolean): string {
  const lines = [
    "// Generated compiler-only witness helpers. Never emitted.",
    "export type Assert<T extends true> = T;",
  ];
  if (component) {
    lines.push('export type ComponentResult<T extends import("solid-js").Element> = T;');
  }
  if (optimistic) lines.push(...OPTIMISTIC_HELPER_LINES);
  return `${lines.join("\n")}\n`;
}

/** Closed helper vocabulary. Checks return exact `true`/`false`; `any`, `never`, `unknown` never pass. */
const OPTIMISTIC_HELPER_LINES = [
  // Exact `true` by assignability in both directions, which also forces a
  // deferred conditional to reduce; the generic-function identity trick leaves
  // recursive checks such as ExactValue unreduced and silently false.
  "type Is<C> = IsAny<C> extends true ? false",
  "  : [C] extends [true] ? ([true] extends [C] ? true : false) : false;",
  "type IsAny<T> = 0 extends 1 & T ? true : false;",
  "type IsNever<T> = [T] extends [never] ? true : false;",
  "type IsUnknown<T> = IsAny<T> extends true ? false : unknown extends T ? true : false;",
  "type Vacuous<T> = IsAny<T> extends true ? true : IsNever<T> extends true ? true : IsUnknown<T>;",
  "type AllTrue<B> = [B] extends [true] ? true : false;",
  "type DepthLimit = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];",
  "type SupportedEach<T, D extends readonly unknown[]> =",
  "  T extends null | undefined | string | number | boolean ? true",
  "  : T extends (...args: never) => unknown ? false",
  "  : T extends abstract new (...args: never) => unknown ? false",
  "  : T extends readonly [] ? true",
  "  : T extends readonly unknown[] ? Supported<T[number], [...D, 0]>",
  "  : T extends object ? SupportedRecord<T, D>",
  "  : false;",
  "type SupportedRecord<T extends object, D extends readonly unknown[]> =",
  "  string extends keyof T ? false",
  "  : number extends keyof T ? false",
  "  : [keyof T] extends [never] ? false",
  "  : AllTrue<{ [K in keyof T]-?: Supported<T[K], [...D, 0]> }[keyof T]>;",
  "type Supported<T, D extends readonly unknown[] = []> =",
  "  Vacuous<T> extends true ? false",
  '  : D["length"] extends DepthLimit["length"] ? false',
  "  : AllTrue<SupportedEach<T, D>>;",
  "type IsUnionEach<T, U> = T extends unknown ? ([U] extends [T] ? false : true) : never;",
  "type IsUnion<T> = [T] extends [never] ? false : [IsUnionEach<T, T>] extends [false] ? false : true;",
  // Residual (filed): an overload set infers from its last signature only, so a
  // vehicle with several signatures is checked against that one.
  "type Params<F> = F extends (...args: infer P) => unknown ? P : never;",
  "type Result<F> = F extends (...args: never) => infer R ? Awaited<R> : never;",
  // `never` satisfies every call signature and a union of vehicles has no single
  // signature to check against, so neither is a usable vehicle.
  "type Callable<F> = Vacuous<F> extends true ? false",
  "  : IsUnion<F> extends true ? false",
  "  : [F] extends [(...args: never) => unknown] ? true : false;",
  "type ArgsOk<P> = Vacuous<P> extends true ? false",
  "  : P extends readonly [] ? true",
  "  : P extends readonly unknown[] ? Supported<P[number]> : false;",
  "type ActionOk<F, NeedResult> = Callable<F> extends true",
  "  ? (ArgsOk<Params<F>> extends true",
  "    ? (IsAny<Result<F>> extends true ? false",
  "      : NeedResult extends true ? (Vacuous<Result<F>> extends true ? false : true) : true)",
  "    : false)",
  "  : false;",
  "type QueryArgs<Q> = Params<Q> extends infer P",
  '  ? (P extends readonly unknown[] ? (number extends P["length"] ? (IsNever<P[number]> extends true ? [] : P) : P) : P)',
  "  : never;",
  "type RowOf<Q> = [Result<Q>] extends [readonly (infer Row)[]] ? Row : never;",
  "type ListRows<R> = Vacuous<R> extends true ? false",
  "  : [R] extends [readonly (infer Row)[]]",
  "    ? (IsUnion<Row> extends true ? false",
  "      : Row extends readonly unknown[] ? false",
  "      : Row extends object ? Supported<Row> : false)",
  "    : false;",
  "type NumberRows<R> = Vacuous<R> extends true ? false : [R] extends [number] ? true : false;",
  "type QueryOk<Q, S> = Callable<Q> extends true",
  '  ? (S extends "list" ? ListRows<Result<Q>> : NumberRows<Result<Q>>)',
  "  : false;",
  "type RequiredKey<T, K extends keyof T> = {} extends Pick<T, K> ? false : true;",
  "type KeyScalar<V> = Vacuous<V> extends true ? false : [V] extends [string] ? true : [V] extends [number] ? true : false;",
  "type KeyOk<Row, K> = K extends keyof Row ? (RequiredKey<Row, K> extends true ? KeyScalar<Row[K]> : false) : false;",
  "type KeyType<Q, K> = K extends keyof RowOf<Q> ? RowOf<Q>[K] : never;",
  "type FitsRaw<S, T> = IsAny<S> extends true ? false : IsNever<S> extends true ? false : [S] extends [T] ? true : false;",
  // Assignability alone admits an extra field, which silently changes the value
  // a prediction writes. Exactness also demands the key set, tuple arity and
  // requiredness of one union member, recursively, for every described value.
  "type ExactFields<S, T, D extends readonly unknown[]> =",
  "  AllTrue<{ [K in keyof S]-?: K extends keyof T ? ExactValue<S[K], T[K], [...D, 0]> : false }[keyof S]>;",
  "type ExactElements<S extends readonly unknown[], T extends readonly unknown[], D extends readonly unknown[]> =",
  '  number extends T["length"]',
  "    ? AllTrue<{ [K in keyof S]-?: ExactValue<S[K], T[number], [...D, 0]> }[number]>",
  "    : AllTrue<{ [K in keyof S]-?: K extends keyof T ? ExactValue<S[K], T[K], [...D, 0]> : false }[number]>;",
  "type ExactPair<S, T, D extends readonly unknown[]> =",
  '  D["length"] extends DepthLimit["length"] ? false',
  "  : Vacuous<S> extends true ? false",
  "  : Vacuous<T> extends true ? false",
  "  : S extends readonly unknown[]",
  "    ? (T extends readonly unknown[]",
  "      ? (FitsRaw<S, T> extends true ? ExactElements<S, T, D> : false)",
  "      : false)",
  "  : S extends (...args: never) => unknown ? false",
  "  : S extends object",
  "    ? (T extends object",
  "      ? (FitsRaw<S, T> extends true",
  "        ? ([Exclude<keyof S, keyof T>] extends [never] ? ExactFields<S, T, D> : false)",
  "        : false)",
  "      : false)",
  "  : FitsRaw<S, T>;",
  "type ExactPick<S, T, D extends readonly unknown[]> = T extends unknown",
  "  ? (ExactPair<S, T, D> extends true ? true : never)",
  "  : never;",
  "type ExactValue<S, T, D extends readonly unknown[] = []> = [ExactPick<S, T, D>] extends [never] ? false : true;",
  "type IndexKey<I extends number> = `${I}`;",
  "type ElementOk<P, I extends number> = IsAny<P> extends true ? false",
  "  : P extends readonly unknown[] ? (IndexKey<I> extends keyof P ? RequiredKey<P, IndexKey<I> & keyof P> : false) : false;",
  "type Step<V, H extends string> = V extends unknown",
  "  ? (IsAny<V> extends true ? false",
  "    : V extends null | undefined | string | number | boolean ? false",
  "    : V extends (...args: never) => unknown ? false",
  '    : V extends readonly unknown[] ? (number extends V["length"] ? false : H extends keyof V ? RequiredKey<V, H & keyof V> : false)',
  "    : V extends object ? (H extends keyof V ? RequiredKey<V, H & keyof V> : false)",
  "    : false)",
  "  : never;",
  "type Project<V, H extends string> = V extends unknown ? (H extends keyof V ? V[H] : never) : never;",
  "type ProjectPath<V, P extends readonly string[]> = P extends readonly [infer H extends string, ...infer R extends readonly string[]]",
  "  ? ProjectPath<Project<V, H>, R> : V;",
  "type PathOk<V, P extends readonly string[]> = IsAny<V> extends true ? false",
  "  : IsNever<V> extends true ? false",
  "  : P extends readonly [infer H extends string, ...infer R extends readonly string[]]",
  "    ? (AllTrue<Step<V, H>> extends true ? PathOk<Project<V, H>, R> : false)",
  "    : true;",
  "type ArgRoot<F, I extends number> = Params<F> extends infer P ? (IndexKey<I> extends keyof P ? P[IndexKey<I> & keyof P] : never) : never;",
  "type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T];",
  'type Lookup<V, P extends readonly string[]> = IsAny<V> extends true ? ["bad"]',
  "  : P extends readonly [infer H extends string, ...infer R extends readonly string[]] ? LookupStep<V, H, R>",
  '  : IsNever<V> extends true ? ["absent"] : ["ok", V];',
  "type LookupStep<V, H extends string, R extends readonly string[]> = V extends unknown",
  '  ? (IsAny<V> extends true ? ["bad"]',
  '    : V extends null | undefined | string | number | boolean ? ["absent"]',
  '    : V extends (...args: never) => unknown ? ["absent"]',
  "    : V extends object",
  "      ? (H extends keyof V",
  "        ? ({} extends Pick<V, H> ? Maybe<Lookup<Exclude<V[H], undefined>, R>> : Lookup<V[H], R>)",
  '        : ["absent"])',
  '      : ["absent"])',
  "  : never;",
  'type Maybe<L> = L extends ["ok", infer T] ? ["maybe", T] : L;',
  'type Provided<L> = L extends ["ok" | "maybe", infer T] ? T : never;',
  "type ResultKeyOk<L, O, KT> = [L] extends [never] ? false",
  '  : ["bad"] extends L ? false',
  "  : O extends true",
  "    ? ([Provided<L>] extends [never] ? false : FitsRaw<Provided<L>, KT>)",
  '    : ([Exclude<L, ["ok", unknown]>] extends [never] ? FitsRaw<Provided<L>, KT> : false);',
  "type Gate<P extends readonly boolean[], C> = AllTrue<P[number]> extends true ? C : true;",
  "/** Exact true when a precondition fails (reported by its own check) or the condition holds. */",
  "export type Check<P extends readonly boolean[], C> = Is<Gate<P, C>>;",
  "export type Fits<S, T> = Is<FitsRaw<S, T>>;",
  "export type ActionVehicle<F, NeedResult extends boolean> = Is<ActionOk<F, NeedResult>>;",
  'export type QueryVehicle<Q, S extends "list" | "number"> = Is<QueryOk<Q, S>>;',
  "export type ViewKey<Q, K extends string> = Is<KeyOk<RowOf<Q>, K>>;",
  "export type ActionContract<F, A, R> = Is<[Params<F>] extends [A] ? ([Result<F>] extends [R] ? true : false) : false>;",
  "export type QueryContract<Q, A, R> = Is<[QueryArgs<Q>] extends [A] ? ([Result<Q>] extends [R] ? true : false) : false>;",
  // A vacuous parameter type accepts every described value, so the projection
  // it is checked against proves nothing: the arity check rejects it outright.
  "type QueryParamsOk<Q> = QueryArgs<Q> extends infer P",
  "  ? (P extends readonly [] ? true : P extends readonly unknown[] ? Supported<P[number]> : false)",
  "  : false;",
  "export type QueryArity<Q, N extends number> = Is<",
  "  QueryParamsOk<Q> extends true",
  "    ? (QueryArgs<Q> extends infer P",
  "      ? (P extends readonly unknown[]",
  '        ? (number extends P["length"] ? false',
  '          : Required<P>["length"] extends N ? (N extends Required<P>["length"] ? true : false) : false)',
  "        : false)",
  "      : false)",
  "    : false>;",
  "export type QueryArgFits<Q, I extends number, T> = Is<",
  "  QueryArgs<Q> extends infer P",
  "    ? (IndexKey<I> extends keyof P",
  "      ? (Supported<P[IndexKey<I> & keyof P]> extends true",
  "        ? ExactValue<T, P[IndexKey<I> & keyof P]>",
  "        : false)",
  "      : false)",
  "    : false>;",
  "export type Arg<F, I extends number, P extends readonly string[]> = ProjectPath<ArgRoot<F, I>, P>;",
  "export type ArgPath<F, I extends number, P extends readonly string[]> = Is<",
  "  ElementOk<Params<F>, I> extends true",
  "    ? (PathOk<ArgRoot<F, I>, P> extends true ? Supported<Arg<F, I, P>> : false)",
  "    : false>;",
  "export type KeyFits<Q, K extends string, T> = Is<ExactValue<T, KeyType<Q, K>>>;",
  "export type KnownField<Q, K extends string, N extends string> = Is<",
  "  N extends K ? false : N extends keyof RowOf<Q> ? true : false>;",
  "export type FieldFits<Q, N extends string, T> = Is<N extends keyof RowOf<Q> ? ExactValue<T, RowOf<Q>[N]> : false>;",
  "export type NumericField<Q, K extends string, N extends string> = Is<",
  "  N extends K ? false",
  "  : N extends keyof RowOf<Q> ? (Vacuous<RowOf<Q>[N]> extends true ? false : [RowOf<Q>[N]] extends [number] ? true : false)",
  "  : false>;",
  "export type InsertComplete<Q, K extends string, N extends string> = Is<",
  "  [Exclude<RequiredKeys<RowOf<Q>>, K | N>] extends [never] ? true : false>;",
  "export type ResultKey<F, Q, K extends string, P extends readonly string[], O extends boolean> = Is<",
  "  P extends readonly [] ? false : ResultKeyOk<Lookup<Result<F>, P>, O, KeyType<Q, K>>>;",
] as const;

function relativeSpecifier(fromPath: string, toPath: string): string {
  const relative = posix.relative(posix.dirname(fromPath), toPath);
  return relative.startsWith(".") ? relative : `./${relative}`;
}

function witnessToken(input: WitnessRenderInputV1, observe?: Observe): string {
  const identity = JSON.stringify([
    WITNESS_RENDERER_REVISION,
    input.path,
    input.componentTargets,
    input.optimisticTargets,
  ]);
  const digest = sha256Hex(`${input.path}\0${input.source}\0${identity}`);
  observe?.({
    kind: "witness-identity-hashed",
    bytes:
      Buffer.byteLength(input.path) +
      1 +
      Buffer.byteLength(input.source) +
      1 +
      Buffer.byteLength(identity),
  });
  const base = `__karst_witness_${digest.slice(0, 16)}`;
  const reserved = [
    input.source,
    input.path,
    input.helperDirectory,
    ...(input.reservedTexts ?? []),
  ];
  let token = base;
  for (let suffix = 1; reserved.some((value) => value.includes(token)); suffix += 1) {
    token = `${base}_${suffix}`;
  }
  return token;
}

function optimisticDiagnostic(
  target: OptimisticCheckTargetV1,
  check: WitnessCheckIdV1,
  tsCode: number,
  starts: readonly number[],
): VerdictDiagnostic {
  const context = target.diagnostic;
  const position = positionOf(starts, context.start);
  return Object.freeze({
    code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
    fault: "user",
    file: context.path,
    line: position.line,
    col: position.col,
    tsCode,
    message:
      `optimistic mapping refused: ${check.reason}` +
      `${check.field === undefined ? "" : ` (${check.field})`} at ${context.path}:${context.start}`,
    repair: Object.freeze({
      id: "fix-optimistic-mapping",
      params: Object.freeze({
        path: context.path,
        start: context.start,
        end: context.end,
        mapping: context.mapping,
        action: context.action,
        query: context.query,
        reason: check.reason,
        ...(check.field === undefined ? {} : { field: check.field }),
      }),
    }),
  });
}

/**
 * Render one document with its component and optimistic checks. Throws on
 * malformed targets (callers report a system fault); placement refusals are
 * returned as user diagnostics.
 */
export function renderWitnessDocumentV1(
  input: WitnessRenderInputV1,
  observe?: Observe,
): RenderedWitnessDocumentV1 {
  const { path, source } = input;
  const componentTargets = validateComponentResultTargetsV1(path, source, input.componentTargets);
  const optimisticTargets = validateOptimisticCheckTargetsV1(path, source, input.optimisticTargets);
  if (componentTargets.length === 0 && optimisticTargets.length === 0) {
    return Object.freeze({
      path,
      source,
      renderedSource: source,
      componentTargets,
      optimisticTargets,
      insertions: Object.freeze([]),
      ranges: Object.freeze([]),
      refusals: Object.freeze([]),
    });
  }
  const token = witnessToken({ ...input, componentTargets, optimisticTargets }, observe);
  // The helper is content-addressed by its own source, so it is the same file
  // for every document that needs the same vocabulary and does not churn when
  // a document is edited. The document token stays for in-document names.
  const helperSource = helperModule(componentTargets.length > 0, optimisticTargets.length > 0);
  const helperName = `__karst_witness_helper_${sha256Hex(helperSource).slice(0, 16)}`;
  const helperPath =
    input.helperDirectory === ""
      ? `${helperName}.ts`
      : `${input.helperDirectory.replace(/\/+$/u, "")}/${helperName}.ts`;
  const helperSpecifier = relativeSpecifier(path, helperPath.replace(/\.ts$/u, ".js"));
  const neutral = neutralizeNoCheckDirectives(path, source, observe);
  const parsed = ts.createSourceFile(path, neutral, ts.ScriptTarget.Latest, true, scriptKind(path));
  observe?.({ kind: "source-parsed", path, purpose: "component-result-witness" });
  const originalStarts = lineStarts(source);
  // Directive governance is a compiler-internal, line-keyed rule, so placement
  // reasons in compiler line numbering, not the language server's.
  const compilerStarts = lineStarts(neutral, true);
  const directiveLines = directiveEndLines(neutral, compilerStarts);
  const pending: PendingInsertion[] = [];
  let order = 0;

  // Component results: top-level function declarations, checked at end of file.
  if (componentTargets.length > 0) {
    const h = (name: string): string => `import(${JSON.stringify(helperSpecifier)}).${name}`;
    const segments: Segment[] = [];
    const separator =
      /(?:\r\n|[\n\r\u2028\u2029])$/u.test(source) || source.length === 0 ? "" : "\n";
    segments.push({ text: `${separator};`, owner: SCAFFOLD });
    componentTargets.forEach((target, index) => {
      if (componentDeclarationNameAt(parsed, target.declarationStart) !== target.name) {
        throw new Error("verdict: component target declaration join is missing");
      }
      segments.push({ text: "\n", owner: SCAFFOLD });
      segments.push({
        text: `0 as unknown as ${h("ComponentResult")}<ReturnType<typeof ${target.name}>>;`,
        owner: Object.freeze({ kind: "component", target: index }),
      });
    });
    segments.push({ text: "\n", owner: SCAFFOLD });
    pending.push({
      at: source.length,
      priority: Number.MAX_SAFE_INTEGER,
      order: order++,
      segments,
    });
  }

  // Optimistic checks: grouped by lexical placement.
  const refusals: VerdictDiagnostic[] = [];
  const statementGroups = new Map<number, { insertAt: number; targets: number[] }>();
  const arrowGroups = new Map<
    number,
    { arrow: ts.ArrowFunction; depth: number; targets: number[] }
  >();
  const identifiers = new Set<string>();
  const written = optimisticTargets.length === 0 ? new Set<string>() : writtenIdentifiers(parsed);
  const refuse = (target: OptimisticCheckTargetV1): void => {
    refusals.push(
      optimisticDiagnostic(target, { reason: "unsupported-template" }, 0, originalStarts),
    );
  };
  optimisticTargets.forEach((target, index) => {
    const references = target.kind === "view" ? [target.query] : [target.action, target.query];
    const site = nodeWithSpan(parsed, target.site.start, target.site.end);
    if (site === undefined) malformed(`target ${target.targetId} site does not name a source node`);
    const nodes: ts.Node[] = [site];
    let unstableReference = false;
    for (const reference of references) {
      const node = nodeWithSpan(parsed, reference.span.start, reference.span.end);
      if (node === undefined || !ts.isExpression(node)) {
        malformed(`target ${target.targetId} value reference does not name an expression`);
      }
      if (ts.isIdentifier(node)) identifiers.add(`${reference.span.start}:${reference.span.end}`);
      unstableReference ||= refersToWrittenIdentifier(node, written);
      nodes.push(node);
    }
    if (unstableReference) {
      refuse(target);
      return;
    }
    // Copying a directive into the witness would govern generated text, so a
    // reference that carries one is refused instead of captured.
    if (
      references.some((reference) =>
        ANY_DIRECTIVE.test(source.slice(reference.span.start, reference.span.end)),
      )
    ) {
      refuse(target);
      return;
    }
    const placement = placementOf(commonAncestor(nodes));
    if (placement.kind === "unsupported") {
      refuse(target);
    } else if (placement.kind === "statement") {
      const end = placement.statement.end;
      const lineEnd = physicalLineEnd(neutral, end);
      // Fail closed rather than move authored text or authored directive
      // governance: the block goes at the end of this line, and only when the
      // rest of the line is trivia and no directive ends on it.
      if (
        !triviaOnly(neutral.slice(end, lineEnd)) ||
        directiveLines.has(positionOf(compilerStarts, end).line)
      ) {
        refuse(target);
        return;
      }
      const group = statementGroups.get(lineEnd) ?? { insertAt: lineEnd, targets: [] };
      group.targets.push(index);
      statementGroups.set(lineEnd, group);
    } else {
      const bodyStart = placement.arrow.body.getStart(parsed);
      const firstLine = positionOf(compilerStarts, bodyStart).line;
      const lastLine = positionOf(compilerStarts, Math.max(placement.arrow.body.end - 1, 0)).line;
      // The projection writes into the authored lines of the body itself, so no
      // directive may govern any of them.
      for (let line = firstLine - 1; line <= lastLine; line += 1) {
        if (!directiveLines.has(line)) continue;
        refuse(target);
        return;
      }
      const group = arrowGroups.get(bodyStart) ?? {
        arrow: placement.arrow,
        depth: placement.depth,
        targets: [],
      };
      group.targets.push(index);
      arrowGroups.set(bodyStart, group);
    }
  });
  const witness = (targets: readonly number[], separator: "\n" | " "): WitnessWriter => {
    const writer = new WitnessWriter(separator);
    // A no-op first statement: placement already refuses a directive keyed to
    // this insertion, and this absorbs anything else keyed to the line.
    writer.line(";", SCAFFOLD);
    for (const index of targets) {
      renderOptimisticWitness(
        writer,
        optimisticTargets[index]!,
        index,
        token,
        helperSpecifier,
        neutral,
        identifiers,
      );
    }
    return writer;
  };
  for (const [insertAt, group] of [...statementGroups].sort(([left], [right]) => left - right)) {
    pending.push({
      at: insertAt,
      priority: 0,
      order: order++,
      segments: [{ text: "\n", owner: SCAFFOLD }, ...witness(group.targets, "\n").segments],
    });
  }
  for (const [start, group] of [...arrowGroups].sort(([left], [right]) => left - right)) {
    // One physical line: the authored text after the body keeps its line.
    const writer = witness(group.targets, " ");
    pending.push({
      at: start,
      priority: 0,
      order: order++,
      segments: [{ text: "{ return ", owner: SCAFFOLD }],
    });
    pending.push({
      at: group.arrow.body.end,
      // Deeper arrows close first; every arrow closing precedes a statement block at the same offset.
      priority: -group.depth,
      order: order++,
      segments: [
        { text: "; ", owner: SCAFFOLD },
        ...writer.segments,
        { text: " }", owner: SCAFFOLD },
      ],
    });
  }
  pending.sort(
    (left, right) =>
      left.at - right.at || left.priority - right.priority || left.order - right.order,
  );

  // Apply insertions against original coordinates.
  let rendered = "";
  let cursor = 0;
  const insertions: WitnessInsertionV1[] = [];
  const ranges: WitnessRangeV1[] = [];
  for (const insertion of pending) {
    rendered += neutral.slice(cursor, insertion.at);
    cursor = insertion.at;
    const renderedStart = rendered.length;
    for (const segment of insertion.segments) {
      const start = rendered.length;
      rendered += segment.text;
      const previous = ranges[ranges.length - 1];
      if (previous !== undefined && previous.end === start && previous.owner === segment.owner) {
        ranges[ranges.length - 1] = Object.freeze({ ...previous, end: rendered.length });
      } else {
        ranges.push(Object.freeze({ start, end: rendered.length, owner: segment.owner }));
      }
    }
    insertions.push(
      Object.freeze({
        originalOffset: insertion.at,
        renderedStart,
        renderedEnd: rendered.length,
      }),
    );
  }
  rendered += neutral.slice(cursor);
  return Object.freeze({
    path,
    source,
    renderedSource: rendered,
    token,
    helper: Object.freeze({ path: helperPath, source: helperSource }),
    componentTargets,
    optimisticTargets,
    insertions: Object.freeze(insertions),
    ranges: Object.freeze(ranges),
    refusals: Object.freeze(refusals),
  });
}

// ---------------------------------------------------------------------------
// Attribution.

function systemDiagnostic(message: string, tsCode: number): VerdictDiagnostic {
  return Object.freeze({
    code: "KST_TYPE_CHECKER_FAILED",
    fault: "system",
    tsCode,
    message,
    repair: Object.freeze({ id: "fix-verdict-lane-config", params: Object.freeze({ tsCode }) }),
  });
}

function componentDiagnostic(
  target: ComponentResultTarget,
  tsCode: number,
  starts: readonly number[],
): VerdictDiagnostic {
  const position = positionOf(starts, target.declarationStart);
  return Object.freeze({
    code: "KST_TYPE_ERROR",
    fault: "user",
    file: target.path,
    line: position.line,
    col: position.col,
    tsCode,
    message: 'Component result type is not assignable to import("solid-js").Element.',
    expected: 'import("solid-js").Element',
    repair: Object.freeze({ id: "resolve-type-error", params: Object.freeze({ tsCode }) }),
  });
}

function insertionAt(
  rendered: RenderedWitnessDocumentV1,
  offset: number,
): WitnessInsertionV1 | undefined {
  return rendered.insertions.find(
    (insertion) => insertion.renderedStart <= offset && offset < insertion.renderedEnd,
  );
}

function originalOffset(rendered: RenderedWitnessDocumentV1, offset: number): number {
  let shift = 0;
  for (const insertion of rendered.insertions) {
    if (insertion.renderedEnd > offset) break;
    shift += insertion.renderedEnd - insertion.renderedStart;
  }
  return offset - shift;
}

function rangeAt(rendered: RenderedWitnessDocumentV1, offset: number): WitnessRangeV1 {
  const range = rendered.ranges.find(
    (candidate) => candidate.start <= offset && offset < candidate.end,
  );
  if (range === undefined) throw new Error("verdict: generated witness range is not attributed");
  return range;
}

/**
 * Map compiler diagnostics on one rendered document (and its helper module)
 * back to authored coordinates, target refusals and system faults. Generated
 * failures are matched by range and code, never by message text.
 */
export function attributeRenderedWitnessDiagnosticsV1(
  rendered: RenderedWitnessDocumentV1,
  documentDiagnostics: readonly VerdictDiagnostic[],
  helperDiagnostics: readonly VerdictDiagnostic[] = [],
): VerdictDiagnostic[] {
  if (rendered.insertions.length === 0 && rendered.renderedSource === rendered.source) {
    return [
      ...documentDiagnostics,
      ...helperDiagnostics.map((diagnostic) =>
        systemDiagnostic("verdict: witness helper could not be constructed", diagnostic.tsCode),
      ),
      ...rendered.refusals,
    ];
  }
  // Both directions use the language server's numbering, which does not break
  // lines on U+2028/U+2029; compiler numbering would attribute failures to the
  // wrong check.
  const renderedStarts = lineStarts(rendered.renderedSource);
  const originalStarts = lineStarts(rendered.source);
  type Classified =
    | Readonly<{ kind: "authored"; diagnostic: VerdictDiagnostic; offset?: number }>
    | Readonly<{
        kind: "generated";
        diagnostic: VerdictDiagnostic;
        owner: WitnessRangeOwnerV1;
        offset: number;
      }>;
  const classified: Classified[] = documentDiagnostics.map((diagnostic) => {
    if (diagnostic.line === undefined || diagnostic.col === undefined)
      return { kind: "authored", diagnostic };
    const offset = offsetOf(
      renderedStarts,
      rendered.renderedSource.length,
      diagnostic.line,
      diagnostic.col,
    );
    if (insertionAt(rendered, offset) !== undefined) {
      return { kind: "generated", diagnostic, owner: rangeAt(rendered, offset).owner, offset };
    }
    const authored = originalOffset(rendered, offset);
    const position = positionOf(originalStarts, authored);
    return {
      kind: "authored",
      offset: authored,
      diagnostic: Object.freeze({ ...diagnostic, line: position.line, col: position.col }),
    };
  });
  const authoredOffsets = classified.flatMap((row) =>
    row.kind === "authored" && row.offset !== undefined ? [row.offset] : [],
  );
  const within = (span: OptimisticSourceSpanV1): boolean =>
    authoredOffsets.some((offset) => span.start <= offset && offset < span.end);
  // An authored diagnostic inside a target's value reference already refuses the candidate.
  const referenceFaulted = rendered.optimisticTargets.map((target) =>
    (target.kind === "view" ? [target.query] : [target.action, target.query]).some((reference) =>
      within(reference.span),
    ),
  );
  const emitted = new Set<string>();
  const output: VerdictDiagnostic[] = [];
  for (const row of classified) {
    if (row.kind === "authored") {
      output.push(row.diagnostic);
      continue;
    }
    const { diagnostic, owner } = row;
    const userCode = diagnostic.code === "KST_TYPE_ERROR";
    switch (owner.kind) {
      case "scaffold":
        output.push(
          systemDiagnostic(
            "verdict: generated witness scaffold produced a diagnostic",
            diagnostic.tsCode,
          ),
        );
        break;
      case "component": {
        if (!userCode || diagnostic.tsCode !== ASSERTION_FAILURE_CODE) {
          output.push(
            systemDiagnostic(
              "verdict: component result witness could not be evaluated",
              diagnostic.tsCode,
            ),
          );
          break;
        }
        const key = `component\0${owner.target}`;
        if (emitted.has(key)) break;
        emitted.add(key);
        output.push(
          componentDiagnostic(
            rendered.componentTargets[owner.target]!,
            diagnostic.tsCode,
            originalStarts,
          ),
        );
        break;
      }
      case "capture": {
        if (referenceFaulted[owner.target] === true) break;
        const check: WitnessCheckIdV1 = { reason: "unsupported-query-vehicle" };
        const key = `optimistic\0${owner.target}\0${check.reason}\0`;
        if (emitted.has(key)) break;
        emitted.add(key);
        output.push(
          optimisticDiagnostic(
            rendered.optimisticTargets[owner.target]!,
            check,
            diagnostic.tsCode,
            originalStarts,
          ),
        );
        break;
      }
      case "check": {
        if (!userCode || diagnostic.tsCode !== ASSERTION_FAILURE_CODE) {
          output.push(
            systemDiagnostic(
              "verdict: optimistic witness check could not be evaluated",
              diagnostic.tsCode,
            ),
          );
          break;
        }
        if (referenceFaulted[owner.target] === true) break;
        const key = `optimistic\0${owner.target}\0${owner.check.reason}\0${owner.check.field ?? ""}`;
        if (emitted.has(key)) break;
        emitted.add(key);
        output.push(
          optimisticDiagnostic(
            rendered.optimisticTargets[owner.target]!,
            owner.check,
            diagnostic.tsCode,
            originalStarts,
          ),
        );
        break;
      }
    }
  }
  for (const diagnostic of helperDiagnostics) {
    output.push(
      systemDiagnostic("verdict: witness helper could not be constructed", diagnostic.tsCode),
    );
  }
  output.push(...rendered.refusals);
  return output;
}
