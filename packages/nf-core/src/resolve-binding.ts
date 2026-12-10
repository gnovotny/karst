import { bindingNamesOrUndefined, callParams } from "./binding-names";
import {
  classifyInitializer,
  declarationLocalNames,
  type InitializerClass,
  type DeclIndex,
  type DeclKey,
  type DeclNode,
  type DeclRecord,
  type SolidPrimitiveImportFacts,
} from "./decl-index";
import {
  ArrayLit,
  ArrayPattern,
  Arrow,
  Block,
  Call,
  CollectionDecl,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  Element,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  Index,
  Member,
  Missing,
  New,
  NumLit,
  Param,
  PatternDefault,
  PatternParam,
  RestElement,
  Return,
  Spread,
  StrLit,
  VarDecl,
} from "./generated/nodes.gen";
import { functionTier, type Tier } from "./tier";
import { unwrapAsExpr } from "./node";

/**
 * Production capture-refusal vocabulary.
 *
 * The first two values are the user-facing KST_INLINE_HANDLER_INVALID reason vocabulary.
 * `unresolved-ref` includes names that are lexically out of scope. The
 * declaration-specific values retain precise in-scope attribution for the
 * planner. Language intrinsics use the generic `kind` refusal internally and
 * are omitted by the planner because they require no projection.
 */
export type CaptureRefusalReason =
  | "unresolved-ref"
  | "handler-shape"
  | "init-other"
  | "let"
  | "kind"
  | "transition";

export type CaptureKind =
  | "store"
  | "const-value"
  | "function"
  | "prop"
  /** Component-body `let` cell. Live per instance; not a copied initializer. */
  | "ref"
  | "server-invocation"
  | "query-read"
  | "template";
export type BindingOrigin = "local" | "import" | "param" | "template" | "language";
export type BindingLayer =
  | "module"
  | "component-params"
  | "body-decl"
  | "template-binder"
  | "language";

export interface PropTarget {
  readonly kind: "prop";
  readonly component: DeclKey;
  readonly path: readonly string[];
}

/** Component-qualified target for one declaration in a ComponentDecl body. */
export interface BodyDeclTarget {
  readonly kind: "body-decl";
  readonly component: DeclKey;
  readonly localName: string;
}

export interface TemplateTarget {
  readonly kind: "template";
  readonly modulePath: string;
  /** Stable NF binding-site identity supplied by the lift-site owner. */
  readonly site: string;
  readonly index: number;
  readonly localName: string;
}

/** Language bindings are legal namespace entries but are never capture targets. */
export interface LanguageTarget {
  readonly kind: "language";
  readonly name: string;
}

export type CaptureTarget = DeclKey | BodyDeclTarget | PropTarget | TemplateTarget;
export type BindingTarget = CaptureTarget | LanguageTarget;

export type CaptureDecision =
  | { readonly status: "allowed"; readonly kind: CaptureKind }
  | { readonly status: "refused"; readonly reason: CaptureRefusalReason };

export type BindingResolution =
  | { readonly status: "absent" }
  | {
      readonly status: "bound";
      readonly layer: BindingLayer;
      readonly origin: BindingOrigin;
      readonly target: BindingTarget;
      readonly namespace: "legal";
      readonly capture: CaptureDecision;
      readonly declKind?: string;
      /** The DECLARED execution tier of a module-scope function;
       *  absent for every other declaration kind. */
      readonly declTier?: Tier;
      readonly runtimeIdentity?: string;
    };

export interface TemplateBindingSite {
  readonly site: string;
  /** Binder order at this site; index is part of template-target identity. */
  readonly names: readonly string[];
}

export interface CaptureSite {
  readonly modulePath: string;
  /** Component declaration whose params/block declarations enclose this lift. */
  readonly component?: DeclKey;
  /**
   * Structural position of an anonymous JSX handler. For a component capture,
   * the path starts at the complete ComponentDecl Block and follows the
   * structural child indexes through returns, control flow, and component-value
   * expressions to the Element; nested JSX occurrences extend that path. An empty
   * path renders as `root` (for example, `jsx:root.onTap`). Named
   * handlers derive the same field from their FuncDecl name inside capture
   * planning.
   */
  readonly handlerSite?: string;
  /** Outer-to-inner template sites; later entries shadow earlier entries. */
  readonly templateBindings?: readonly TemplateBindingSite[];
}

/**
 * Canonical structural position for an inline JSX handler.
 *
 * `elementPath` is the structural child-index occurrence path supplied by the
 * owning walker. In a component it is rooted at the complete ComponentDecl
 * Block and may pass through returns, control flow, and component-value
 * expressions before reaching the Element; nested JSX occurrences extend that
 * path. An empty path is rendered as `root`. Callers
 * deliberately exclude ordinary attributes and text from those indexes: adding
 * or renaming presentation attributes therefore cannot move a handler lane.
 * Inserting an earlier element-bearing occurrence does move later positions,
 * matching occurrence identity generally.
 */
export function jsxHandlerSite(
  element: DeclNode,
  event: string,
  elementPath: readonly number[],
): string {
  const tag = Element.is(element) ? Element.tag(element) : undefined;
  if (
    tag === undefined ||
    !/^on[A-Z]/.test(event) ||
    elementPath.some((part) => !Number.isSafeInteger(part) || part < 0)
  ) {
    throw new Error("JSX handler site requires an Element and an on[A-Z] attribute");
  }
  const position = elementPath.length === 0 ? "root" : elementPath.join(".");
  return `jsx:${position}.${event}`;
}

export interface ResolveBindingSite extends CaptureSite {
  readonly declIndex: DeclIndex;
  /** Authoritative non-project import-local membership for this module. */
  readonly isResolvedImportLocal?: (name: string) => boolean;
  /** Exact non-project import-local membership keyed by owner module path. */
  readonly isResolvedImportLocalByModule?: ReadonlyMap<string, (name: string) => boolean>;
  /**
   * Exact installed `solid-js` primitive import facts for this module.
   * Named locals include aliases; namespace locals preserve namespace-member
   * provenance.
   */
  readonly solidPrimitiveImportFacts?: SolidPrimitiveImportFacts;
  /**
   * Exact primitive import facts keyed by owner module path. Cross-file
   * Primitive results classify against the declaring module, not the lift site.
   */
  readonly solidPrimitiveImportFactsByModule?: ReadonlyMap<string, SolidPrimitiveImportFacts>;
}

/** Structural component-parameter facts shared by graph and runtime. */
export function componentParamBindings(params: DeclNode | undefined): {
  readonly mode: "annotated" | "destructured" | "none";
  readonly locals: readonly string[];
  readonly aliasToProp: ReadonlyMap<string, string>;
} {
  if (params !== undefined && ComponentPropsParam.is(params)) {
    const local = ComponentPropsParam.local(params);
    return { mode: "annotated", locals: Object.freeze([local]), aliasToProp: new Map() };
  }
  if (params !== undefined && ComponentParams.is(params)) {
    const locals: string[] = [];
    const aliasToProp = new Map<string, string>();
    for (let i = 0; i < ComponentParams.bindingCount(params); i += 1) {
      const prop = ComponentParams.bindingProp(params, i);
      const local = ComponentParams.bindingLocal(params, i);
      locals.push(local);
      aliasToProp.set(local, prop);
    }
    return { mode: "destructured", locals: Object.freeze(locals), aliasToProp };
  }
  return { mode: "none", locals: Object.freeze([]), aliasToProp: new Map() };
}

const LANGUAGE_VALUES: ReadonlySet<string> = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "NaN",
  "Infinity",
]);

export function captureDecisionForDecl(
  record: Pick<DeclRecord, "declKind" | "bindingKind" | "initializerClass"> & {
    readonly localName?: string;
    readonly declaration?: { readonly atoms: readonly string[] };
  },
): CaptureDecision {
  if (
    record.declKind === "CoreActionDecl" ||
    record.declKind === "RouterClientActionDecl" ||
    record.declKind === "RouterServerActionDecl" ||
    record.declKind === "RouterClientQueryDecl" ||
    record.declKind === "RouterServerQueryDecl"
  ) {
    // Native action/query roots are structural declarations. T4B/T4D own the
    // admitted runtime projections; generic capture planning must not mint one.
    return { status: "refused", reason: "kind" };
  }
  if (record.declKind === "FuncDecl") {
    return { status: "allowed", kind: "function" };
  }
  // Split kind: InlineServerFunction cannot reach here (declKind names a top-level declaration; the inline form is expression-only).
  if (record.declKind === "InlineServerCallableDecl") {
    // Server callables are statically selectable only by the dedicated
    // invocation/query admission passes. They are not ordinary function
    // captures and must not gain a second projection path.
    return { status: "refused", reason: "kind" };
  }
  if (record.declKind === "VarDecl") {
    // Module-scope `let`/`var` stay refused. A component-body `let` is a live
    // per-instance cell and is classified in bodyDeclResolution, not here.
    if (record.bindingKind !== "const") return { status: "refused", reason: "let" };
    if (record.initializerClass === "function") {
      return { status: "allowed", kind: "function" };
    }
    return record.initializerClass === "closed-literal"
      ? { status: "allowed", kind: "const-value" }
      : { status: "refused", reason: "init-other" };
  }
  return { status: "refused", reason: "kind" };
}

function fromDecl(
  site: ResolveBindingSite,
  record: DeclRecord,
  origin: "local" | "import",
): BindingResolution {
  return {
    status: "bound",
    layer: "module",
    origin,
    target: record.key,
    namespace: "legal",
    capture:
      nativeSolidPrimitiveCapture(
        site,
        undefined,
        record.declaration,
        record.localName,
        record.ownerPath,
      ) ?? captureDecisionForDecl(record),
    declKind: record.declKind,
    ...(functionTier(record.declaration) === null
      ? {}
      : { declTier: functionTier(record.declaration)! }),
    runtimeIdentity: record.runtimeIdentity,
  };
}

/** The body statements and parameters of a component record's `ComponentDecl`. */
function componentBody(record: DeclRecord): {
  readonly statements: readonly DeclNode[];
  readonly params: DeclNode | undefined;
} {
  const declaration = record.declaration;
  if (!ComponentDecl.is(declaration)) {
    throw new Error(`expected a structurally complete ComponentDecl, got ${declaration.kind}`);
  }
  return {
    statements: Block.statements(ComponentDecl.body(declaration)),
    params: ComponentDecl.params(declaration),
  };
}

function componentRecord(site: ResolveBindingSite): DeclRecord | undefined {
  if (site.component === undefined) return undefined;
  const record = site.declIndex.decls.get(site.component);
  return record?.declKind === "ComponentDecl" ? record : undefined;
}

function paramResolution(record: DeclRecord, name: string): BindingResolution | undefined {
  const bindings = componentParamBindings(componentBody(record).params);
  const component = record.key;
  if (bindings.mode === "annotated") {
    const local = bindings.locals[0] ?? "props";
    if (name !== local) return undefined;
    return {
      status: "bound",
      layer: "component-params",
      origin: "param",
      target: { kind: "prop", component, path: Object.freeze([]) },
      namespace: "legal",
      capture: { status: "allowed", kind: "prop" },
    };
  }
  if (bindings.mode === "destructured") {
    for (const [local, prop] of bindings.aliasToProp) {
      if (name !== local) continue;
      return {
        status: "bound",
        layer: "component-params",
        origin: "param",
        target: { kind: "prop", component, path: Object.freeze([prop]) },
        namespace: "legal",
        capture: { status: "allowed", kind: "prop" },
      };
    }
  }
  return undefined;
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

type SolidCalleeProvenance =
  | { readonly kind: "export"; readonly exportName: string }
  | { readonly kind: "namespace"; readonly packageName: string }
  | { readonly kind: "undefined" }
  | {
      readonly kind: "array";
      readonly elements: readonly SolidCalleeProvenance[];
    }
  | {
      readonly kind: "function";
      readonly node: DeclNode;
      readonly componentRecord: DeclRecord | undefined;
      readonly scopePath: string;
      readonly environment?: ReadonlyMap<string, SolidCalleeProvenance>;
    }
  /** Bound value whose primitive provenance is not statically known. */
  | { readonly kind: "blocked" }
  /** Parameter or helper-local const in TDZ. */
  | { readonly kind: "tdz" };

const EMPTY_SOLID_CALLEE_ENV: ReadonlyMap<string, SolidCalleeProvenance> = new Map();
const BLOCKED_SOLID_CALLEE_PROVENANCE: SolidCalleeProvenance = { kind: "blocked" };
const TDZ_SOLID_CALLEE_PROVENANCE: SolidCalleeProvenance = { kind: "tdz" };

const SOLID_JS_PRIMITIVE_EXPORTS: ReadonlySet<string> = new Set([
  "createMemo",
  "createSignal",
  "createOptimistic",
]);

const SOLID_JS_TUPLE_GETTER_EXPORTS: ReadonlySet<string> = new Set([
  "createSignal",
  "createOptimistic",
]);

function solidJsPrimitiveImports(
  site: ResolveBindingSite,
  modulePath: string,
): SolidPrimitiveImportFacts | undefined {
  if (site.solidPrimitiveImportFactsByModule !== undefined) {
    return site.solidPrimitiveImportFactsByModule.get(modulePath);
  }
  return modulePath === site.modulePath ? site.solidPrimitiveImportFacts : undefined;
}

function resolvedImportLocalPredicateForModule(
  site: ResolveBindingSite,
  modulePath: string,
): ((name: string) => boolean) | undefined {
  if (site.isResolvedImportLocalByModule !== undefined) {
    return site.isResolvedImportLocalByModule.get(modulePath);
  }
  return modulePath === site.modulePath ? site.isResolvedImportLocal : undefined;
}

function solidJsNamespaceImportLocals(
  facts: SolidPrimitiveImportFacts | undefined,
): ReadonlySet<string> {
  return facts?.namespaceLocals ?? EMPTY_STRING_SET;
}

function solidJsNamedExport(
  facts: SolidPrimitiveImportFacts | undefined,
  name: string,
): string | undefined {
  return facts?.exportOfLocal.get(name);
}

function isSyncFunction(node: DeclNode): boolean {
  if (FuncDecl.is(node)) return !FuncDecl.serverTier(node) && FuncDecl.flavor(node) === undefined;
  if (Arrow.is(node)) return !Arrow.async(node);
  return FunctionExpr.is(node) && FunctionExpr.flavor(node) === "ordinary";
}

function parameterNames(param: DeclNode): readonly string[] | undefined {
  if (Param.is(param)) return [Param.name(param)];
  if (PatternParam.is(param)) return bindingNamesOrUndefined(PatternParam.pattern(param));
  return undefined;
}

function parameterDefault(param: DeclNode): DeclNode | undefined {
  if (Param.is(param)) return Param.default(param);
  if (PatternParam.is(param)) return PatternParam.default(param);
  return undefined;
}

/**
 * A VarDecl's initializer class. An absent initializer (`let x;`) is stored as `Missing`, which
 * `classifyInitializer` classifies as a closed literal; the accessor reports it as `undefined`.
 */
function varInitializerClass(
  declaration: DeclNode & { readonly kind: "VarDecl" },
): InitializerClass {
  const initializer = VarDecl.init(declaration);
  return initializer === undefined ? "closed-literal" : classifyInitializer(initializer);
}

function expandExactRuntimeArguments(
  runtimeArguments: readonly DeclNode[],
): readonly DeclNode[] | undefined {
  const expanded: DeclNode[] = [];
  const append = (argument: DeclNode): boolean => {
    if (!Spread.is(argument)) {
      expanded.push(argument);
      return true;
    }
    const array = unwrapAsExpr(Spread.value(argument));
    if (!ArrayLit.is(array)) return false;
    for (const element of ArrayLit.elements(array)) {
      if (!append(element)) return false;
    }
    return true;
  };
  for (const argument of runtimeArguments) {
    if (!append(argument)) return undefined;
  }
  return expanded;
}

/** `object.name` or `object["name"]`: the member name and the object it is read from. */
function namespaceMember(
  node: DeclNode,
): { readonly name: string; readonly object: DeclNode } | undefined {
  if (Member.is(node)) return { name: Member.name(node), object: Member.object(node) };
  if (!Index.is(node)) return undefined;
  const index: DeclNode = Index.index(node);
  return StrLit.is(index) ? { name: StrLit.value(index), object: Index.object(node) } : undefined;
}

type PureExpressionResolution =
  | { readonly status: "safe"; readonly provenance?: SolidCalleeProvenance }
  | { readonly status: "unsafe" };

function moduleConstInitializedAtCall(
  site: ResolveBindingSite,
  scopePath: string,
  candidate: DeclRecord,
  classified: DeclNode,
): boolean {
  for (const key of site.declIndex.locals.get(scopePath)?.values() ?? []) {
    const record = site.declIndex.decls.get(key);
    if (record?.declaration !== classified) continue;
    return (
      record.sourceOrder !== undefined &&
      candidate.sourceOrder !== undefined &&
      candidate.sourceOrder < record.sourceOrder
    );
  }
  // A component/function call or cross-module call runs after this module's
  // top-level initialization has completed.
  return true;
}

function isProvedPureOrdinaryIdentRead(
  site: ResolveBindingSite,
  record: DeclRecord | undefined,
  classified: DeclNode,
  name: string,
  inner: ReadonlyMap<string, SolidCalleeProvenance>,
  scopePath: string,
): boolean {
  const inherited = inner.get(name);
  if (inherited !== undefined) return inherited.kind !== "tdz";
  if (record !== undefined) {
    const parts = componentBody(record);
    let beforeClassified = true;
    for (const declaration of parts.statements) {
      if (declaration === classified) {
        beforeClassified = false;
        if (declarationLocalNames(declaration).includes(name)) return false;
        continue;
      }
      if (!declarationLocalNames(declaration).includes(name)) continue;
      return (
        beforeClassified &&
        VarDecl.is(declaration) &&
        VarDecl.declKind(declaration) === "const" &&
        varInitializerClass(declaration) === "closed-literal"
      );
    }
    if (componentParamBindings(parts.params).locals.includes(name)) return true;
  }
  const localKey = site.declIndex.locals.get(scopePath)?.get(name);
  if (localKey !== undefined) {
    const local = site.declIndex.decls.get(localKey);
    return (
      local?.declKind === "VarDecl" &&
      local.bindingKind === "const" &&
      local.initializerClass === "closed-literal" &&
      (record !== undefined || moduleConstInitializedAtCall(site, scopePath, local, classified))
    );
  }
  if (site.declIndex.imports.get(scopePath)?.has(name) === true) return true;
  return resolvedImportLocalPredicateForModule(site, scopePath)?.(name) === true;
}

function resolvePureExactPrimitiveValue(
  site: ResolveBindingSite,
  record: DeclRecord | undefined,
  classified: DeclNode,
  node: DeclNode,
  inner: ReadonlyMap<string, SolidCalleeProvenance>,
  seen: Set<string>,
  scopePath: string,
): PureExpressionResolution {
  const value = unwrapAsExpr(node);
  if (
    value.kind === "NumLit" ||
    value.kind === "StrLit" ||
    value.kind === "BoolLit" ||
    value.kind === "NullLit"
  ) {
    return { status: "safe" };
  }
  if (ArrayLit.is(value)) {
    const elements = expandExactRuntimeArguments(ArrayLit.elements(value));
    if (elements === undefined) return { status: "unsafe" };
    const proven: SolidCalleeProvenance[] = [];
    for (const element of elements) {
      const resolved = resolvePureExactPrimitiveValue(
        site,
        record,
        classified,
        element,
        inner,
        seen,
        scopePath,
      );
      if (resolved.status === "unsafe") return resolved;
      proven.push(resolved.provenance ?? BLOCKED_SOLID_CALLEE_PROVENANCE);
    }
    return {
      status: "safe",
      provenance: { kind: "array", elements: Object.freeze(proven) },
    };
  }
  if (value.kind === "Arrow" || value.kind === "FunctionExpr") {
    return {
      status: "safe",
      provenance:
        resolvePrimitiveValue(site, record, classified, value, inner, seen, scopePath) ??
        BLOCKED_SOLID_CALLEE_PROVENANCE,
    };
  }
  if (value.kind !== "Ident" && value.kind !== "Member" && value.kind !== "Index") {
    return { status: "unsafe" };
  }
  const provenance = resolvePrimitiveValue(site, record, classified, value, inner, seen, scopePath);
  if (provenance?.kind === "tdz") {
    return { status: "unsafe" };
  }
  if (provenance === undefined) {
    return Ident.is(value) &&
      isProvedPureOrdinaryIdentRead(site, record, classified, Ident.name(value), inner, scopePath)
      ? { status: "safe", provenance: BLOCKED_SOLID_CALLEE_PROVENANCE }
      : { status: "unsafe" };
  }
  return { status: "safe", provenance };
}

function bindExactArrayPattern(
  site: ResolveBindingSite,
  record: DeclRecord | undefined,
  classified: DeclNode,
  pattern: DeclNode,
  provenance: SolidCalleeProvenance,
  inner: Map<string, SolidCalleeProvenance>,
  seen: Set<string>,
  scopePath: string,
): boolean {
  if (!ArrayPattern.is(pattern) || provenance.kind !== "array") return false;
  let elementIndex = 0;
  for (const element of ArrayPattern.elements(pattern)) {
    // An array-pattern hole: `Missing` is a value here.
    if (Missing.is(element)) {
      elementIndex += 1;
      continue;
    }
    if (RestElement.is(element)) {
      const rest = RestElement.target(element);
      if (!Ident.is(rest)) return false;
      inner.set(Ident.name(rest), {
        kind: "array",
        elements: Object.freeze(provenance.elements.slice(elementIndex)),
      });
      return true;
    }
    let target: DeclNode = element;
    let value = provenance.elements[elementIndex] ?? ({ kind: "undefined" } as const);
    elementIndex += 1;
    if (PatternDefault.is(element)) {
      target = PatternDefault.target(element);
      if (value.kind === "undefined") {
        const defaultValue = PatternDefault.default(element);
        const resolvedDefault = resolvePureExactPrimitiveValue(
          site,
          record,
          classified,
          defaultValue,
          inner,
          seen,
          scopePath,
        );
        if (resolvedDefault.status === "unsafe") return false;
        value = resolvedDefault.provenance ?? BLOCKED_SOLID_CALLEE_PROVENANCE;
      }
    }
    if (Ident.is(target)) {
      inner.set(Ident.name(target), value);
      continue;
    }
    if (ArrayPattern.is(target)) {
      if (!bindExactArrayPattern(site, record, classified, target, value, inner, seen, scopePath))
        return false;
      continue;
    }
    return false;
  }
  return true;
}

const NUMERIC_MEMBER = /^(0|[1-9]\d*)$/;

/** Whether {@link resolvePrimitiveValue} can resolve `node` to anything but `undefined`. */
function mayCarryPrimitiveProvenance(node: DeclNode): boolean {
  const value = unwrapAsExpr(node);
  if (Ident.is(value)) return true;
  const member = namespaceMember(value);
  if (member !== undefined) {
    return (
      (SOLID_JS_PRIMITIVE_EXPORTS.has(member.name) || NUMERIC_MEMBER.test(member.name)) &&
      mayCarryPrimitiveProvenance(member.object)
    );
  }
  if (Index.is(value)) {
    const index: DeclNode = Index.index(value);
    return (
      NumLit.is(index) &&
      NUMERIC_MEMBER.test(NumLit.value(index)) &&
      mayCarryPrimitiveProvenance(Index.object(value))
    );
  }
  if (CollectionDecl.is(value)) return false;
  if (Call.is(value)) return mayCarryPrimitiveProvenance(Call.callee(value));
  return isSyncFunction(value);
}

/**
 * Whether a module declaration's body can decide a native Solid primitive capture in another
 * module: a sync `FuncDecl`, or a `VarDecl` initialized with a sync function, that an importer
 * calls (`const [a, b] = pick()(0)`), whose expression body, or block of forwarding declarations
 * and one terminal return {@link resolvePrimitiveFunctionReturn} proves, can carry a primitive.
 * An over-approximation: the result also depends on the caller's arguments, so it is true whenever
 * some call could yield one. A declaration for which it is false contributes nothing of its body
 * to an importer's capture.
 */
export function mayReturnSolidPrimitiveV1(declaration: DeclNode): boolean {
  const initializer = VarDecl.is(declaration) ? VarDecl.init(declaration) : undefined;
  const fn: DeclNode | undefined = VarDecl.is(declaration)
    ? initializer === undefined
      ? undefined
      : unwrapAsExpr(initializer)
    : declaration;
  if (fn === undefined || !isSyncFunction(fn) || !FunctionLike.is(fn)) return false;
  const body: DeclNode = FunctionLike.body(fn);
  if (!Block.is(body)) return mayCarryPrimitiveProvenance(body);
  const statements: readonly DeclNode[] = Block.statements(body);
  const terminal = statements.at(-1);
  if (terminal === undefined || !Return.is(terminal)) return false;
  for (let index = 0; index < statements.length - 1; index += 1) {
    const kind = statements[index]!.kind;
    if (kind !== "FuncDecl" && kind !== "VarDecl") return false;
  }
  const returned = Return.value(terminal);
  return returned !== undefined && mayCarryPrimitiveProvenance(returned);
}

function resolvePrimitiveFunctionReturn(
  site: ResolveBindingSite,
  record: DeclRecord | undefined,
  classified: DeclNode,
  fn: DeclNode,
  inherited: ReadonlyMap<string, SolidCalleeProvenance>,
  runtimeArguments: readonly DeclNode[],
  callerRecord: DeclRecord | undefined,
  callerEnvironment: ReadonlyMap<string, SolidCalleeProvenance>,
  seen: Set<string>,
  helperScopePath: string,
  callerScopePath: string,
): SolidCalleeProvenance | undefined {
  if (!isSyncFunction(fn) || !FunctionLike.is(fn)) return undefined;
  const params = callParams(FunctionLike.params(fn));
  const body: DeclNode = FunctionLike.body(fn);
  const visit = fn.id === undefined ? undefined : `function:${fn.id}`;
  if (visit !== undefined) {
    if (seen.has(visit)) return undefined;
    seen.add(visit);
  }
  try {
    const inner = new Map(inherited);
    const selfName = FunctionExpr.is(fn) ? FunctionExpr.name(fn) : undefined;
    if (selfName !== undefined) {
      inner.set(selfName, {
        kind: "function",
        node: fn,
        componentRecord: record,
        scopePath: helperScopePath,
        environment: inherited,
      });
    }
    for (const param of params) {
      const names = parameterNames(param);
      if (names === undefined) return undefined;
      for (const name of names) inner.set(name, TDZ_SOLID_CALLEE_PROVENANCE);
    }
    const exactArguments = expandExactRuntimeArguments(runtimeArguments);
    if (exactArguments === undefined) return undefined;
    const argumentProvenances: SolidCalleeProvenance[] = [];
    for (const argument of exactArguments) {
      const resolvedArgument = resolvePureExactPrimitiveValue(
        site,
        callerRecord,
        classified,
        argument,
        callerEnvironment,
        seen,
        callerScopePath,
      );
      if (resolvedArgument.status === "unsafe") return undefined;
      argumentProvenances.push(resolvedArgument.provenance ?? BLOCKED_SOLID_CALLEE_PROVENANCE);
    }
    let argumentIndex = 0;
    for (const param of params) {
      const names = parameterNames(param)!;
      const target = PatternParam.is(param) ? PatternParam.pattern(param) : undefined;
      if (target?.kind === "RestElement") {
        if (names.length === 1) {
          inner.set(names[0]!, {
            kind: "array",
            elements: Object.freeze(argumentProvenances.slice(argumentIndex)),
          });
        }
        break;
      }
      const argument = exactArguments[argumentIndex];
      const exactArgumentProvenance = argumentProvenances[argumentIndex];
      argumentIndex += 1;
      const argumentProvenance =
        argument === undefined ? ({ kind: "undefined" } as const) : exactArgumentProvenance!;
      const usesDefault = argumentProvenance?.kind === "undefined";
      const source = usesDefault ? parameterDefault(param) : argument;
      let provenance: SolidCalleeProvenance;
      if (source === undefined) {
        provenance = { kind: "undefined" };
      } else if (usesDefault) {
        const resolvedDefault = resolvePureExactPrimitiveValue(
          site,
          record,
          classified,
          source,
          inner,
          seen,
          helperScopePath,
        );
        if (resolvedDefault.status === "unsafe") return undefined;
        provenance = resolvedDefault.provenance ?? BLOCKED_SOLID_CALLEE_PROVENANCE;
      } else {
        provenance = argumentProvenance;
      }
      if (Param.is(param) && names.length === 1) {
        inner.set(names[0]!, provenance);
        continue;
      }
      if (target?.kind === "ArrayPattern") {
        if (
          !bindExactArrayPattern(
            site,
            record,
            classified,
            target,
            provenance,
            inner,
            seen,
            helperScopePath,
          )
        )
          return undefined;
        continue;
      }
      return undefined;
    }
    if (!Block.is(body)) {
      const result = resolvePrimitiveValue(
        site,
        record,
        classified,
        body,
        inner,
        seen,
        helperScopePath,
      );
      return result?.kind === "array" ? undefined : result;
    }
    // A block helper is proved only as forwarding declarations followed by
    // exactly one terminal top-level Return. Function names hoist. Const names
    // occupy the helper immediately in TDZ and shadow outer imports for the
    // whole block; forward and self references fail closed. Duplicate or
    // conflicting names, control flow, effects, nested or extra returns, and
    // unproved aliases are not native primitive constructors.
    const prefix: DeclNode[] = [];
    const localNames = new Set<string>();
    const statements: readonly DeclNode[] = Block.statements(body);
    let index = 0;
    while (index < statements.length) {
      const statement = statements[index]!;
      if (statement.kind !== "FuncDecl" && statement.kind !== "VarDecl") break;
      prefix.push(statement);
      index += 1;
    }
    if (index !== statements.length - 1) return undefined;
    const terminal = statements[index]!;
    const returned = Return.is(terminal) ? Return.value(terminal) : undefined;
    if (returned === undefined) return undefined;
    for (const statement of prefix) {
      if (!FuncDecl.is(statement)) continue;
      const name = FuncDecl.name(statement);
      if (!isSyncFunction(statement) || localNames.has(name)) {
        return undefined;
      }
      localNames.add(name);
      inner.set(name, {
        kind: "function",
        node: statement,
        componentRecord: record,
        scopePath: helperScopePath,
        environment: inner,
      });
    }
    const consts: Array<{ readonly name: string; readonly initializer: DeclNode }> = [];
    for (const statement of prefix) {
      // The prefix holds only FuncDecl and VarDecl statements.
      if (!VarDecl.is(statement)) continue;
      const target: DeclNode = VarDecl.target(statement);
      const name = Ident.is(target) ? Ident.name(target) : undefined;
      const initializer = VarDecl.init(statement);
      if (
        VarDecl.declKind(statement) !== "const" ||
        name === undefined ||
        initializer === undefined ||
        localNames.has(name)
      ) {
        return undefined;
      }
      localNames.add(name);
      inner.set(name, TDZ_SOLID_CALLEE_PROVENANCE);
      consts.push({ name, initializer });
    }
    for (const binding of consts) {
      const alias = resolvePrimitiveValue(
        site,
        record,
        classified,
        binding.initializer,
        inner,
        seen,
        helperScopePath,
      );
      if (
        alias === undefined ||
        alias.kind === "blocked" ||
        alias.kind === "tdz" ||
        alias.kind === "array"
      )
        return undefined;
      inner.set(binding.name, alias);
    }
    const result = resolvePrimitiveValue(
      site,
      record,
      classified,
      returned,
      inner,
      seen,
      helperScopePath,
    );
    return result?.kind === "array" ? undefined : result;
  } finally {
    if (visit !== undefined) seen.delete(visit);
  }
}

function resolvePrimitiveBinding(
  site: ResolveBindingSite,
  record: DeclRecord | undefined,
  classified: DeclNode,
  name: string,
  inner: ReadonlyMap<string, SolidCalleeProvenance>,
  seen: Set<string>,
  scopePath: string,
): SolidCalleeProvenance | undefined {
  const innerValue = inner.get(name);
  if (innerValue !== undefined) {
    return innerValue;
  }
  if (record !== undefined) {
    const parts = componentBody(record);
    let beforeClassified = true;
    for (const declaration of parts.statements) {
      if (declaration === classified) {
        beforeClassified = false;
        if (declarationLocalNames(declaration).includes(name)) return undefined;
        continue;
      }
      if (!declarationLocalNames(declaration).includes(name)) continue;
      if (declaration.kind === "FuncDecl") {
        return { kind: "function", node: declaration, componentRecord: record, scopePath };
      }
      if (!beforeClassified) return undefined;
      const initializer =
        VarDecl.is(declaration) &&
        VarDecl.declKind(declaration) === "const" &&
        Ident.is(VarDecl.target(declaration))
          ? VarDecl.init(declaration)
          : undefined;
      if (initializer !== undefined) {
        return resolvePrimitiveValue(
          site,
          record,
          classified,
          initializer,
          EMPTY_SOLID_CALLEE_ENV,
          seen,
          scopePath,
        );
      }
      return undefined;
    }
    if (componentParamBindings(parts.params).locals.includes(name)) {
      return undefined;
    }
  }
  const localKey = site.declIndex.locals.get(scopePath)?.get(name);
  if (localKey !== undefined) {
    const local = site.declIndex.decls.get(localKey);
    if (local === undefined || local.declaration === classified) return undefined;
    if (local.declKind === "FuncDecl") {
      return {
        kind: "function",
        node: local.declaration,
        componentRecord: undefined,
        scopePath: local.ownerPath,
      };
    }
    const initializer =
      local.declKind === "VarDecl" &&
      local.bindingKind === "const" &&
      VarDecl.is(local.declaration) &&
      Ident.is(VarDecl.target(local.declaration))
        ? VarDecl.init(local.declaration)
        : undefined;
    if (
      initializer !== undefined &&
      (record !== undefined || moduleConstInitializedAtCall(site, scopePath, local, classified))
    ) {
      return resolvePrimitiveValue(
        site,
        undefined,
        classified,
        initializer,
        EMPTY_SOLID_CALLEE_ENV,
        seen,
        scopePath,
      );
    }
    return undefined;
  }
  const importKey = site.declIndex.imports.get(scopePath)?.get(name);
  if (importKey !== undefined) {
    const imported = site.declIndex.decls.get(importKey);
    if (imported?.declKind === "FuncDecl") {
      return {
        kind: "function",
        node: imported.declaration,
        componentRecord: undefined,
        scopePath: imported.ownerPath,
      };
    }
    const initializer =
      imported?.declKind === "VarDecl" &&
      imported.bindingKind === "const" &&
      VarDecl.is(imported.declaration)
        ? VarDecl.init(imported.declaration)
        : undefined;
    if (
      imported !== undefined &&
      initializer !== undefined &&
      isSyncFunction(unwrapAsExpr(initializer))
    ) {
      return resolvePrimitiveValue(
        site,
        undefined,
        classified,
        initializer,
        EMPTY_SOLID_CALLEE_ENV,
        seen,
        imported.ownerPath,
      );
    }
    return undefined;
  }
  const predicate = solidJsPrimitiveImports(site, scopePath);
  const exportName = solidJsNamedExport(predicate, name);
  if (exportName !== undefined) return { kind: "export", exportName };
  if (solidJsNamespaceImportLocals(predicate).has(name)) {
    return { kind: "namespace", packageName: "solid-js" };
  }
  const isResolvedImportLocal = resolvedImportLocalPredicateForModule(site, scopePath);
  if (name === "undefined" && isResolvedImportLocal !== undefined && !isResolvedImportLocal(name))
    return { kind: "undefined" };
  return undefined;
}

function resolvePrimitiveValue(
  site: ResolveBindingSite,
  record: DeclRecord | undefined,
  classified: DeclNode,
  node: DeclNode,
  inner: ReadonlyMap<string, SolidCalleeProvenance>,
  seen: Set<string>,
  scopePath: string,
): SolidCalleeProvenance | undefined {
  const value = unwrapAsExpr(node);
  if (Ident.is(value)) {
    const name = Ident.name(value);
    const visit = `ident:${name}`;
    if (seen.has(visit)) return undefined;
    seen.add(visit);
    try {
      return resolvePrimitiveBinding(site, record, classified, name, inner, seen, scopePath);
    } finally {
      seen.delete(visit);
    }
  }
  const namespaced = namespaceMember(value);
  if (namespaced !== undefined) {
    const member = namespaced.name;
    const object = resolvePrimitiveValue(
      site,
      record,
      classified,
      namespaced.object,
      inner,
      seen,
      scopePath,
    );
    if (
      object?.kind === "namespace" &&
      object.packageName === "solid-js" &&
      SOLID_JS_PRIMITIVE_EXPORTS.has(member)
    ) {
      return { kind: "export", exportName: member };
    }
    if (object?.kind === "array" && /^(0|[1-9]\d*)$/.test(member)) {
      const index = Number(member);
      return Number.isSafeInteger(index)
        ? (object.elements[index] ?? { kind: "undefined" })
        : undefined;
    }
    return undefined;
  }
  const numericIndex: DeclNode | undefined = Index.is(value) ? Index.index(value) : undefined;
  if (
    Index.is(value) &&
    numericIndex !== undefined &&
    NumLit.is(numericIndex) &&
    /^(0|[1-9]\d*)$/.test(NumLit.value(numericIndex))
  ) {
    const object = resolvePrimitiveValue(
      site,
      record,
      classified,
      Index.object(value),
      inner,
      seen,
      scopePath,
    );
    const index = Number(NumLit.value(numericIndex));
    return object?.kind === "array" && Number.isSafeInteger(index)
      ? (object.elements[index] ?? { kind: "undefined" })
      : undefined;
  }
  // A collection declaration has no callee and binds nothing, so it has no provenance.
  if (CollectionDecl.is(value)) return undefined;
  if (!Call.is(value)) {
    if (isSyncFunction(value)) {
      return {
        kind: "function",
        node: value,
        componentRecord: record,
        scopePath,
        environment: inner,
      };
    }
    return undefined;
  }
  const callee = resolvePrimitiveValue(
    site,
    record,
    classified,
    Call.callee(value),
    inner,
    seen,
    scopePath,
  );
  return callee?.kind === "function"
    ? resolvePrimitiveFunctionReturn(
        site,
        callee.componentRecord,
        classified,
        callee.node,
        callee.environment ?? EMPTY_SOLID_CALLEE_ENV,
        Call.args(value),
        record,
        inner,
        seen,
        callee.scopePath,
        scopePath,
      )
    : undefined;
}

function arrayPatternBindingName(target: DeclNode | undefined, index: number): string | undefined {
  if (
    target === undefined ||
    !ArrayPattern.is(target) ||
    index >= ArrayPattern.elementCount(target)
  ) {
    return undefined;
  }
  const element: DeclNode = ArrayPattern.element(target, index);
  const binding = PatternDefault.is(element) ? PatternDefault.target(element) : element;
  return Ident.is(binding) ? Ident.name(binding) : undefined;
}

function nativeSolidPrimitiveCapture(
  site: ResolveBindingSite,
  record: DeclRecord | undefined,
  declaration: DeclNode,
  localName: string,
  scopePath: string,
): CaptureDecision | undefined {
  // Exact installed `solid-js` primitives keep a VarDecl/Call carrier.
  // Capture treats the binding as the store or write handle it names only when
  // the initializer's callee is that export: named imports including aliases,
  // namespace members, local const aliases, and sync helpers whose block is
  // forwarding declarations plus one terminal return. Helper arguments only
  // forward provenance when their exact binding is proved.
  if (!VarDecl.is(declaration) || VarDecl.declKind(declaration) !== "const") return undefined;
  const initializer = VarDecl.init(declaration);
  if (initializer === undefined) return undefined;
  const call = unwrapAsExpr(initializer);
  // A collection declaration has no callee and binds nothing, so it has no provenance.
  const callee = Call.is(call) ? Call.callee(call) : New.is(call) ? New.callee(call) : undefined;
  if (callee === undefined) return undefined;
  const provenance = resolvePrimitiveValue(
    site,
    record,
    declaration,
    callee,
    new Map(),
    new Set(),
    scopePath,
  );
  if (provenance?.kind !== "export") return undefined;
  const target: DeclNode = VarDecl.target(declaration);
  if (provenance.exportName === "createMemo") {
    return Ident.is(target) && Ident.name(target) === localName
      ? { status: "allowed", kind: "store" }
      : undefined;
  }
  if (!SOLID_JS_TUPLE_GETTER_EXPORTS.has(provenance.exportName)) return undefined;
  if (arrayPatternBindingName(target, 0) === localName) {
    return { status: "allowed", kind: "store" };
  }
  if (arrayPatternBindingName(target, 1) === localName) {
    return { status: "allowed", kind: "function" };
  }
  // Ident-bound createSignal is the pair value, not a tuple getter. Closing
  // over it rewrites as a rename, never a read-call.
  if (Ident.is(target) && Ident.name(target) === localName) {
    return { status: "allowed", kind: "const-value" };
  }
  return undefined;
}

function bodyLetLiveCellCapture(declaration: DeclNode): CaptureDecision | undefined {
  // Solid callback refs assign a component-local `let` that a later handler
  // reads. The cell is live and instance-local; copying the initializer or
  // moving it to module scope is not this capture. `var` stays refused.
  if (!VarDecl.is(declaration) || VarDecl.declKind(declaration) !== "let") return undefined;
  return { status: "allowed", kind: "ref" };
}

function bodyDeclResolution(
  site: ResolveBindingSite,
  record: DeclRecord,
  name: string,
): BindingResolution | undefined {
  for (const declaration of componentBody(record).statements) {
    if (!declarationLocalNames(declaration).includes(name)) continue;
    const decision =
      nativeSolidPrimitiveCapture(site, record, declaration, name, site.modulePath) ??
      bodyLetLiveCellCapture(declaration) ??
      captureDecisionForDecl({
        declKind: declaration.kind,
        bindingKind: !VarDecl.is(declaration)
          ? null
          : VarDecl.declKind(declaration) === "const"
            ? "const"
            : "let",
        initializerClass: VarDecl.is(declaration) ? varInitializerClass(declaration) : "other",
        localName: name,
        declaration,
      });
    return {
      status: "bound",
      layer: "body-decl",
      origin: "local",
      target: { kind: "body-decl", component: record.key, localName: name },
      namespace: "legal",
      capture: decision,
      declKind: declaration.kind,
      runtimeIdentity: `${record.runtimeIdentity}#${name}`,
    };
  }
  return undefined;
}

function templateResolution(site: ResolveBindingSite, name: string): BindingResolution | undefined {
  const templateSites = site.templateBindings ?? [];
  for (let siteIndex = templateSites.length - 1; siteIndex >= 0; siteIndex -= 1) {
    const template = templateSites[siteIndex]!;
    for (let index = template.names.length - 1; index >= 0; index -= 1) {
      if (template.names[index] !== name) continue;
      return {
        status: "bound",
        layer: "template-binder",
        origin: "template",
        target: {
          kind: "template",
          modulePath: site.modulePath,
          site: template.site,
          index,
          localName: name,
        },
        namespace: "legal",
        capture: { status: "allowed", kind: "template" },
      };
    }
  }
  return undefined;
}

/**
 * Resolve one name through one shadowing-aware namespace.
 *
 * Precedence is language → import → file local → component param
 * → component body → template binder. Negative bindings are retained as the
 * innermost bound/refused result, so an outer capturable declaration can never
 * be reached through another refused declaration.
 */
export function resolveBinding(site: ResolveBindingSite, name: string): BindingResolution {
  let resolution: BindingResolution = { status: "absent" };

  if (LANGUAGE_VALUES.has(name)) {
    resolution = {
      status: "bound",
      layer: "language",
      origin: "language",
      target: { kind: "language", name },
      namespace: "legal",
      capture: { status: "refused", reason: "kind" },
    };
  }

  const importKey = site.declIndex.imports.get(site.modulePath)?.get(name);
  if (importKey !== undefined) {
    const record = site.declIndex.decls.get(importKey);
    if (record !== undefined) resolution = fromDecl(site, record, "import");
  }

  const localKey = site.declIndex.locals.get(site.modulePath)?.get(name);
  if (localKey !== undefined) {
    const record = site.declIndex.decls.get(localKey);
    if (record !== undefined) resolution = fromDecl(site, record, "local");
  }

  const component = componentRecord(site);
  if (component !== undefined) {
    resolution = paramResolution(component, name) ?? resolution;
    resolution = bodyDeclResolution(site, component, name) ?? resolution;
  }

  // Frozen through: a resolution is part of the closure analyses the memo shares.
  const resolved = templateResolution(site, name) ?? resolution;
  if (resolved.status === "bound") {
    Object.freeze(resolved.target);
    Object.freeze(resolved.capture);
  }
  return Object.freeze(resolved);
}

/**
 * Why a bare-`Ident` `on[A-Z]` bind target cannot name a client handler.
 * One value today; the type exists so a widening names its case rather than
 * collapsing into a bare boolean the caller has to re-derive a reason from.
 */
export type HandlerBindRefusal = "var-decl";

export type HandlerBindTargetDecision =
  | { readonly status: "admitted" }
  | { readonly status: "refused"; readonly reason: HandlerBindRefusal };

export interface HandlerBindTargetOptions {
  /** Exact authenticated `const local = useAction(actionRoot)` body binding. */
  readonly isNativeRouterActionInvokerTarget?: (target: BodyDeclTarget) => boolean;
}

/**
 * Can the declaration a bare-`Ident` `on[A-Z]` bind resolves to be a client
 * handler **at all**? Structural, over the resolved declaration's NF kind —
 * never over its parameter list. `d364340b` withdrew a parameter-shape verdict
 * at this position because a ladder producer receives `ctx` by capability
 * injection and looks identical to an event-supplied parameter; arity remains
 * the projector's question, decided where the event contract is in hand.
 *
 * The rule: **an ordinary `VarDecl` is never a handler.** The one admitted
 * exception is an exact immutable component-body
 * `const local = useAction(admittedAction)` binding supplied by the native
 * Router compiler witness. Since the `action` keyword was removed, the only
 * ordinary declaration that projects a client handler is `FuncDecl`
 * (the retired client projection called this `DECL_KIND`). Every other declaration that projects any runtime
 * node carries its own NF kind — a native data declaration or
 * a refused declaration — and binding one names a node that really exists; the
 * store's own non-handler-target check owns that case, not this one. `VarDecl`
 * is the residual kind: JSX-valued consts, closed-literal consts, `entity(…)` calls
 * and null binders.
 *
 * The project service asks only for a component-body binding the native Router compiler
 * witness names as a `useAction` invoker owner (`module.ts`). An arrow `const`
 * handler stays `VarDecl(Arrow)` and is not asked about.
 *
 * Component-param and template-binder resolutions carry no `declKind` and are
 * therefore admitted: a prop-bound handler is passthrough and a template binder
 * is item data. `absent` is admitted here too — graph's KST_UNRESOLVED_IDENTIFIER
 * element-attribute fence already owns an unresolved bind name.
 */
export function handlerBindTargetDecision(
  resolution: BindingResolution,
  options?: HandlerBindTargetOptions,
): HandlerBindTargetDecision {
  if (resolution.status !== "bound") return { status: "admitted" };
  if (resolution.declKind === "VarDecl") {
    if (
      isBodyDeclTarget(resolution.target) &&
      options?.isNativeRouterActionInvokerTarget?.(resolution.target) === true
    )
      return { status: "admitted" };
    return { status: "refused", reason: "var-decl" };
  }
  // A bind to a SERVER-marked declaration is NOT refused here, and the reason is
  // measured rather than assumed (skipped rows in the retired client
  // handler-bind-target proving rows stated the property).
  //
  // The defect is real: a marked target projects no client store node,
  // so the edge names nothing and pressing the old control reaches the dead-node refusal. Adding
  // `resolution.declTier === "server"` here closes it — and reddens 8 rows
  // across `policy`, `machinery-grant-admission`, `ladder-tier2` and
  // `ladder-security`, because the authorization model binds a view event
  // to a SERVER action ON PURPOSE: `authzReachability` is a map from user to the
  // server actions that user may bind. (`bindHandler` splices an event attribute
  // into the checkpoint text, so the streamed lane and the authored-JSX lane are
  // one door, not two — measured after assuming otherwise.)
  //
  // So the rule cannot be tightened without ruling whether a view may bind a
  // server action at all, which is the tier-model question, not a patch's.
  // `declTier` is surfaced on the resolution so the decision has the fact in
  // hand when it is taken.
  return { status: "admitted" };
}

export function isDeclTarget(target: BindingTarget): target is DeclKey {
  return !("kind" in target);
}

export function isBodyDeclTarget(target: BindingTarget): target is BodyDeclTarget {
  return "kind" in target && target.kind === "body-decl";
}
