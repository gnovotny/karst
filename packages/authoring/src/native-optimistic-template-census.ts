/** Closed source templates for native optimism. The census never evaluates authored code. */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  nativeNearestSpanOfV1,
  nativeTargetKeyV1,
  type NativeCallV1,
  type NativeFactsViewV1,
  type NormFile,
  type NormProject,
} from "@karst/nf-transform";
import {
  bindingPathV1,
  moduleBindingsV1,
  moduleStatements,
  nodeAtPath,
  routeImportBindingHopsV1,
  scopeChainAtV1,
  walkBindingsV1,
  type BindingV1,
  type NormNode,
  type ScopeOccurrenceCacheV1,
} from "@karst/nf-core";
import {
  Arrow,
  ArrayLit,
  ArrayPattern,
  AsExpr,
  Block,
  BoolLit,
  Call,
  ChainCall,
  ChainIndex,
  ChainMember,
  CoreActionDecl,
  Ident,
  ImportDecl,
  Index,
  Member,
  NonNull,
  NullLit,
  NumLit,
  ObjectLit,
  ObjectPattern,
  OptionalChain,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  Prop,
  RestElement,
  RouterActionDeclaration,
  RouterDeclaration,
  Spread,
  StrLit,
  Unary,
  VarDecl,
} from "@karst/nf-core/nodes";
import type {
  OptimisticCheckTargetV1,
  OptimisticDeclaredContractV1,
  OptimisticDiagnosticContextV1,
  OptimisticMappingReasonV1,
  OptimisticMappingRepairParamsV1,
  OptimisticPredictionV1,
  OptimisticSourceSpanV1,
  OptimisticTermV1,
  OptimisticTransportTypeV1,
  OptimisticValueReferenceV1,
} from "@karst/ts-checker";
import type {
  NativeOptimisticPrediction,
  NativeOptimisticTerm,
  NativeServerReferenceRecord,
  OptimisticMappingV1,
} from "@karst/atlas";
import type { TransportValueContract } from "@karst/server-operation";

import type { RouterActionRoot } from "./native-router-action-census";
import type { NativeRouterActionRootProjection } from "./native-router-actions";
import type {
  NativeQueryServerReferenceAuthority,
  NativeRouterQueryCensus,
} from "./native-router-query-census";
import type { NativeSourceLocation } from "./native-compile-provenance";
import type { ServerOperationArtifactRow } from "./server-operation-derive";

/**
 * The structural census's own producer narrowing of the owning KST_OPTIMISTIC_MAPPING_UNSUPPORTED reason
 * set in `docs/specs/diagnostics.md`. `incomplete-insert` and `field-type` are
 * decided by the compiler witness, never here. This narrows the owner's union;
 * it is not a second contract, and `OptimisticMappingRepairParamsV1` stays the
 * one repair-params type every emitter uses.
 */
export type NativeOptimisticMappingReason = Extract<
  OptimisticMappingReasonV1,
  | "unsupported-template"
  | "unsupported-operation"
  | "unsupported-query-vehicle"
  | "duplicate-mapping"
  | "invalid-argument-projection"
  | "invalid-result-key"
  | "invalid-view-key"
  | "key-edit"
>;

/**
 * `withOptimism` on an immediate server function. A failed attempt rolls an optimistic update back,
 * but an immediate function's kept writes stand and are visible before it settles.
 */
export class NativeOptimisticImmediateError extends Error {
  readonly code = "KST_OPTIMISM_ON_IMMEDIATE_SERVER_FUNCTION" as const;
  readonly fault = "user" as const;
  readonly repair: Readonly<{
    id: "remove-optimism-or-use-transaction";
    params: Readonly<NativeSourceLocation & { mapping: string }>;
  }>;

  constructor(location: NativeSourceLocation, mapping: string) {
    super(
      `KST_OPTIMISM_ON_IMMEDIATE_SERVER_FUNCTION: withOptimism on an immediate server function at ${location.path}:${location.start}`,
    );
    this.name = "NativeOptimisticImmediateError";
    this.repair = Object.freeze({
      id: "remove-optimism-or-use-transaction",
      params: Object.freeze({ ...location, mapping }),
    });
  }
}

export class NativeOptimisticMappingError extends Error {
  readonly code = "KST_OPTIMISTIC_MAPPING_UNSUPPORTED" as const;
  readonly fault = "user" as const;
  readonly params: OptimisticMappingRepairParamsV1;
  readonly repair: Readonly<{
    id: "fix-optimistic-mapping";
    params: OptimisticMappingRepairParamsV1;
  }>;

  constructor(
    reason: NativeOptimisticMappingReason,
    location: NativeSourceLocation,
    mapping: string,
    action: string,
    query: string,
    field?: string,
  ) {
    super(
      `KST_OPTIMISTIC_MAPPING_UNSUPPORTED: optimistic mapping refused: ${reason} at ${location.path}:${location.start}`,
    );
    this.name = "NativeOptimisticMappingError";
    this.params = Object.freeze({
      ...location,
      mapping,
      action,
      query,
      reason,
      ...(field === undefined ? {} : { field }),
    });
    this.repair = Object.freeze({ id: "fix-optimistic-mapping", params: this.params });
  }
}

export interface DeriveNativeOptimisticMappingsInput {
  /** The native-fact view over `project`'s NF. */
  readonly view: NativeFactsViewV1;
  readonly project: NormProject;
  readonly actionRoots: readonly RouterActionRoot[];
  readonly actionProjections: readonly NativeRouterActionRootProjection[];
  readonly queryCensus: NativeRouterQueryCensus;
  readonly queryAuthorities: readonly NativeQueryServerReferenceAuthority[];
  readonly serverReferences: readonly NativeServerReferenceRecord[];
  readonly serverOperations: readonly ServerOperationArtifactRow[];
}

type TemplateContext = {
  readonly location: NativeSourceLocation;
  readonly mapping: string;
  readonly action: string;
  readonly query: string;
};
type Occurrence = readonly number[];
type Path = Readonly<{ index: number; path: readonly string[] }>;
type StructuralResult<T> =
  | Readonly<{ kind: "parsed"; value: T }>
  | Readonly<{
      kind: "refused";
      reason: NativeOptimisticMappingReason;
      field?: string;
    }>;
/** A template value expression, looked through `as`/`!`, at its occurrence in the module. */
type SourceReference = Readonly<{ kind: "identifier" | "call" | "other"; occurrence: Occurrence }>;
type PredictionSyntax = Readonly<{
  number: StructuralResult<NativeOptimisticPrediction>;
  list: StructuralResult<NativeOptimisticPrediction>;
  keys: readonly (readonly [string, StructuralResult<NativeOptimisticPrediction>])[];
}>;
type UpdateSyntax = Readonly<{
  occurrence: Occurrence;
  outerRefusal?: true;
  fields: StructuralResult<
    Readonly<{
      query: SourceReference;
      arguments: StructuralResult<readonly NativeOptimisticTerm[]>;
      predictions: StructuralResult<readonly PredictionSyntax[]>;
    }>
  >;
}>;
/**
 * A `createOptimisticView` call, or a `withOptimism` mapping: the call, or the Router action
 * declaration a `const` wrapper lowers into (then the occurrence is the declaration's).
 */
type OptimisticCallSyntax =
  | Readonly<{
      kind: "view";
      occurrence: Occurrence;
      query?: SourceReference;
      shape: StructuralResult<OptimisticMappingV1["view"]>;
    }>
  | Readonly<{
      kind: "mapping";
      occurrence: Occurrence;
      action?: SourceReference;
      updates: StructuralResult<readonly UpdateSyntax[]>;
    }>
  | Readonly<{
      /** Any other reference to `createOptimisticView`/`withOptimism`: refused, never silently skipped. */
      kind: "reference";
      occurrence: Occurrence;
    }>;

/** A structural refusal inside a template; the census binds its location and identities. */
class TemplateRefusal {
  constructor(
    readonly reason: NativeOptimisticMappingReason,
    readonly field?: string,
  ) {}
}

function fail(reason: NativeOptimisticMappingReason, field?: string): never {
  throw new TemplateRefusal(reason, field);
}
function structural<T>(run: () => T): StructuralResult<T> {
  try {
    return Object.freeze({ kind: "parsed", value: run() });
  } catch (error) {
    if (!(error instanceof TemplateRefusal)) throw error;
    return Object.freeze({
      kind: "refused",
      reason: error.reason,
      ...(error.field === undefined ? {} : { field: error.field }),
    });
  }
}
function structuralValue<T>(result: StructuralResult<T>, context: TemplateContext): T {
  if (result.kind === "refused") refuse(context, result.reason, result.field);
  return result.value;
}
function refuse(
  context: TemplateContext,
  reason: NativeOptimisticMappingReason,
  field?: string,
): never {
  throw new NativeOptimisticMappingError(
    reason,
    context.location,
    context.mapping,
    context.action,
    context.query,
    field,
  );
}

/** `root.<occurrence>`, the occurrence-path spelling of provenance rows. */
function occurrencePath(occurrence: Occurrence): string {
  return ["root", ...occurrence].join(".");
}
/** A site identity from keys: module path and occurrence. */
function siteId(path: string, occurrence: Occurrence): string {
  return `${path}:${occurrencePath(occurrence)}`;
}

/** `node` with `as` and `!` looked through, and its occurrence. */
function peel(
  node: NormNode,
  occurrence: Occurrence,
): Readonly<{ node: NormNode; occurrence: Occurrence }> {
  let current = node;
  let at = occurrence;
  while (AsExpr.is(current) || NonNull.is(current)) {
    at = [...at, AsExpr.slots.operand];
    current = AsExpr.is(current) ? AsExpr.operand(current) : NonNull.operand(current);
  }
  return { node: current, occurrence: at };
}
function unwrap(node: NormNode): NormNode {
  return peel(node, []).node;
}
type Field = Readonly<{ node: NormNode; occurrence: Occurrence }>;
/** Object literal fields with their occurrences; anything but unique plain keyed properties refuses. */
function fieldsAt(node: NormNode, occurrence: Occurrence): Map<string, Field> {
  const { node: value, occurrence: at } = peel(node, occurrence);
  if (!ObjectLit.is(value)) fail("unsupported-template");
  const fields = new Map<string, Field>();
  ObjectLit.properties(value).forEach((property, index) => {
    if (!Prop.is(property)) fail("unsupported-template");
    const key = Prop.key(property);
    if (key.length === 0 || fields.has(key)) fail("unsupported-template");
    fields.set(key, { node: Prop.value(property), occurrence: [...at, index, Prop.slots.value] });
  });
  return fields;
}
function fieldsOf(node: NormNode): Map<string, NormNode> {
  return new Map([...fieldsAt(node, [])].map(([key, field]) => [key, field.node]));
}
function only(
  fields: ReadonlyMap<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): void {
  if (
    required.some((key) => !fields.has(key)) ||
    [...fields.keys()].some((key) => !required.includes(key) && !optional.includes(key))
  ) {
    fail("unsupported-operation");
  }
}
function literal(node: NormNode): string | number | boolean | null | undefined {
  const value = unwrap(node);
  if (StrLit.is(value)) return StrLit.value(value);
  if (NumLit.is(value)) return Number(NumLit.value(value));
  if (BoolLit.is(value)) return BoolLit.value(value) === "true";
  if (NullLit.is(value)) return null;
  if (Unary.is(value) && Unary.op(value) === "-") {
    const operand: NormNode = Unary.operand(value);
    if (NumLit.is(operand)) return -Number(NumLit.value(operand));
  }
  return undefined;
}
/** A static property path; `base` is undefined when a segment is not static (never a binding). */
function propertyPath(node: NormNode): {
  base: NormNode | undefined;
  path: string[];
  optional: boolean;
} {
  const path: string[] = [];
  let current = unwrap(node);
  let optional = false;
  for (;;) {
    if (Member.is(current)) {
      path.unshift(Member.name(current));
      current = unwrap(Member.object(current));
    } else if (Index.is(current)) {
      const segment = literal(Index.index(current));
      if (typeof segment !== "string" || segment.length === 0)
        return { base: undefined, path, optional };
      path.unshift(segment);
      current = unwrap(Index.object(current));
    } else if (OptionalChain.is(current)) {
      const segments: readonly NormNode[] = OptionalChain.segments(current);
      for (let index = segments.length - 1; index >= 0; index -= 1) {
        const segment = segments[index]!;
        let name: unknown;
        if (ChainMember.is(segment)) {
          optional ||= ChainMember.mode(segment) === "optional";
          name = ChainMember.name(segment);
        } else if (ChainIndex.is(segment)) {
          optional ||= ChainIndex.mode(segment) === "optional";
          name = literal(ChainIndex.index(segment));
        }
        if (typeof name !== "string" || name.length === 0)
          return { base: undefined, path, optional };
        path.unshift(name);
      }
      current = unwrap(OptionalChain.base(current));
    } else {
      return { base: current, path, optional };
    }
  }
}
function parameterPaths(target: NormNode, base: Path, output: Map<string, Path>): void {
  if (Ident.is(target)) {
    output.set(Ident.name(target), base);
    return;
  }
  if (ArrayPattern.is(target)) {
    ArrayPattern.elements(target).forEach((element: NormNode, index) => {
      if (element.kind === "Missing") return;
      if (RestElement.is(element) || PatternDefault.is(element)) fail("unsupported-template");
      parameterPaths(element, { index: base.index, path: [...base.path, String(index)] }, output);
    });
    return;
  }
  if (!ObjectPattern.is(target)) fail("unsupported-template");
  for (const property of ObjectPattern.properties(target) as readonly NormNode[]) {
    if (!PatternProp.is(property) || PatternProp.default(property) !== undefined)
      fail("unsupported-template");
    parameterPaths(
      PatternProp.target(property),
      { index: base.index, path: [...base.path, PatternProp.key(property)] },
      output,
    );
  }
}
/** The sole parameter and expression body of a non-async arrow without a default or rest parameter. */
function arrowParts(
  node: NormNode,
  reason: NativeOptimisticMappingReason,
): { parameter: NormNode; body: NormNode } {
  const value = unwrap(node);
  if (!Arrow.is(value) || Arrow.async(value)) fail(reason);
  const params: readonly NormNode[] = ParamList.params(Arrow.params(value));
  const body: NormNode = Arrow.body(value);
  if (params.length !== 1 || Block.is(body)) fail(reason);
  const parameter = params[0]!;
  if (
    Param.is(parameter)
      ? Param.default(parameter) !== undefined
      : !PatternParam.is(parameter) ||
        PatternParam.default(parameter) !== undefined ||
        RestElement.is(PatternParam.pattern(parameter))
  )
    fail(reason);
  return { parameter, body };
}
function arrow(node: NormNode): { body: NormNode; bindings: Map<string, Path> } {
  const { parameter, body } = arrowParts(node, "unsupported-template");
  const bindings = new Map<string, Path>();
  // The callback receives the action's argument tuple as its sole parameter.
  const pattern: NormNode | undefined = PatternParam.is(parameter)
    ? PatternParam.pattern(parameter)
    : undefined;
  if (Param.is(parameter)) {
    bindings.set(Param.name(parameter), { index: -1, path: [] });
  } else if (pattern !== undefined && ArrayPattern.is(pattern)) {
    parameterPaths(pattern, { index: -1, path: [] }, bindings);
    for (const [name, path] of bindings) {
      const [index, ...rest] = path.path;
      if (index === undefined || !/^(0|[1-9][0-9]*)$/u.test(index)) fail("unsupported-template");
      bindings.set(name, { index: Number(index), path: rest });
    }
  } else fail("unsupported-template");
  return { body, bindings };
}
function term(node: NormNode, bindings: Map<string, Path>, depth = 0): NativeOptimisticTerm {
  if (depth > 16) fail("unsupported-template");
  const value = unwrap(node);
  const scalar = literal(value);
  if (scalar !== undefined) {
    if (typeof scalar === "number" && !Number.isFinite(scalar)) fail("unsupported-template");
    return Object.freeze({ kind: "literal", value: scalar });
  }
  if (ArrayLit.is(value)) {
    const items: readonly NormNode[] = ArrayLit.elements(value);
    if (items.some((item) => Spread.is(item))) fail("unsupported-template");
    return Object.freeze({
      kind: "array",
      items: Object.freeze(items.map((item) => term(item, bindings, depth + 1))),
    });
  }
  if (ObjectLit.is(value)) {
    const fields: Record<string, NativeOptimisticTerm> = Object.create(null);
    for (const [key, entry] of fieldsOf(value)) fields[key] = term(entry, bindings, depth + 1);
    return Object.freeze({ kind: "record", fields: Object.freeze(fields) });
  }
  const projection = propertyPath(value);
  if (projection.optional || projection.base === undefined || !Ident.is(projection.base))
    fail("unsupported-template");
  const binding = bindings.get(Ident.name(projection.base));
  if (binding === undefined) fail("unsupported-template");
  let index = binding.index;
  const path = [...binding.path, ...projection.path];
  if (index === -1) {
    const head = path.shift();
    if (head === undefined || !/^(0|[1-9][0-9]*)$/u.test(head)) fail("invalid-argument-projection");
    index = Number(head);
  }
  return Object.freeze({ kind: "argument", index, path: Object.freeze(path) });
}
function termArray(node: NormNode, bindings: Map<string, Path>): readonly NativeOptimisticTerm[] {
  const parsed = term(node, bindings);
  if (parsed.kind !== "array") fail("unsupported-template");
  return parsed.items;
}

/** Per-source optimistic check roster. Every census source has one entry, including an empty one. */
export interface NativeOptimisticSourceTargetsV1 {
  readonly path: string;
  readonly targets: readonly OptimisticCheckTargetV1[];
}

/**
 * Structural optimistic census: candidate mappings plus the view/mapping check targets the retained
 * checker pass must prove. `targets` is sorted by path; within a path, by `site.start` then `targetId`.
 */
export interface NativeOptimisticCandidatesV1 {
  readonly mappings: readonly OptimisticMappingV1[];
  readonly targets: readonly NativeOptimisticSourceTargetsV1[];
  /**
   * The modules the census read, sorted: those holding an optimistic site and each module a
   * vehicle path visited (aliases, imports, re-export hops, the declaring module). Its mappings and
   * targets are a function of these modules' NF.
   */
  readonly readPaths: readonly string[];
}

type ResolvedQuery = Readonly<{
  id: string;
  siteId: string;
  reference: NativeServerReferenceRecord;
  operation: ServerOperationArtifactRow;
}>;

function referencedOperation(
  input: DeriveNativeOptimisticMappingsInput,
  transport: "operation" | "query",
  serverReferenceId: string,
):
  | Readonly<{ reference: NativeServerReferenceRecord; operation: ServerOperationArtifactRow }>
  | undefined {
  const reference = input.serverReferences.find(
    (row) => row.transport === transport && row.serverReferenceId === serverReferenceId,
  );
  const operation =
    reference &&
    input.serverOperations.find(
      (row) =>
        row.callableId === reference.callableId &&
        row.declarationId === reference.declarationId &&
        row.operationVersion === reference.callableVersion,
    );
  return reference && operation && { reference, operation };
}

/** A keyed view proposes a list; the unkeyed overload proposes a number. The checker proves the shape. */
function proposedView(options: NormNode | undefined): OptimisticMappingV1["view"] {
  const key = options === undefined ? undefined : fieldsOf(options).get("key");
  if (key === undefined) return Object.freeze({ kind: "number" });
  const name = literal(key);
  if (typeof name !== "string" || name.length === 0) fail("invalid-view-key");
  return Object.freeze({ kind: "list", key: name });
}

/** Result key callback: one plain identifier parameter projecting a non-empty property path. */
function structuralResultKey(node: NormNode): { path: readonly string[]; optional: boolean } {
  const { parameter, body } = arrowParts(node, "invalid-result-key");
  if (!Param.is(parameter)) fail("invalid-result-key");
  const projection = propertyPath(body);
  if (
    projection.base === undefined ||
    !Ident.is(projection.base) ||
    Ident.name(projection.base) !== Param.name(parameter) ||
    projection.path.length === 0
  ) {
    fail("invalid-result-key");
  }
  return Object.freeze({ path: Object.freeze(projection.path), optional: projection.optional });
}

/** Closed prediction grammar with structural key-edit rules; field and value types are checker targets. */
function structuralPrediction(
  node: NormNode,
  bindings: Map<string, Path>,
  view: OptimisticMappingV1["view"],
): NativeOptimisticPrediction {
  const fields = fieldsOf(node);
  const op = fields.get("op") && literal(fields.get("op")!);
  const terms = (
    entries: Map<string, NormNode>,
  ): Readonly<Record<string, NativeOptimisticTerm>> => {
    const values: Record<string, NativeOptimisticTerm> = Object.create(null);
    for (const [name, value] of entries) values[name] = term(value, bindings);
    return Object.freeze(values);
  };
  if (op === "set") {
    only(fields, ["op", "key", "fields"], []);
    if (view.kind !== "list") fail("unsupported-operation");
    const key = term(fields.get("key")!, bindings);
    const changed = fieldsOf(fields.get("fields")!);
    if (changed.has(view.key)) fail("key-edit", view.key);
    return Object.freeze({ op, key, fields: terms(changed) });
  }
  if (op === "add") {
    only(fields, ["op", "by"], ["key", "field"]);
    const by = term(fields.get("by")!, bindings);
    if (view.kind === "number" && fields.size === 2) return Object.freeze({ op, by });
    if (view.kind !== "list" || !fields.has("key") || !fields.has("field"))
      fail("unsupported-operation");
    const field = literal(fields.get("field")!);
    if (typeof field !== "string" || field === view.key) fail("key-edit", String(field));
    const key = term(fields.get("key")!, bindings);
    return Object.freeze({ op, by, key, field });
  }
  if (op === "remove") {
    only(fields, ["op", "key"], []);
    if (view.kind !== "list") fail("unsupported-operation");
    return Object.freeze({ op, key: term(fields.get("key")!, bindings) });
  }
  if (op === "insert") {
    only(fields, ["op", "row", "resultKey"], []);
    if (view.kind !== "list") fail("unsupported-operation");
    const row = fieldsOf(fields.get("row")!);
    if (row.has(view.key)) fail("key-edit", view.key);
    const values = terms(row);
    return Object.freeze({
      op,
      row: values,
      resultKey: structuralResultKey(fields.get("resultKey")!),
    });
  }
  fail("unsupported-operation");
}

/** Declared transport as a checker constraint; generic canonical or form transport yields none. */
function declaredTransport(value: TransportValueContract): OptimisticTransportTypeV1 | undefined {
  switch (value.kind) {
    case "canonical":
    case "server-function-argument":
    case "form-data":
    case "url-search-params":
    case "date":
      return undefined;
    case "null":
    case "boolean":
    case "number":
    case "string":
      return Object.freeze({ kind: value.kind });
    case "literal":
      return Object.freeze({ kind: "literal", value: value.value });
    case "array": {
      const element = declaredTransport(value.element);
      return element && Object.freeze({ kind: "array", element });
    }
    case "tuple": {
      const elements = declaredTransports(value.elements);
      return elements && Object.freeze({ kind: "tuple", elements });
    }
    case "union": {
      const variants = declaredTransports(value.variants);
      return variants && Object.freeze({ kind: "union", variants });
    }
    case "object": {
      const fields: Record<string, OptimisticTransportTypeV1> = Object.create(null);
      for (const [name, field] of Object.entries(value.fields)) {
        const converted = declaredTransport(field);
        if (converted === undefined) return undefined;
        fields[name] = converted;
      }
      return Object.freeze({
        kind: "object",
        fields: Object.freeze(fields),
        ...(value.optional === undefined ? {} : { optional: Object.freeze([...value.optional]) }),
      });
    }
  }
}
function declaredTransports(
  values: readonly TransportValueContract[],
): readonly OptimisticTransportTypeV1[] | undefined {
  const converted = values.map(declaredTransport);
  return converted.every((value) => value !== undefined)
    ? Object.freeze(converted as OptimisticTransportTypeV1[])
    : undefined;
}
function declaredContract(
  operation: ServerOperationArtifactRow,
): OptimisticDeclaredContractV1 | undefined {
  // A rest tail declares no fixed argument tuple.
  if (operation.contract.args.rest !== undefined) return undefined;
  const args = declaredTransports(operation.contract.args.elements);
  const result = declaredTransport(operation.contract.result);
  return args && result && Object.freeze({ args, result });
}

function spanOf(location: NativeSourceLocation): OptimisticSourceSpanV1 {
  return Object.freeze({ start: location.start, end: location.end });
}
function diagnosticOf(context: TemplateContext): OptimisticDiagnosticContextV1 {
  return Object.freeze({
    ...context.location,
    mapping: context.mapping,
    action: context.action,
    query: context.query,
  });
}
function checkedTerms(terms: readonly NativeOptimisticTerm[]): readonly OptimisticTermV1[] {
  return terms;
}
function checkedPredictions(
  predictions: readonly NativeOptimisticPrediction[],
): readonly OptimisticPredictionV1[] {
  return predictions;
}

function sourceReference(node: NormNode, occurrence: Occurrence): SourceReference {
  const value = peel(node, occurrence);
  return Object.freeze({
    kind: Ident.is(value.node) ? "identifier" : Call.is(value.node) ? "call" : "other",
    occurrence: Object.freeze([...value.occurrence]),
  });
}
function predictionSyntax(node: NormNode, bindings: Map<string, Path>): PredictionSyntax {
  const keys = structural(() => {
    const fields = fieldsOf(node);
    const op = fields.get("op") && literal(fields.get("op")!);
    if (op === "set" && fields.has("fields")) return [...fieldsOf(fields.get("fields")!).keys()];
    if (op === "insert" && fields.has("row")) return [...fieldsOf(fields.get("row")!).keys()];
    const field = op === "add" && fields.has("field") ? literal(fields.get("field")!) : undefined;
    return typeof field === "string" ? [field] : [];
  });
  const keyNames = keys.kind === "parsed" ? keys.value : [];
  let genericKey = "";
  while (keyNames.includes(genericKey)) genericKey += "\0";
  const list = structural(() =>
    structuralPrediction(node, bindings, { kind: "list", key: genericKey }),
  );
  return Object.freeze({
    number: structural(() => structuralPrediction(node, bindings, { kind: "number" })),
    list,
    keys: Object.freeze(
      keyNames.flatMap((key) => {
        const result = structural(() =>
          structuralPrediction(node, bindings, { kind: "list", key }),
        );
        return result.kind === "refused" ? [Object.freeze([key, result] as const)] : [];
      }),
    ),
  });
}
function bindPrediction(
  saved: PredictionSyntax,
  view: OptimisticMappingV1["view"],
  context: TemplateContext,
): NativeOptimisticPrediction {
  return structuralValue(
    view.kind === "number"
      ? saved.number
      : (saved.keys.find(([key]) => key === view.key)?.[1] ?? saved.list),
    context,
  );
}

/** The `withOptimism` options template at `optionsAt` (absent: refused). */
function mappingUpdates(
  options: NormNode | undefined,
  optionsAt: Occurrence,
): StructuralResult<readonly UpdateSyntax[]> {
  return structural(() => {
    if (options === undefined) fail("unsupported-template");
    const fields = fieldsAt(options, optionsAt);
    only(fields, ["updates"], []);
    const field = fields.get("updates")!;
    const { node: updates, occurrence: updatesAt } = peel(field.node, field.occurrence);
    const elements: readonly NormNode[] = ArrayLit.is(updates) ? ArrayLit.elements(updates) : [];
    if (elements.length === 0) fail("unsupported-template");
    return Object.freeze(
      elements.map((update, index): UpdateSyntax => {
        const occurrence = Object.freeze([...updatesAt, index]);
        return Object.freeze({
          occurrence,
          ...(Spread.is(update) ? { outerRefusal: true as const } : {}),
          fields: structural(() => {
            if (Spread.is(update)) fail("unsupported-template");
            const entries = fieldsAt(update, occurrence);
            only(entries, ["query", "args", "predict"], []);
            const query = entries.get("query")!;
            return Object.freeze({
              query: sourceReference(query.node, query.occurrence),
              arguments: structural(() => {
                const parsed = arrow(entries.get("args")!.node);
                return termArray(parsed.body, parsed.bindings);
              }),
              predictions: structural(() => {
                const parsed = arrow(entries.get("predict")!.node);
                const output = unwrap(parsed.body);
                const items: readonly NormNode[] = ArrayLit.is(output)
                  ? ArrayLit.elements(output)
                  : [];
                if (!ArrayLit.is(output) || items.some((item) => Spread.is(item)))
                  fail("unsupported-template");
                return Object.freeze(items.map((item) => predictionSyntax(item, parsed.bindings)));
              }),
            });
          }),
        });
      }),
    );
  });
}

const REACTIVE_DATA = "karst/reactive-data";

/** The `karst/reactive-data` export a binding imports directly, if any. */
function reactiveDataExport(binding: BindingV1 | undefined): string | undefined {
  if (binding?.kind !== "import" || binding.import === undefined) return undefined;
  const { target, imported } = binding.import;
  return target.kind === "package" && target.target === REACTIVE_DATA ? imported : undefined;
}

function optimisticExport(
  binding: BindingV1 | undefined,
): "createOptimisticView" | "withOptimism" | undefined {
  const exported = reactiveDataExport(binding);
  return exported === "createOptimisticView" || exported === "withOptimism" ? exported : undefined;
}

/**
 * Whether a module holds an optimistic view, mapping or reference: an input of the census, so of
 * the compile witness's mappings and the checker's optimistic targets.
 */
export function holdsOptimisticSyntaxV1(module: NormNode): boolean {
  return optimisticSyntaxOf(module).length > 0;
}

const NO_CALLS: readonly OptimisticCallSyntax[] = Object.freeze([]);
const OPTIMISTIC_SYNTAX = new WeakMap<NormNode, readonly OptimisticCallSyntax[]>();

/**
 * The closed optimistic templates of one module in document order: a pure function of its NF,
 * derived once per module object. Only a module importing `karst/reactive-data` has any.
 */
function optimisticSyntaxOf(module: NormNode): readonly OptimisticCallSyntax[] {
  const cached = OPTIMISTIC_SYNTAX.get(module);
  if (cached !== undefined) return cached;
  const calls: OptimisticCallSyntax[] = [];
  if (
    moduleStatements(module).some(
      (statement) =>
        ImportDecl.is(statement) &&
        ImportDecl.targetKind(statement) === "package" &&
        ImportDecl.target(statement) === REACTIVE_DATA,
    )
  ) {
    const callees = new Set<string>();
    walkBindingsV1(module, (visited, at, chain) => {
      const node = visited as NormNode;
      const occurrence = Object.freeze([...at]);
      if (RouterActionDeclaration.is(node)) {
        const handle = RouterActionDeclaration.optimismHandle(node);
        if (handle === undefined || reactiveDataExport(chain.lookup(handle)) !== "withOptimism")
          return;
        calls.push(
          Object.freeze({
            kind: "mapping",
            occurrence,
            action: Object.freeze({
              kind: "call",
              occurrence: Object.freeze([...occurrence, RouterActionDeclaration.slots.call]),
            }),
            updates: mappingUpdates(RouterActionDeclaration.options(node), [
              ...occurrence,
              RouterActionDeclaration.slots.options,
            ]),
          }),
        );
        return;
      }
      if (Ident.is(node)) {
        // A callee matched below is consumed there; any other value reference is refused.
        if (
          !callees.has(occurrence.join(".")) &&
          optimisticExport(chain.lookup(Ident.name(node))) !== undefined
        ) {
          calls.push(Object.freeze({ kind: "reference", occurrence }));
        }
        return;
      }
      // `f(...)`, or `f(...)` heading an optional chain (`f(...)?.x`, `f(...)()?.y`), which NF
      // lowers to a chain whose base is `f` and whose first segment is the call.
      let callee: Readonly<{ node: NormNode; occurrence: Occurrence }>;
      let callAt: Occurrence;
      let argsAt: Occurrence;
      let args: readonly NormNode[];
      let argSlot: (index: number) => number;
      if (Call.is(node)) {
        callee = peel(Call.callee(node), [...occurrence, Call.slots.callee]);
        callAt = occurrence;
        argsAt = occurrence;
        args = Call.args(node);
        argSlot = (index) => Call.argSlot(node, index);
      } else if (OptionalChain.is(node) && OptionalChain.segmentCount(node) > 0) {
        const segment = OptionalChain.segment(node, 0);
        if (!ChainCall.is(segment)) return;
        callee = peel(OptionalChain.base(node), [...occurrence, OptionalChain.slots.base]);
        argsAt = Object.freeze([...occurrence, 1]);
        // As the view's call rows: a chain that is the one call is keyed by the chain itself.
        callAt = OptionalChain.segmentCount(node) === 1 ? occurrence : argsAt;
        args = ChainCall.args(segment);
        argSlot = (index) => ChainCall.argSlot(segment, index);
      } else return;
      if (!Ident.is(callee.node)) return;
      const exported = optimisticExport(chain.lookup(Ident.name(callee.node)));
      if (exported === undefined) return;
      callees.add(callee.occurrence.join("."));
      const first =
        args[0] === undefined ? undefined : sourceReference(args[0], [...argsAt, argSlot(0)]);
      if (exported === "createOptimisticView") {
        calls.push(
          Object.freeze({
            kind: "view",
            occurrence: callAt,
            ...(first === undefined ? {} : { query: first }),
            shape: structural(() => proposedView(args[2])),
          }),
        );
      } else {
        calls.push(
          Object.freeze({
            kind: "mapping",
            occurrence: callAt,
            ...(first === undefined ? {} : { action: first }),
            updates: mappingUpdates(args[1], [...argsAt, argSlot(1)]),
          }),
        );
      }
    });
  }
  const syntax = calls.length === 0 ? NO_CALLS : Object.freeze(calls);
  OPTIMISTIC_SYNTAX.set(module, syntax);
  return syntax;
}

/**
 * The call a template value names: the call itself, or the Router (or core action) declaration
 * call an identifier reaches through `const` aliases (looked through `as`/`!`), imports and
 * re-export hops. `replaced`: a `const` on that path has a type annotation or an `as` initializer,
 * which can add overloads or erase the native signature `Parameters`/`ReturnType` observe. Casts at
 * the use itself are stripped by the witness and do not count. Declaration inspection, not another
 * type resolver.
 */
type Vehicle = Readonly<{ path: string; call: Occurrence; replaced: boolean }>;

function vehicleOf(
  view: Pick<NativeFactsViewV1, "moduleAt">,
  scopes: ScopeOccurrenceCacheV1,
  path: string,
  reference: SourceReference | undefined,
): Vehicle | undefined {
  if (reference?.kind === "call") return { path, call: reference.occurrence, replaced: false };
  if (reference?.kind !== "identifier") return undefined;
  const seen = new Set<string>();
  let replaced = false;
  type Reached = Readonly<{ path: string; call: Occurrence }> | undefined;
  const expression = (at: string, occurrence: Occurrence, use: boolean): Reached => {
    const module = view.moduleAt(at);
    let node: NormNode | undefined = module && nodeAtPath(module, occurrence);
    let current = occurrence;
    while (node !== undefined && (AsExpr.is(node) || NonNull.is(node))) {
      if (!use && AsExpr.is(node)) replaced = true;
      current = [...current, AsExpr.slots.operand];
      node = AsExpr.is(node) ? AsExpr.operand(node) : NonNull.operand(node);
    }
    if (module === undefined || node === undefined) return undefined;
    if (Call.is(node)) return { path: at, call: current };
    if (!Ident.is(node)) return undefined;
    const binding = scopeChainAtV1(module, current, moduleBindingsV1(module), scopes).lookup(
      Ident.name(node),
    );
    return binding === undefined ? undefined : bound(at, module, binding);
  };
  const exported = (at: string, name: string): Reached => {
    const { declaring } = routeImportBindingHopsV1(at, name, (hop) => view.moduleAt(hop));
    const module = declaring === null ? undefined : view.moduleAt(declaring);
    const binding = module && moduleBindingsV1(module).get(name);
    if (
      module === undefined ||
      binding === undefined ||
      binding.kind === "import" ||
      nodeAtPath(module, binding.binder.slice(0, 1))?.exported !== true
    )
      return undefined;
    return bound(declaring!, module, binding);
  };
  const bound = (at: string, module: NormNode, binding: BindingV1): Reached => {
    const occurrence = bindingPathV1(binding);
    const key = `${at}\0${binding.kind}\0${occurrence.join(".")}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    switch (binding.kind) {
      case "import": {
        const { target, imported } = binding.import!;
        return target.kind === "project" && imported !== "*"
          ? exported(target.target, imported)
          : undefined;
      }
      case "function": {
        const declaration = nodeAtPath(module, occurrence);
        return declaration !== undefined &&
          (RouterDeclaration.is(declaration) || CoreActionDecl.is(declaration))
          ? { path: at, call: [...occurrence, RouterDeclaration.slots.call] }
          : undefined;
      }
      case "const": {
        const declarationAt = occurrence.slice(0, -1);
        const declaration = nodeAtPath(module, declarationAt);
        if (
          declaration === undefined ||
          !VarDecl.is(declaration) ||
          occurrence.at(-1) !== VarDecl.slots.target ||
          VarDecl.init(declaration) === undefined
        )
          return undefined;
        if (VarDecl.type(declaration) !== undefined) replaced = true;
        return expression(at, [...declarationAt, VarDecl.slots.init], false);
      }
      default:
        return undefined;
    }
  };
  const reached = expression(path, reference.occurrence, true);
  return reached && { ...reached, replaced };
}

/**
 * Derives optimistic mapping candidates and per-source check targets from NF and native authority
 * alone. It performs no type inference: every type obligation becomes a checker target.
 * Throws KST_OPTIMISTIC_MAPPING_UNSUPPORTED only for structural refusals.
 */
export function deriveNativeOptimisticCandidatesV1(
  input: DeriveNativeOptimisticMappingsInput,
): NativeOptimisticCandidatesV1 {
  const files = new Map<string, NormFile>();
  const calls = input.project.files.flatMap((file) => {
    if (input.view.moduleAt(file.path)?.id !== file.nf.id)
      throw new TypeError("optimistic census view does not read the current NF");
    files.set(file.path, file);
    return optimisticSyntaxOf(file.nf).map((call) => ({ path: file.path, call }));
  });
  const targets = new Map<string, OptimisticCheckTargetV1[]>(
    [...files.keys()].map((path) => [path, []]),
  );
  if (calls.length === 0) return freezeCandidates([], targets, []);
  const reads = new Set(calls.map((call) => call.path));
  const view: Pick<NativeFactsViewV1, "moduleAt" | "calls" | "argumentSites"> = {
    moduleAt: (path) => {
      reads.add(path);
      return input.view.moduleAt(path);
    },
    calls: (path) => input.view.calls(path),
    argumentSites: (path) => input.view.argumentSites(path),
  };
  const scopes: ScopeOccurrenceCacheV1 = new WeakMap();
  /** The node's span, else its nearest ancestor's. */
  const locate = (path: string, occurrence: Occurrence): NativeSourceLocation => {
    const span = nativeNearestSpanOfV1(files.get(path)!, occurrence);
    return Object.freeze({ path, start: span?.start ?? 0, end: span?.end ?? 0 });
  };
  const checkedReference = (path: string, reference: SourceReference): OptimisticValueReferenceV1 =>
    Object.freeze({ span: spanOf(locate(path, reference.occurrence)) });
  const callIndexes = new Map<string, ReadonlyMap<string, NativeCallV1>>();
  const callAt = (path: string, occurrence: Occurrence): NativeCallV1 | undefined => {
    let index = callIndexes.get(path);
    if (index === undefined) {
      index = new Map(view.calls(path).map((call) => [call.occurrence.join("."), call]));
      callIndexes.set(path, index);
    }
    return index.get(occurrence.join("."));
  };
  /** Exact query identity for a Router query call, from native source authority and its declaration. */
  const resolveQuery = (vehicle: Vehicle): ResolvedQuery | undefined => {
    if (callAt(vehicle.path, vehicle.call)?.native?.kind !== "query") return undefined;
    const call = vehicle.call.join(".");
    const source = view
      .argumentSites(vehicle.path)
      .find(
        (row) => row.role === "server-callable" && row.index === 0 && row.call.join(".") === call,
      );
    const target = source && nativeTargetKeyV1(source.target);
    const authority =
      target === undefined
        ? undefined
        : input.queryAuthorities.find((row) => nativeTargetKeyV1(row.target) === target);
    const resolved = authority && referencedOperation(input, "query", authority.serverReferenceId);
    if (!resolved) return undefined;
    const { reference, operation } = resolved;
    const module = view.moduleAt(vehicle.path)!;
    const parent = nodeAtPath(module, vehicle.call.slice(0, -1));
    const declaration =
      parent?.kind === "RouterServerQueryDecl" &&
      vehicle.call.at(-1) === RouterDeclaration.slots.call
        ? parent
        : undefined;
    const moduleQuery =
      declaration &&
      input.queryCensus.queries.find(
        (row) =>
          row.declarationId === declaration.id &&
          row.sourceServerReferenceId === reference.serverReferenceId,
      );
    const site =
      moduleQuery?.declarationId ??
      `${siteId(vehicle.path, vehicle.call)}:${declaration?.id ?? nodeAtPath(module, vehicle.call)!.id}`;
    return { id: moduleQuery?.queryId ?? site, siteId: site, reference, operation };
  };
  const vehicleKey = (vehicle: Vehicle): string => `${vehicle.path}\0${vehicle.call.join(".")}`;
  const guardSignature = (vehicle: Vehicle, context: TemplateContext): void => {
    if (!vehicle.replaced) return;
    const error = new NativeOptimisticMappingError(
      "unsupported-query-vehicle",
      context.location,
      context.mapping,
      context.action,
      context.query,
    );
    error.message +=
      "; remove signature-replacing annotations/assertions or use the exact native wrapper";
    throw error;
  };

  for (const { path, call } of calls) {
    if (call.kind !== "reference") continue;
    const location = locate(path, call.occurrence);
    refuse(
      { location, mapping: siteId(path, call.occurrence), action: "", query: "" },
      "unsupported-template",
    );
  }
  const views = new Map<string, OptimisticMappingV1["view"]>();
  for (const { path, call } of calls) {
    if (call.kind !== "view") continue;
    const target = vehicleOf(view, scopes, path, call.query);
    const source = target && resolveQuery(target);
    const location = locate(path, call.occurrence);
    const context: TemplateContext = {
      location,
      mapping: siteId(path, call.occurrence),
      action: "",
      query: source?.id ?? "",
    };
    if (!call.query || !target || !source) refuse(context, "unsupported-query-vehicle");
    guardSignature(target, context);
    const shape = structuralValue(call.shape, context);
    const prior = views.get(vehicleKey(target));
    if (prior && JSON.stringify(prior) !== JSON.stringify(shape))
      refuse(context, "invalid-view-key");
    views.set(vehicleKey(target), shape);
    const queryContract = declaredContract(source.operation);
    targets.get(path)!.push(
      Object.freeze({
        kind: "view",
        targetId: `view:${context.mapping}`,
        site: spanOf(location),
        query: checkedReference(path, call.query),
        shape,
        ...(queryContract === undefined ? {} : { queryContract }),
        diagnostic: diagnosticOf(context),
      }),
    );
  }
  const mappings: OptimisticMappingV1[] = [];
  const seen = new Set<string>();
  for (const { path, call } of calls) {
    if (call.kind !== "mapping") continue;
    const actionValue = call.action;
    const rootTarget = vehicleOf(view, scopes, path, actionValue);
    const rootCall = rootTarget && occurrencePath(rootTarget.call);
    const root =
      rootTarget &&
      input.actionRoots.find(
        (row) => row.key.modulePath === rootTarget.path && row.nfOccurrencePath === rootCall,
      );
    const projection =
      root && input.actionProjections.find((row) => row.actionRootId === root.actionRootId);
    const context: TemplateContext = {
      location: locate(path, call.occurrence),
      mapping: siteId(path, call.occurrence),
      action: root?.actionRootId ?? "",
      query: "",
    };
    if (
      !actionValue ||
      !rootTarget ||
      !root ||
      !projection ||
      root.declarationKind !== "RouterServerActionDecl"
    ) {
      refuse(context, "unsupported-query-vehicle");
    }
    const operation = referencedOperation(
      input,
      "operation",
      projection.serverReferenceId,
    )?.operation;
    if (!operation) refuse(context, "unsupported-query-vehicle");
    if (operation.contract.execution.commit !== undefined) {
      throw new NativeOptimisticImmediateError(context.location, context.mapping);
    }
    guardSignature(rootTarget, context);
    const action = checkedReference(path, actionValue);
    const actionContract = declaredContract(operation);
    for (const update of structuralValue(call.updates, context)) {
      if (update.outerRefusal) refuse(context, "unsupported-template");
      const site = siteId(path, update.occurrence);
      const current = { ...context, location: locate(path, update.occurrence), mapping: site };
      const fields = structuralValue(update.fields, current);
      const queryValue = fields.query;
      const queryTarget = vehicleOf(view, scopes, path, queryValue);
      const query = queryTarget && resolveQuery(queryTarget);
      if (!queryTarget || !query) refuse(current, "unsupported-query-vehicle");
      const mappingContext = { ...current, query: query.id };
      guardSignature(queryTarget, mappingContext);
      const shape = views.get(vehicleKey(queryTarget));
      if (!shape) refuse(mappingContext, "unsupported-query-vehicle");
      const queryArguments = structuralValue(fields.arguments, mappingContext);
      const predictions = Object.freeze(
        structuralValue(fields.predictions, mappingContext).map((saved) =>
          bindPrediction(saved, shape, mappingContext),
        ),
      );
      if (
        new TextEncoder().encode(JSON.stringify({ queryArguments, predictions })).length > 65_536
      ) {
        refuse(mappingContext, "unsupported-template");
      }
      const duplicate = `${root.actionRootId}\0${vehicleKey(queryTarget)}\0${JSON.stringify(queryArguments)}`;
      if (seen.has(duplicate)) refuse(mappingContext, "duplicate-mapping");
      seen.add(duplicate);
      mappings.push(
        Object.freeze({
          revision: 1,
          mappingSiteId: site,
          actionSiteId: projection.declarationId,
          actionProjectionId: projection.actionProjectionId,
          operationServerReferenceId: projection.serverReferenceId,
          querySiteId: query.siteId,
          queryServerReferenceId: query.reference.serverReferenceId,
          queryArguments,
          predictions,
          view: shape,
        }),
      );
      const queryContract = declaredContract(query.operation);
      targets.get(path)!.push(
        Object.freeze({
          kind: "mapping",
          targetId: site,
          site: spanOf(current.location),
          action,
          query: checkedReference(path, queryValue),
          shape,
          queryArguments: checkedTerms(queryArguments),
          predictions: checkedPredictions(predictions),
          ...(actionContract === undefined ? {} : { actionContract }),
          ...(queryContract === undefined ? {} : { queryContract }),
          diagnostic: diagnosticOf(mappingContext),
        }),
      );
    }
  }
  return freezeCandidates(mappings, targets, reads);
}

function freezeCandidates(
  mappings: OptimisticMappingV1[],
  targets: ReadonlyMap<string, OptimisticCheckTargetV1[]>,
  reads: Iterable<string>,
): NativeOptimisticCandidatesV1 {
  mappings.sort((a, b) => canonicalBytewiseCompare(a.mappingSiteId, b.mappingSiteId));
  const rosters = [...targets]
    .sort(([a], [b]) => canonicalBytewiseCompare(a, b))
    .map(([path, rows]) =>
      Object.freeze({
        path,
        targets: Object.freeze(
          rows.sort(
            (a, b) =>
              a.site.start - b.site.start || canonicalBytewiseCompare(a.targetId, b.targetId),
          ),
        ),
      }),
    );
  return Object.freeze({
    mappings: Object.freeze(mappings),
    targets: Object.freeze(rosters),
    readPaths: Object.freeze([...reads].sort(canonicalBytewiseCompare)),
  });
}
